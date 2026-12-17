// Shared helpers for integration tests against the local Compose stack (make up && make bootstrap).
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pg from 'pg';

export const env: Record<string, string> = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
export const TOKEN_URL = `http://localhost:${env.KEYCLOAK_HOST_PORT ?? 28180}/realms/lab/protocol/openid-connect/token`;
export const INSPECT = { resource: 'http://mcp-inspect:3001/mcp', local: `http://127.0.0.1:${env.MCP_INSPECT_HOST_PORT ?? 23001}/mcp`, scope: 'mcp:inspect' };
export const REMEDIATE = { resource: 'http://mcp-remediate:3002/mcp', local: `http://127.0.0.1:${env.MCP_REMEDIATE_HOST_PORT ?? 23002}/mcp`, scope: 'mcp:remediate' };

export async function workerToken(params: Record<string, string>): Promise<string> {
  const res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', ...params }),
    headers: { authorization: 'Basic ' + Buffer.from(`dbops-worker:${env.KC_WORKER_SECRET}`).toString('base64') } });
  const j: any = await res.json();
  if (!j.access_token) throw new Error(`token error ${j.error}`);
  return j.access_token;
}
export const tokenFor = (s: typeof INSPECT) => workerToken({ scope: s.scope, resource: s.resource });

export async function mcp(server: typeof INSPECT, token: string, correlation = 'test') {
  const client = new Client({ name: 'dal-tests', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(server.local), {
    requestInit: { headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlation } },
  });
  await client.connect(transport);
  return client;
}

export function toolJson(r: any): any {
  if (r.structuredContent) return r.structuredContent;
  const text = r.content?.[0]?.text ?? '';
  // The MCP SDK rejects schema-invalid arguments itself with a plain-text "Invalid params" error.
  try { return JSON.parse(text); } catch { return { error: { code: 'InvalidParams', message: text } }; }
}

export async function superuser<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ host: '127.0.0.1', port: Number(env.ORDERSDB_HOST_PORT ?? 25432), database: 'ordersdb', user: 'postgres', password: env.POSTGRES_SUPERUSER_PASSWORD });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/** Patterns that must never appear in tool results, Workflow history, Web responses or logs. */
export function secretPatterns(): RegExp[] {
  const literal = ['KC_WORKER_SECRET', 'KC_MCP_INSPECT_SECRET', 'KC_MCP_REMEDIATE_SECRET', 'KC_WEB_SECRET', 'VAULT_DEV_ROOT_TOKEN',
    'POSTGRES_SUPERUSER_PASSWORD', 'APPROVAL_SIGNING_PRIVATE_KEY_B64'].map((k) => env[k]).filter(Boolean)
    .map((v) => new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return [
    ...literal,
    /\bhvs\.[A-Za-z0-9_-]{20,}/,                 // Vault service token
    /\bv-orders-[a-z-]+-[A-Za-z0-9]{8}-\d+/,      // Vault-generated database username
    /database\/creds\/[a-z-]+\/[A-Za-z0-9]{10,}/, // full lease ID
    /postgres(ql)?:\/\/[^\s"]*:[^\s"]*@/,         // connection string with password
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./, // any JWT (access token or approval grant)
  ];
}
export function findSecrets(text: string): string[] {
  return secretPatterns().filter((p) => p.test(text)).map((p) => p.source.slice(0, 40));
}
