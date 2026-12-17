'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ExecEvent } from '@/lib/execution';
import { StageBadge, StagePath } from './Stage';
import { scenarioById, SCENARIOS, type ExecutionView, type LabState, type Obs, type Verdict } from './scenarios';

type Worker = { observedAt: string; workflow: { pollers: number; lastPollAt: string | null }; activity: { pollers: number; lastPollAt: string | null } };
type LabAction = { name: string; title: string; group: string; confirm: boolean };
type LabResp = { labMode: boolean; canOperate?: boolean; state?: LabState; actions?: LabAction[]; error?: string };
type Props = { workflowId: string; me: string; canApprove: boolean; scenarioId?: string };

const TERMINAL = ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED', 'CANCELLED'];
const clock = (iso?: string | null) => (iso ? `${new Date(iso).toLocaleTimeString('en-GB', { hour12: false })}.${iso.slice(20, 23)}` : '—');
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour12: false }) : '—');
const ago = (iso: string | null | undefined, now: number) => (iso ? `${Math.max(0, Math.round((now - Date.parse(iso)) / 1000))} s ago` : 'never');
const dur = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

async function getJson(url: string) { const r = await fetch(url, { cache: 'no-store' }); const j = await r.json().catch(() => ({})); return { ok: r.ok, status: r.status, j }; }

export function Playground({ workflowId, me, canApprove, scenarioId }: Props) {
  const [x, setX] = useState<ExecutionView | null>(null);
  const [worker, setWorker] = useState<Worker | null>(null);
  const [lab, setLab] = useState<LabResp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const scenario = scenarioById(scenarioId);

  const load = useCallback(async () => {
    const [a, b, c] = await Promise.all([getJson(`/api/runs/${workflowId}/execution`), getJson('/api/worker'), getJson('/api/lab/state')]);
    if (a.ok) { setX(a.j); setError(null); } else setError(a.j.error ?? `HTTP ${a.status}`);
    if (b.ok) setWorker(b.j);
    if (c.ok) setLab(c.j);
  }, [workflowId]);
  // Polling, not a stream: each refresh rebuilds the view from Temporal and lab-admin, so a dropped
  // connection loses nothing and the page needs no extra infrastructure.
  useEffect(() => { load(); const i = setInterval(load, 2000); return () => clearInterval(i); }, [load]);
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);

  if (error && !x) return <div className="banner bad">{error}</div>;
  if (!x) return <p className="muted">Loading…</p>;
  const labState = lab?.state ?? null;
  const obs: Obs = { x, lab: labState, now };
  const stage = x.derived.final?.stage ?? (x.live.ok ? x.live.state.stage : x.stage) ?? 'SUBMITTED';
  const reached = [...new Set(x.derived.stages.map((s) => s.stage))];

  return (
    <div className="pg">
      {error && <div className="banner warn">Last refresh failed: {error}. Showing the previous view.</div>}
      <Overview x={x} stage={stage} worker={worker} lab={lab} now={now} scenario={scenario.title} />
      <StagePath stage={stage} reached={reached} />
      <div className="pg-grid">
        <div className="pg-col">
          <ScenarioPanel obs={obs} scenarioId={scenario.id} workflowId={workflowId} canOperate={Boolean(lab?.canOperate)} labMode={Boolean(lab?.labMode)} onDone={load} />
        </div>
        <div className="pg-col pg-main">
          {stage === 'WAITING_FOR_APPROVAL' && !x.derived.approvals.length && <Approval x={x} me={me} canApprove={canApprove} onDone={load} />}
          <Timeline events={x.events} lab={x.lab} />
        </div>
        <div className="pg-col">
          <Controls x={x} lab={lab} worker={worker} now={now} onDone={load} />
        </div>
      </div>
      <Evidence x={x} />
    </div>
  );
}

// ---- A. Execution overview -------------------------------------------------------------------------

