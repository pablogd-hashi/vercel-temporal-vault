// Just-in-time database access (Boundaries B and C). One Vault login and one credential per tool
// invocation; the connection is closed and the lease revoked before the tool returns. Credentials
// never leave this module: callers receive a connected client and safe lease metadata only.
import pg from 'pg';
import { ClientCredentialsSource } from '@dal/security/oauth';
import { VaultSession, leaseIdHash } from '@dal/security/vault';
import { LabError } from '@dal/security/errors';
import type { LeaseMetadata } from '@dal/contracts';
import { config } from './config.ts';
import { log } from './log.ts';

const workloadToken = new ClientCredentialsSource({
  tokenUrl: config.tokenUrl, clientId: config.workloadClientId, clientSecret: config.workloadClientSecret, scope: 'vault',
});

export interface DbContext { requestId: string; correlationId: string }

export async function openVault(ctx: DbContext): Promise<VaultSession> {
  let jwt: string;
  try { jwt = await workloadToken.token(); }
  catch { throw new LabError('Unavailable', 'workload identity token unavailable', 503); }
  return VaultSession.login(config.vaultAddr, config.vaultRole, jwt, ctx.requestId);
}

export async function withDatabase<T>(dbRole: string, ctx: DbContext,
  fn: (client: pg.Client) => Promise<T>, existing?: VaultSession): Promise<{ value: T; lease: LeaseMetadata }> {
  const vault = existing ?? await openVault(ctx);
  try {
    const creds = await vault.databaseCredentials(dbRole);
    const lease: LeaseMetadata = { role: dbRole, lease_id_hash: leaseIdHash(creds.leaseId), ttl_seconds: creds.ttlSeconds, issued_at: creds.issuedAt, revoked: false };
    log.info({ event: 'credential.issued', requestId: ctx.requestId, correlationId: ctx.correlationId, dbRole, leaseIdHash: lease.lease_id_hash, ttlSeconds: lease.ttl_seconds }, 'credential issued');
    const client = new pg.Client({ ...config.db, user: creds.username, password: creds.password,
      application_name: `dal-${config.mode}-${ctx.requestId.slice(0, 8)}`, connectionTimeoutMillis: 5000 });
    client.on('error', () => {});
    try {
      await client.connect();
      const value = await fn(client);
      return { value, lease };
    } finally {
      await client.end().catch(() => {});
      lease.revoked = await vault.revokeLease(creds.leaseId).catch(() => false);
      log.info({ event: lease.revoked ? 'credential.revoked' : 'credential.revoke_failed', requestId: ctx.requestId, leaseIdHash: lease.lease_id_hash }, 'lease revocation');
    }
  } finally {
    if (!existing) await vault.revokeSelf();
  }
}
