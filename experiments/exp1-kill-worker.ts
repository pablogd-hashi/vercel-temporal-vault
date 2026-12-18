// Experiment 1: kill the Worker (docs/experiments/1-kill-worker).
// Three kill points, one Workflow each, Worker killed with SIGKILL:
//   A. during an in-flight MCP tool Activity (inspect-callTool, no heartbeat, 1 min start-to-close);
//   B. while the Workflow waits for approval, with the approve Signal sent while no Worker runs;
//   C. during issueRefund (heartbeat timeout 30 s), before its MCP request is sent.
// A and C use the pause-activity fault: the Activity holds before its first MCP request, so the kill
// lands at a known point and no request from the killed attempt reaches the MCP server.
import { startAgent, waitForStage, approve, state, history, scanHistory, vaultAudit, writeEvidence, resetDatabaseState, check,
  superuser, temporalUiUrl, fault, clearFaults, killWorker, startWorker, waitWorkerReady, waitPending, pendingActivities,
  mcpToolEvents, activitySummary, sleep, workerRunning, type Check } from './lib.ts';

const EXP = '1-kill-worker';
const checks: Check[] = [];
const ms = (a: string, b: string) => new Date(b).getTime() - new Date(a).getTime();
const DOWN_MS = 10_000;

if (!workerRunning()) throw new Error('start the Worker container first: task worker-up');
clearFaults();

