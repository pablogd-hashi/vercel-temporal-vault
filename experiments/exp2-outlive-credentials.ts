// Experiment 2: the Workflow outlives its credentials (docs/experiments/2-outlive-credentials).
//   A. Approval arrives after every credential issued during inspection has expired (TTL 60 s).
//      Expect: nothing to renew, fresh credentials for revalidation and apply, completion.
//   B. The approval grant expires while the Workflow is between approval and revalidation
//      (grant TTL 5 s, revalidateAccess held for 15 s by a fault file).
//      Expect: ACCESS_DENIED, no change applied. Durable execution does not extend authorisation.
import { startAgent, waitForStage, approve, history, scanHistory, vaultAudit, writeEvidence, resetDatabaseState, check, superuser,
  temporalUiUrl, sha, fault, clearFaults, waitPending, mcpToolEvents, activitySummary, sleep, workerRunning, type Check } from './lib.ts';

const EXP = '2-outlive-credentials';
const checks: Check[] = [];
const WAIT_MS = 90_000; // longer than the 60 s lease TTL and the 60 s default TTL of the database role
if (!workerRunning()) throw new Error('start the Worker container first: make worker-up');
clearFaults();

// Vault-generated roles and sessions, names hashed. A role left by an earlier failed revocation (the
// Phase 1 S7 control) may already exist, so the check compares against the set at the start.
const vaultUsers = () => superuser(async (c) => ({
  roles: (await c.query("SELECT rolname FROM pg_roles WHERE rolname LIKE 'v-%'")).rows.map((r: any) => sha(r.rolname)) as string[],
  sessions: Number((await c.query("SELECT count(*) FROM pg_stat_activity WHERE usename LIKE 'v-%'")).rows[0].count),
}));
/** Every lease the MCP servers reported to the Workflow (role, TTL, issue time, revoked flag). */
function leasesIn(obj: unknown, out: any[] = []): any[] {
  if (obj && typeof obj === 'object') {
    if ('lease_id_hash' in (obj as any) && 'ttl_seconds' in (obj as any)) out.push(obj);
    for (const v of Object.values(obj as any)) leasesIn(v, out);
  }
  return out;
}
const ledgerFor = (wf: string) => superuser(async (c) => (await c.query('SELECT attempt FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows);
const issuedLeases = (since: string, until?: string) => vaultAudit(since).filter((x) => x.path.startsWith('database/creds/') && !x.error && (!until || x.time <= until));

// ---------- A: approve after the inspection credentials expired ----------
await resetDatabaseState();
const preExisting = await vaultUsers();
const startedA = new Date().toISOString();
const a = await startAgent();
console.log(`\n[A] ${a.workflowId}\n${temporalUiUrl(a.workflowId)}`);
const waitingA = await waitForStage(a, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 180_000);
const waitingAt = new Date().toISOString();
const before = issuedLeases(startedA, waitingAt);
console.log(`waiting ${WAIT_MS / 1000} s for every inspection lease to pass its TTL`);
await sleep(WAIT_MS);
const atApproval = await vaultUsers();
const approvedAt = new Date().toISOString();
const lastIssue = before.map((x) => x.time).sort().at(-1)!;
const grantA = await approve(a);
const doneA = await waitForStage(a, ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'], 180_000);
const after = issuedLeases(startedA).filter((x) => x.time > approvedAt);
const histA = await history(a);
const scanA = scanHistory(histA, [grantA]);
const reported = leasesIn(doneA);
check(checks, 'A: the inspection phase issued credentials (Vault audit)', before.length > 0, before.map((x) => x.path.split('/')[2]));
check(checks, 'A: every lease reported to the Workflow had TTL 60 s or less and was revoked', reported.length > 0 && reported.every((l) => l.ttl_seconds > 0 && l.ttl_seconds <= 60 && l.revoked === true),
  reported.map((l) => ({ role: l.role, ttl: l.ttl_seconds, revoked: l.revoked })));
check(checks, 'A: approval arrived more than 60 s after the last inspection credential was issued', (new Date(approvedAt).getTime() - new Date(lastIssue).getTime()) > 60_000,
  { lastIssue, approvedAt, gapSeconds: Math.round((new Date(approvedAt).getTime() - new Date(lastIssue).getTime()) / 1000) });
const newRoles = atApproval.roles.filter((r) => !preExisting.roles.includes(r));
check(checks, 'A: no database role or session created during inspection still existed at approval time', newRoles.length === 0 && atApproval.sessions === 0,
  { newRoles: newRoles.length, sessions: atApproval.sessions, preExistingRoles: preExisting.roles.length });
check(checks, 'A: Workflow completes', doneA.stage === 'COMPLETED', doneA.stage + (doneA.error ? ` ${JSON.stringify(doneA.error)}` : ''));
check(checks, 'A: after approval, new credentials were issued (none renewed)', after.length >= 2 && after.some((x) => x.path.endsWith('orders-remediate')) && !after.some((x) => before.some((b) => b.leaseIdHash === x.leaseIdHash)),
  after.map((x) => ({ role: x.path.split('/')[2], leaseIdHash: x.leaseIdHash })));
const renewals = vaultAudit(startedA).filter((x) => /sys\/leases\/renew/.test(x.path)).length;
check(checks, 'A: no lease renewal was requested', renewals === 0, renewals);
check(checks, 'A: exactly one ledger row', (await ledgerFor(a.workflowId)).length === 1, (await ledgerFor(a.workflowId)).length);
check(checks, 'A: no credential in Event History', scanA.findings.length === 0, scanA.findings);

// ---------- B: the approval grant expires before revalidation ----------
await resetDatabaseState();
const startedB = new Date().toISOString();
const b = await startAgent();
console.log(`\n[B] ${b.workflowId}\n${temporalUiUrl(b.workflowId)}`);
await waitForStage(b, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 180_000);
fault('pause-activity-revalidateAccess', true);
const grantB = await approve(b, 'bob', 5);
await waitPending(b, 'revalidateAccess');
await sleep(15_000);
fault('pause-activity-revalidateAccess', false);
const doneB = await waitForStage(b, ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'], 180_000);
const histB = await history(b);
const actsB = activitySummary(histB);
const mcpB = mcpToolEvents(startedB, b.workflowId);
const ledgerB = await ledgerFor(b.workflowId);
const remediateLeasesB = vaultAudit(startedB).filter((x) => x.path === 'database/creds/orders-remediate' && !x.error);
check(checks, 'B: Workflow ends ACCESS_DENIED', doneB.stage === 'ACCESS_DENIED', { stage: doneB.stage, error: doneB.error });
check(checks, 'B: denial is ApprovalInvalid and was not retried', doneB.error?.code === 'ApprovalInvalid' && actsB.find((x) => x.type === 'revalidateAccess')?.attempt === 1,
  actsB.filter((x) => x.type === 'revalidateAccess'));
check(checks, 'B: applyRemediation was never scheduled', !actsB.some((x) => x.type === 'applyRemediation'), actsB.map((x) => x.type));
check(checks, 'B: no remediation credential was issued', remediateLeasesB.length === 0, remediateLeasesB.length);
check(checks, 'B: no ledger row and no index', ledgerB.length === 0, ledgerB.length);
check(checks, 'B: no credential in Event History', scanHistory(histB, [grantB]).findings.length === 0, 'scanned');

const audit = vaultAudit(startedA);
const issued = audit.filter((x) => x.path.startsWith('database/creds/') && !x.error).length;
const revoked = audit.filter((x) => x.path === 'sys/leases/revoke' && !x.error).length;
check(checks, 'every lease issued during the experiment was revoked by the MCP server', issued > 0 && revoked >= issued, { issued, revoked });

writeEvidence(EXP, 'summary.json', { experiment: 2, started: startedA, finished: new Date().toISOString(), waitMs: WAIT_MS, preExistingVaultRoles: preExisting.roles,
  workflows: { A: a.workflowId, B: b.workflowId }, checks });
writeEvidence(EXP, 'final-state-A.json', doneA);
writeEvidence(EXP, 'final-state-B.json', doneB);
writeEvidence(EXP, 'history-A.json', histA);
writeEvidence(EXP, 'history-B.json', histB);
writeEvidence(EXP, 'mcp-events-B.json', mcpB);
writeEvidence(EXP, 'vault-audit.json', audit);
clearFaults();
const ok = checks.every((x) => x.pass);
console.log(ok ? '\nEXPERIMENT 2: all checks passed' : '\nEXPERIMENT 2: some checks FAILED');
process.exit(ok ? 0 : 1);
