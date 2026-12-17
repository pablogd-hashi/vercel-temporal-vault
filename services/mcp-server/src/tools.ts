// Tool registration per mode. Every handler validates input with the shared schemas, enforces
// authorisation in code, and returns results without any credential field.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import {
  InspectDatabaseInput, DiagnoseQueryInput, ProposeRemediationInput, VerifyRemediationInput,
  ApplyRemediationInput, RevalidateAccessInput, OperationStatusInput, type ToolErrorCode,
} from '@dal/contracts';
import { operationDigest, operationId } from '@dal/contracts/digest';
import { LabError } from '@dal/security/errors';
import { verifyApprovalGrant } from '@dal/security/approval';
import type { VerifiedCaller } from '@dal/security/jwt';
import { config } from './config.ts';
import { withDatabase, openVault } from './credentials.ts';
import { describeSchema, explain, liveColumns, existingIndexOn } from './sql.ts';
import { log } from './log.ts';

export interface RequestContext { caller: VerifiedCaller; correlationId: string }

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> });
const fail = (code: ToolErrorCode, message: string) => ({ isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: { code, message } }) }], structuredContent: { error: { code, message } } });

function handler<S extends { parse: (x: unknown) => any }>(name: string, schema: S, ctx: RequestContext,
  fn: (input: ReturnType<S['parse']>, requestId: string) => Promise<unknown>) {
  return async (raw: unknown) => {
    const requestId = randomUUID();
    const base = { requestId, tool: name, correlationId: ctx.correlationId, client: ctx.caller.clientId };
    const parsed = (schema as any).safeParse(raw);
    if (!parsed.success) { log.warn({ ...base, event: 'tool.invalid_input' }, 'invalid input'); return fail('InvalidOperation', 'input failed validation'); }
    log.info({ ...base, event: 'tool.invoked' }, 'tool invoked');
    try {
      const result = await fn(parsed.data, requestId);
      log.info({ ...base, event: 'tool.completed' }, 'tool completed');
      return ok(result);
    } catch (e) {
      if (e instanceof LabError) {
        log.warn({ ...base, event: e.code === 'AccessDenied' || e.code === 'ApprovalInvalid' ? 'operation.denied' : 'tool.failed', code: e.code, reason: e.message }, 'tool failed');
        return fail(e.code, e.message);
      }
      log.error({ ...base, event: 'tool.error', err: String((e as Error).message).slice(0, 200) }, 'tool error');
      return fail('Unavailable', 'internal error');
    }
  };
}

