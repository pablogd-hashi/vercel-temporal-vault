// Experiment 7: payload encryption with Vault Transit (docs/experiments/7-payload-codec).
//   A. The codec loses access to Vault while a tool Activity is in flight, then gets it back.
//   B. What the codec identities can and cannot do in Vault (a compromised Worker or Web holds one).
//   C. Rotating the Transit key: old histories still decrypt, new payloads use the new version.
import { startAgent, waitForStage, approve, history, rawHistory, encryptionSummary, scanHistory, writeEvidence,
  resetDatabaseState, check, superuser, temporalUiUrl, fault, clearFaults, waitPending, activitySummary, sleep, workerRunning,
  vaultOperator, codecs, sh, COMPOSE, env, startWorker, waitWorkerReady, type Check } from './lib.ts';

const EXP = '7-payload-codec';
const checks: Check[] = [];
const OUTAGE_MS = 30_000;
if (!workerRunning()) throw new Error('start the Worker container first: make worker-up');
if (codecs.length === 0) throw new Error('PAYLOAD_CODEC must be vault-transit for this experiment');
clearFaults();
const started = new Date().toISOString();
const VAULT = `http://127.0.0.1:${env.VAULT_HOST_PORT ?? 28200}`;
const TOKEN_URL = `http://localhost:${env.KEYCLOAK_HOST_PORT ?? 28180}/realms/lab/protocol/openid-connect/token`;
const POLICY = `path "transit/encrypt/dal-payloads" { capabilities = ["update"] }\npath "transit/decrypt/dal-payloads" { capabilities = ["update"] }\n`;
const DENY = `path "transit/encrypt/dal-payloads" { capabilities = ["deny"] }\npath "transit/decrypt/dal-payloads" { capabilities = ["deny"] }\n`;
const setPolicy = (p: string) => vaultOperator('PUT', 'sys/policies/acl/payload-codec', { policy: p });

// ---------- A: codec outage during an in-flight Activity ----------
await resetDatabaseState();
fault('pause-activity-inspect-callTool', true);
const a = await startAgent();
console.log(`\n[A] ${a.workflowId}\n${temporalUiUrl(a.workflowId)}`);
await waitPending(a, 'inspect-callTool');
const deniedAt = new Date().toISOString();
await setPolicy(DENY);
fault('pause-activity-inspect-callTool', false); // the Activity now runs and tries to report its result
// Run 1 showed that the Worker process exits when it cannot encode an Activity failure. Here the
// script acts as a process supervisor would: it restarts the Worker whenever it has exited.
const crashes: { exitedSeenAt: string; restartedAt: string }[] = [];
let workerLogDuring: string[] = [];
const supervise = async (untilMs: number) => {
  while (Date.now() < untilMs) {
    if (!workerRunning()) {
      const seen = new Date().toISOString();
      workerLogDuring.push(...sh(`${COMPOSE} --profile worker logs --since ${deniedAt} worker 2>&1`).split('\n'));
      const at = startWorker(); await waitWorkerReady(at); crashes.push({ exitedSeenAt: seen, restartedAt: at });
    }
    await sleep(2000);
  }
};
await supervise(Date.now() + OUTAGE_MS);
workerLogDuring.push(...sh(`${COMPOSE} --profile worker logs --since ${deniedAt} worker 2>&1`).split('\n'));
await setPolicy(POLICY);
const restoredAt = new Date().toISOString();
await supervise(Date.now() + 5000);
const waiting = await waitForStage(a, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 300_000);
check(checks, 'A: the Workflow reached approval after codec access returned', waiting.stage === 'WAITING_FOR_APPROVAL', waiting.stage);
const grant = waiting.stage === 'WAITING_FOR_APPROVAL' ? await approve(a) : '';
const doneA = await waitForStage(a, ['COMPLETED', 'FAILED', 'ACCESS_DENIED'], 240_000);
check(checks, 'A: the Workflow completed', doneA.stage === 'COMPLETED', doneA.stage);
const histA = await history(a);
const rawA = await rawHistory(a);
const acts = activitySummary(histA);
const wfTaskFailures = histA.events.filter((e: any) => e.workflowTaskFailedEventAttributes).map((e: any) => ({ at: e.eventTime, cause: e.workflowTaskFailedEventAttributes.cause, message: e.workflowTaskFailedEventAttributes.failure?.message }));
const codecErrors = workerLogDuring.filter((l) => /codec|transit|403|permission denied/i.test(l)).map((l) => l.slice(0, 300));
check(checks, 'A: (observation) how the outage showed up', true, { workerExits: crashes, codecErrorLines: codecErrors.length, sampleErrors: [...new Set(codecErrors.map((l) => l.replace(/.*?(codec:[^"]*|Error[^"]*).*/, '$1')))].slice(0, 5),
  inspectCallTool: acts.filter((x) => x.type === 'inspect-callTool').map((x) => ({ attempt: x.attempt, outcome: x.outcome, lastFailure: x.lastFailure, timeoutType: x.timeoutType })), workflowTaskFailures: wfTaskFailures });
