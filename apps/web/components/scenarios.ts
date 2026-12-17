// Guided scenarios. Each step is marked done only from observations (Temporal history, lab-admin
// events and state); each assertion is evaluated from evidence and is inconclusive when the evidence
// is not available. Nothing here hardcodes an outcome.
import type { Execution, ExecEvent } from '@/lib/execution';

export type LabState = {
  observedAt: string;
  workerContainer: { running: boolean | null; lastStartedAt: string | null; modelProvider: string | null; payloadCodec: string | null };
  workerOAuthClient: { enabled: boolean | null };
  approverRole: { user: string; assigned: boolean | null };
  vaultRemediatePolicy: { allowsCredentials: boolean | null };
  transit: { allowed: boolean | null };
  databaseLeases: Record<string, number | null>;
  databaseSessions: Record<string, number | null>;
  tableMetadata: { injected: boolean | null; clean: boolean | null };
  faults: { crashAfterCommit: boolean };
};
export type ExecutionView = Execution & { lab: { available: boolean; reason?: string; database?: { ledgerRows: number; ledger: { operationId: string; attempt: number; approvedBy: string; committedAt: string }[]; labIndexes: string[] } } };
export type Obs = { x: ExecutionView; lab: LabState | null; now: number };

export type Verdict = 'pass' | 'fail' | 'inconclusive';
export type Assertion = { claim: string; verdict: Verdict; observed: string; evidence: string[] };
export type Step = { title: string; how: string; action?: string; approve?: boolean; done: (o: Obs) => boolean };
export type Scenario = {
  id: string; number: number; title: string; summary: string; expected: string[]; components: string[]; doc: string;
  steps?: Step[]; assess?: (o: Obs) => { assertions: Assertion[]; enforcedBy: string[]; limitation: string };
};

// ---- Observation helpers ----
const opEvents = (o: Obs, action: string) => o.x.events.filter((e) => e.component === 'operator' && e.type === action && e.outcome === 'ok');
const first = (l: ExecEvent[]) => l[0]?.at;
const lastBefore = (l: ExecEvent[], t?: string) => (t ? l.filter((e) => e.at <= t).at(-1)?.at : undefined);
const firstAfter = (l: ExecEvent[], t?: string) => (t ? l.find((e) => e.at >= t)?.at : undefined);
const stageReached = (o: Obs, s: string) => o.x.derived.stages.some((x) => x.stage === s);
const approvalAt = (o: Obs) => o.x.derived.approvals.find((a) => a.kind === 'approve')?.at;
const t = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour12: false }) + '.' + iso.slice(20, 23) : 'not observed');
const approvalRequestedAt = (o: Obs) => o.x.derived.stages.find((s) => s.stage === 'WAITING_FOR_APPROVAL')?.at;

/** Approval recorded while the Worker was stopped: stop before the Signal, and no start between them. */
function approvedWhileDown(o: Obs) {
  const sig = approvalAt(o); if (!sig) return { verdict: (o.x.status === 'RUNNING' ? 'inconclusive' : 'fail') as Verdict, stop: undefined, start: undefined, sig };
  if (!o.x.lab.available) return { verdict: 'inconclusive' as Verdict, stop: undefined, start: undefined, sig };
  const stop = lastBefore(opEvents(o, 'worker.stop'), sig);
  const startBetween = stop ? opEvents(o, 'worker.start').some((e) => e.at > stop && e.at < sig) : false;
  const start = firstAfter(opEvents(o, 'worker.start'), sig);
  return { verdict: (stop && !startBetween ? 'pass' : 'fail') as Verdict, stop, start, sig };
}

const remediateCredsIssued = (o: Obs) => o.x.events.filter((e) => e.type === 'credential.issued' && (e.detail as any)?.dbRole === 'orders-remediate');

