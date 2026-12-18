// Project Activities: deterministic calls whose outcome carries a security decision.
// Tool errors are mapped to ApplicationFailures; authorisation failures are non-retryable.
import { ApplicationFailure } from '@temporalio/common';
import { Context, heartbeat } from '@temporalio/activity';
import { existsSync, unlinkSync } from 'node:fs';
import { NON_RETRYABLE, type ToolErrorCode } from '@dal/contracts';
import { operationId } from '@dal/contracts/digest';
import type { RefundActivities, Binding, ApplyOutcome } from '@dal/workflows';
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

/** Experiment 5 fault: crash this process after the refund commits, before Temporal records completion. */
function maybeCrashAfterCommit(attempt: number) {
  if (!config.faultsEnabled) return;
  const f = `${config.faultDir}/crash-after-commit`;
  if (existsSync(f)) {
    unlinkSync(f);
    log.warn({ event: 'fault.injected', fault: 'crash-after-commit', attempt }, 'crashing worker after commit');
    process.kill(process.pid, 'SIGKILL');
  }
}

export const activities: RefundActivities = {
  async proposeRefund({ workflowId, operation }) {
    const r = await tool('inspect', 'propose_refund', { operation });
    return { operation: r.operation, digest: r.digest, operationId: operationId(workflowId, r.digest) };
  },

  async revalidateAccess(b: Binding) {
    const r = await tool('remediate', 'revalidate_access', { workflow_id: b.workflowId, run_id: b.runId, operation: b.operation, approval_grant: b.grant });
    return { authorised: r.authorised, approvedBy: r.approved_by, approvalExpiresAt: r.approval_expires_at, capabilities: r.vault_capabilities };
  },

  async issueRefund(b: Binding): Promise<ApplyOutcome> {
    const { attempt } = Context.current().info;
    // Heartbeat for the whole call: a single heartbeat would let the 30 s heartbeat timeout fire while the
    // call waits (for example on the order's row lock) and start a second, concurrent attempt.
    heartbeat({ phase: 'calling' });
    const beat = setInterval(() => heartbeat({ phase: 'calling' }), 5_000);
    let r;
    try {
      r = await tool('remediate', 'issue_refund', { workflow_id: b.workflowId, run_id: b.runId, operation: b.operation, approval_grant: b.grant, attempt });
    } finally { clearInterval(beat); }
    log.info({ event: r.status === 'committed' ? 'operation.committed' : 'operation.duplicate_prevented', operationId: r.operation_id, attempt, workflowId: b.workflowId }, 'refund result');
    maybeCrashAfterCommit(attempt);
    return { operationId: r.operation_id, status: r.status, attempt, result: r.result, lease: r.lease, recovered: r.status === 'already_committed' };
  },

  async getOperationStatus(b: Binding) {
    const r = await tool('remediate', 'get_operation_status', { workflow_id: b.workflowId, run_id: b.runId, operation: b.operation, approval_grant: b.grant });
    return { operationId: r.operation_id, recorded: r.recorded, attempt: r.ledger?.attempt, committedAt: r.ledger?.committed_at, result: r.ledger?.result, lease: r.lease };
  },

  async verifyRefund({ orderId, operationId: opId }) {
    const r = await tool('inspect', 'get_order', { order_id: orderId });
    const mine = (r.refunds ?? []).filter((x: any) => x.operation_id === opId).length;
    return { orderId, refundedTotalCents: r.refunded_total_cents, remainingCents: r.order.total_cents - r.refunded_total_cents, refundRecorded: mine === 1, refundsForOperation: mine, lease: r.lease };
  },
};
