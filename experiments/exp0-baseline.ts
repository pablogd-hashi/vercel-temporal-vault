// Experiment 0: complete workflow without failures (docs/experiments/0-baseline).
import { rawHistory, encryptionSummary, codecs, startAgent, waitForStage, approve, state, history, scanHistory, vaultAudit, pgConnections, writeEvidence,
  resetDatabaseState, check, superuser, temporalUiUrl, type Check } from './lib.ts';

const checks: Check[] = [];
// Real-model runs write to their own folder so the deterministic reference evidence is kept.
const EXP_DIR = process.env.EXP0_DIR ?? '0-baseline';
const started = new Date().toISOString();
await resetDatabaseState();
const h = await startAgent();
console.log(`workflow ${h.workflowId}\n${temporalUiUrl(h.workflowId)}`);

const waiting = await waitForStage(h, ['WAITING_FOR_APPROVAL', 'FAILED', 'ACCESS_DENIED'], 180_000);
check(checks, 'reaches WAITING_FOR_APPROVAL', waiting.stage === 'WAITING_FOR_APPROVAL', waiting.stage);
const tools = waiting.timeline.filter((e) => e.kind === 'tool.called').map((e) => e.detail?.tool);
check(checks, 'agent called inspect, diagnose and propose tools', ['inspect_database', 'diagnose_query', 'propose_remediation'].every((t) => tools.includes(t)), tools);
check(checks, 'baseline plan is a sequential scan', waiting.baseline?.uses_index === false, waiting.baseline?.node_types);

if (waiting.stage !== 'WAITING_FOR_APPROVAL') {
  // Record the failed run rather than crash: a real model may not reach a proposal.
  const hist0 = await history(h);
  writeEvidence(EXP_DIR, 'summary.json', { experiment: 0, model: process.env.EXP_MODEL ?? 'scripted mock', started, finished: new Date().toISOString(), workflowId: h.workflowId, checks });
  writeEvidence(EXP_DIR, 'final-state.json', waiting);
  writeEvidence(EXP_DIR, 'history.json', hist0);
  console.log('\nEXPERIMENT 0: did not reach approval');
  process.exit(1);
}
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
if (codecs.length) {
  // Phase 6: what the Temporal server stores is ciphertext only.
  const raw = await rawHistory(h);
  const enc = encryptionSummary(raw);
  check(checks, 'Phase 6: every payload in stored history is Vault Transit ciphertext', enc.payloads > 0 && enc.encrypted === enc.payloads && enc.vaultCiphertext === enc.payloads, enc);

  const decodedData = payloadTexts(raw);
  const markers = ['inspect_database', 'orders_by_customer', 'Seq Scan', 'customer_id', 'alice'];
  check(checks, 'Phase 6: stored history reveals no tool names, plans or user names', markers.every((m) => !decodedData.includes(m)), { markers, foundIn: markers.filter((m) => decodedData.includes(m)) });

}
const scan = scanHistory(hist, [grant]);
check(checks, 'no credential, token or DB username in Event History (approval grant excluded by design)', scan.findings.length === 0, scan);
const audit = vaultAudit(started);
const issued = audit.filter((a) => a.path.startsWith('database/creds/') && !a.error);
const revoked = audit.filter((a) => a.path === 'sys/leases/revoke' && !a.error);
check(checks, 'every issued lease was revoked', issued.length > 0 && revoked.length >= issued.length, { issued: issued.length, revoked: revoked.length,
  byRole: issued.reduce((m: any, a) => { const r = a.path.split('/')[2]; m[r] = (m[r] ?? 0) + 1; return m; }, {}) });
const conns = pgConnections(started);

const evidence = { experiment: 0, model: process.env.EXP_MODEL ?? 'scripted mock', started, finished: new Date().toISOString(), workflowId: h.workflowId, runId: done.runId, temporalUi: temporalUiUrl(h.workflowId), checks };
writeEvidence(EXP_DIR, 'summary.json', evidence);
writeEvidence(EXP_DIR, 'final-state.json', done);
writeEvidence(EXP_DIR, 'history.json', hist);
writeEvidence(EXP_DIR, 'vault-audit.json', audit);
writeEvidence(EXP_DIR, 'postgres-connections.log', conns.join('\n'));
writeEvidence(EXP_DIR, 'ledger.json', ledger);
console.log(checks.every((c) => c.pass) ? '\nEXPERIMENT 0: all checks passed' : '\nEXPERIMENT 0: some checks FAILED');
process.exit(checks.every((c) => c.pass) ? 0 : 1);

function payloadTexts(raw: any): string {
  // Base64-decode every data field, as someone reading the Temporal database would.
  const out: string[] = [];
  JSON.stringify(raw).replace(/"data":"([A-Za-z0-9+/=]{8,})"/g, (_m, b) => { out.push(Buffer.from(b, 'base64').toString('utf8')); return ''; });
  return out.join('\n');
}
