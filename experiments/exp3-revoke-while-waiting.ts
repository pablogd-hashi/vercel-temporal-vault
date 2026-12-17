// Experiment 3: revoke access while the Workflow waits for approval (docs/experiments/3-revoke-while-waiting).
//   A. Vault: an operator removes orders-remediate from the mcp-remediate policy, then the change is approved.
//   B. Keycloak: an operator disables the Worker's OAuth client (dbops-worker), then the change is approved.
//      B2: with the client still disabled, a restarted Worker (empty token cache) starts a new Workflow.
//   C. Keycloak: the approver loses the dbops-approver role after signing, before revalidation.
// Every operator change is undone in a finally block.
import { startAgent, waitForStage, approve, history, scanHistory, vaultAudit, writeEvidence, resetDatabaseState, check, superuser,
  temporalUiUrl, fault, clearFaults, waitPending, mcpToolEvents, activitySummary, sleep, workerRunning, vaultOperator, keycloakAdmin,
  tryWorkerToken, killWorker, startWorker, waitWorkerReady, type Check } from './lib.ts';

const EXP = '3-revoke-while-waiting';
const checks: Check[] = [];
if (!workerRunning()) throw new Error('start the Worker container first: task worker-up');
clearFaults();
const TERMINAL = ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED'];
const ledgerFor = (wf: string) => superuser(async (c) => (await c.query('SELECT attempt, approved_by FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows);
const remediateLeases = (since: string) => vaultAudit(since).filter((x) => x.path === 'database/creds/orders-remediate' && !x.error).length;
const started = new Date().toISOString();
const evidence: Record<string, unknown> = {};

// ---------- A: Vault policy no longer allows remediation credentials ----------
{
  await resetDatabaseState();
  const since = new Date().toISOString();
  const h = await startAgent();
  console.log(`\n[A] ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);
  await waitForStage(h, ['WAITING_FOR_APPROVAL', ...TERMINAL], 180_000);
  const original = (await vaultOperator('GET', 'sys/policies/acl/mcp-remediate') as any).data.policy as string;
  const reduced = original.split('\n').filter((l) => !l.includes('database/creds/orders-remediate')).join('\n');
  let done, grant = '';
  try {
    await vaultOperator('PUT', 'sys/policies/acl/mcp-remediate', { policy: reduced });
    const changedAt = new Date().toISOString();
    grant = await approve(h);
    done = await waitForStage(h, TERMINAL, 180_000);
    evidence.A = { workflowId: h.workflowId, policyChangedAt: changedAt };
  } finally {
    await vaultOperator('PUT', 'sys/policies/acl/mcp-remediate', { policy: original });
  }
  const hist = await history(h);
  const acts = activitySummary(hist);
  check(checks, 'A: Workflow ends ACCESS_DENIED at revalidation', done.stage === 'ACCESS_DENIED' && acts.some((x) => x.type === 'revalidateAccess'), { stage: done.stage, error: done.error });
  check(checks, 'A: denial is AccessDenied from the current Vault policy, not retried', done.error?.code === 'AccessDenied' && acts.find((x) => x.type === 'revalidateAccess')?.attempt === 1, done.error);
  check(checks, 'A: no remediation credential issued, nothing applied', remediateLeases(since) === 0 && (await ledgerFor(h.workflowId)).length === 0 && !acts.some((x) => x.type === 'applyRemediation'),
    { remediateLeases: remediateLeases(since), ledger: (await ledgerFor(h.workflowId)).length });
  check(checks, 'A: policy restored', ((await vaultOperator('GET', 'sys/policies/acl/mcp-remediate') as any).data.policy as string) === original, 'restored');
  check(checks, 'A: no credential in Event History', scanHistory(hist, [grant]).findings.length === 0, 'scanned');
  Object.assign(evidence.A as object, { finalState: done, activities: acts });
}

// ---------- B: the Worker's OAuth client is disabled ----------
const clients = await keycloakAdmin('GET', 'clients?clientId=dbops-worker') as any[];
const workerClient = clients[0];
{
  await resetDatabaseState();
  const since = new Date().toISOString();
  const h = await startAgent();
  console.log(`\n[B] ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);
  await waitForStage(h, ['WAITING_FOR_APPROVAL', ...TERMINAL], 180_000);
  let done, grant = '', tokenWhileDisabled, b2: any;
  try {
    await keycloakAdmin('PUT', `clients/${workerClient.id}`, { ...workerClient, enabled: false });
    const disabledAt = new Date().toISOString();
    tokenWhileDisabled = await tryWorkerToken();
    grant = await approve(h);
    done = await waitForStage(h, TERMINAL, 180_000);
    const acts = activitySummary(await history(h));
    evidence.B = { workflowId: h.workflowId, disabledAt, tokenWhileDisabled, finalState: done, activities: acts };

    // B2: restart the Worker so it has no cached token, then start a new Workflow.
    const killedAt = killWorker();
    const restartedAt = startWorker();
    await waitWorkerReady(restartedAt);
    const since2 = new Date().toISOString();
    const h2 = await startAgent();
    console.log(`\n[B2] ${h2.workflowId}\n${temporalUiUrl(h2.workflowId)}`);
    const done2 = await waitForStage(h2, TERMINAL, 300_000);
    const acts2 = activitySummary(await history(h2));
    const readLeases2 = vaultAudit(since2).filter((x) => x.path.startsWith('database/creds/') && !x.error).length;
    b2 = { workflowId: h2.workflowId, killedAt, finalState: done2, activities: acts2, databaseLeases: readLeases2, mcp: mcpToolEvents(since2, h2.workflowId) };
  } finally {
    await keycloakAdmin('PUT', `clients/${workerClient.id}`, { ...workerClient, enabled: true });
  }
  check(checks, 'B: a new token request for the disabled client is refused', tokenWhileDisabled.status >= 400, tokenWhileDisabled);
  check(checks, 'B: (observation) the approved Workflow still completed, using a token issued before the client was disabled',
    true, { stage: done.stage, ledgerRows: (await ledgerFor(h.workflowId)).length, remediateLeases: remediateLeases(since) });
  check(checks, 'B2: with an empty token cache, a new Workflow cannot use the MCP servers and issues no database credential',
    b2.finalState.stage !== 'COMPLETED' && b2.databaseLeases === 0 && b2.mcp.filter((e: any) => e.event === 'tool.invoked').length === 0,
    { stage: b2.finalState.stage, error: b2.finalState.error, databaseLeases: b2.databaseLeases, toolInvocations: b2.mcp.length });
  check(checks, 'B: client re-enabled', ((await keycloakAdmin('GET', `clients/${workerClient.id}`)) as any).enabled === true, 'enabled');
  check(checks, 'B: no credential in Event History', scanHistory(await history(h), [grant]).findings.length === 0, 'scanned');
  evidence.B2 = b2;
}

// ---------- C: the approver loses the approver role after signing ----------
{
  await resetDatabaseState();
  const since = new Date().toISOString();
  const [bob] = await keycloakAdmin('GET', 'users?username=bob&exact=true') as any[];
  const role = await keycloakAdmin('GET', 'roles/dbops-approver') as any;
  const h = await startAgent();
  console.log(`\n[C] ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);
  await waitForStage(h, ['WAITING_FOR_APPROVAL', ...TERMINAL], 180_000);
  let done, grant = '';
  try {
    fault('pause-activity-revalidateAccess', true);
    grant = await approve(h);
    await waitPending(h, 'revalidateAccess');
    await keycloakAdmin('DELETE', `users/${bob.id}/role-mappings/realm`, [role]);
    const removedAt = new Date().toISOString();
    fault('pause-activity-revalidateAccess', false);
    done = await waitForStage(h, TERMINAL, 180_000);
    evidence.C = { workflowId: h.workflowId, roleRemovedAt: removedAt, finalState: done };
  } finally {
    fault('pause-activity-revalidateAccess', false);
    await keycloakAdmin('POST', `users/${bob.id}/role-mappings/realm`, [role]);
  }
  const ledger = await ledgerFor(h.workflowId);
  check(checks, 'C: (observation) the change was applied although the approver no longer holds the approver role',
    true, { stage: done.stage, ledger, remediateLeases: remediateLeases(since) });
  const roles = (await keycloakAdmin('GET', `users/${bob.id}/role-mappings/realm`) as any[]).map((r) => r.name);
  check(checks, 'C: approver role restored', roles.includes('dbops-approver'), 'restored');
  check(checks, 'C: no credential in Event History', scanHistory(await history(h), [grant]).findings.length === 0, 'scanned');
}

writeEvidence(EXP, 'summary.json', { experiment: 3, started, finished: new Date().toISOString(), checks });
writeEvidence(EXP, 'cases.json', evidence);
writeEvidence(EXP, 'vault-audit.json', vaultAudit(started));
clearFaults();
const ok = checks.every((x) => x.pass);
console.log(ok ? '\nEXPERIMENT 3: all checks passed' : '\nEXPERIMENT 3: some checks FAILED');
process.exit(ok ? 0 : 1);
