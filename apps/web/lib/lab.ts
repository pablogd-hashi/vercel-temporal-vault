// Local lab mode. Failure injection, infrastructure state and reset live in a separate local service
// (services/lab-admin) that holds the operator credentials. Web reaches it only from the server, only
// when LAB_MODE=true, and only for users with the dbops-lab-operator role. The browser never sees the
// service's address or token, and Web never runs infrastructure commands itself.
import 'server-only';
import type { Session } from './session';

export const labMode = () => process.env.LAB_MODE === 'true';
export const canOperate = (s?: Session) => labMode() && Boolean(s?.roles.includes('dbops-lab-operator'));
const base = () => `http://127.0.0.1:${process.env.LAB_ADMIN_PORT ?? 28400}`;

export class LabUnavailable extends Error {}

export async function labAdmin(method: 'GET' | 'POST', path: string, opts: { user?: string; body?: unknown; timeoutMs?: number } = {}) {
  if (!labMode()) throw new LabUnavailable('lab mode is off');
  const token = process.env.LAB_ADMIN_TOKEN;
  if (!token) throw new LabUnavailable('LAB_ADMIN_TOKEN is not set');
  let r: Response;
  try {
    r = await fetch(`${base()}${path}`, { method, cache: 'no-store', signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(opts.user ? { 'x-lab-user': opts.user } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined });
  } catch { throw new LabUnavailable('the lab-admin service is not reachable (start it with task lab)'); }
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}