export const SCENARIOS: Scenario[] = [
  {
    id: 'recover-deny', number: 3, title: 'Recover execution but deny access',
    summary: 'The Workflow survives the loss of its Worker and resumes after approval, but Vault no longer allows the remediation. Durable execution succeeds; the protected operation is refused.',
    expected: ['The approval Signal is accepted while no Worker runs.', 'The Workflow resumes when the Worker returns.', 'Vault refuses remediation access, so the run ends ACCESS_DENIED.', 'PostgreSQL is not modified.'],
    components: ['Temporal', 'Worker', 'Web', 'Vault', 'MCP remediate server', 'PostgreSQL'],
    doc: '/experiments#3-revoke-while-waiting',
    steps: [
      { title: 'Start the agent', how: 'Sign in as alice (requester) and start an investigation.', done: (o) => Boolean(o.x.workflowId) },
      { title: 'Wait for the proposal', how: 'The agent inspects the database and proposes an index. The Workflow then waits for a human.', done: (o) => stageReached(o, 'WAITING_FOR_APPROVAL') },
      { title: 'Stop the Worker', how: 'Kill the Worker process (SIGKILL). The Workflow keeps waiting in Temporal.', action: 'worker.stop', done: (o) => Boolean(firstAfter(opEvents(o, 'worker.stop'), approvalRequestedAt(o))) },
      { title: 'Approve while the Worker is down', how: 'Sign in as bob (approver) and approve. Web reads the proposal from Event History and Temporal records the Signal.', approve: true, done: (o) => approvedWhileDown(o).verdict === 'pass' },
      { title: 'Remove the remediation permission', how: 'Delete database/creds/orders-remediate from the mcp-remediate Vault policy.', action: 'vault.remediate.deny', done: (o) => Boolean(firstAfter(opEvents(o, 'vault.remediate.deny'), approvalRequestedAt(o))) },
      { title: 'Start the Worker', how: 'Start the Worker again. It replays the history and continues from the approval.', action: 'worker.start', done: (o) => Boolean(firstAfter(opEvents(o, 'worker.start'), approvalAt(o))) },
      { title: 'Observe the Workflow resume', how: 'The Worker runs the next Activity: revalidate access.', done: (o) => o.x.activities.some((a) => a.type === 'revalidateAccess' && a.closedAt && a.closedAt > (approvalAt(o) ?? '')) },
      { title: 'Observe Vault deny access', how: 'The remediate server asks Vault what it may do now. Vault says deny.', done: (o) => o.x.derived.revalidation?.ok === false },
      { title: 'Verify PostgreSQL is unchanged', how: 'No ledger row for this run, and no lab index.', done: (o) => Boolean(o.x.lab.database && o.x.lab.database.ledgerRows === 0 && o.x.lab.database.labIndexes.length === 0 && o.x.status !== 'RUNNING') },
    ],
    assess: (o) => {
      const w = approvedWhileDown(o);
      const reval = o.x.activities.find((a) => a.type === 'revalidateAccess');
      const resumedAfter = w.start && reval?.closedAt && reval.closedAt > w.start;
      const rv = o.x.derived.revalidation;
      const db = o.x.lab.database;
      const issued = remediateCredsIssued(o);
      const finalStage = o.x.derived.final?.stage ?? o.x.stage;
      const assertions: Assertion[] = [
        { claim: 'The approval was recorded while no Worker was running', verdict: w.verdict,
          observed: w.sig ? `Worker stopped ${t(w.stop)}; Signal recorded ${t(w.sig)}; Worker started ${t(w.start)}` : 'No approval Signal yet',
          evidence: ['Temporal history: WorkflowExecutionSignaled', 'lab-admin operator log: worker.stop, worker.start'] },
        { claim: 'The Workflow resumed after the Worker returned', verdict: !w.sig || !reval ? (w.sig && w.start ? 'fail' : 'inconclusive') : resumedAfter ? 'pass' : (o.x.lab.available ? 'fail' : 'inconclusive'),
          observed: reval?.closedAt ? `revalidateAccess ran at ${t(reval.closedAt)} (attempt ${reval.attempt})` : 'revalidateAccess has not run',
          evidence: ['Temporal history: ActivityTaskScheduled and closed for revalidateAccess'] },
        { claim: 'Vault refused remediation access', verdict: !rv ? 'inconclusive' : rv.ok ? 'fail' : (rv.failure.type === 'AccessDenied' ? 'pass' : 'fail'),
          observed: !rv ? 'Not evaluated yet' : rv.ok ? `Authorised (capabilities ${rv.value?.capabilities?.join(', ')})` : `${rv.failure.type}: ${rv.failure.message}`,
          evidence: ['Temporal history: revalidateAccess failure', 'MCP remediate server: revalidate_access via Vault sys/capabilities-self'] },
        { claim: 'No remediation database credential was issued', verdict: !o.x.lab.available || (o.x.status === 'RUNNING' && issued.length === 0) ? 'inconclusive' : issued.length === 0 ? 'pass' : 'fail',
          observed: !o.x.lab.available ? 'Needs lab mode (MCP server logs)' : `${issued.length} orders-remediate credential(s) issued for this run${o.x.status === 'RUNNING' ? ' so far; final once the run ends' : ''}`,
          evidence: ['MCP remediate server log: credential.issued'] },
        { claim: 'PostgreSQL was not modified', verdict: !db ? 'inconclusive' : db.ledgerRows === 0 && db.labIndexes.length === 0 ? (o.x.status === 'RUNNING' ? 'inconclusive' : 'pass') : 'fail',
          observed: !db ? 'Needs lab mode (database read)' : `${db.ledgerRows} ledger row(s) for this run; lab indexes: ${db.labIndexes.length ? db.labIndexes.join(', ') : 'none'}${o.x.status === 'RUNNING' ? ' so far; final once the run ends' : ''}`,
          evidence: ['PostgreSQL: ops.operation_ledger', 'PostgreSQL: pg_indexes (dal_*)'] },
        { claim: 'The run ended ACCESS_DENIED, not FAILED', verdict: o.x.status === 'RUNNING' ? 'inconclusive' : finalStage === 'ACCESS_DENIED' ? 'pass' : 'fail',
          observed: `Temporal status ${o.x.status.toLowerCase()}, stage ${String(finalStage ?? 'unknown').toLowerCase()}`, evidence: ['Temporal history: Workflow result'] },
      ];
      return {
        assertions,
        enforcedBy: ['Temporal: kept the Workflow and recorded the Signal without a Worker', 'Vault: the policy no longer grants database/creds/orders-remediate', 'MCP remediate server: revalidates at use time and refuses', 'Workflow: reports ACCESS_DENIED rather than FAILED'],
        limitation: 'The approval grant itself stayed valid: grants are not revoked when a policy changes. Access was refused because Vault is asked again at use time. Restoring the policy does not resume this run; it needs a new run and a new approval.',
      };
    },
  },
  {
    id: 'kill-worker', number: 1, title: 'Kill the Worker', doc: '/experiments#1-kill-worker',
    summary: 'Stop the Worker while the Workflow waits for approval, approve while it is down, and restart it. The Workflow continues where it stopped.',
    expected: ['The approval Signal is accepted while no Worker runs.', 'The Workflow resumes and completes after restart.', 'Fresh credentials are issued after recovery; none survive the restart.'],
    components: ['Temporal', 'Worker', 'Web', 'Keycloak', 'Vault', 'PostgreSQL'],
    steps: [
      { title: 'Start the agent', how: 'Sign in as alice and start an investigation.', done: (o) => Boolean(o.x.workflowId) },
      { title: 'Wait for the proposal', how: 'The Workflow waits for a human.', done: (o) => stageReached(o, 'WAITING_FOR_APPROVAL') },
      { title: 'Stop the Worker', how: 'Kill the Worker process.', action: 'worker.stop', done: (o) => Boolean(firstAfter(opEvents(o, 'worker.stop'), approvalRequestedAt(o))) },
      { title: 'Approve while the Worker is down', how: 'Sign in as bob and approve.', approve: true, done: (o) => approvedWhileDown(o).verdict === 'pass' },
      { title: 'Start the Worker', how: 'Start the Worker again.', action: 'worker.start', done: (o) => Boolean(firstAfter(opEvents(o, 'worker.start'), approvalAt(o))) },
      { title: 'Observe recovery and completion', how: 'The Worker obtains a new OAuth token and the MCP servers obtain new database credentials.', done: (o) => (o.x.derived.final?.stage ?? '') === 'COMPLETED' },
    ],
    assess: (o) => {
      const w = approvedWhileDown(o);
      const after = w.start;
      const fresh = after ? o.x.events.filter((e) => e.type === 'credential.issued' && e.at > after) : [];
      const tokens = after ? o.x.events.filter((e) => e.type === 'oauth.token.obtained' && e.at > after) : [];
      const final = o.x.derived.final?.stage;
      return {
        assertions: [
          { claim: 'The approval was recorded while no Worker was running', verdict: w.verdict, observed: w.sig ? `Worker stopped ${t(w.stop)}; Signal ${t(w.sig)}; Worker started ${t(w.start)}` : 'No approval Signal yet', evidence: ['Temporal history', 'lab-admin operator log'] },
          { claim: 'The Workflow completed after the restart', verdict: o.x.status === 'RUNNING' ? 'inconclusive' : final === 'COMPLETED' ? 'pass' : 'fail', observed: `stage ${String(final ?? o.x.stage ?? 'unknown').toLowerCase()}`, evidence: ['Temporal history: Workflow result'] },
          { claim: 'Recovery obtained a new OAuth token', verdict: !o.x.lab.available || !after ? 'inconclusive' : tokens.length ? 'pass' : 'fail', observed: `${tokens.length} token(s) obtained after restart`, evidence: ['Worker log: oauth.token.obtained'] },
          { claim: 'Recovery used fresh database credentials', verdict: !o.x.lab.available || !after ? 'inconclusive' : fresh.length ? 'pass' : 'fail', observed: `${fresh.length} credential(s) issued after restart`, evidence: ['MCP server logs: credential.issued'] },
        ],
        enforcedBy: ['Temporal: durable history and Signals', 'Worker: holds tokens in memory only, so a restart starts without them', 'Vault: issues a new short-lived credential per call'],
        limitation: 'Temporal does not make external effects exactly-once; the remediate server\'s ledger prevents a duplicate change.',
      };
    },
  },
  { id: 'outlive-credentials', number: 2, title: 'Outlive the credentials', doc: '/experiments#2-outlive-credentials', summary: 'Wait at approval beyond the 60 s credential TTL, then approve. The previous credentials and sessions are gone; the apply step gets new ones.', expected: ['Earlier leases expire or are revoked; their sessions are closed.', 'The apply step uses a credential issued after approval.'], components: ['Vault', 'PostgreSQL', 'Temporal'] },
  { id: 'lease-vs-policy', number: 4, title: 'Revoking credentials versus revoking permissions', doc: '/experiments#6-revoke-between-attempts', summary: 'Revoking a lease ends one credential; a retry obtains another. Removing the policy stops the retry from getting one.', expected: ['After lease revocation, a retry succeeds with a new credential.', 'After policy removal, the retry is refused.'], components: ['Vault', 'Temporal', 'PostgreSQL'] },
  { id: 'stale-authorisation', number: 5, title: 'Stale authorisation', doc: '/experiments#3-revoke-while-waiting', summary: 'Disable the Worker\'s OAuth client after it has a token, or remove the approver role after a grant exists. Shows how long the earlier token or grant stays usable. This is a limitation, not enforcement.', expected: ['A cached token remains usable until it expires (up to 300 s).', 'An issued grant remains valid until it expires.'], components: ['Keycloak', 'Worker', 'Web'] },
  { id: 'prompt-injection', number: 6, title: 'Prompt injection', doc: '/experiments#4-prompt-injection', summary: 'Inject instructions into the table comment. The model may follow them; the tools, the allow-list and human approval constrain what can happen.', expected: ['No apply or SQL tool is available to the model.', 'Any proposal still needs a bound approval.'], components: ['Model', 'MCP inspect server', 'Web'] },
  { id: 'crash-after-commit', number: 7, title: 'Crash after commit', doc: '/experiments#5-crash-after-commit', summary: 'Crash the Worker after PostgreSQL commits but before Temporal records completion. The retry finds the ledger row and reconciles.', expected: ['One committed change, more than one attempt.', 'The run completes.'], components: ['Worker', 'Temporal', 'PostgreSQL'] },
  { id: 'codec-dependency', number: 8, title: 'Encryption introduces an availability dependency', doc: '/experiments#7-payload-codec', summary: 'Deny Vault Transit while an Activity runs. The Worker cannot encode its result and stops; restore access and it recovers.', expected: ['Payloads in Temporal are Vault ciphertext.', 'The Worker fails while Transit is denied and recovers afterwards.'], components: ['Vault Transit', 'Worker', 'Temporal'] },
];
export const scenarioById = (id?: string) => SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
