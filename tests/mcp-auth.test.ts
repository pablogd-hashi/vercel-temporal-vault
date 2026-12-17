// Boundary A: Worker to MCP server authentication and authorisation (deterministic).
import { describe, it, expect } from 'vitest';
import { SignJWT, generateKeyPair, decodeJwt } from 'jose';
import { INSPECT, REMEDIATE, tokenFor, workerToken, env, TOKEN_URL } from './helpers.ts';

const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
async function post(url: string, token?: string) {
  return fetch(url, { method: 'POST', body: JSON.stringify(rpc), headers: {
    'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
}

describe('MCP authorisation (Boundary A)', () => {
  it('publishes RFC 9728 protected resource metadata', async () => {
    const m: any = await (await fetch(INSPECT.local.replace('/mcp', '/.well-known/oauth-protected-resource/mcp'))).json();
    expect(m.resource).toBe(INSPECT.resource);
    expect(m.authorization_servers).toEqual([`http://localhost:${env.KEYCLOAK_HOST_PORT ?? 28180}/realms/lab`]);
    expect(m.scopes_supported).toEqual(['mcp:inspect']);
  });

  it('rejects a request without a token with 401 and a resource_metadata challenge', async () => {
    const r = await post(INSPECT.local);
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toMatch(/^Bearer resource_metadata="http:\/\/mcp-inspect:3001\/.well-known\/oauth-protected-resource\/mcp", scope="mcp:inspect"/);
  });

  it('accepts a token issued for this server', async () => {
    const r = await post(INSPECT.local, await tokenFor(INSPECT));
    expect(r.status).toBe(200);
  });

  it('rejects a token issued for the other MCP server (audience)', async () => {
    const r = await post(REMEDIATE.local, await tokenFor(INSPECT));
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('rejects a multi-audience token even though it includes this server', async () => {
    const t = await workerToken({ scope: 'mcp:inspect mcp:remediate' });
    expect(decodeJwt(t).aud).toHaveLength(2);
    expect((await post(INSPECT.local, t)).status).toBe(401);
  });

  it('Keycloak refuses a resource indicator that does not match the requested scope (invalid_target)', async () => {
    await expect(workerToken({ scope: 'mcp:remediate', resource: INSPECT.resource })).rejects.toThrow(/invalid_target/);
  });

  it('rejects a token signed by another key with the right claims (forgery)', async () => {
    const { privateKey } = await generateKeyPair('RS256');
    const real = decodeJwt(await tokenFor(INSPECT));
    const forged = await new SignJWT({ ...real }).setProtectedHeader({ alg: 'RS256', kid: 'attacker' }).sign(privateKey);
    expect((await post(INSPECT.local, forged)).status).toBe(401);
  });

  it('does not accept the token in the query string', async () => {
    const t = await tokenFor(INSPECT);
    const r = await fetch(`${INSPECT.local}?access_token=${t}`, { method: 'POST', body: JSON.stringify(rpc), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' } });
    expect(r.status).toBe(401);
  });

  it('other workload clients cannot obtain MCP scopes', async () => {
    const res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'mcp:remediate' }),
      headers: { authorization: 'Basic ' + Buffer.from(`mcp-inspect:${env.KC_MCP_INSPECT_SECRET}`).toString('base64') } });
    expect(((await res.json()) as any).error).toBe('invalid_scope');
  });
});