function Overview({ x, stage, worker, lab, now, scenario }: { x: ExecutionView; stage: string; worker: Worker | null; lab: LabResp | null; now: number; scenario: string }) {
  const end = x.closeTime ? Date.parse(x.closeTime) : now;
  const provider = lab?.state?.workerContainer.modelProvider ?? null;
  const modelId = x.derived.input?.modelId ?? (x.live.ok ? x.live.state.modelId : 'agent');
  const scripted = provider === 'mock' || String(modelId).startsWith('scripted');
  const container = lab?.state?.workerContainer.running;
  const recentPoll = worker?.workflow.lastPollAt ? now - Date.parse(worker.workflow.lastPollAt) < 70_000 : false;
  const workerText = container === true ? 'running' : container === false ? 'stopped' : recentPoll ? 'polling' : worker ? 'no recent polls' : 'unknown';
  const workerCls = container === true || (container == null && recentPoll) ? 'ok' : container === false ? 'bad' : 'warn';
  return (
    <section className="ov">
      <div className="ov-req"><span className="lbl">Agent request</span><span>{x.derived.input?.request ?? '—'}</span></div>
      <div className="ov-grid">
        <div><span className="lbl">Workflow</span><span className="mono">{x.workflowId}</span><span className="mono muted">run {x.runId.slice(0, 18)}…</span></div>
        <div><span className="lbl">Workflow state</span><span className="row"><StageBadge stage={stage} /><span className="muted">Temporal: {x.status.toLowerCase()}</span></span></div>
        <div><span className="lbl">Elapsed</span><span className="mono">{dur(end - Date.parse(x.startTime))}</span><span className="muted">started {hm(x.startTime)}</span></div>
        <div><span className="lbl">Worker</span><span className="row"><span className={`badge ${workerCls}`}>{workerText}</span>{container != null && <span className="muted">container</span>}</span>
          <span className="muted">{worker ? `${worker.workflow.pollers} workflow and ${worker.activity.pollers} activity pollers · last poll ${ago(worker.workflow.lastPollAt, now)}` : 'pollers unknown'}</span></div>
        <div><span className="lbl">Model</span><span className="mono">{modelId}</span><span className="muted">{provider ? `${provider} · ${scripted ? 'scripted (no LLM call)' : 'real model'}` : 'provider not observable without lab mode'}</span></div>
        <div><span className="lbl">Scenario</span><span>{scenario}</span><a href={x.temporalUi} target="_blank" rel="noreferrer">Open in Temporal UI</a></div>
      </div>
      <p className="ov-note">Workflow state comes from Temporal. Worker availability is separate: a stopped Worker pauses progress; it does not fail the Workflow.{!x.live.ok && x.status === 'RUNNING' ? ' No Worker is answering queries right now, so this view is built from Event History.' : ''}</p>
    </section>
  );
}

// ---- B. Execution timeline -------------------------------------------------------------------------

const CATS = ['reasoning', 'tools', 'identity', 'credentials', 'database', 'durable', 'human', 'operator'] as const;
type Cat = (typeof CATS)[number];
function cat(e: ExecEvent): Cat {
  if (e.component === 'operator') return 'operator';
  if (e.component === 'model') return 'reasoning';
  if (e.component === 'web') return 'human';
  if (e.type.startsWith('oauth.') || e.type === 'vault.login' || e.type === 'vault.capabilities' || e.type === 'auth.denied' || (e.type.startsWith('activity.') && e.title.startsWith('Authorisation'))) return 'identity';
  if (e.type.includes('credential') || e.type.startsWith('vault.lease')) return 'credentials';
  if (e.component === 'postgres' || e.type.startsWith('operation.') || (e.type.startsWith('activity.') && e.title.startsWith('Remediation applied'))) return 'database';
  if (e.component === 'mcp-inspect' || e.component === 'mcp-remediate') return 'tools';
  return 'durable';
}
const NOISE = new Set(['oauth.token.reused', 'tool.invoked', 'tool.completed']);
const MARK: Record<string, string> = { ok: '✓', denied: '⊘', failed: '✕', retried: '↻', timed_out: '⧗', running: '…', info: '·' };

