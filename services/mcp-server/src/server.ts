// MCP server over Streamable HTTP (stateless). OAuth resource server per MCP spec 2026-07-28:
// RFC 9728 metadata, exact-audience validation, 401/403 with WWW-Authenticate, no token passthrough.
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createAccessTokenVerifier } from '@dal/security/jwt';
import { LabError } from '@dal/security/errors';
import { config } from './config.ts';
import { buildServer } from './tools.ts';
import { log } from './log.ts';

const verify = createAccessTokenVerifier({ issuer: config.issuer, jwksUrl: config.jwksUrl, audience: config.resourceUrl,
  requiredScope: config.requiredScope, allowedClients: config.allowedClients });
const resourcePath = new URL(config.resourceUrl).pathname;            // e.g. /mcp
const metadataUrl = `${new URL(config.resourceUrl).origin}/.well-known/oauth-protected-resource${resourcePath}`;

const app = express();
app.use(express.json({ limit: '256kb' }));

const metadata = { resource: config.resourceUrl, authorization_servers: [config.issuer], scopes_supported: [config.requiredScope],
  bearer_methods_supported: ['header'], resource_name: `Durable agent lab MCP (${config.mode})` };
app.get(['/.well-known/oauth-protected-resource', `/.well-known/oauth-protected-resource${resourcePath}`], (_req, res) => { res.json(metadata); });
app.get('/healthz', (_req, res) => { res.json({ ok: true, mode: config.mode }); });

const CORRELATION = /^[A-Za-z0-9._:=;\-/]{1,200}$/;

app.all(resourcePath, async (req, res) => {
  let caller;
  try { caller = await verify(req.headers.authorization); }
  catch (e) {
    const err = e instanceof LabError ? e : new LabError('Unauthorized', 'invalid token', 401);
    const insufficient = err.message === 'insufficient_scope';
    const challenge = insufficient
      ? `Bearer error="insufficient_scope", scope="${config.requiredScope}", resource_metadata="${metadataUrl}"`
      : `Bearer resource_metadata="${metadataUrl}", scope="${config.requiredScope}"${err.httpStatus === 401 && req.headers.authorization ? ', error="invalid_token"' : ''}`;
    log.warn({ event: 'auth.denied', status: err.httpStatus, reason: err.message, path: req.path }, 'request denied');
    res.status(err.httpStatus).set('WWW-Authenticate', challenge).json({ error: err.httpStatus === 401 ? 'invalid_token' : (insufficient ? 'insufficient_scope' : 'forbidden'), error_description: err.message });
    return;
  }
  if (req.method !== 'POST') { res.status(405).set('Allow', 'POST').end(); return; }
  const rawCorrelation = String(req.headers['x-correlation-id'] ?? 'none');
  const correlationId = CORRELATION.test(rawCorrelation) ? rawCorrelation : 'invalid';
  const server = buildServer({ caller, correlationId });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    log.error({ event: 'mcp.error', err: String((e as Error).message).slice(0, 200) }, 'mcp error');
    if (!res.headersSent) res.status(500).json({ error: 'internal' });
  }
});

app.listen(config.port, () => log.info({ event: 'server.started', mode: config.mode, port: config.port, resource: config.resourceUrl }, 'listening'));
