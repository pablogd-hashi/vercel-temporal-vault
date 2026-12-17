// Execution view for the playground, built from authoritative sources that need no Worker:
// Temporal Event History (decrypted with Web's codec identity), DescribeWorkflowExecution and the task
// queue's pollers. A Workflow query adds the Workflow's own state when a Worker answers; when none does,
// everything here still works, and the page says the Worker is unavailable rather than that the run failed.
import 'server-only';
import { defaultPayloadConverter, type Payload } from '@temporalio/common';
import type { DbOpsState } from '@dal/workflows';
import { temporal, webCodecs } from './temporal';
import { config } from './config';
import { TASK_QUEUE } from './runs';

export type Component = 'web' | 'temporal' | 'worker' | 'model' | 'mcp-inspect' | 'mcp-remediate' | 'vault' | 'postgres' | 'keycloak' | 'operator';
export type Outcome = 'ok' | 'denied' | 'failed' | 'retried' | 'timed_out' | 'running' | 'info';
export type ExecEvent = {
  at: string; component: Component; type: string; title: string; outcome?: Outcome; attempt?: number; activityId?: string;
  correlation?: string; source: 'temporal-history' | 'temporal-describe' | 'workflow-state' | 'mcp-log' | 'vault-audit' | 'postgres-log' | 'worker-log' | 'lab-admin';
  correlatedBy?: 'workflow' | 'time'; detail?: Record<string, unknown>;
};
export type ActivityRecord = {
  activityId: string; type: string; component: Component; scheduledAt: string; startedAt?: string; closedAt?: string;
  attempt: number; outcome: 'completed' | 'failed' | 'timed_out' | 'running' | 'scheduled'; failure?: { type?: string; message: string };
  lastFailure?: string;
};
export type Derived = {
  input?: { request: string; requestedBy: string; modelId?: string };
  diagnosis?: Record<string, unknown>;
  baseline?: DbOpsState['baseline'];
  proposal?: DbOpsState['proposal'];
  revalidation?: { ok: true; value: DbOpsState['revalidation'] } | { ok: false; failure: { type?: string; message: string } };
  application?: { ok: true; value: DbOpsState['application'] } | { ok: false; failure: { type?: string; message: string } };
  operationStatus?: Record<string, unknown>;
  verification?: DbOpsState['verification'];
  approvals: { at: string; kind: 'approve' | 'reject'; by: string; grantExpiresAt?: string; grantIssuedAt?: string; reason?: string }[];
  stages: { at: string; stage: string }[];
  final?: DbOpsState;
};
export type Execution = {
  workflowId: string; runId: string; status: string; stage: string | null; startTime: string; closeTime: string | null;
  historyLength: number; activities: ActivityRecord[]; events: ExecEvent[]; derived: Derived;
  live: { ok: true; state: DbOpsState } | { ok: false; reason: string };
  temporalUi: string;
};

const ACTIVITY_COMPONENT: Record<string, Component> = {
  invokeModel: 'model', 'inspect-listTools': 'mcp-inspect', 'inspect-callTool': 'mcp-inspect', measureQuery: 'mcp-inspect',
  proposeRemediation: 'mcp-inspect', verifyRemediation: 'mcp-inspect', revalidateAccess: 'mcp-remediate', applyRemediation: 'mcp-remediate',
  getOperationStatus: 'mcp-remediate',
};
const ACTIVITY_TITLE: Record<string, string> = {
  invokeModel: 'Model invoked', 'inspect-listTools': 'MCP tools listed', measureQuery: 'Query plan measured', proposeRemediation: 'Remediation validated',
  verifyRemediation: 'Remediation verified', revalidateAccess: 'Authorisation revalidated', applyRemediation: 'Remediation applied', getOperationStatus: 'Ledger read (reconciliation)',
};

