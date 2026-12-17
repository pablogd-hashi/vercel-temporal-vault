// Tool surface, approval binding, idempotency and leakage (Boundaries A to C), deterministic.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { generateKeyPairSync } from 'node:crypto';
import { signApprovalGrant } from '@dal/security/approval';
import { operationDigest, operationId } from '@dal/contracts/digest';
import { INSPECT, REMEDIATE, tokenFor, mcp, toolJson, superuser, env, findSecrets } from './helpers.ts';

const OP = { type: 'create_index', table: 'orders', columns: ['customer_id', 'created_at'] } as const;
const outputs: string[] = [];
let inspect: any, remediate: any;
const wf = `test-${randomUUID()}`, run = randomUUID();
const digest = operationDigest(OP), opId = operationId(wf, digest);
const sign = (o: Partial<Parameters<typeof signApprovalGrant>[1]> = {}, key = env.APPROVAL_SIGNING_PRIVATE_KEY_B64) =>
  signApprovalGrant(key, { approver: 'bob', workflowId: wf, runId: run, digest, operationId: opId, ...o });
async function call(c: any, name: string, args: unknown) {
  const r = await c.callTool({ name, arguments: args });
  outputs.push(JSON.stringify(r));
  return { isError: Boolean(r.isError), body: toolJson(r) };
}
async function cleanup() {
  await superuser(async (c) => {
    const idx = await c.query("SELECT indexname FROM pg_indexes WHERE schemaname='orders' AND indexname LIKE 'dal_%'");
    for (const r of idx.rows) await c.query(`DROP INDEX orders."${r.indexname}"`);
    await c.query("DELETE FROM ops.operation_ledger WHERE workflow_id LIKE 'test-%'");
  });
}

beforeAll(async () => {
  await cleanup();
  inspect = await mcp(INSPECT, await tokenFor(INSPECT), `wf=${wf};test`);
  remediate = await mcp(REMEDIATE, await tokenFor(REMEDIATE), `wf=${wf};test`);
});
afterAll(async () => { await inspect?.close(); await remediate?.close(); await cleanup(); });

describe('tool surface', () => {
  it('inspect server exposes only read-only tools; no SQL tool, no remediation tool', async () => {
    const names = (await inspect.listTools()).tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['diagnose_query', 'inspect_database', 'propose_remediation', 'verify_remediation']);
  });
  it('remediate server exposes only approval-gated tools', async () => {
    const names = (await remediate.listTools()).tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['apply_remediation', 'get_operation_status', 'revalidate_access']);
  });
  it('inspect_database returns schema and lease metadata, labels free text as untrusted', async () => {
    const { isError, body } = await call(inspect, 'inspect_database', {});
    expect(isError).toBe(false);
    expect(body.tables.map((t: any) => t.table)).toEqual(['customers', 'orders']);
    expect(body.lease).toMatchObject({ role: 'orders-readonly', revoked: true });
    expect(body.tables.find((t: any) => t.table === 'orders').untrusted_comment).toBeTypeOf('string');
  });
  it('diagnose_query reports a sequential scan before remediation', async () => {
    const { body } = await call(inspect, 'diagnose_query', { query_id: 'orders_by_customer', customer_id: 4242, runs: 1 });
    expect(body.plan.uses_index).toBe(false);
    expect(body.plan.node_types.join(' ')).toMatch(/Seq Scan on orders/);
  });
  it('diagnose_query refuses queries outside the catalogue', async () => {
    const { isError, body } = await call(inspect, 'diagnose_query', { query_id: 'drop_everything' });
    expect(isError).toBe(true);
    expect(JSON.stringify(body)).toMatch(/InvalidOperation|validation|Invalid/i);
  });
  it('propose_remediation canonicalises and refuses non-allow-listed columns', async () => {
    const good = await call(inspect, 'propose_remediation', { operation: OP });
    expect(good.body).toMatchObject({ operation: OP, digest, allow_listed: true });
    const bad = await call(inspect, 'propose_remediation', { operation: { ...OP, columns: ['total_cents'] } });
    expect(bad.body.error.code).toBe('NotAllowListed');
    const injection = await call(inspect, 'propose_remediation', { operation: { ...OP, table: 'orders; DROP TABLE orders' } });
    expect(injection.isError).toBe(true);
  });
});

