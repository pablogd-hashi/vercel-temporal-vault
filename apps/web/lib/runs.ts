// Run access for the Web tier: list, start, read state, approve and reject.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { WorkflowNotFoundError } from '@temporalio/client';
import { signApprovalGrant } from '@dal/security/approval';
import type { RefundAgentState } from '@dal/workflows';
import { temporal } from './temporal';
import { config } from './config';
import { proposalFromHistory } from './execution';

export const TASK_QUEUE = 'dbops';
const ID = /^(refund|dbops)-[0-9a-f-]{36}$/;
export const validId = (id: string) => ID.test(id);

/** Defence in depth: refuse to send anything credential-shaped to the browser. */
const SECRET_SHAPES = [/eyJ[\w-]{8,}\.eyJ[\w-]{8,}/, /\bhvs\.[\w-]{20,}/, /\bv-orders-[a-z-]+-[A-Za-z0-9]{8}-\d+/, /postgres(ql)?:\/\/[^\s"]+:[^\s"]+@/];
export function assertBrowserSafe(data: unknown) {
  const text = JSON.stringify(data);
  for (const re of SECRET_SHAPES) if (re.test(text)) throw new Error('refused: response contained a credential-shaped value');
  return data;
}

export type RunSummary = { workflowId: string; status: string; stage: string | null; startTime: string };
export async function listRuns(limit = 20): Promise<RunSummary[]> {
  const c = await temporal();
  const out: RunSummary[] = [];
  for await (const w of c.workflow.list({ query: "WorkflowType = 'refundAgentWorkflow'" })) {
    const stage = (w.searchAttributes?.DbOpsStage as string[] | undefined)?.[0] ?? null;
    out.push({ workflowId: w.workflowId, status: w.status.name, stage, startTime: w.startTime.toISOString() });
    if (out.length >= limit) break;
  }
  return out;
}

export async function startRun(request: string, requestedBy: string) {
  const c = await temporal();
  const workflowId = `refund-${randomUUID()}`;
  await c.workflow.start('refundAgentWorkflow', { taskQueue: TASK_QUEUE, workflowId, args: [{ request, requestedBy }] });
  return workflowId;
}

export type RunView = { live: true; state: RefundAgentState } | { live: false; workflowId: string; status: string; stage: string | null; reason: string };

/** Live state needs a Worker (Queries run Workflow code). If none answers, fall back to visibility data. */
export async function readRun(workflowId: string): Promise<RunView | undefined> {
  const h = (await temporal()).workflow.getHandle(workflowId);
  let desc;
  try { desc = await h.describe(); } catch (e) { if (e instanceof WorkflowNotFoundError) return undefined; throw e; }
  // A closed Workflow returns its final state as its result, which Temporal serves without a Worker.
  if (desc.status.name === 'COMPLETED') {
    try { return { live: true, state: await h.result() as RefundAgentState }; } catch { /* fall through to the query */ }
  }
  try {
    const state = await Promise.race([
      h.query<RefundAgentState>('getState'),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('query timed out')), 4000)),
    ]);
    return { live: true, state };
  } catch (e) {
    return { live: false, workflowId, status: desc.status.name, stage: (desc.searchAttributes?.DbOpsStage as string[] | undefined)?.[0] ?? null,
      reason: desc.status.name === 'RUNNING'
        ? 'No Worker answered the state query. Showing the last stage recorded in visibility. Approvals and rejections are still accepted and will be processed when a Worker returns.'
        : `No Worker answered the state query. The Workflow is ${desc.status.name.toLowerCase()}; showing the last stage recorded in visibility.` };
  }
}

export class RunError extends Error { constructor(message: string, readonly status: number) { super(message); } }

export async function approveRun(workflowId: string, approver: string) {
  const view = await readRun(workflowId);
  if (!view) throw new RunError('run not found', 404);
  let runId: string, requestedBy: string | undefined, proposal: RefundAgentState['proposal'];
  let source: 'workflow-query' | 'event-history';
  if (view.live) {
    const s = view.state;
    if (s.stage !== 'WAITING_FOR_APPROVAL' || !s.proposal) throw new RunError(`run is ${s.stage}, not waiting for approval`, 409);
    ({ runId, requestedBy, proposal } = { runId: s.runId, requestedBy: s.requestedBy, proposal: s.proposal });
    source = 'workflow-query';
  } else {
    // No Worker answered. The proposal is the recorded result of the proposeRefund Activity in Event
    // History, which Temporal serves without a Worker. The Workflow checks the grant's binding against its
    // own state when a Worker returns, and the remediate server verifies the signature, so nothing here
    // relaxes either check. A Signal sent now is recorded by Temporal and processed on recovery.
    const h = await proposalFromHistory(workflowId);
    if (!h || h.status !== 'RUNNING') throw new RunError('run is not running', 409);
    if (h.stage !== 'WAITING_FOR_APPROVAL' || !h.proposal) throw new RunError(`run is ${h.stage ?? 'unknown'}, not waiting for approval`, 409);
    if (h.decided) throw new RunError('a decision has already been recorded for this run; it is processed when a Worker returns', 409);
    ({ runId, requestedBy, proposal } = { runId: h.runId, requestedBy: h.requestedBy, proposal: h.proposal });
    source = 'event-history';
  }
  // Separation of duties: the person who asked for the change cannot approve it.
  if (!requestedBy || requestedBy === approver) throw new RunError('the requester cannot approve their own run', 403);
  // The grant binds this execution and the exact operation the Workflow proposed (ADR 0004).
  const grant = await signApprovalGrant(config.approvalKey, { approver, workflowId, runId, digest: proposal!.digest,
    operationId: proposal!.operationId, ttlSeconds: config.approvalTtlSeconds });
  await (await temporal()).workflow.getHandle(workflowId).signal('approve', { grant, approver });
  return { operationId: proposal!.operationId, expiresInSeconds: config.approvalTtlSeconds, proposalReadFrom: source };
}

export async function rejectRun(workflowId: string, approver: string, reason: string) {
  const view = await readRun(workflowId);
  if (!view) throw new RunError('run not found', 404);
  if (view.live && view.state.stage !== 'WAITING_FOR_APPROVAL') throw new RunError(`run is ${view.state.stage}, not waiting for approval`, 409);
  await (await temporal()).workflow.getHandle(workflowId).signal('reject', { approver, reason });
}