const iso = (t: any): string | undefined => {
  if (!t) return undefined;
  const s = typeof t.seconds === 'object' && t.seconds ? Number(t.seconds.toString()) : Number(t.seconds ?? 0);
  return new Date(s * 1000 + Math.floor((t.nanos ?? 0) / 1e6)).toISOString();
};
const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Remove fields that must never reach the browser (the approval grant is a bearer artefact). */
function scrub(v: any): any {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !['grant', 'approval_grant'].includes(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
}
function grantClaims(grant: unknown): { exp?: number; iat?: number } {
  try { return JSON.parse(Buffer.from(String(grant).split('.')[1], 'base64url').toString('utf8')); } catch { return {}; }
}

async function decodeAll(payloads: (Payload | null | undefined)[]): Promise<unknown[]> {
  const present = payloads.map((p) => p ?? undefined);
  let list = present.filter(Boolean) as Payload[];
  for (const c of [...webCodecs()].reverse()) list = await c.decode(list);
  let i = 0;
  return present.map((p) => (p ? safeFrom(list[i++]) : undefined));
}
function safeFrom(p: Payload): unknown { try { return defaultPayloadConverter.fromPayload(p); } catch { return undefined; } }

/** Failure message and type. With encodeCommonAttributes the message is in an encrypted payload. */
async function failureOf(f: any): Promise<{ type?: string; message: string } | undefined> {
  if (!f) return undefined;
  let message = String(f.message ?? '');
  if (f.encodedAttributes) {
    const [attrs] = await decodeAll([f.encodedAttributes]);
    if (attrs && typeof attrs === 'object' && 'message' in (attrs as any)) message = String((attrs as any).message);
  }
  const type = f.applicationFailureInfo?.type || (f.timeoutFailureInfo ? 'Timeout' : undefined);
  const cause = f.cause ? await failureOf(f.cause) : undefined;
  // Activity failures wrap the application failure: report the innermost type and message.
  if (cause && (!type || message === 'Activity task failed')) return cause;
  return { type: type ?? cause?.type, message: truncate(message, 400) };
}

function modelOutput(result: any): Record<string, unknown> {
  const content: any[] = Array.isArray(result?.content) ? result.content : [];
  const toolCalls = content.filter((c) => c.type === 'tool-call').map((c) => ({ tool: c.toolName, input: truncate(String(c.input ?? ''), 300) }));
  const text = content.filter((c) => c.type === 'text').map((c) => String(c.text)).join('\n');
  return { finishReason: result?.finishReason?.unified, ...(toolCalls.length ? { toolCalls } : {}), ...(text ? { text: truncate(text, 600) } : {}) };
}
function toolResultText(result: any): { text?: string; isError?: boolean } {
  const content: any[] = Array.isArray(result?.content) ? result.content : [];
  const text = content.filter((c) => c.type === 'text').map((c) => String(c.text)).join('\n');
  return { ...(text ? { text: truncate(text, 1200) } : {}), ...(result?.isError ? { isError: true } : {}) };
}
function parseJson(text: unknown): any { try { return JSON.parse(String(text)); } catch { return undefined; } }

export async function readExecution(workflowId: string, opts: { query?: boolean } = {}): Promise<Execution | undefined> {
  const c = await temporal();
  const h = c.workflow.getHandle(workflowId);
  let desc;
  try { desc = await h.describe(); } catch (e: any) { if (e?.name === 'WorkflowNotFoundError') return undefined; throw e; }
  const history = await h.fetchHistory();
  const events: ExecEvent[] = [];
  const activities = new Map<string, ActivityRecord & { input?: any; scheduledEventId: string }>();
  const bySched = new Map<string, string>();
  const derived: Derived = { approvals: [], stages: [] };

  for (const e of history.events ?? []) {
    const at = iso(e.eventTime)!;
    const id = String(e.eventId);
    if (e.workflowExecutionStartedEventAttributes) {
      const [input] = await decodeAll(e.workflowExecutionStartedEventAttributes.input?.payloads ?? []) as any[];
      derived.input = input ? { request: String(input.request ?? ''), requestedBy: String(input.requestedBy ?? ''), modelId: input.modelId } : undefined;
      events.push({ at, component: 'temporal', type: 'workflow.started', title: 'Workflow started', outcome: 'ok', source: 'temporal-history', correlatedBy: 'workflow',
        detail: { requestedBy: derived.input?.requestedBy, modelId: derived.input?.modelId ?? 'agent (Worker default)' } });
    } else if (e.upsertWorkflowSearchAttributesEventAttributes) {
      const f = e.upsertWorkflowSearchAttributesEventAttributes.searchAttributes?.indexedFields?.DbOpsStage;
      const [v] = f ? await decodeAll([f]) as any[] : [];
      const stage = Array.isArray(v) ? v[0] : v;
      if (stage) { derived.stages.push({ at, stage }); events.push({ at, component: 'temporal', type: 'stage', title: `Stage: ${String(stage).replaceAll('_', ' ').toLowerCase()}`, outcome: 'info', source: 'temporal-history', correlatedBy: 'workflow', detail: { stage } }); }
    } else if (e.activityTaskScheduledEventAttributes) {
      const a = e.activityTaskScheduledEventAttributes;
      const type = a.activityType?.name ?? 'activity';
      const [input] = await decodeAll(a.input?.payloads ?? []) as any[];
      activities.set(a.activityId!, { activityId: a.activityId!, type, component: ACTIVITY_COMPONENT[type] ?? 'worker', scheduledAt: at, attempt: 0, outcome: 'scheduled', input, scheduledEventId: id });
      bySched.set(id, a.activityId!);
    } else if (e.activityTaskStartedEventAttributes) {
      const a = e.activityTaskStartedEventAttributes;
      const rec = activities.get(bySched.get(String(a.scheduledEventId))!);
      if (rec) {
        rec.startedAt = at; rec.attempt = a.attempt ?? 1;
        if (a.lastFailure) rec.lastFailure = (await failureOf(a.lastFailure))?.message;
      }
    } else if (e.activityTaskCompletedEventAttributes || e.activityTaskFailedEventAttributes || e.activityTaskTimedOutEventAttributes) {
      const a: any = e.activityTaskCompletedEventAttributes ?? e.activityTaskFailedEventAttributes ?? e.activityTaskTimedOutEventAttributes;
      const rec = activities.get(bySched.get(String(a.scheduledEventId))!);
      if (!rec) continue;
      rec.closedAt = at;
      if (e.activityTaskCompletedEventAttributes) {
        rec.outcome = 'completed';
        const [result] = await decodeAll(a.result?.payloads ?? []) as any[];
        activityEvents(rec, result, undefined, events, derived);
      } else {
        rec.outcome = e.activityTaskFailedEventAttributes ? 'failed' : 'timed_out';
        rec.failure = await failureOf(a.failure);
        activityEvents(rec, undefined, rec.failure, events, derived);
      }
    } else if (e.workflowTaskTimedOutEventAttributes) {
      events.push({ at, component: 'worker', type: 'workflow-task.timed_out', title: 'Workflow task timed out: no Worker completed it', outcome: 'timed_out', source: 'temporal-history', correlatedBy: 'workflow',
        detail: { timeoutType: String(e.workflowTaskTimedOutEventAttributes.timeoutType ?? '') } });
    } else if (e.workflowTaskFailedEventAttributes) {
      const f = await failureOf(e.workflowTaskFailedEventAttributes.failure);
      events.push({ at, component: 'worker', type: 'workflow-task.failed', title: 'Workflow task failed', outcome: 'failed', source: 'temporal-history', correlatedBy: 'workflow', detail: { message: f?.message } });
    } else if (e.workflowExecutionSignaledEventAttributes) {
      const a = e.workflowExecutionSignaledEventAttributes;
      const [s] = await decodeAll(a.input?.payloads ?? []) as any[];
      if (a.signalName === 'approve') {
        const cl = grantClaims(s?.grant);
        const rec = { at, kind: 'approve' as const, by: String(s?.approver ?? ''), grantIssuedAt: cl.iat ? new Date(cl.iat * 1000).toISOString() : undefined, grantExpiresAt: cl.exp ? new Date(cl.exp * 1000).toISOString() : undefined };
        derived.approvals.push(rec);
        events.push({ at, component: 'web', type: 'approval.signal', title: `Approval signal recorded (${rec.by})`, outcome: 'ok', source: 'temporal-history', correlatedBy: 'workflow',
          detail: { approver: rec.by, grantIssuedAt: rec.grantIssuedAt, grantExpiresAt: rec.grantExpiresAt, note: 'Temporal records a Signal whether or not a Worker is running.' } });
      } else if (a.signalName === 'reject') {
        derived.approvals.push({ at, kind: 'reject', by: String(s?.approver ?? ''), reason: s?.reason });
        events.push({ at, component: 'web', type: 'rejection.signal', title: `Rejection signal recorded (${s?.approver ?? ''})`, outcome: 'info', source: 'temporal-history', correlatedBy: 'workflow', detail: { approver: s?.approver, reason: s?.reason } });
      } else {
        events.push({ at, component: 'web', type: 'signal', title: `Signal ${a.signalName}`, outcome: 'info', source: 'temporal-history', correlatedBy: 'workflow' });
      }
    } else if (e.workflowExecutionCompletedEventAttributes) {
      const [result] = await decodeAll(e.workflowExecutionCompletedEventAttributes.result?.payloads ?? []) as any[];
      derived.final = result as DbOpsState;
      events.push({ at, component: 'temporal', type: 'workflow.completed', title: `Workflow closed: ${String(result?.stage ?? 'completed').replaceAll('_', ' ').toLowerCase()}`,
        outcome: result?.stage === 'COMPLETED' ? 'ok' : result?.stage === 'ACCESS_DENIED' ? 'denied' : 'info', source: 'temporal-history', correlatedBy: 'workflow', detail: { stage: result?.stage, error: result?.error } });
    } else if (e.workflowExecutionFailedEventAttributes || e.workflowExecutionTerminatedEventAttributes || e.workflowExecutionCanceledEventAttributes || e.workflowExecutionTimedOutEventAttributes) {
      const kind = e.workflowExecutionFailedEventAttributes ? 'failed' : e.workflowExecutionTerminatedEventAttributes ? 'terminated' : e.workflowExecutionCanceledEventAttributes ? 'cancelled' : 'timed out';
      events.push({ at, component: 'temporal', type: `workflow.${kind.replace(' ', '_')}`, title: `Workflow ${kind}`, outcome: 'failed', source: 'temporal-history', correlatedBy: 'workflow' });
    }
  }

  // Activities still running: their Started event is written only when the attempt ends, so read them from describe.
  for (const p of (desc.raw.pendingActivities ?? []) as any[]) {
    const rec = activities.get(String(p.activityId));
    const lastFailure = p.lastFailure ? (await failureOf(p.lastFailure))?.message : undefined;
    if (rec) { rec.outcome = 'running'; rec.attempt = p.attempt ?? rec.attempt; rec.lastFailure = lastFailure; rec.startedAt = iso(p.lastStartedTime) ?? rec.startedAt; }
    const state = String(p.state ?? '');
    events.push({ at: iso(p.lastStartedTime) ?? rec?.scheduledAt ?? new Date().toISOString(), component: rec?.component ?? 'worker', type: 'activity.pending',
      title: `${rec ? titleOf(rec) : p.activityType?.name}: ${/SCHEDULED|1$/.test(state) ? 'waiting for a Worker' : 'running'}`, outcome: 'running', attempt: p.attempt, activityId: String(p.activityId), source: 'temporal-describe', correlatedBy: 'workflow',
      detail: { state: state.replace('PENDING_ACTIVITY_STATE_', '').toLowerCase(), attempt: p.attempt, maximumAttempts: p.maximumAttempts, ...(lastFailure ? { lastFailure } : {}), ...(p.lastWorkerIdentity ? { lastWorker: p.lastWorkerIdentity } : {}) } });
  }

  let live: Execution['live'];
  if (derived.final) live = { ok: true, state: derived.final };
  else if (desc.status.name !== 'RUNNING') live = { ok: false, reason: `The Workflow is ${desc.status.name.toLowerCase()}.` };
  else if (opts.query === false) live = { ok: false, reason: 'not queried' };
  else {
    try {
      const state = await Promise.race([h.query<DbOpsState>('getState'), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
      live = { ok: true, state };
    } catch { live = { ok: false, reason: 'No Worker answered the state query. Queries run Workflow code, so they need a Worker; the Workflow itself is unaffected.' }; }
  }

  return {
    workflowId, runId: desc.runId, status: desc.status.name, stage: (desc.searchAttributes?.DbOpsStage as string[] | undefined)?.[0] ?? null,
    startTime: desc.startTime.toISOString(), closeTime: desc.closeTime?.toISOString() ?? null, historyLength: desc.historyLength,
    activities: [...activities.values()].map(({ input: _i, scheduledEventId: _s, ...r }) => r), events: events.sort((a, b) => a.at.localeCompare(b.at)), derived: scrub(derived), live: live.ok ? { ok: true, state: scrub(live.state) } : live,
    temporalUi: `${config.temporalUi}/namespaces/${config.temporalNamespace}/workflows/${workflowId}`,
  };
}

function titleOf(rec: { type: string; input?: any }) {
  if (rec.type === 'inspect-callTool') return `MCP tool ${rec.input?.name ?? ''}`;
  return ACTIVITY_TITLE[rec.type] ?? rec.type;
}

function activityEvents(rec: ActivityRecord & { input?: any }, result: any, failure: { type?: string; message: string } | undefined, events: ExecEvent[], d: Derived) {
  const base = { component: rec.component, activityId: rec.activityId, attempt: rec.attempt, source: 'temporal-history' as const, correlatedBy: 'workflow' as const };
  if (rec.attempt > 1 && rec.startedAt) {
    events.push({ ...base, at: rec.startedAt, type: 'activity.retried', title: `${titleOf(rec)}: attempt ${rec.attempt}`, outcome: 'retried', detail: { attempt: rec.attempt, previousFailure: rec.lastFailure ?? 'not recorded' } });
  }
  let detail: Record<string, unknown> = {};
  if (rec.type === 'invokeModel') {
    detail = { modelId: rec.input?.modelId, ...modelOutput(result), structuredOutput: Boolean(rec.input?.options?.responseFormat) };
    if (rec.input?.options?.responseFormat && result) { const j = parseJson((result.content ?? []).find((c: any) => c.type === 'text')?.text); if (j) d.diagnosis = j; }
  } else if (rec.type === 'inspect-callTool') detail = { tool: rec.input?.name, input: rec.input?.input, ...(result ? toolResultText(result) : {}) };
  else if (rec.type === 'measureQuery') { d.baseline = result; detail = result ? { median_ms: result.execution_ms?.median, uses_index: result.uses_index, plan: result.node_types } : {}; }
  else if (rec.type === 'proposeRemediation') { d.proposal = result; detail = result ? { operation: result.operation, operationId: result.operationId, digest: result.digest } : {}; }
  else if (rec.type === 'revalidateAccess') { d.revalidation = failure ? { ok: false, failure } : { ok: true, value: result }; detail = result ?? {}; }
  else if (rec.type === 'applyRemediation') { d.application = failure ? { ok: false, failure } : { ok: true, value: result }; detail = result ? { status: result.status, attempt: result.attempt, operationId: result.operationId, lease: result.lease } : {}; }
  else if (rec.type === 'getOperationStatus') { d.operationStatus = result; detail = result ?? {}; }
  else if (rec.type === 'verifyRemediation') { d.verification = result; detail = result ? { median_ms: result.execution_ms?.median, uses_index: result.uses_index, speedup: result.speedup } : {}; }
  const outcome: Outcome = failure ? (rec.outcome === 'timed_out' ? 'timed_out' : (['AccessDenied', 'Forbidden', 'Unauthorized', 'ApprovalInvalid'].includes(failure.type ?? '') ? 'denied' : 'failed')) : 'ok';
  events.push({ ...base, at: rec.closedAt!, type: `activity.${rec.outcome}`, title: `${titleOf(rec)}${failure ? `: ${outcome === 'denied' ? 'denied' : rec.outcome.replace('_', ' ')}` : ''}`, outcome,
    detail: { ...scrub(detail), ...(failure ? { failure } : {}) } });
}

/** Worker availability as Temporal sees it: pollers on the task queue. Separate from Workflow state. */
export async function workerAvailability() {
  const c = await temporal();
  const out: Record<string, { pollers: number; lastPollAt: string | null }> = {};
  for (const [name, type] of [['workflow', 1], ['activity', 2]] as const) {
    const r = await c.workflowService.describeTaskQueue({ namespace: config.temporalNamespace, taskQueue: { name: TASK_QUEUE, kind: 1 }, taskQueueType: type });
    const times = (r.pollers ?? []).map((p) => iso(p.lastAccessTime)).filter(Boolean) as string[];
    out[name] = { pollers: r.pollers?.length ?? 0, lastPollAt: times.sort().at(-1) ?? null };
  }
  return { observedAt: new Date().toISOString(), ...out };
}

/** The proposal awaiting approval, read from Event History when no Worker can answer a query. */
export async function proposalFromHistory(workflowId: string) {
  const x = await readExecution(workflowId, { query: false });
  if (!x) return undefined;
  return { runId: x.runId, status: x.status, stage: x.stage, requestedBy: x.derived.input?.requestedBy, proposal: x.derived.proposal, decided: x.derived.approvals.length > 0 };
}