function Timeline({ events, lab }: { events: ExecEvent[]; lab: ExecutionView['lab'] }) {
  const [hidden, setHidden] = useState<Set<Cat>>(new Set());
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const shown = events.map((e, i) => ({ e, i, c: cat(e) })).filter(({ e, c }) => !hidden.has(c) && (all || !NOISE.has(e.type)));
  const noise = events.filter((e) => NOISE.has(e.type)).length;
  // Keep the newest event in view while the reader is at the bottom; leave the scroll alone otherwise.
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => { const el = list.current; if (el && pinned.current) el.scrollTop = el.scrollHeight; }, [shown.length]);
  return (
    <section className="panel">
      <div className="panel-h"><h2>Execution timeline</h2><span className="muted">{shown.length} of {events.length} events</span></div>
      <div className="chips">
        {CATS.map((c) => <button key={c} className={`chip c-${c} ${hidden.has(c) ? 'off' : ''}`} onClick={() => { const n = new Set(hidden); n.has(c) ? n.delete(c) : n.add(c); setHidden(n); }}>{c}</button>)}
        <label className="muted chk"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> show {noise} low-level events</label>
      </div>
      {!lab.available && <p className="source">{lab.reason ?? 'Infrastructure events unavailable.'} Temporal history is still shown.</p>}
      <ol className="tl" ref={list} onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {shown.map(({ e, i, c }) => (
          <li key={i} className={`tl-row c-${c} ${open === i ? 'open' : ''}`}>
            <button className="tl-line" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
              <span className="tl-t">{clock(e.at)}</span>
              <span className="tl-c">{e.component}</span>
              <span className="tl-title">{e.title}</span>
              <span className="tl-a">{e.attempt && e.attempt > 1 ? `attempt ${e.attempt}` : ''}</span>
              <span className={`tl-o o-${e.outcome ?? 'info'}`} title={e.outcome}>{MARK[e.outcome ?? 'info']}</span>
            </button>
            {open === i && (
              <div className="tl-d">
                <dl className="kv">
                  <dt>Source</dt><dd>{e.source}{e.correlatedBy === 'time' ? ' · joined to this run by time (within 2 s of its MCP requests), not by Workflow ID' : ''}</dd>
                  {e.correlation && <><dt>Correlation</dt><dd className="mono">{e.correlation}</dd></>}
                  {e.activityId && <><dt>Activity</dt><dd className="mono">id {e.activityId}{e.attempt ? ` · attempt ${e.attempt}` : ''}</dd></>}
                  {Object.entries(e.detail ?? {}).map(([k, v]) => <Fragment k={k} v={v} key={k} />)}
                </dl>
                {e.component === 'model' && <p className="source">Observable model output as returned by the provider. Hidden reasoning is not recorded or shown.</p>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
function Fragment({ k, v }: { k: string; v: unknown }) {
  return <><dt>{k}</dt><dd className={typeof v === 'object' ? '' : 'mono'}>{typeof v === 'object' ? <pre className="mini">{JSON.stringify(v, null, 2)}</pre> : String(v)}</dd></>;
}

// ---- D and E. Security state and failure injection -------------------------------------------------

type ActState = { status: 'pending' | 'succeeded' | 'failed'; at: string; detail?: string };
function Controls({ x, lab, worker, now, onDone }: { x: ExecutionView; lab: LabResp | null; worker: Worker | null; now: number; onDone: () => void }) {
  const [acts, setActs] = useState<Record<string, ActState>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const [reset, setReset] = useState<{ status: string; steps?: { step: string; ok: boolean; detail?: string }[] } | null>(null);
  const s = lab?.state;
  const operate = Boolean(lab?.canOperate && s);
  const titles = useMemo(() => Object.fromEntries((lab?.actions ?? []).map((a) => [a.name, a])), [lab?.actions]);

  async function run(name: string) {
    setConfirming(null);
    setActs((p) => ({ ...p, [name]: { status: 'pending', at: new Date().toISOString() } }));
    const r = await fetch('/api/lab/actions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: name, confirm: true }) });
    const j = await r.json().catch(() => ({}));
    setActs((p) => ({ ...p, [name]: { status: r.ok && j.outcome === 'succeeded' ? 'succeeded' : 'failed', at: new Date().toISOString(), detail: j.detail ?? j.error } }));
    onDone();
  }
  async function doReset() {
    setConfirming(null); setReset({ status: 'pending' });
    const r = await fetch('/api/lab/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
    const j = await r.json().catch(() => ({}));
    setReset({ status: r.ok ? 'succeeded' : 'failed', steps: j.steps }); onDone();
  }
  const btn = (name: string, label: string, disabled = false) => {
    const a = titles[name]; const st = acts[name];
    if (!operate || !a) return null;
    if (confirming === name) return <span className="confirm"><span>{a.title}?</span><button className="danger" onClick={() => run(name)}>Confirm</button><button onClick={() => setConfirming(null)}>Cancel</button></span>;
    return <button className="act" disabled={disabled || st?.status === 'pending'} title={a.title} onClick={() => (a.confirm ? setConfirming(name) : run(name))}>{st?.status === 'pending' ? 'Running…' : label}</button>;
  };
  const status = (...names: string[]) => names.map((n) => acts[n] && <span key={n} className={`act-s ${acts[n].status}`}>{titles[n]?.title}: {acts[n].status}{acts[n].detail ? ` (${acts[n].detail})` : ''}</span>);

  // Cached OAuth token: observed from the Worker's log (metadata only), discarded if the Worker restarted.
  const lastStart = x.events.filter((e) => e.type === 'worker.started').at(-1)?.at;
  const tok = x.events.filter((e) => e.type === 'oauth.token.obtained' || e.type === 'oauth.token.reused').at(-1);
  const tokExp = (tok?.detail as any)?.expiresAt as string | undefined;
  const tokenText = !x.lab.available ? 'unknown (needs lab mode)' : !tok ? 'none observed for this run'
    : lastStart && lastStart > tok.at ? 'discarded: the Worker restarted since' : tokExp && Date.parse(tokExp) > now ? `held in memory, ${Math.round((Date.parse(tokExp) - now) / 1000)} s left (${(tok.detail as any).scope})` : `expired at ${hm(tokExp)}`;
  const grant = x.derived.approvals.filter((a) => a.kind === 'approve').at(-1);
  const grantText = !grant ? 'absent' : grant.grantExpiresAt && Date.parse(grant.grantExpiresAt) > now ? `valid, ${dur(Date.parse(grant.grantExpiresAt) - now)} left` : `expired at ${hm(grant.grantExpiresAt)}`;
  const db = x.lab.database;
  const opText = !db ? 'unknown' : db.ledgerRows > 0 ? `committed (${db.ledgerRows} ledger row${db.ledgerRows > 1 ? 's' : ''})` : 'not applied';
  const yes = (v: boolean | null | undefined, t: string, f: string) => (v == null ? <span className="badge">unknown</span> : <span className={`badge ${v ? 'ok' : 'bad'}`}>{v ? t : f}</span>);
  const leases = s ? Object.entries(s.databaseLeases).map(([k, v]) => `${k.replace('orders-', '')} ${v ?? '?'}`).join(' · ') : '';
  const sessions = s ? Object.entries(s.databaseSessions).map(([k, v]) => `${k.replace('orders-', '')} ${v ?? '?'}`).join(' · ') : '';

  return (
    <section className="panel">
      <div className="panel-h"><h2>Security controls</h2><span className="muted">{s ? `observed ${hm(s.observedAt)}` : ''}</span></div>
      {!lab?.labMode && <p className="source">Lab mode is off. Start the playground with <code>task lab</code> to observe and change infrastructure state.</p>}
      {lab?.labMode && lab.error && <div className="banner warn">{lab.error}</div>}
      {lab?.labMode && !lab.canOperate && <p className="source">You can see the state. Changing it needs the dbops-lab-operator role (bob).</p>}
      {s && (
        <table className="ctl">
          <tbody>
            <tr><th>Temporal Worker</th><td>{yes(s.workerContainer.running, 'running', 'stopped')}<div className="sub">{worker ? `${worker.workflow.pollers + worker.activity.pollers} pollers · last poll ${ago(worker.workflow.lastPollAt, now)}` : ''}</div></td>
              <td className="acts">{btn('worker.stop', 'Stop', s.workerContainer.running === false)}{btn('worker.start', 'Start', s.workerContainer.running === true)}</td></tr>
            <tr><th>Worker OAuth client</th><td>{yes(s.workerOAuthClient.enabled, 'enabled', 'disabled')}</td><td className="acts">{btn('keycloak.worker.disable', 'Disable', s.workerOAuthClient.enabled === false)}{btn('keycloak.worker.enable', 'Enable', s.workerOAuthClient.enabled === true)}</td></tr>
            <tr><th>Cached OAuth token</th><td colSpan={2}><span className="sub">{tokenText}</span></td></tr>
            <tr><th>Approver role (bob)</th><td>{yes(s.approverRole.assigned, 'assigned', 'removed')}</td><td className="acts">{btn('keycloak.approver.remove', 'Remove', s.approverRole.assigned === false)}{btn('keycloak.approver.restore', 'Restore', s.approverRole.assigned === true)}</td></tr>
            <tr><th>Approval grant</th><td colSpan={2}><span className="sub">{grantText}{grant && s.approverRole.assigned === false ? ' · issued before the role was removed' : ''}</span></td></tr>
            <tr><th>Vault remediation policy</th><td>{yes(s.vaultRemediatePolicy.allowsCredentials, 'allowed', 'denied')}</td><td className="acts">{btn('vault.remediate.deny', 'Remove', s.vaultRemediatePolicy.allowsCredentials === false)}{btn('vault.remediate.restore', 'Restore', s.vaultRemediatePolicy.allowsCredentials === true)}</td></tr>
            <tr><th>Database leases</th><td><span className="sub">{leases}</span></td><td className="acts">{btn('vault.leases.revoke', 'Revoke all')}</td></tr>
            <tr><th>Database sessions</th><td colSpan={2}><span className="sub">{sessions} (Vault-issued users in pg_stat_activity)</span></td></tr>
            <tr><th>Transit encryption</th><td>{yes(s.transit.allowed, 'available', 'denied')}<div className="sub">Worker codec: {s.workerContainer.payloadCodec ?? 'unknown'}</div></td><td className="acts">{btn('vault.transit.deny', 'Deny', s.transit.allowed === false)}{btn('vault.transit.restore', 'Restore', s.transit.allowed === true)}</td></tr>
            <tr><th>Table metadata</th><td>{s.tableMetadata.injected ? <span className="badge bad">injected</span> : s.tableMetadata.clean ? <span className="badge ok">clean</span> : <span className="badge">unknown</span>}</td><td className="acts">{btn('db.comment.inject', 'Inject', s.tableMetadata.injected === true)}{btn('db.comment.restore', 'Restore', s.tableMetadata.clean === true)}</td></tr>
            <tr><th>Crash after commit</th><td>{s.faults.crashAfterCommit ? <span className="badge warn">armed</span> : <span className="badge">off</span>}</td><td className="acts">{btn('worker.crash-after-commit.arm', 'Arm', s.faults.crashAfterCommit)}{btn('worker.crash-after-commit.disarm', 'Disarm', !s.faults.crashAfterCommit)}</td></tr>
            <tr><th>Database operation</th><td colSpan={2}><span className="sub">{opText}{db?.labIndexes.length ? ` · index ${db.labIndexes.join(', ')}` : ''}</span></td></tr>
          </tbody>
        </table>
      )}
      <div className="act-log">{status(...Object.keys(acts))}</div>
      {operate && (
        <div className="reset">
          {confirming === 'reset' ? <span className="confirm"><span>Reset the disposable lab (policies, Keycloak client and role, faults, metadata, lab indexes, ledger, Worker)? Workflows and histories are kept.</span><button className="danger" onClick={doReset}>Confirm reset</button><button onClick={() => setConfirming(null)}>Cancel</button></span>
            : <button onClick={() => setConfirming('reset')} disabled={reset?.status === 'pending'}>{reset?.status === 'pending' ? 'Resetting…' : 'Reset lab'}</button>}
          {reset?.steps && <ul className="reset-steps">{reset.steps.map((r) => <li key={r.step} className={r.ok ? 'ok' : 'bad'}>{r.ok ? '✓' : '✕'} {r.step}{r.detail ? `: ${r.detail}` : ''}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}

// ---- Guided scenario and outcome -------------------------------------------------------------------

function ScenarioPanel({ obs, scenarioId, workflowId, canOperate, labMode, onDone }: { obs: Obs; scenarioId: string; workflowId: string; canOperate: boolean; labMode: boolean; onDone: () => void }) {
  const sc = scenarioById(scenarioId);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const firstOpen = sc.steps?.findIndex((st) => !st.done(obs)) ?? -1;
  async function act(name: string) {
    setConfirm(null); setBusy(name); setMsg(null);
    const r = await fetch('/api/lab/actions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: name, confirm: true }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? null : `${name}: ${j.detail ?? j.error ?? r.status}`); setBusy(null); onDone();
  }
  const result = sc.assess?.(obs);
  return (
    <section className="panel">
      <div className="panel-h sc-head"><h2>Guided scenario</h2>
        <select value={sc.id} aria-label="Scenario" onChange={(e) => { const u = new URL(location.href); u.searchParams.set('scenario', e.target.value); location.href = u.toString(); }}>
          {SCENARIOS.map((s) => <option key={s.id} value={s.id}>{s.number}. {s.title}{s.steps ? '' : ' (manual)'}</option>)}
        </select>
      </div>
      <h3>{sc.title}</h3>
      <p className="sc-sum">{sc.summary}</p>
      <div className="sc-meta"><span className="lbl">Components</span> {sc.components.join(' · ')} · <a href={sc.doc}>experiment write-up</a></div>
      {sc.steps ? (
        <ol className="steps">
          {sc.steps.map((st, i) => {
            const done = st.done(obs);
            const cls = done ? 'done' : i === firstOpen ? 'now' : '';
            return (
              <li key={i} className={cls}>
                <span className="st-mark">{done ? '✓' : i + 1}</span>
                <div>
                  <div className="st-title">{st.title}</div>
                  {i === firstOpen && <div className="st-how">{st.how}</div>}
                  {i === firstOpen && st.action && (!(labMode && canOperate) ? <div className="st-how muted">Needs lab mode and the lab-operator role (bob).</div>
                    : confirm === st.action ? <span className="confirm sm-c"><span>This changes the real local stack.</span><button className="danger" onClick={() => act(st.action!)}>Confirm</button><button onClick={() => setConfirm(null)}>Cancel</button></span>
                    : <button className="primary sm" disabled={busy !== null} onClick={() => setConfirm(st.action!)}>{busy === st.action ? 'Running…' : st.title}</button>)}
                  {i === firstOpen && st.approve && <div className="st-how muted">Use the approval panel in the middle column.</div>}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <>
          <p className="source">Not guided yet. Use the security controls on the right and read the result in the timeline. Expected:</p>
          <ul className="exp">{sc.expected.map((e) => <li key={e}>{e}</li>)}</ul>
        </>
      )}
      {msg && <div className="banner bad">{msg}</div>}
      {result && <Outcome expected={sc.expected} r={result} />}
      <p className="source mono">{workflowId}</p>
    </section>
  );
}

const VERDICT: Record<Verdict, string> = { pass: 'held', fail: 'did not hold', inconclusive: 'inconclusive' };
function Outcome({ expected, r }: { expected: string[]; r: NonNullable<ReturnType<NonNullable<ReturnType<typeof scenarioById>['assess']>>> }) {
  const counts = r.assertions.reduce((a, x) => ({ ...a, [x.verdict]: (a[x.verdict] ?? 0) + 1 }), {} as Record<string, number>);
  return (
    <div className="outcome">
      <h3>Outcome <span className="muted">{counts.pass ?? 0} held · {counts.fail ?? 0} did not · {counts.inconclusive ?? 0} inconclusive</span></h3>
      <div className="lbl">Expected</div>
      <ul className="exp">{expected.map((e) => <li key={e}>{e}</li>)}</ul>
      <div className="lbl">Observed</div>
      <ul className="asserts">
        {r.assertions.map((a) => (
          <li key={a.claim} className={`v-${a.verdict}`}>
            <div><span className={`badge ${a.verdict === 'pass' ? 'ok' : a.verdict === 'fail' ? 'bad' : ''}`}>{VERDICT[a.verdict]}</span> {a.claim}</div>
            <div className="sub">{a.observed}</div>
            <div className="sub ev">Evidence: {a.evidence.join('; ')}</div>
          </li>
        ))}
      </ul>
      <div className="lbl">Enforced by</div>
      <ul className="exp">{r.enforcedBy.map((e) => <li key={e}>{e}</li>)}</ul>
      <div className="lbl">Limitation exposed</div>
      <p className="sub">{r.limitation}</p>
    </div>
  );
}

// ---- F. Approval -----------------------------------------------------------------------------------

function Approval({ x, me, canApprove, onDone }: { x: ExecutionView; me: string; canApprove: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const p = x.derived.proposal;
  const requestedBy = x.derived.input?.requestedBy;
  const act = async (kind: 'approve' | 'reject') => {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/runs/${x.workflowId}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? (kind === 'approve' ? `Approval sent (proposal read from ${j.proposalReadFrom === 'event-history' ? 'Event History: no Worker is running' : 'the Workflow'}). The Workflow revalidates access before applying.` : 'Rejection sent.') : j.error);
    setBusy(false); onDone();
  };
  return (
    <section className="panel approval">
      <div className="panel-h"><h2>Human approval</h2><span className="badge warn">waiting</span></div>
      {p && (
        <div className="ap-grid">
          <div><span className="lbl">Exact operation</span><span className="mono">CREATE INDEX ON {p.operation.table} ({p.operation.columns.join(', ')})</span></div>
          <div><span className="lbl">Operation ID</span><span className="mono">{p.operationId.slice(0, 24)}…</span></div>
          <div><span className="lbl">Digest</span><span className="mono">{p.digest.slice(0, 24)}…</span></div>
          <div><span className="lbl">Measured plan</span><span className="mono">{x.derived.baseline ? `${x.derived.baseline.node_types.join(' → ')} · median ${x.derived.baseline.execution_ms.median} ms` : '—'}</span></div>
        </div>
      )}
      <p className="source">The grant you sign is bound to this Workflow, this run, this operation ID and digest. It expires after the configured TTL. The Workflow and the remediate server check it again; Vault is asked again at use time.</p>
      {!canApprove ? <div className="banner info">Waiting for an approver (dbops-approver role). Sign in as bob.</div>
        : requestedBy === me ? <div className="banner info">You requested this run, so someone else must approve it. Sign in as bob.</div>
        : (
          <>
            <input placeholder="Reason (optional, recorded on rejection)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="primary" disabled={busy} onClick={() => act('approve')}>Approve</button>
              <button className="danger" disabled={busy} onClick={() => act('reject')}>Reject</button>
            </div>
          </>
        )}
      {msg && <p className="sub">{msg}</p>}
    </section>
  );
}

// ---- G. Evidence: measured vs model, and the database outcome ---------------------------------------

function Evidence({ x }: { x: ExecutionView }) {
  const d = x.derived;
  const diag = (d.diagnosis ?? (x.live.ok ? x.live.state.diagnosis : undefined)) as Record<string, any> | undefined;
  const apply = x.activities.filter((a) => a.type === 'applyRemediation');
  const app = d.application?.ok ? d.application.value : undefined;
  const db = x.lab.database;
  return (
    <div className="ev-grid">
      <section className="panel measured">
        <div className="panel-h"><h2>Measured by the tools</h2></div>
        <p className="source">EXPLAIN ANALYZE run by the inspect MCP server with short-lived read-only credentials. Not model output.</p>
        <Plan title="Before" p={d.baseline} />
        <Plan title="After" p={d.verification} extra={d.verification ? `${d.verification.improved ? 'improved' : 'not improved'} · ${d.verification.speedup.toFixed(1)}× faster` : undefined} />
      </section>
      <section className="panel model">
        <div className="panel-h"><h2>Model output</h2><span className="badge model">untrusted</span></div>
        <p className="source">Written by the model. It can be wrong or manipulated by data it read. Compare with the measurements.</p>
        {diag ? <dl className="kv"><dt>Summary</dt><dd>{String(diag.summary ?? '')}</dd><dt>Root cause</dt><dd>{String(diag.root_cause ?? '')}</dd><dt>Proposed</dt><dd className="mono">{diag.proposed_operation ? `${diag.proposed_operation.table} (${(diag.proposed_operation.columns ?? []).join(', ')})` : '—'}</dd><dt>Risk</dt><dd>{String(diag.risk ?? '')}</dd></dl> : <p className="muted">No diagnosis yet.</p>}
      </section>
      <section className="panel">
        <div className="panel-h"><h2>Database outcome</h2></div>
        <dl className="kv">
          <dt>Index exists</dt><dd>{db ? (db.labIndexes.length ? db.labIndexes.join(', ') : 'no') : 'unknown (needs lab mode)'}</dd>
          <dt>Ledger rows</dt><dd>{db ? `${db.ledgerRows} for this run` : 'unknown'}</dd>
          <dt>Apply attempts</dt><dd>{apply.length ? apply.map((a) => `attempt ${a.attempt}: ${a.outcome}`).join(' · ') : 'not run'}</dd>
          <dt>Result</dt><dd>{app ? `${app.status} by attempt ${app.attempt}${app.reconciled ? ' · reconciled from the ledger' : ''}` : d.application && !d.application.ok ? `${d.application.failure.type}: ${d.application.failure.message}` : '—'}</dd>
        </dl>
        <p className="source">An Activity can run more than once; the ledger shows how many changes were committed. Neither Temporal nor this lab claims exactly-once external effects.</p>
      </section>
    </div>
  );
}

function Plan({ title, p, extra }: { title: string; p?: { node_types: string[]; uses_index: boolean; execution_ms: { median: number; min: number; max: number }; runs?: number }; extra?: string }) {
  if (!p) return <div className="plan"><h3>{title}</h3><span className="muted">Not measured yet.</span></div>;
  return (
    <div className="plan">
      <h3>{title} <span className={`badge ${p.uses_index ? 'ok' : 'warn'}`}>{p.uses_index ? 'index scan' : 'no index'}</span></h3>
      <div className="mono muted">{p.node_types.join(' → ')}</div>
      <div>median {p.execution_ms.median} ms (min {p.execution_ms.min}, max {p.execution_ms.max})</div>
      {extra && <div><strong>{extra}</strong></div>}
    </div>
  );
}

export { TERMINAL };
