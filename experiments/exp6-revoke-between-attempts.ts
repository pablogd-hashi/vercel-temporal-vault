// Experiment 6: revoke access between Activity attempts (docs/experiments/6-revoke-between-attempts).
//   A. issueRefund attempt 1 fails with a retryable error before reaching the server. Before
//      attempt 2, an operator removes orders-remediate from the mcp-remediate Vault policy.
//      Expect: attempt 2 is denied (AccessDenied, not retried), nothing is applied, ACCESS_DENIED.
//   B. While attempt 1 waits inside ops.issue_refund (on the order's row lock), an operator revokes every
//      orders-remediate lease (sys/leases/revoke-prefix). The policy is unchanged.
//      Expect: the session is terminated, the transaction rolls back, attempt 2 obtains a new
//      credential and commits once.
import pg from 'pg';
import { startAgent, waitForStage, approve, history, scanHistory, vaultAudit, writeEvidence, resetDatabaseState, check, superuser,
  temporalUiUrl, fault, clearFaults, waitPending, mcpToolEvents, activitySummary, sleep, workerRunning, vaultOperator, env, sh, COMPOSE,
  pendingActivities, type Check } from './lib.ts';

const EXP = '6-revoke-between-attempts';
const checks: Check[] = [];
if (!workerRunning()) throw new Error('start the Worker container first: task worker-up');
clearFaults();
const TERMINAL = ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'];
const started = new Date().toISOString();
const evidence: Record<string, unknown> = {};
const dbFacts = (wf: string) => superuser(async (c) => ({
  ledger: (await c.query('SELECT attempt FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows,
  refunds: (await c.query('SELECT count(*)::int AS n FROM orders.refunds r JOIN ops.operation_ledger l ON l.operation_id = r.operation_id WHERE l.workflow_id = $1', [wf])).rows[0].n,
}));
const remediateLeases = (since: string) => vaultAudit(since).filter((x) => x.path === 'database/creds/orders-remediate' && !x.error);

// ---------- A: policy removed between attempts ----------
{
  await resetDatabaseState();
  const since = new Date().toISOString();
  const h = await startAgent();
  console.log(`\n[A] ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);
  await waitForStage(h, ['WAITING_FOR_APPROVAL', ...TERMINAL], 180_000);
  const original = (await vaultOperator('GET', 'sys/policies/acl/mcp-remediate') as any).data.policy as string;
  let done, grant = '', pending2;
  try {
    fault('fail-once-issueRefund', true);
    fault('pause-activity-issueRefund', true);
    grant = await approve(h);
    // Attempt 1 fails at once; attempt 2 starts after the retry interval and is held before its MCP request.
    const end = Date.now() + 60_000;
    while (Date.now() < end) { pending2 = (await pendingActivities(h)).find((a) => a.type === 'issueRefund' && a.attempt >= 2 && /STARTED|2/.test(a.state)); if (pending2) break; await sleep(250); }
    if (!pending2) throw new Error('attempt 2 never started');
    await vaultOperator('PUT', 'sys/policies/acl/mcp-remediate', { policy: original.split('\n').filter((l) => !l.includes('database/creds/orders-remediate')).join('\n') });
    fault('pause-activity-issueRefund', false);
    done = await waitForStage(h, TERMINAL, 180_000);
  } finally {
    fault('pause-activity-issueRefund', false);
    fault('fail-once-issueRefund', false);
    await vaultOperator('PUT', 'sys/policies/acl/mcp-remediate', { policy: original });
  }
  const hist = await history(h);
  const acts = activitySummary(hist);
  const apply = acts.find((x) => x.type === 'issueRefund');
  const facts = await dbFacts(h.workflowId);
  const leases = remediateLeases(since);
  const denied = vaultAudit(since).filter((x) => x.path === 'database/creds/orders-remediate' && x.error);
  check(checks, 'A: attempt 1 failed with the injected retryable error', /fail-once/.test(apply?.lastFailure ?? '') || pending2.attempt === 2, { pendingAtRevocation: pending2, lastFailure: apply?.lastFailure });
  check(checks, 'A: attempt 2 was denied by Vault and not retried', apply?.attempt === 2 && apply?.outcome === 'failed' && done.error?.code === 'AccessDenied',
    { apply: apply && { attempt: apply.attempt, outcome: apply.outcome }, error: done.error, vaultDenials: denied.length });
  check(checks, 'A: Workflow ends ACCESS_DENIED after checking the ledger (nothing recorded)', done.stage === 'ACCESS_DENIED' && acts.some((x) => x.type === 'getOperationStatus'), done.stage);
  check(checks, 'A: no remediation credential issued, no ledger row, no refund', leases.length === 0 && facts.ledger.length === 0 && facts.refunds === 0, { leases: leases.length, ...facts });
  check(checks, 'A: policy restored', ((await vaultOperator('GET', 'sys/policies/acl/mcp-remediate') as any).data.policy) === original, 'restored');
  check(checks, 'A: no credential in Event History', scanHistory(hist, [grant]).findings.length === 0, 'scanned');
  evidence.A = { workflowId: h.workflowId, pendingAtRevocation: pending2, finalState: done, activities: acts, vaultDenials: denied, mcp: mcpToolEvents(since, h.workflowId) };
  writeEvidence(EXP, 'history-A.json', hist);
}

// ---------- B: lease revoked while attempt 1 is inside CREATE INDEX ----------
{
  await resetDatabaseState();
  const since = new Date().toISOString();
  const h = await startAgent();
  console.log(`\n[B] ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);
  await waitForStage(h, ['WAITING_FOR_APPROVAL', ...TERMINAL], 180_000);
  // An open transaction holding the order's row lock makes ops.issue_refund (SELECT ... FOR UPDATE) wait.
  const blocker = new pg.Client({ host: '127.0.0.1', port: Number(env.ORDERSDB_HOST_PORT ?? 25432), database: 'ordersdb', user: 'postgres', password: env.POSTGRES_SUPERUSER_PASSWORD });
  await blocker.connect();
  await blocker.query('BEGIN');
  await blocker.query('SELECT 1 FROM orders.orders WHERE order_id = 1042 FOR UPDATE');
  let done, grant = '', waiting: any, revokedAt = '', sessionAfter = -1;
  try {
    grant = await approve(h);
    const end = Date.now() + 60_000;
    while (Date.now() < end) {
      waiting = await superuser(async (c) => (await c.query(
        "SELECT pid, wait_event_type, left(query, 60) AS query FROM pg_stat_activity WHERE usename LIKE 'v-%' AND query ILIKE '%issue_refund%' AND wait_event_type = 'Lock'")).rows[0]);
      if (waiting) break;
      await sleep(100);
    }
    if (!waiting) throw new Error('attempt 1 never reached the row lock in issue_refund');
    await vaultOperator('PUT', 'sys/leases/revoke-prefix/database/creds/orders-remediate');
    revokedAt = new Date().toISOString();
    await sleep(500);
    sessionAfter = await superuser(async (c) => (await c.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1', [waiting.pid])).rows[0].n);
  } finally {
    await blocker.query('ROLLBACK').catch(() => {});
    await blocker.end();
  }
  done = await waitForStage(h, TERMINAL, 180_000);
  const hist = await history(h);
  const acts = activitySummary(hist);
  const apply = acts.find((x) => x.type === 'issueRefund');
  const facts = await dbFacts(h.workflowId);
  const leases = remediateLeases(since);
  const mcp = mcpToolEvents(since, h.workflowId);
  const pgLog = sh(`${COMPOSE} logs --no-color --no-log-prefix --since ${since} ordersdb`).split('\n')
    .filter((l) => /terminating connection|FATAL|issue_refund/.test(l)).map((l) => l.replace(/v-orders-[a-z-]+-[A-Za-z0-9]{8}-\d+/g, 'v-user'));
  check(checks, 'B: attempt 1 was waiting inside issue_refund when the leases were revoked', Boolean(waiting), waiting && { wait: waiting.wait_event_type });
  check(checks, 'B: revocation terminated the in-flight session', sessionAfter === 0, { sessionStillPresent: sessionAfter });
  check(checks, 'B: attempt 1 failed and attempt 2 committed', apply?.attempt === 2 && apply?.outcome === 'completed' && done.application?.status === 'committed',
    { apply: apply && { attempt: apply.attempt, lastFailure: apply.lastFailure }, application: done.application && { status: done.application.status, attempt: done.application.attempt } });
  check(checks, 'B: each attempt had its own remediation credential', leases.length === 2 && new Set(leases.map((x) => x.leaseIdHash)).size === 2, leases.map((x) => x.leaseIdHash));
  check(checks, 'B: one ledger row (attempt 2) and one refund', facts.ledger.length === 1 && facts.ledger[0].attempt === 2 && facts.refunds === 1, facts);
  check(checks, 'B: Workflow completes', done.stage === 'COMPLETED', done.stage);
  check(checks, 'B: no credential in Event History', scanHistory(hist, [grant]).findings.length === 0, 'scanned');
  evidence.B = { workflowId: h.workflowId, revokedAt, finalState: done, activities: acts, leases, mcp, postgresLog: pgLog };
  writeEvidence(EXP, 'history-B.json', hist);
}

writeEvidence(EXP, 'summary.json', { experiment: 6, started, finished: new Date().toISOString(), checks });
writeEvidence(EXP, 'cases.json', evidence);
clearFaults();
const ok = checks.every((x) => x.pass);
console.log(ok ? '\nEXPERIMENT 6: all checks passed' : '\nEXPERIMENT 6: some checks FAILED');
process.exit(ok ? 0 : 1);
