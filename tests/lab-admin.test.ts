// Lab administration service (playground Priority 1): who can call it, what it accepts, and that its
// canonical configuration matches Terraform. Read-only against the running stack: no action is executed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { env } from './helpers.ts';

const PORT = 28499; // not the port a running `task lab` uses
process.env.LAB_ADMIN_PORT = String(PORT);
const TOKEN = env.LAB_ADMIN_TOKEN;
const BASE = `http://127.0.0.1:${PORT}`;
let server: Server;
let lab: typeof import('../services/lab-admin/src/actions.ts');

beforeAll(async () => {
  const { labServer } = await import('../services/lab-admin/src/server.ts');
  lab = await import('../services/lab-admin/src/actions.ts');
  server = labServer();
  await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', () => r()));
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  fetch(BASE + path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });

describe('lab-admin: authentication and request shape', () => {
  it('has a generated token', () => { expect(TOKEN?.length ?? 0).toBeGreaterThanOrEqual(24); });

  it('refuses requests without the token', async () => {
    const r = await fetch(`${BASE}/state`);
    expect(r.status).toBe(403);
  });

  it('refuses a wrong token', async () => {
    const r = await call('/state', { headers: { authorization: 'Bearer not-the-token-not-the-token' } });
    expect(r.status).toBe(403);
  });

  it('refuses browser requests (any Origin header), even with the token', async () => {
    const r = await call('/state', { headers: { origin: 'http://localhost:3000' } });
    expect(r.status).toBe(403);
  });

  it('lists a fixed set of named actions; nothing takes a command, path or policy', async () => {
    const list: any[] = await (await call('/actions')).json();
    expect(list.map((a) => a.name).sort()).toEqual(Object.keys(lab.ACTIONS).sort());
    for (const a of list) expect(Object.keys(a).sort()).toEqual(['confirm', 'group', 'name', 'title']);
  });

  it('rejects unknown and prototype action names without running anything', async () => {
    for (const action of ['rm -rf /', '__proto__', 'constructor', 'toString', 'worker.stop; ls']) {
      const r = await call('/actions', { method: 'POST', headers: { 'x-lab-user': 'test' }, body: JSON.stringify({ action, confirm: true }) });
      expect(r.status, action).toBe(404);
    }
  });

  it('requires explicit confirmation for actions that change security state or infrastructure', async () => {
    for (const action of ['worker.stop', 'vault.remediate.deny', 'keycloak.worker.disable', 'keycloak.approver.remove', 'vault.transit.deny', 'db.comment.inject', 'vault.leases.revoke']) {
      expect(lab.ACTIONS[action].confirm, action).toBe(true);
      const r = await call('/actions', { method: 'POST', headers: { 'x-lab-user': 'test' }, body: JSON.stringify({ action }) });
      expect(r.status, action).toBe(400);
    }
    const r = await call('/reset', { method: 'POST', headers: { 'x-lab-user': 'test' }, body: '{}' });
    expect(r.status).toBe(400);
  });

  it('requires a user name for state-changing requests', async () => {
    const r = await call('/actions', { method: 'POST', body: JSON.stringify({ action: 'worker.start' }) });
    expect(r.status).toBe(400);
  });

  it('validates query parameters for events', async () => {
    expect((await call('/events?workflowId=../../etc&since=2026-01-01T00:00:00Z')).status).toBe(400);
    expect((await call('/events?workflowId=dbops-00000000-0000-0000-0000-000000000000&since=yesterday')).status).toBe(400);
  });
});

describe('lab-admin: observed state and canonical configuration', () => {
  it('reports state without any credential-shaped value', async () => {
    const r = await call('/state');
    expect(r.status).toBe(200);
    const text = await r.text();
    const s = JSON.parse(text);
    expect(Object.keys(s)).toEqual(expect.arrayContaining(['workerContainer', 'workerOAuthClient', 'approverRole', 'vaultRemediatePolicy', 'transit', 'databaseLeases', 'databaseSessions']));
    expect(text).not.toMatch(/hvs\.|eyJ[\w-]{8,}\.eyJ|v-orders-[a-z-]+-[A-Za-z0-9]{8}-\d+/);
    expect(s.workerCachedToken.observable).toBe(false);
  });

  it('restores policies from the Terraform source, not from runtime state', () => {
    expect(lab.CANONICAL.remediate).toContain('path "database/creds/orders-remediate" { capabilities = ["read"] }');
    expect(lab.CANONICAL.codec).toContain('path "transit/encrypt/dal-payloads" { capabilities = ["update"] }');
  });
});
