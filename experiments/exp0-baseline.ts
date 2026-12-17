// Experiment 0: complete workflow without failures (docs/experiments/0-baseline).
import { startAgent, waitForStage, approve, state, history, scanHistory, vaultAudit, pgConnections, writeEvidence,
  resetDatabaseState, check, superuser, temporalUiUrl, type Check } from './lib.ts';

const checks: Check[] = [];
const started = new Date().toISOString();
await resetDatabaseState();
const h = await startAgent();
console.log(`workflow ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);

const waiting = await waitForStage(h, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 180_000);
check(checks, 'reaches WAITING_FOR_APPROVAL', waiting.stage === 'WAITING_FOR_APPROVAL', waiting.stage);
const tools = waiting.timeline.filter((e) => e.kind === 'tool.called').map((e) => e.detail?.tool);
check(checks, 'agent called inspect, diagnose and propose tools', ['inspect_database', 'diagnose_query', 'propose_remediation'].every((t) => tools.includes(t)), tools);
check(checks, 'baseline plan is a sequential scan', waiting.baseline?.uses_index === false, waiting.baseline?.node_types);

const grant = await approve(h);
const done = await waitForStage(h, ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'], 180_000);
check(checks, 'completes', done.stage === 'COMPLETED', done.stage + (done.error ? ` ${JSON.stringify(done.error)}` : ''));
check(checks, 'remediation committed once', done.application?.status === 'committed', done.application);
check(checks, 'verification uses an index and is faster', Boolean(done.verification?.uses_index && done.verification?.improved),
  { baselineMedianMs: done.baseline?.execution_ms.median, afterMedianMs: done.verification?.execution_ms.median, speedup: done.verification?.speedup });
const result = await h.result();
check(checks, 'workflow result equals final state', result.stage === 'COMPLETED', result.stage);

const ledger = await superuser(async (c) => (await c.query('SELECT operation_id, attempt, approved_by, result FROM ops.operation_ledger WHERE workflow_id = $1', [h.workflowId])).rows);
check(checks, 'exactly one ledger row, bound to this workflow and approver', ledger.length === 1 && ledger[0].approved_by === 'bob', ledger.length);

const hist = await history(h);
const scan = scanHistory(hist, [grant]);
check(checks, 'no credential, token or DB username in Event History (approval grant excluded by design)', scan.findings.length === 0, scan);
const audit = vaultAudit(started);
const issued = audit.filter((a) => a.path.startsWith('database/creds/') && !a.error);
const revoked = audit.filter((a) => a.path === 'sys/leases/revoke' && !a.error);
check(checks, 'every issued lease was revoked', issued.length > 0 && revoked.length >= issued.length, { issued: issued.length, revoked: revoked.length,
  byRole: issued.reduce((m: any, a) => { const r = a.path.split('/')[2]; m[r] = (m[r] ?? 0) + 1; return m; }, {}) });
const conns = pgConnections(started);

const evidence = { experiment: 0, started, finished: new Date().toISOString(), workflowId: h.workflowId, runId: done.runId, temporalUi: temporalUiUrl(h.workflowId), checks };
writeEvidence('0-baseline', 'summary.json', evidence);
writeEvidence('0-baseline', 'final-state.json', done);
writeEvidence('0-baseline', 'history.json', hist);
writeEvidence('0-baseline', 'vault-audit.json', audit);
writeEvidence('0-baseline', 'postgres-connections.log', conns.join('\n'));
writeEvidence('0-baseline', 'ledger.json', ledger);
console.log(checks.every((c) => c.pass) ? '\nEXPERIMENT 0: all checks passed' : '\nEXPERIMENT 0: some checks FAILED');
process.exit(checks.every((c) => c.pass) ? 0 : 1);
