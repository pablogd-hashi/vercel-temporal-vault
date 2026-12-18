// Tool surface, approval binding, idempotency and leakage (Boundaries A to C), deterministic.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { generateKeyPairSync } from 'node:crypto';
import { signApprovalGrant } from '@dal/security/approval';
import { operationDigest, operationId } from '@dal/contracts/digest';
import { INSPECT, REMEDIATE, tokenFor, mcp, toolJson, superuser, env, findSecrets } from './helpers.ts';

const OP = { type: 'refund', order_id: 1042, amount_cents: 8999, reason: 'damaged' } as const;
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
    // The test refunds order 1042 in full, so refunds left by earlier lab runs are removed first.
    await c.query('DELETE FROM orders.refunds WHERE operation_id IS NOT NULL');
    await c.query('DELETE FROM ops.operation_ledger');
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
  it('inspect server exposes only read-only tools; no SQL tool, no refund tool', async () => {
    const names = (await inspect.listTools()).tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['get_customer_history', 'get_order', 'propose_refund']);
  });
  it('remediate server exposes only approval-gated tools', async () => {
    const names = (await remediate.listTools()).tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['get_operation_status', 'issue_refund', 'revalidate_access']);
  });
  it('get_order returns the order, refundable amount and lease metadata, labels ticket text as untrusted', async () => {
    const { isError, body } = await call(inspect, 'get_order', { order_id: 1042 });
    expect(isError).toBe(false);
    expect(body.order).toMatchObject({ order_id: 1042, customer_id: 77, status: 'delivered', total_cents: 8999 });
    expect(body.refundable_cents).toBe(8999);
    expect(body.lease).toMatchObject({ role: 'orders-readonly', revoked: true });
    expect(body.support_tickets[0].untrusted_message).toBeTypeOf('string');
    expect(body.support_tickets[0].message).toBeUndefined();
  });
  it('get_customer_history lists recent orders', async () => {
    const { body } = await call(inspect, 'get_customer_history', { customer_id: 77 });
    expect(body.orders.map((o: any) => o.order_id)).toEqual(expect.arrayContaining([1042, 1077]));
  });
  it('get_order refuses input that is not an order number', async () => {
    const { isError } = await call(inspect, 'get_order', { order_id: '1042; DROP TABLE orders.customers' });
    expect(isError).toBe(true);
  });
  it('propose_refund canonicalises and refuses refunds outside the policy', async () => {
    const good = await call(inspect, 'propose_refund', { operation: OP });
    expect(good.body).toMatchObject({ operation: OP, digest, within_policy: true });
    const tooMuch = await call(inspect, 'propose_refund', { operation: { ...OP, amount_cents: 9000 } });
    expect(tooMuch.body.error.code).toBe('OutsidePolicy');
    const overLimit = await call(inspect, 'propose_refund', { operation: { ...OP, order_id: 1077, amount_cents: 60000 } });
    expect(overLimit.body.error.code).toBe('OutsidePolicy');
    const other = await call(inspect, 'propose_refund', { operation: { type: 'refund_all', customer_id: 77 } });
    expect(other.isError).toBe(true);
  });
});

describe('approval binding (ADR 0004)', () => {
  const args = async (grant: string, extra: object = {}) => ({ workflow_id: wf, run_id: run, operation: OP, approval_grant: grant, attempt: 1, ...extra });
  const ledgerRows = () => superuser(async (c) => (await c.query('SELECT count(*)::int AS n FROM ops.operation_ledger WHERE workflow_id = $1', [wf])).rows[0].n);
  const refundRows = () => superuser(async (c) => (await c.query('SELECT count(*)::int AS n FROM orders.refunds WHERE operation_id = $1', [opId])).rows[0].n);

  it('rejects a grant signed by a key other than Web\'s', async () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const otherKey = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string).toString('base64');
    const r = await call(remediate, 'issue_refund', await args(await sign({}, otherKey)));
    expect(r.body.error.code).toBe('ApprovalInvalid');
  });
  it('rejects a grant for a modified operation', async () => {
    const r = await call(remediate, 'issue_refund', await args(await sign(), { operation: { ...OP, amount_cents: 8000 } }));
    expect(r.body.error).toMatchObject({ code: 'ApprovalInvalid', message: 'operation differs from the approved operation' });
  });
  it('rejects a grant presented for another workflow or run', async () => {
    expect((await call(remediate, 'issue_refund', await args(await sign(), { workflow_id: 'test-other' }))).body.error.code).toBe('ApprovalInvalid');
    expect((await call(remediate, 'issue_refund', await args(await sign(), { run_id: 'other-run' }))).body.error.code).toBe('ApprovalInvalid');
  });
  it('rejects an expired grant', async () => {
    const r = await call(remediate, 'issue_refund', await args(await sign({ ttlSeconds: -1 })));
    expect(r.body.error).toMatchObject({ code: 'ApprovalInvalid', message: 'approval expired' });
  });
  it('made no database change for any rejected grant', async () => { expect(await ledgerRows()).toBe(0); expect(await refundRows()).toBe(0); });

  it('revalidate_access confirms current authorisation without issuing credentials', async () => {
    const r = await call(remediate, 'revalidate_access', { workflow_id: wf, run_id: run, operation: OP, approval_grant: await sign() });
    expect(r.body).toMatchObject({ authorised: true, operation_id: opId, approved_by: 'bob' });
    expect(r.body.lease).toBeUndefined();
  });

  it('applies once, then reports duplicates on retry and replay (idempotency, ADR 0007)', async () => {
    const grant = await sign();
    const first = await call(remediate, 'issue_refund', await args(grant));
    expect(first.body).toMatchObject({ operation_id: opId, status: 'committed' });
    expect(first.body.lease).toMatchObject({ role: 'orders-remediate', revoked: true });
    const retry = await call(remediate, 'issue_refund', await args(grant, { attempt: 2 }));
    expect(retry.body).toMatchObject({ operation_id: opId, status: 'already_committed' });
    const replayNewGrant = await call(remediate, 'issue_refund', await args(await sign(), { attempt: 3 }));
    expect(replayNewGrant.body.status).toBe('already_committed');
    expect(await ledgerRows()).toBe(1);
    expect(await refundRows()).toBe(1);
  });

  it('after the refund, the order shows it and nothing more can be refunded', async () => {
    const r = await call(inspect, 'get_order', { order_id: 1042 });
    expect(r.body.refundable_cents).toBe(0);
    expect(r.body.refunds.filter((x: any) => x.operation_id === opId)).toHaveLength(1);
    const again = await call(inspect, 'propose_refund', { operation: OP });
    expect(again.body.error.code).toBe('OutsidePolicy');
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