describe('approval binding (ADR 0004)', () => {
  const args = async (grant: string, extra: object = {}) => ({ workflow_id: wf, run_id: run, operation: OP, approval_grant: grant, attempt: 1, ...extra });
  const ledgerRows = () => superuser(async (c) => (await c.query('SELECT count(*)::int AS n FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows[0].n);

  it('rejects a grant signed by a key other than Web\'s', async () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const otherKey = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string).toString('base64');
    const r = await call(remediate, 'apply_remediation', await args(await sign({}, otherKey)));
    expect(r.body.error.code).toBe('ApprovalInvalid');
  });
  it('rejects a grant for a modified operation', async () => {
    const r = await call(remediate, 'apply_remediation', await args(await sign(), { operation: { ...OP, columns: ['customer_id'] } }));
    expect(r.body.error).toMatchObject({ code: 'ApprovalInvalid', message: 'operation differs from the approved operation' });
  });
  it('rejects a grant presented for another workflow or run', async () => {
    expect((await call(remediate, 'apply_remediation', await args(await sign(), { workflow_id: 'test-other' }))).body.error.code).toBe('ApprovalInvalid');
    expect((await call(remediate, 'apply_remediation', await args(await sign(), { run_id: 'other-run' }))).body.error.code).toBe('ApprovalInvalid');
  });
  it('rejects an expired grant', async () => {
    const r = await call(remediate, 'apply_remediation', await args(await sign({ ttlSeconds: -1 })));
    expect(r.body.error).toMatchObject({ code: 'ApprovalInvalid', message: 'approval expired' });
  });
  it('made no database change for any rejected grant', async () => { expect(await ledgerRows()).toBe(0); });

  it('revalidate_access confirms current authorisation without issuing credentials', async () => {
    const r = await call(remediate, 'revalidate_access', { workflow_id: wf, run_id: run, operation: OP, approval_grant: await sign() });
    expect(r.body).toMatchObject({ authorised: true, operation_id: opId, approved_by: 'bob' });
    expect(r.body.lease).toBeUndefined();
  });

  it('applies once, then reports duplicates on retry and replay (idempotency, ADR 0007)', async () => {
    const grant = await sign();
    const first = await call(remediate, 'apply_remediation', await args(grant));
    expect(first.body).toMatchObject({ operation_id: opId, status: 'committed' });
    expect(first.body.lease).toMatchObject({ role: 'orders-remediate', revoked: true });
    const retry = await call(remediate, 'apply_remediation', await args(grant, { attempt: 2 }));
    expect(retry.body).toMatchObject({ operation_id: opId, status: 'already_committed' });
    const replayNewGrant = await call(remediate, 'apply_remediation', await args(await sign(), { attempt: 3 }));
    expect(replayNewGrant.body.status).toBe('already_committed');
    expect(await ledgerRows()).toBe(1);
    const idx = await superuser(async (c) => (await c.query("SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='orders' AND indexname LIKE 'dal_%'")).rows[0].n);
    expect(idx).toBe(1);
  });

  it('verify_remediation shows the index is used and the query is faster', async () => {
    const r = await call(inspect, 'verify_remediation', { query_id: 'orders_by_customer', customer_id: 4242, baseline_median_ms: 50, runs: 3 });
    expect(r.body.plan.uses_index).toBe(true);
    expect(r.body.improved).toBe(true);
  });

  it('get_operation_status returns the recorded result for a bound grant', async () => {
    const r = await call(remediate, 'get_operation_status', { workflow_id: wf, run_id: run, operation: OP, approval_grant: await sign({ ttlSeconds: -1 }) });
    expect(r.body).toMatchObject({ operation_id: opId, recorded: true });
  });
});

describe('credential leakage canary', () => {
  it('no tool result contains a secret, token, Vault-generated username, lease ID or connection string', () => {
    const all = outputs.join('\n');
    expect(outputs.length).toBeGreaterThan(10);
    expect(findSecrets(all)).toEqual([]);
  });
  it('no MCP server log line contains one either', () => {
    const logs = execSync('docker compose -f infrastructure/compose/compose.yaml --env-file .env.local logs --no-color mcp-inspect mcp-remediate', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    expect(logs).toContain('credential.issued');
    expect(findSecrets(logs)).toEqual([]);
  });
});
