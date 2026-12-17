// Minimal Vault client for MCP servers (Boundary B). Uses the HTTP API directly so every call is
// visible and auditable. Holds a Vault token only for the duration of one tool invocation.
import { createHash } from 'node:crypto';
import { LabError } from './errors.ts';

export interface DbCredentials { username: string; password: string; leaseId: string; ttlSeconds: number; issuedAt: string; }

export const leaseIdHash = (leaseId: string) => createHash('sha256').update(leaseId).digest('hex').slice(0, 12);

export class VaultSession {
  private constructor(private readonly addr: string, private readonly token: string, readonly role: string,
    private readonly requestId: string) {}

  /** JWT auth login with this server's own workload JWT (never a caller's token). */
  static async login(addr: string, role: string, workloadJwt: string, requestId: string): Promise<VaultSession> {
    const r = await call(addr, 'auth/jwt/login', { body: { role, jwt: workloadJwt }, requestId });
    if (r.status !== 200) {
      throw r.status >= 500 ? new LabError('Unavailable', `vault login unavailable (${r.status})`, 503)
        : new LabError('AccessDenied', `vault login denied (${r.status})`, 403);
    }
    return new VaultSession(addr, r.json.auth.client_token, role, requestId);
  }

  async capabilities(path: string): Promise<string[]> {
    const r = await call(this.addr, 'sys/capabilities-self', { token: this.token, body: { paths: [path] }, requestId: this.requestId });
    if (r.status !== 200) throw new LabError('AccessDenied', `capability check failed (${r.status})`, 403);
    return r.json.capabilities ?? r.json[path] ?? [];
  }

  async databaseCredentials(dbRole: string): Promise<DbCredentials> {
    const r = await call(this.addr, `database/creds/${dbRole}`, { token: this.token, requestId: this.requestId });
    if (r.status === 403) throw new LabError('AccessDenied', `vault denied credentials for ${dbRole}`, 403);
    if (r.status !== 200) throw new LabError('Unavailable', `vault credentials unavailable (${r.status})`, 503);
    return { username: r.json.data.username, password: r.json.data.password, leaseId: r.json.lease_id,
      ttlSeconds: r.json.lease_duration, issuedAt: new Date().toISOString() };
  }

  async revokeLease(leaseId: string): Promise<boolean> {
    const r = await call(this.addr, 'sys/leases/revoke', { token: this.token, body: { lease_id: leaseId, sync: true }, method: 'PUT', requestId: this.requestId });
    return r.status === 204 || r.status === 200;
  }

  async revokeSelf(): Promise<void> {
    await call(this.addr, 'auth/token/revoke-self', { token: this.token, body: {}, requestId: this.requestId }).catch(() => {});
  }
}

async function call(addr: string, path: string, o: { token?: string; body?: unknown; method?: string; requestId: string }) {
  const res = await fetch(`${addr}/v1/${path}`, {
    method: o.method ?? (o.body ? 'POST' : 'GET'),
    headers: {
      'content-type': 'application/json',
      // Correlation for the audit log (headers are logged only if configured; the request ID is in our own logs).
      'x-dal-request-id': o.requestId,
      ...(o.token ? { 'x-vault-token': o.token } : {}),
    },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} } as { status: number; json: any };
}