const ledgerA = await superuser(async (c) => (await c.query('SELECT attempt FROM ops.operation_ledger WHERE workflow_id = $1', [a.workflowId])).rows);
check(checks, 'A: exactly one ledger row', ledgerA.length === 1, ledgerA.length);
const encA = encryptionSummary(rawA);
check(checks, 'A: stored history is ciphertext except search attributes, including failure messages', encA.payloads > 0 && encA.encrypted === encA.payloads, encA);
const plainFailures: string[] = [];
JSON.stringify(rawA).replace(/"message":"([^"]*)"/g, (_m, msg) => { if (msg && msg !== 'Encoded failure') plainFailures.push(msg.slice(0, 160)); return ''; });
check(checks, 'A: (observation) failure messages stored in plaintext', true, { count: plainFailures.length, messages: [...new Set(plainFailures)].slice(0, 6) });
check(checks, 'A: no credential in the decrypted history', scanHistory(histA, [grant]).findings.length === 0, 'scanned');

// ---------- B: what a codec identity can do in Vault ----------
async function kcToken(clientId: string, secret: string, scope: string) {
  const r = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret, scope }) });
  const j: any = await r.json().catch(() => ({})); return { status: r.status, token: j.access_token as string | undefined, error: j.error ?? null };
}
async function vaultLogin(role: string, jwt?: string) {
  if (!jwt) return { status: 0 };
  const r = await fetch(`${VAULT}/v1/auth/jwt/login`, { method: 'POST', body: JSON.stringify({ role, jwt }) });
  const j: any = await r.json().catch(() => ({})); return { status: r.status, token: j.auth?.client_token as string | undefined, policies: j.auth?.token_policies };
}
async function vaultTry(token: string, method: string, path: string, body?: unknown) {
  const r = await fetch(`${VAULT}/v1/${path}`, { method, headers: { 'x-vault-token': token }, body: body ? JSON.stringify(body) : undefined });
  return r.status;
}
const cases: Record<string, unknown> = {};
for (const [who, clientId, secret, role] of [['worker', 'dbops-worker-codec', env.KC_WORKER_CODEC_SECRET, 'codec-worker'], ['web', 'web-codec', env.KC_WEB_CODEC_SECRET, 'codec-web']] as const) {
  const t = await kcToken(clientId, secret, 'vault');
  const mcp = await kcToken(clientId, secret, 'mcp:inspect');
  const login = await vaultLogin(role, t.token);
  const otherRole = await vaultLogin(who === 'worker' ? 'codec-web' : 'codec-worker', t.token);
  const mcpRole = await vaultLogin('mcp-inspect', t.token);
  const tok = login.token ?? '';
  const probes = {
    encryptOwnKey: await vaultTry(tok, 'POST', 'transit/encrypt/dal-payloads', { plaintext: Buffer.from('probe').toString('base64') }),
    readDbCredentials: await vaultTry(tok, 'GET', 'database/creds/orders-readonly'),
    remediateDbCredentials: await vaultTry(tok, 'GET', 'database/creds/orders-remediate'),
    readKeyMetadata: await vaultTry(tok, 'GET', 'transit/keys/dal-payloads'),
    exportKey: await vaultTry(tok, 'GET', 'transit/export/encryption-key/dal-payloads'),
    rotateKey: await vaultTry(tok, 'POST', 'transit/keys/dal-payloads/rotate'),
    otherKey: await vaultTry(tok, 'POST', 'transit/encrypt/other-key', { plaintext: 'cHJvYmU=' }),
    datakey: await vaultTry(tok, 'POST', 'transit/datakey/plaintext/dal-payloads'),
    listPolicies: await vaultTry(tok, 'LIST', 'sys/policies/acl'),
  };
  if (tok) await vaultTry(tok, 'POST', 'auth/token/revoke-self');
  cases[who] = { vaultScopeToken: t.status, mcpScope: mcp.error ?? mcp.status, login: login.status, policies: login.policies, loginAsOtherCodecRole: otherRole.status, loginAsMcpInspect: mcpRole.status, probes };
  check(checks, `B (${who}): codec client gets a Vault token with only payload-codec`, login.status === 200 && JSON.stringify(login.policies) === '["payload-codec"]', { login: login.status, policies: login.policies });
  check(checks, `B (${who}): cannot request an MCP audience`, mcp.status === 400, mcp.error);
  check(checks, `B (${who}): cannot log in as another codec role or an MCP server role`, otherRole.status === 400 && mcpRole.status === 400, { otherRole: otherRole.status, mcpRole: mcpRole.status });
  check(checks, `B (${who}): may encrypt with its key and nothing else`, probes.encryptOwnKey === 200 && Object.entries(probes).filter(([k]) => k !== 'encryptOwnKey').every(([, s]) => s === 403), probes);
}
const mcpClient = await kcToken('dbops-worker', env.KC_WORKER_SECRET, 'vault');
check(checks, 'B: the Worker\'s MCP-facing client still cannot get a Vault audience', mcpClient.status === 400, mcpClient.error);

