// Boundary B/C integration: credential issuance, revocation, and identity separation.
import { describe, it, expect } from 'vitest';
import pg from 'pg';
import { ClientCredentialsSource } from '@dal/security/oauth';
import { VaultSession } from '@dal/security/vault';
import { env, TOKEN_URL } from './helpers.ts';

const VAULT = `http://127.0.0.1:${env.VAULT_HOST_PORT ?? 28200}`;
const identity = (id: 'mcp-inspect' | 'mcp-remediate') => new ClientCredentialsSource({ tokenUrl: TOKEN_URL, clientId: id,
  clientSecret: id === 'mcp-inspect' ? env.KC_MCP_INSPECT_SECRET : env.KC_MCP_REMEDIATE_SECRET, scope: 'vault' });
const connect = async (u: string, p: string) => {
  const c = new pg.Client({ host: '127.0.0.1', port: Number(env.ORDERSDB_HOST_PORT ?? 25432), database: 'ordersdb', user: u, password: p });
  c.on('error', () => {}); await c.connect(); return c;
};

describe('Vault dynamic credentials', () => {
  it('issues short-lived credentials with the configured TTL', async () => {
    const v = await VaultSession.login(VAULT, 'mcp-inspect', await identity('mcp-inspect').token(), 'test');
    const c = await v.databaseCredentials('orders-readonly');
    expect(c.ttlSeconds).toBe(60);
    expect(c.username).toMatch(/^v-orders-readonl-[A-Za-z0-9]{8}-\d+$/) // role name truncated to 14 characters by the username template;
    await v.revokeLease(c.leaseId); await v.revokeSelf();
  });
  it('revocation terminates an open session and prevents new logins', async () => {
    const v = await VaultSession.login(VAULT, 'mcp-inspect', await identity('mcp-inspect').token(), 'test');
    const c = await v.databaseCredentials('orders-readonly');
    const conn = await connect(c.username, c.password);
    expect((await conn.query('SELECT 1 AS x')).rows[0].x).toBe(1);
    expect(await v.revokeLease(c.leaseId)).toBe(true);
    await expect(conn.query('SELECT 1')).rejects.toThrow();
    await expect(connect(c.username, c.password)).rejects.toThrow(/password authentication failed/);
    await v.revokeSelf();
  });
  it('inspect identity is denied remediation credentials; remediate identity may obtain them', async () => {
    const vi = await VaultSession.login(VAULT, 'mcp-inspect', await identity('mcp-inspect').token(), 'test');
    await expect(vi.databaseCredentials('orders-remediate')).rejects.toMatchObject({ code: 'AccessDenied' });
    const vr = await VaultSession.login(VAULT, 'mcp-remediate', await identity('mcp-remediate').token(), 'test');
    const c = await vr.databaseCredentials('orders-remediate');
    await vr.revokeLease(c.leaseId); await vi.revokeSelf(); await vr.revokeSelf();
  });
  it('a workload JWT cannot log in to the other identity\'s role', async () => {
    await expect(VaultSession.login(VAULT, 'mcp-remediate', await identity('mcp-inspect').token(), 'test')).rejects.toMatchObject({ code: 'AccessDenied' });
  });
});
