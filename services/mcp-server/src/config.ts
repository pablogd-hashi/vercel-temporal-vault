// Configuration from the environment. Secrets are read once and never logged.
const req = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k}`); return v; };

export type Mode = 'inspect' | 'remediate';
const mode = req('MCP_MODE') as Mode;
if (mode !== 'inspect' && mode !== 'remediate') throw new Error('MCP_MODE must be inspect or remediate');

export const config = {
  mode,
  port: Number(process.env.PORT ?? (mode === 'inspect' ? 3001 : 3002)),
  /** This server's resource URL: the only accepted token audience. */
  resourceUrl: req('MCP_RESOURCE_URL'),
  issuer: req('OAUTH_ISSUER'),
  jwksUrl: req('OAUTH_JWKS_URL'),
  tokenUrl: req('OAUTH_TOKEN_URL'),
  requiredScope: mode === 'inspect' ? 'mcp:inspect' : 'mcp:remediate',
  allowedClients: (process.env.MCP_ALLOWED_CLIENTS ?? 'dbops-worker').split(','),
  /** This server's own workload identity (Boundary B), distinct from callers' identities. */
  workloadClientId: req('WORKLOAD_CLIENT_ID'),
  workloadClientSecret: req('WORKLOAD_CLIENT_SECRET'),
  vaultAddr: req('VAULT_ADDR'),
  vaultRole: req('VAULT_ROLE'),
  db: { host: process.env.PGHOST ?? 'ordersdb', port: Number(process.env.PGPORT ?? 5432), database: process.env.PGDATABASE ?? 'ordersdb' },
  approvalPublicKeyB64: mode === 'remediate' ? req('APPROVAL_SIGNING_PUBLIC_KEY_B64') : '',
};