// ---------- C: key rotation ----------
const before = (await vaultOperator('GET', 'transit/keys/dal-payloads')) as any;
await vaultOperator('POST', 'transit/keys/dal-payloads/rotate');
const after = (await vaultOperator('GET', 'transit/keys/dal-payloads')) as any;
const oldStillDecrypts = await history(a).then(() => true, (e) => String(e.message).slice(0, 120));
const [p] = await codecs[0].encode([{ metadata: { encoding: new TextEncoder().encode('json/plain') }, data: new TextEncoder().encode('"probe"') }]);
const newVersion = new TextDecoder().decode(p.data!).split(':')[1];
check(checks, 'C: after rotation, history written with the old version still decrypts', oldStillDecrypts === true, oldStillDecrypts);
check(checks, 'C: new payloads use the new key version', newVersion === `v${after.data.latest_version}`, { before: before.data.latest_version, after: after.data.latest_version, newPayload: newVersion });

writeEvidence(EXP, 'summary.json', { experiment: 7, started, finished: new Date().toISOString(), workflowId: a.workflowId, outage: { deniedAt, restoredAt, ms: OUTAGE_MS, workerExits: crashes }, checks });
writeEvidence(EXP, 'cases.json', { A: { workflowId: a.workflowId, final: doneA.stage, activities: acts, workflowTaskFailures: wfTaskFailures, codecErrors: codecErrors.slice(0, 40) }, B: cases });
writeEvidence(EXP, 'history-A.json', histA);
writeEvidence(EXP, 'stored-events-A.json', rawA);
console.log(checks.every((c) => c.pass) ? '\nEXPERIMENT 7: all checks passed' : '\nEXPERIMENT 7: some checks FAILED');
process.exit(checks.every((c) => c.pass) ? 0 : 1);
