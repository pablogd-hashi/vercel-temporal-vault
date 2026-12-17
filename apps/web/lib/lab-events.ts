// Turn lab-admin events (MCP server, Worker, Vault audit, PostgreSQL and operator logs) into timeline
// entries. Titles describe what the source logged; nothing is added that the source did not record.
import 'server-only';
import type { ExecEvent, Component } from './execution';

type LabEvent = { at: string; component: string; type: string; outcome?: string; attempt?: number; correlation?: string; correlatedBy: 'workflow' | 'time'; meta?: Record<string, any> };

const role = (m?: Record<string, any>) => (m?.dbRole ?? m?.role ?? '').replace('orders-', '');
const TITLES: Record<string, (m: Record<string, any>) => string> = {
  'tool.invoked': (m) => `MCP request: ${m.tool}`,
  'tool.completed': (m) => `MCP result: ${m.tool}`,
  'tool.failed': (m) => `MCP tool failed: ${m.tool}${m.code ? ` (${m.code})` : ''}`,
  'auth.denied': () => 'MCP server refused the bearer token',
  'credential.issued': (m) => `Database credential issued (${role(m)}, TTL ${m.ttlSeconds} s)`,
  'credential.revoked': () => 'Vault lease revoked after use',
  'credential.revoke_failed': () => 'Vault lease revocation failed',
  'operation.committed': () => 'Remediation committed in PostgreSQL',
  'operation.duplicate_prevented': () => 'Ledger already had this operation: no second change',
  'operation.denied': (m) => `Remediation refused${m.code ? ` (${m.code})` : ''}`,
  'oauth.token.obtained': (m) => `OAuth access token obtained (${m.scope})`,
  'oauth.token.reused': (m) => `Cached OAuth token reused (${m.scope})`,
  'oauth.token.denied': (m) => `Keycloak refused a token (${m.scope}, HTTP ${m.status})`,
  'worker.started': () => 'Worker process started',
  'worker.failed': () => 'Worker process exited with an error',
  'worker.crashed': () => 'Worker failed',
  'fault.injected': (m) => `Fault injected: ${m.fault}`,
  'fault.cleared': (m) => `Fault cleared: ${m.fault}`,
  'vault.login': (m) => `Vault JWT login${m.role ? ` (${m.role})` : ''}`,
  'vault.credential': (m) => `Vault ${m.error ? 'refused' : 'issued'} database credential (${String(m.path ?? '').split('/').pop()})`,
  'vault.capabilities': () => 'Vault capability check (sys/capabilities-self)',
  'vault.lease.revoke': () => 'Vault lease revocation request',
  'db.session.opened': (m) => `PostgreSQL session opened (${role(m)})`,
  'db.session.closed': (m) => `PostgreSQL session closed (${role(m)}, ${m.sessionTime})`,
  'db.session.terminated': (m) => `PostgreSQL session terminated by revocation (${role(m)})`,
  'db.login.failed': (m) => `PostgreSQL login refused (${role(m)})`,
};
const COMPONENT: Record<string, Component> = { 'mcp-inspect': 'mcp-inspect', 'mcp-remediate': 'mcp-remediate', vault: 'vault', postgres: 'postgres', worker: 'worker', operator: 'operator' };
const SOURCE: Record<string, ExecEvent['source']> = { 'mcp-inspect': 'mcp-log', 'mcp-remediate': 'mcp-log', vault: 'vault-audit', postgres: 'postgres-log', worker: 'worker-log', operator: 'lab-admin' };

export function toExecEvents(list: LabEvent[], actionTitles: Record<string, string>): ExecEvent[] {
  return list.map((e) => {
    const m = e.meta ?? {};
    const title = e.component === 'operator' ? `Operator: ${actionTitles[e.type] ?? e.type}${e.outcome === 'failed' ? ' (failed)' : ''}` : (TITLES[e.type]?.(m) ?? e.type);
    const outcome: ExecEvent['outcome'] = e.outcome === 'denied' || m.error ? 'denied' : e.outcome === 'failed' ? 'failed' : e.type.includes('revoked') || e.type.includes('closed') || e.type.includes('terminated') ? 'info' : 'ok';
    return { at: e.at, component: COMPONENT[e.component] ?? 'worker', type: e.type, title, outcome, attempt: e.attempt, correlation: e.correlation, source: SOURCE[e.component] ?? 'lab-admin', correlatedBy: e.correlatedBy, detail: m };
  });
}
