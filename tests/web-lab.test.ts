// Web lab routes (playground Priority 1). Needs the frontend running in lab mode (task lab); skipped
// otherwise. Read-only: no lab action is executed.
import { describe, it, expect } from 'vitest';
import { EncryptJWT } from 'jose';
import { createHash } from 'node:crypto';
import { env } from './helpers.ts';

const WEB = 'http://127.0.0.1:3000';
const ORIGIN = 'http://localhost:3000';
const key = createHash('sha256').update(env.WEB_SESSION_SECRET ?? '').digest();
const session = (u: string, roles: string[]) => new EncryptJWT({ sub: u, username: u, roles }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('5m').encrypt(key);
const reachable = await fetch(`${WEB}/api/lab/state`).then((r) => r.status === 401).catch(() => false);
const SECRETS = /hvs\.[\w-]{20,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}|v-orders-[a-z-]+-[A-Za-z0-9]{8}-\d+|"grant"|approval_grant/;

describe.skipIf(!reachable)('Web lab routes', () => {
  const get = async (path: string, cookie?: string) => fetch(WEB + path, { headers: cookie ? { cookie: `dal_session=${cookie}` } : {} });
  const post = async (path: string, cookie: string, body: unknown, origin = ORIGIN) =>
    fetch(WEB + path, { method: 'POST', headers: { cookie: `dal_session=${cookie}`, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('requires a session for lab state', async () => { expect((await get('/api/lab/state')).status).toBe(401); });

  it('shows state to a signed-in user but only an operator may act', async () => {
    const alice = await session('alice', ['dbops-requester']);
    const j: any = await (await get('/api/lab/state', alice)).json();
    if (!j.labMode) return; // lab mode off: nothing else to check
    expect(j.canOperate).toBe(false);
    expect(JSON.stringify(j)).not.toMatch(SECRETS);
    expect((await post('/api/lab/actions', alice, { action: 'worker.stop', confirm: true })).status).toBe(403);
    expect((await post('/api/lab/reset', alice, { confirm: true })).status).toBe(403);
  });

  it('refuses cross-origin lab requests, even from an operator', async () => {
    const bob = await session('bob', ['dbops-lab-operator']);
    expect((await post('/api/lab/actions', bob, { action: 'worker.stop', confirm: true }, 'http://evil.example')).status).toBe(403);
  });

  it('refuses malformed action names before they reach lab-admin', async () => {
    const bob = await session('bob', ['dbops-lab-operator']);
    const j: any = await (await get('/api/lab/state', bob)).json();
    if (!j.labMode) return;
    expect((await post('/api/lab/actions', bob, { action: 'worker.stop && rm' })).status).toBe(400);
  });

  it('serves the execution view without grants or credentials', async () => {
    const bob = await session('bob', ['dbops-requester']);
    const runs: any = await (await get('/api/runs', bob)).json();
    const id = runs.runs?.[0]?.workflowId;
    if (!id) return;
    const r = await get(`/api/runs/${id}/execution`, bob);
    expect(r.status).toBe(200);
    expect(await r.text()).not.toMatch(SECRETS);
  });
});
