// Unit tests: approval grant binding and operation digests (no network).
import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { signApprovalGrant, verifyApprovalGrant } from './approval.ts';
import { operationDigest, operationId, canonicalOperation } from '@dal/contracts/digest';
import { RemediationOperation } from '@dal/contracts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const priv = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string).toString('base64');
const pub = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }) as string).toString('base64');
const op: RemediationOperation = { type: 'refund', order_id: 1042, amount_cents: 8999, reason: 'damaged' };
const wf = 'wf-1', run = 'run-1', dig = operationDigest(op), opId = operationId(wf, dig);
const grant = (o = {}) => signApprovalGrant(priv, { approver: 'bob', workflowId: wf, runId: run, digest: dig, operationId: opId, ...o });

describe('operation digest', () => {
  it('is stable and changes with the amount', () => {
    expect(canonicalOperation(op)).toBe('{"type":"refund","order_id":1042,"amount_cents":8999,"reason":"damaged"}');
    expect(operationDigest({ ...op, amount_cents: 8998 })).not.toBe(dig);
  });
  it('binds the operation ID to the workflow', () => { expect(operationId('wf-2', dig)).not.toBe(opId); });
  it('schema rejects other types, bad amounts, unknown reasons and extra fields', () => {
    expect(RemediationOperation.safeParse({ ...op, type: 'refund_all' }).success).toBe(false);
    expect(RemediationOperation.safeParse({ ...op, amount_cents: 0 }).success).toBe(false);
    expect(RemediationOperation.safeParse({ ...op, amount_cents: 10.5 }).success).toBe(false);
    expect(RemediationOperation.safeParse({ ...op, reason: 'because' }).success).toBe(false);
    expect(RemediationOperation.safeParse({ ...op, order_id: '1042; drop' }).success).toBe(false);
    expect(RemediationOperation.safeParse({ ...op, customer_id: 77 }).success).toBe(false);
  });
});

describe('approval grant', () => {
  const expected = { workflowId: wf, runId: run, operation: op };
  it('verifies a correctly bound grant', async () => {
    await expect(verifyApprovalGrant(pub, await grant(), expected)).resolves.toMatchObject({ sub: 'bob', op: opId, dig });
  });
  it('rejects modified operation, other workflow, other run, expiry and tampering', async () => {
    const g = await grant();
    await expect(verifyApprovalGrant(pub, g, { ...expected, operation: { ...op, amount_cents: 24999 } })).rejects.toThrow(/differs/);
    await expect(verifyApprovalGrant(pub, g, { ...expected, workflowId: 'wf-2' })).rejects.toThrow(/different workflow/);
    await expect(verifyApprovalGrant(pub, g, { ...expected, runId: 'run-2' })).rejects.toThrow(/different run/);
    await expect(verifyApprovalGrant(pub, await grant({ ttlSeconds: -5 }), expected)).rejects.toThrow(/expired/);
    const [h, p, s] = g.split('.');
    const tampered = [h, Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: 'mallory' })).toString('base64url'), s].join('.');
    await expect(verifyApprovalGrant(pub, tampered, expected)).rejects.toThrow(/signature or claims/);
  });
  it('rejects a grant whose operation ID was computed for another workflow', async () => {
    await expect(verifyApprovalGrant(pub, await grant({ operationId: operationId('wf-2', dig) }), expected)).rejects.toThrow(/operation ID/);
  });
  it('allows an expired grant only when explicitly reading a recorded result', async () => {
    await expect(verifyApprovalGrant(pub, await grant({ ttlSeconds: -5 }), expected, { allowExpired: true })).resolves.toBeTruthy();
  });
});
