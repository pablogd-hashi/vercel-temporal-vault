// Worker-side MCP access (Boundary A). Tokens come from Keycloak via client credentials with an
// RFC 8707 resource indicator, are held only in this process, and are attached per HTTP request by a
// fetch wrapper. They never appear in Activity inputs or results (and so never in Event History).
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ClientCredentialsSource } from '@dal/security/oauth';
import { config } from './config.ts';
import { log } from './log.ts';
import { maybePauseBeforeMcp, maybeFailOnceBeforeMcp } from './faults.ts';

type Server = typeof config.inspect;
const sources = new Map<string, ClientCredentialsSource>();
function source(s: Server) {
  if (!sources.has(s.resource)) sources.set(s.resource, new ClientCredentialsSource({
    tokenUrl: config.tokenUrl, clientId: config.clientId, clientSecret: config.clientSecret, scope: s.scope, resource: s.resource,
    // Metadata only: the token itself is never logged.
    onEvent: (e) => log.info({ ...e, correlationId: correlationId() }, e.event) }));
  return sources.get(s.resource)!;
}

/** Correlation header: Workflow ID, Activity ID and attempt. Not secret. */
export function correlationId(): string {
  try {
    const i = Context.current().info;
    return `wf=${i.workflowExecution?.workflowId ?? "none"};act=${i.activityId};attempt=${i.attempt}`;
  } catch { return 'wf=unknown'; }
}

/** fetch that adds a fresh bearer token and the correlation header to every MCP request. */
export function authorisedFetch(s: Server): typeof fetch {
  return async (input, init) => {
    maybeFailOnceBeforeMcp();
    await maybePauseBeforeMcp();
    const headers = new Headers(init?.headers);
    let token: string;
    try { token = await source(s).token(); } catch (e) {
      if ((e as { authorisation?: boolean }).authorisation) throw ApplicationFailure.nonRetryable((e as Error).message, 'Unauthorized');
      throw e;
    }
    headers.set('authorization', `Bearer ${token}`);
    headers.set('x-correlation-id', correlationId());
    const res = await fetch(input, { ...init, headers });
    if (res.status === 401) source(s).invalidate();
    return res;
  };
}

export async function withMcp<T>(s: Server, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'dal-worker', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(s.url), { fetch: authorisedFetch(s) });
  await client.connect(transport);
  try { return await fn(client); } finally { await client.close().catch(() => {}); }
}

export const servers = { inspect: config.inspect, remediate: config.remediate };
