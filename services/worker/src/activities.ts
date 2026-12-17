// Project Activities: deterministic calls whose outcome carries a security decision.
// Tool errors are mapped to ApplicationFailures; authorisation failures are non-retryable.
import { ApplicationFailure } from '@temporalio/common';
import { Context, heartbeat } from '@temporalio/activity';
import { existsSync, unlinkSync } from 'node:fs';
import { NON_RETRYABLE, type ToolErrorCode } from '@dal/contracts';
import { operationId } from '@dal/contracts/digest';
import type { DbOpsActivities, Binding, ApplyOutcome } from '@dal/workflows';
import { withMcp, servers } from './mcp.ts';
import { config } from './config.ts';
import { log } from './log.ts';

async function tool<T = any>(server: 'inspect' | 'remediate', name: string, args: Record<string, unknown>): Promise<T> {
  const r: any = await withMcp(servers[server], (c) => c.callTool({ name, arguments: args }));
  const body = r.structuredContent ?? (() => { try { return JSON.parse(r.content?.[0]?.text ?? '{}'); } catch { return { error: { code: 'InvalidOperation', message: r.content?.[0]?.text } }; } })();
  if (r.isError) {
    const code = (body.error?.code ?? 'Unavailable') as ToolErrorCode;
    throw ApplicationFailure.create({ type: code, message: `${name}: ${body.error?.message ?? 'failed'}`, nonRetryable: NON_RETRYABLE.includes(code) });
  }
  return body as T;
}

/** Experiment 5 fault: crash this process after the remediation commits, before Temporal records completion. */
function maybeCrashAfterCommit(attempt: number) {
  if (!config.faultsEnabled) return;
  const f = `${config.faultDir}/crash-after-commit`;
  if (existsSync(f)) {
    unlinkSync(f);
    log.warn({ event: 'fault.injected', fault: 'crash-after-commit', attempt }, 'crashing worker after commit');
    process.kill(process.pid, 'SIGKILL');
  }
}

export const activities: DbOpsActivities = {
  async measureQuery({ queryId, customerId }) {
    const r = await tool('inspect', 'diagnose_query', { query_id: queryId, ...(customerId ? { customer_id: customerId } : {}), runs: 5 });
    return { ...r.plan, lease: r.lease };
  },

  async proposeRemediation({ workflowId, operation }) {
    const r = await tool('inspect', 'propose_remediation', { operation });
    return { operation: r.operation, digest: r.digest, operationId: operationId(workflowId, r.digest) };
  },

  async revalidateAccess(b: Binding) {
    const r = await tool('remediate', 'revalidate_access', { workflow_id: b.workflowId, run_id: b.runId, operation: b.operation, approval_grant: b.grant });
    return { authorised: r.authorised, approvedBy: r.approved_by, approvalExpiresAt: r.approval_expires_at, capabilities: r.vault_capabilities };
  },

  async applyRemediation(b: Binding): Promise<ApplyOutcome> {
    const { attempt } = Context.current().info;
    // Heartbeat for the whole call: a single heartbeat would let the 30 s heartbeat timeout fire during
    // a long index build and start a second, concurrent attempt.
    heartbeat({ phase: 'calling' });
    const beat = setInterval(() => heartbeat({ phase: 'calling' }), 5_000);
    let r;
    try {
      r = await tool('remediate', 'apply_remediation', { workflow_id: b.workflowId, run_id: b.runId, operation: b.operation, approval_grant: b.grant, attempt });
    } finally { clearInterval(beat); }
    log.info({ event: r.status === 'committed' ? 'operation.committed' : 'operation.duplicate_prevented', operationId: r.operation_id, attempt, workflowId: b.workflowId }, 'apply result');
    maybeCrashAfterCommit(attempt);
    return { operationId: r.operation_id, status: r.status, attempt, result: r.result, lease: r.lease, recovered: r.status === 'already_committed' };
  },

  async getOperationStatus(b: Binding) {
    const r = await tool('remediate', 'get_operation_status', { workflow_id: b.workflowId, run_id: b.runId, operation: b.operation, approval_grant: b.grant });
    return { operationId: r.operation_id, recorded: r.recorded, attempt: r.ledger?.attempt, committedAt: r.ledger?.committed_at, result: r.ledger?.result, lease: r.lease };
  },

  async verifyRemediation({ queryId, customerId, baselineMedianMs }) {
    const r = await tool('inspect', 'verify_remediation', { query_id: queryId, ...(customerId ? { customer_id: customerId } : {}), baseline_median_ms: baselineMedianMs, runs: 5 });
    return { ...r.plan, lease: r.lease, improved: r.improved, speedup: r.speedup };
  },
};
