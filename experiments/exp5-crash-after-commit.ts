// Experiment 5: crash after commit (docs/experiments/5-crash-after-commit).
// The Worker kills itself (SIGKILL) after issue_refund has committed in PostgreSQL and returned,
// but before Temporal records the Activity as completed. Temporal retries the Activity.
//   A. The approval grant is still valid at the retry: expect the duplicate to be detected by operation ID.
//   B. The approval grant (TTL 20 s) has expired by the retry: the change exists, but the retry is refused.
import { startAgent, waitForStage, approve, history, scanHistory, vaultAudit, writeEvidence, resetDatabaseState, check, superuser,
  temporalUiUrl, fault, clearFaults, startWorker, waitWorkerReady, workerRunning, mcpToolEvents, activitySummary, sleep, type Check } from './lib.ts';

const EXP = '5-crash-after-commit';
const checks: Check[] = [];
if (!workerRunning()) throw new Error('start the Worker container first: task worker-up');
clearFaults();
const TERMINAL = ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'];
const started = new Date().toISOString();
const evidence: Record<string, unknown> = {};
const dbFacts = (wf: string) => superuser(async (c) => ({
  ledger: (await c.query('SELECT operation_id, attempt, approved_by FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows,
  refunds: (await c.query('SELECT r.refund_id::int, r.amount_cents FROM orders.refunds r JOIN ops.operation_ledger l ON l.operation_id = r.operation_id WHERE l.workflow_id = $1', [wf])).rows,
}));

async function waitWorkerExit(timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (!workerRunning()) return new Date().toISOString(); await sleep(250); }
  throw new Error('worker did not exit');
}

async function runCase(name: 'A' | 'B', grantTtl: number) {
  await resetDatabaseState();
  const since = new Date().toISOString();
  const h = await startAgent();
  console.log(`\n[${name}] ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);
  await waitForStage(h, ['WAITING_FOR_APPROVAL', ...TERMINAL], 180_000);
  fault('crash-after-commit', true);
  const grant = await approve(h, 'bob', grantTtl);
  const approvedAt = new Date().toISOString();
  const crashedAt = await waitWorkerExit();
  const atCrash = await dbFacts(h.workflowId);
  const restartedAt = startWorker();
  await waitWorkerReady(restartedAt);
  const done = await waitForStage(h, TERMINAL, 240_000);
  const hist = await history(h);
  const acts = activitySummary(hist);
  const after = await dbFacts(h.workflowId);
  const mcp = mcpToolEvents(since, h.workflowId);
  const ops = mcpToolEvents(since, '__none__').filter((e) => e.event?.startsWith('operation.'));
  const remediateLeases = vaultAudit(since).filter((x) => x.path === 'database/creds/orders-remediate' && !x.error).length;
  evidence[name] = { workflowId: h.workflowId, grantTtl, approvedAt, crashedAt, restartedAt, atCrash, after, finalState: done, activities: acts, mcp, operationEvents: ops, remediateLeases };
  writeEvidence(EXP, `history-${name}.json`, hist);
  return { h, grant, done, acts, atCrash, after, ops, remediateLeases, hist };
}

// ---------- A ----------
{
  const r = await runCase('A', 900);
  const apply = r.acts.find((x) => x.type === 'issueRefund');
  check(checks, 'A: the change was committed before the crash', r.atCrash.ledger.length === 1 && r.atCrash.refunds.length === 1, { ledgerAtCrash: r.atCrash.ledger.length, refundsAtCrash: r.atCrash.refunds.length });
  check(checks, 'A: Temporal retried issueRefund after the crash', Boolean(apply && apply.attempt > 1), apply && { attempt: apply.attempt, lastFailure: apply.lastFailure });
  check(checks, 'A: the retry was recognised as a duplicate (operation.duplicate_prevented)', r.ops.some((e) => e.event === 'operation.duplicate_prevented') && r.done.application?.status === 'already_committed',
    { serverEvents: r.ops.map((e) => `${e.event} attempt=${e.attempt}`), workflowApplication: r.done.application && { status: r.done.application.status, attempt: r.done.application.attempt, recovered: r.done.application.recovered } });
  check(checks, 'A: still exactly one ledger row (attempt 1) and one refund', r.after.ledger.length === 1 && r.after.ledger[0].attempt === 1 && r.after.refunds.length === 1, r.after);
  check(checks, 'A: the retry obtained its own remediation credential', r.remediateLeases === 2, r.remediateLeases);
  check(checks, 'A: Workflow completes and verification finds exactly one refund', r.done.stage === 'COMPLETED' && r.done.verification?.refundsForOperation === 1, { stage: r.done.stage, verification: r.done.verification });
  check(checks, 'A: no credential in Event History', scanHistory(r.hist, [r.grant]).findings.length === 0, 'scanned');
}

// ---------- B ----------
{
  const r = await runCase('B', 20);
  const reportedStage = r.done.stage;
  const changeExists = r.after.ledger.length === 1 && r.after.refunds.length === 1;
  check(checks, 'B: the change was committed before the crash', r.atCrash.ledger.length === 1, { ledgerAtCrash: r.atCrash.ledger.length });
  const reconciled = r.done.timeline.find((e) => e.kind === 'operation.reconciled');
  const applyB = r.acts.find((x) => x.type === 'issueRefund');
  check(checks, 'B: the retried apply was refused because the grant had expired, and was not retried further',
    r.ops.some((e) => e.event === 'operation.denied' && e.code === 'ApprovalInvalid') && applyB?.outcome === 'failed' && applyB?.attempt === 2,
    { serverEvents: r.ops.map((e) => `${e.event}${e.code ? ' ' + e.code : ''}`), apply: applyB && { attempt: applyB.attempt, outcome: applyB.outcome } });
  check(checks, 'B: the Workflow read the ledger and reconciled (operation.reconciled)', Boolean(reconciled) && r.acts.some((x) => x.type === 'getOperationStatus' && x.outcome === 'completed'),
    reconciled?.detail);
  check(checks, 'B: the Workflow\'s final state agrees with the database (change exists)', !changeExists || reportedStage === 'COMPLETED',
    { workflowStage: reportedStage, ledgerRows: r.after.ledger.length, refunds: r.after.refunds.length });
  check(checks, 'B: no credential in Event History', scanHistory(r.hist, [r.grant]).findings.length === 0, 'scanned');
}

writeEvidence(EXP, 'summary.json', { experiment: 5, started, finished: new Date().toISOString(), checks });
writeEvidence(EXP, 'cases.json', evidence);
clearFaults();
const ok = checks.every((x) => x.pass);
console.log(ok ? '\nEXPERIMENT 5: all checks passed' : '\nEXPERIMENT 5: some checks FAILED');
process.exit(ok ? 0 : 1);