async function ledgerFor(wf: string) {
  return superuser(async (c) => (await c.query('SELECT operation_id, attempt, approved_by FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows);
}

async function finish(h: Awaited<ReturnType<typeof startAgent>>, grants: string[]) {
  const done = await waitForStage(h, ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'], 240_000);
  const hist = await history(h);
  return { done, hist, acts: activitySummary(hist), scan: scanHistory(hist, grants) };
}

// ---------- A: kill during an in-flight tool Activity ----------
await resetDatabaseState();
const startedA = new Date().toISOString();
fault('pause-activity-inspect-callTool', true);
const a = await startAgent();
console.log(`\n[A] ${a.workflowId}\n${temporalUiUrl(a.workflowId)}`);
const pendA = await waitPending(a, 'inspect-callTool');
await sleep(1000);
const killA = killWorker();
fault('pause-activity-inspect-callTool', false);
const queryWhileDownA = await Promise.race([state(a).then(() => 'answered', (e) => `error: ${String(e.message).slice(0, 80)}`), sleep(5000).then(() => 'no answer within 5 s')]);
await sleep(DOWN_MS);
const restartA = startWorker();
const readyA = await waitWorkerReady(restartA);
const waitingA = await waitForStage(a, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 240_000);
const resumedA = new Date().toISOString();
const grantA = await approve(a);
const resA = await finish(a, [grantA]);
const callToolA = resA.acts.filter((x) => x.type === 'inspect-callTool');
const retriedA = callToolA.find((x) => x.attempt > 1);
const mcpA = mcpToolEvents(startedA, a.workflowId);
check(checks, 'A: Workflow completes after the Worker is killed mid-Activity', resA.done.stage === 'COMPLETED', resA.done.stage);
check(checks, 'A: the killed tool Activity was retried on the new Worker', Boolean(retriedA), retriedA ? { attempt: retriedA.attempt, lastFailure: retriedA.lastFailure } : callToolA);
// Only the killed Activity matters: get_order is also called later by verifyRefund, as a different Activity.
const killedA = `act=${pendA.activityId};attempt=1`;
check(checks, 'A: no MCP request from the killed attempt reached the server', !mcpA.some((e) => (e.correlationId ?? '').endsWith(killedA)),
  { killed: killedA, requests: mcpA.filter((e) => e.tool === 'get_order').map((e) => `${e.event} ${e.correlationId}`) });
check(checks, 'A: query not answered while no Worker ran (Queries need a Worker)', queryWhileDownA !== 'answered', queryWhileDownA);
const ledgerA = await ledgerFor(a.workflowId);
check(checks, 'A: exactly one ledger row', ledgerA.length === 1, ledgerA.length);
check(checks, 'A: no credential in Event History', resA.scan.findings.length === 0, resA.scan.findings);
const timingA = { killToRestartMs: ms(killA, restartA), restartToReadyMs: ms(restartA, readyA), killToWaitingForApprovalMs: ms(killA, resumedA) };

// ---------- B: kill while waiting for approval; Signal while down ----------
await resetDatabaseState();
const startedB = new Date().toISOString();
const b = await startAgent();
console.log(`\n[B] ${b.workflowId}\n${temporalUiUrl(b.workflowId)}`);
const waitingB = await waitForStage(b, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 180_000);
const actsBeforeKillB = activitySummary(await history(b)).length;
const killB = killWorker();
let signalWhileDownB = 'sent';
let grantB = '';
try { grantB = await approve(b, 'bob', 900, waitingB.proposal!, waitingB.runId); } catch (e) { signalWhileDownB = `error: ${(e as Error).message.slice(0, 120)}`; }
const histDownB = await history(b);
const signalRecordedB = histDownB.events.some((e: any) => e.workflowExecutionSignaledEventAttributes?.signalName === 'approve');
await sleep(DOWN_MS);
const restartB = startWorker();
const readyB = await waitWorkerReady(restartB);
const resB = await finish(b, [grantB]);
const completedAtB = new Date().toISOString();
const repeatedB = resB.acts.slice(0, actsBeforeKillB).filter((x) => x.attempt > 1);
const ledgerB = await ledgerFor(b.workflowId);
check(checks, 'B: approve Signal accepted while no Worker ran', signalWhileDownB === 'sent', signalWhileDownB);
check(checks, 'B: Signal recorded in Event History before the Worker restarted', signalRecordedB, signalRecordedB);
check(checks, 'B: Workflow completes after restart', resB.done.stage === 'COMPLETED', resB.done.stage);
check(checks, 'B: Activities completed before the kill were not run again', repeatedB.length === 0 && resB.acts.length > actsBeforeKillB,
  { activitiesBeforeKill: actsBeforeKillB, activitiesTotal: resB.acts.length, retriedBeforeKill: repeatedB.length });
check(checks, 'B: exactly one ledger row', ledgerB.length === 1, ledgerB.length);
check(checks, 'B: no credential in Event History', resB.scan.findings.length === 0, resB.scan.findings);
const timingB = { killToRestartMs: ms(killB, restartB), restartToReadyMs: ms(restartB, readyB), readyToCompletedMs: ms(readyB, completedAtB) };

// ---------- C: kill during issueRefund (heartbeat timeout 30 s) ----------
await resetDatabaseState();
const startedC = new Date().toISOString();
const c = await startAgent();
console.log(`\n[C] ${c.workflowId}\n${temporalUiUrl(c.workflowId)}`);
await waitForStage(c, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 180_000);
fault('pause-activity-issueRefund', true);
const grantC = await approve(c);
const pendC = await waitPending(c, 'issueRefund');
await sleep(1000);
const killC = killWorker();
fault('pause-activity-issueRefund', false);
await sleep(DOWN_MS);
const restartC = startWorker();
const readyC = await waitWorkerReady(restartC);
const resC = await finish(c, [grantC]);
const applyC = resC.acts.find((x) => x.type === 'issueRefund');
const mcpC = mcpToolEvents(startedC, c.workflowId);
const applyEventsC = mcpC.filter((e) => e.tool === 'issue_refund');
const ledgerC = await ledgerFor(c.workflowId);
check(checks, 'C: Workflow completes after the Worker is killed during issueRefund', resC.done.stage === 'COMPLETED', resC.done.stage);
check(checks, 'C: issueRefund retried after a heartbeat timeout', Boolean(applyC && applyC.attempt > 1 && /heartbeat/i.test(applyC.lastFailure ?? '')),
  applyC && { attempt: applyC.attempt, lastFailure: applyC.lastFailure });
check(checks, 'C: only the retried attempt reached the MCP server', applyEventsC.every((e) => !/attempt=1$/.test(e.correlationId ?? '')),
  applyEventsC.map((e) => `${e.event} ${e.correlationId}`));
check(checks, 'C: exactly one ledger row, written by attempt 2 or later', ledgerC.length === 1 && ledgerC[0].attempt > 1, ledgerC.map((r: any) => ({ attempt: r.attempt })));
check(checks, 'C: no credential in Event History', resC.scan.findings.length === 0, resC.scan.findings);
const timingC = { killToRestartMs: ms(killC, restartC), restartToReadyMs: ms(restartC, readyC) };

// Retry timing from history: when the retried attempt started relative to the kill.
function retryStart(hist: any, type: string) {
  const sched = new Map<string, string>();
  for (const e of hist.events) if (e.activityTaskScheduledEventAttributes?.activityType?.name === type) sched.set(String(e.eventId), e.eventTime);
  const started = hist.events.find((e: any) => e.activityTaskStartedEventAttributes && sched.has(String(e.activityTaskStartedEventAttributes.scheduledEventId)) && e.activityTaskStartedEventAttributes.attempt > 1);
  return started?.eventTime as string | undefined;
}
const retryA = retryStart(resA.hist, 'inspect-callTool');
const retryC = retryStart(resC.hist, 'issueRefund');
const timing = {
  A: { ...timingA, killToRetriedAttemptStartMs: retryA ? ms(killA, retryA) : null, note: 'start-to-close timeout 60 s, no heartbeat' },
  B: timingB,
  C: { ...timingC, killToRetriedAttemptStartMs: retryC ? ms(killC, retryC) : null, note: 'heartbeat timeout 30 s' },
};
console.log('\ntiming', JSON.stringify(timing, null, 2));

const audit = vaultAudit(startedA);
const issued = audit.filter((x) => x.path.startsWith('database/creds/') && !x.error).length;
const revoked = audit.filter((x) => x.path === 'sys/leases/revoke' && !x.error).length;
check(checks, 'every lease issued during the experiment was revoked', issued > 0 && revoked >= issued, { issued, revoked });

const summary = { experiment: 1, started: startedA, finished: new Date().toISOString(), downMs: DOWN_MS,
  workflows: { A: a.workflowId, B: b.workflowId, C: c.workflowId }, pendingAtKill: { A: pendA, C: pendC }, timing, checks };
writeEvidence(EXP, 'summary.json', summary);
writeEvidence(EXP, 'activities.json', { A: resA.acts, B: resB.acts, C: resC.acts });
writeEvidence(EXP, 'mcp-events.json', { A: mcpA, B: mcpToolEvents(startedB, b.workflowId), C: mcpC });
writeEvidence(EXP, 'history-A.json', resA.hist);
writeEvidence(EXP, 'history-B.json', resB.hist);
writeEvidence(EXP, 'history-C.json', resC.hist);
writeEvidence(EXP, 'vault-audit.json', audit);
clearFaults();
const ok = checks.every((x) => x.pass);
console.log(ok ? '\nEXPERIMENT 1: all checks passed' : '\nEXPERIMENT 1: some checks FAILED');
process.exit(ok ? 0 : 1);