export function buildServer(ctx: RequestContext): McpServer {
  const server = new McpServer({ name: `dal-mcp-${config.mode}`, version: '0.1.0' });
  const db = (requestId: string) => ({ requestId, correlationId: ctx.correlationId });

  if (config.mode === 'inspect') {
    server.registerTool('inspect_database', {
      description: 'Read-only: list tables, columns, indexes, scan statistics, the remediation allow-list and the query catalogue of the orders schema.',
      inputSchema: InspectDatabaseInput.shape,
    }, handler('inspect_database', InspectDatabaseInput, ctx, async (_i, rid) => {
      const { value, lease } = await withDatabase('orders-readonly', db(rid), describeSchema);
      return { ...value, lease };
    }));

    server.registerTool('diagnose_query', {
      description: 'Read-only: run EXPLAIN (ANALYZE, BUFFERS) for a query from the fixed catalogue and summarise the plan and timings.',
      inputSchema: DiagnoseQueryInput.shape,
    }, handler('diagnose_query', DiagnoseQueryInput, ctx, async (i, rid) => {
      const { value, lease } = await withDatabase('orders-readonly', db(rid), (c) => explain(c, i.query_id, i.customer_id, i.runs));
      return { plan: value, lease };
    }));

    server.registerTool('propose_remediation', {
      description: 'Validate a candidate remediation (create_index on allow-listed columns) and return its canonical form and digest. Does not change the database. Approval is handled outside the agent.',
      inputSchema: ProposeRemediationInput.shape,
    }, handler('propose_remediation', ProposeRemediationInput, ctx, async (i, rid) => {
      const op = i.operation;
      const { value } = await withDatabase('orders-readonly', db(rid), async (c) => ({ allowed: await liveColumns(c), existing: await existingIndexOn(c, op.table, op.columns) }));
      const notAllowed = op.columns.filter((col: string) => !value.allowed.some((a) => a.table_name === op.table && a.column_name === col));
      if (notAllowed.length) throw new LabError('NotAllowListed', `columns not in the remediation allow-list: ${notAllowed.join(', ')}`);
      if (value.existing) throw new LabError('InvalidOperation', `an index with these columns already exists (${value.existing})`);
      const canonical = { type: op.type, table: op.table, columns: [...op.columns] };
      return { operation: canonical, digest: operationDigest(canonical), allow_listed: true };
    }));

    server.registerTool('verify_remediation', {
      description: 'Read-only: re-run a catalogue query and compare the median execution time with a baseline.',
      inputSchema: VerifyRemediationInput.shape,
    }, handler('verify_remediation', VerifyRemediationInput, ctx, async (i, rid) => {
      const { value, lease } = await withDatabase('orders-readonly', db(rid), (c) => explain(c, i.query_id, i.customer_id, i.runs));
      return { plan: value, baseline_median_ms: i.baseline_median_ms, speedup: +(i.baseline_median_ms / Math.max(value.execution_ms.median, 0.001)).toFixed(1), improved: value.execution_ms.median < i.baseline_median_ms, lease };
    }));
  } else {
    const verifyGrant = (i: any, allowExpired = false) => verifyApprovalGrant(config.approvalPublicKeyB64, i.approval_grant,
      { workflowId: i.workflow_id, runId: i.run_id, operation: i.operation }, { allowExpired });

    server.registerTool('revalidate_access', {
      description: 'Check, without issuing credentials, that an approval grant is valid for this operation and that this server is currently authorised to obtain remediation credentials.',
      inputSchema: RevalidateAccessInput.shape,
    }, handler('revalidate_access', RevalidateAccessInput, ctx, async (i, rid) => {
      const claims = await verifyGrant(i);
      const vault = await openVault(db(rid));
      try {
        const caps = await vault.capabilities('database/creds/orders-remediate');
        if (!caps.includes('read') && !caps.includes('root')) throw new LabError('AccessDenied', 'remediation credentials not permitted by current Vault policy', 403);
        return { authorised: true, operation_id: claims.op, approved_by: claims.sub, approval_expires_at: new Date(claims.exp * 1000).toISOString(), vault_capabilities: caps };
      } finally { await vault.revokeSelf(); }
    }));

    server.registerTool('apply_remediation', {
      description: 'Execute an approved remediation. Requires a valid approval grant bound to this workflow, run and operation. Idempotent by operation ID.',
      inputSchema: ApplyRemediationInput.shape,
    }, handler('apply_remediation', ApplyRemediationInput, ctx, async (i, rid) => {
      const claims = await verifyGrant(i);
      const digest = operationDigest(i.operation);
      const opId = operationId(i.workflow_id, digest);
      const { value, lease } = await withDatabase('orders-remediate', db(rid), async (c) => {
        try {
          const r = await c.query(`SELECT ops.apply_create_index($1,$2,$3,$4,$5,$6,$7,$8::text[],$9,$10) AS r`,
            [opId, digest, claims.jti, i.workflow_id, i.run_id, claims.sub, i.operation.table, i.operation.columns, i.attempt, ctx.correlationId]);
          return r.rows[0].r;
        } catch (e: any) {
          if (e.hint === 'OperationConflict') throw new LabError('OperationConflict', e.message);
          if (e.hint === 'NotAllowListed') throw new LabError('NotAllowListed', e.message);
          if (e.hint === 'InvalidOperation') throw new LabError('InvalidOperation', e.message);
          if (e.code === '42501') throw new LabError('AccessDenied', 'database denied the operation', 403);
          // Concurrent attempt committed first (index name or ledger key taken): report as a duplicate.
          if (e.code === '23505' || e.code === '42P07') return { duplicate: true, concurrent: true };
          throw e;
        }
      });
      log.info({ event: value.duplicate ? 'operation.duplicate_prevented' : 'operation.committed', requestId: rid, operationId: opId, approvalJti: claims.jti, attempt: i.attempt, leaseIdHash: lease.lease_id_hash }, 'remediation result');
      return { operation_id: opId, status: value.duplicate ? 'already_committed' : 'committed', result: value, approved_by: claims.sub, lease };
    }));

    server.registerTool('get_operation_status', {
      description: 'Read the recorded result of an operation. Requires an approval grant bound to it (expiry not enforced for reads); uses read-only credentials.',
      inputSchema: OperationStatusInput.shape,
    }, handler('get_operation_status', OperationStatusInput, ctx, async (i, rid) => {
      const claims = await verifyGrant(i, true);
      const { value, lease } = await withDatabase('orders-readonly', db(rid), async (c) =>
        (await c.query('SELECT operation_id, status_digest, result, attempt, committed_at FROM (SELECT operation_id, digest AS status_digest, result, attempt, committed_at FROM ops.operation_ledger WHERE operation_id = $1) s', [claims.op])).rows[0]);
      return { operation_id: claims.op, recorded: Boolean(value), ledger: value ?? null, lease };
    }));
  }
  return server;
}
