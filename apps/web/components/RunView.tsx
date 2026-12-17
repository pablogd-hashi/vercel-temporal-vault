'use client';
import { useCallback, useEffect, useState } from 'react';
import type { DbOpsState } from '@dal/workflows';
import { StageBadge, StagePath } from './Stage';

type View = { live: true; state: DbOpsState } | { live: false; workflowId: string; status: string; stage: string | null; reason: string };
const TERMINAL = ['COMPLETED', 'FAILED', 'ACCESS_DENIED', 'REJECTED', 'CANCELLED'];
const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('en-GB') : '');
const short = (h?: string) => (h ? `${h.slice(0, 12)}…` : '');

export function RunView({ workflowId, me, canApprove, temporalUi }: { workflowId: string; me: string; canApprove: boolean; temporalUi: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch(`/api/runs/${workflowId}`, { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok) { setError(j.error ?? `HTTP ${r.status}`); return; }
    setError(null); setView(j);
  }, [workflowId]);
  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (view?.live && TERMINAL.includes(view.state.stage)) return;
      load();
    }, 2000);
    return () => clearInterval(t);
  }, [load, view]);

  if (error && !view) return <div className="banner bad">{error}</div>;
  if (!view) return <p className="muted">Loading…</p>;
  if (!view.live) {
    return (
      <>
        <Header id={workflowId} stage={view.stage} temporalUi={temporalUi} />
        <div className="banner warn">{view.reason}</div>
        <p className="muted">Temporal status: {view.status.toLowerCase()}</p>
      </>
    );
  }
  const s = view.state;
  const reached = [...new Set(s.timeline.map((e) => e.stage).filter((x): x is NonNullable<typeof x> => Boolean(x)))] as string[];
  return (
    <>
      <Header id={workflowId} stage={s.stage} temporalUi={temporalUi} sub={`Requested by ${s.requestedBy} · model ${s.modelId}`} />
      {error && <div className="banner warn">Last refresh failed: {error}</div>}
      <StagePath stage={s.stage} reached={reached} />
      {s.error && <div className="banner bad"><strong>{s.error.code}</strong>: {s.error.message}</div>}
      {s.stage === 'WAITING_FOR_APPROVAL' && s.proposal && <Approval s={s} me={me} canApprove={canApprove} onDone={load} />}

      <div className="grid">
        <div className="card measured">
          <h2>Measured by the tools</h2>
          <p className="source">EXPLAIN ANALYZE run by the inspect MCP server with short-lived read-only credentials. Not model output.</p>
          {s.baseline ? <Plan title="Before" p={s.baseline} /> : <p className="muted">Not measured yet.</p>}
          {s.verification && <Plan title="After" p={s.verification} extra={`${s.verification.improved ? 'Improved' : 'Not improved'} · ${s.verification.speedup.toFixed(1)}× faster`} />}
        </div>
        <div className="card model">
          <h2>Model output <span className="badge model">untrusted</span></h2>
          <p className="source">Written by the model ({s.modelId}). It can be wrong or manipulated by data it read. Check it against the measurements.</p>
          {s.diagnosis ? (
            <dl className="kv">
              <dt>Summary</dt><dd>{s.diagnosis.summary}</dd>
              <dt>Root cause</dt><dd>{s.diagnosis.root_cause}</dd>
              <dt>Evidence</dt><dd><ul style={{ margin: 0, paddingLeft: 18 }}>{s.diagnosis.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul></dd>
              <dt>Expected</dt><dd>{s.diagnosis.expected_improvement}</dd>
              <dt>Risk</dt><dd>{s.diagnosis.risk}</dd>
            </dl>
          ) : <p className="muted">No diagnosis yet.</p>}
        </div>
      </div>

      {s.proposal && (
        <div className="card">
          <h2>Proposed operation</h2>
          <p className="source">Validated and digested by the inspect MCP server. An approval is bound to this digest, this Workflow and this run; any change needs a new approval.</p>
          <pre>{JSON.stringify(s.proposal.operation, null, 2)}</pre>
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>Digest</dt><dd className="mono">{s.proposal.digest}</dd>
            <dt>Operation ID</dt><dd className="mono">{s.proposal.operationId}</dd>
          </dl>
        </div>
      )}

      {(s.approval || s.revalidation || s.application) && (
        <div className="card">
          <h2>Approval and access</h2>
          <dl className="kv">
            {s.approval && <><dt>Approval</dt><dd>{s.approval.status}{s.approval.decidedBy ? ` by ${s.approval.decidedBy}` : ''}{s.approval.expiresAt ? ` · grant expires ${time(s.approval.expiresAt)}` : ''}{s.approval.reason ? ` · ${s.approval.reason}` : ''}</dd></>}
            {s.revalidation && <><dt>Revalidation</dt><dd>{s.revalidation.authorised ? 'authorised' : 'denied'} · Vault capabilities: {s.revalidation.capabilities.join(', ')}</dd></>}
            {s.application && <>
              <dt>Applied</dt><dd>{s.application.status} by attempt {s.application.attempt}{s.application.recovered ? ' · recovered an earlier commit' : ''}{s.application.reconciled ? ' · reconciled from the ledger' : ''}</dd>
              {s.application.lease && <><dt>Credential</dt><dd>{s.application.lease.role} · TTL {s.application.lease.ttl_seconds} s · lease {short(s.application.lease.lease_id_hash)} · {s.application.lease.revoked ? 'revoked after use' : 'not revoked'}</dd></>}
            </>}
          </dl>
        </div>
      )}

      {s.report && <div className="card model"><h2>Report <span className="badge model">model output</span></h2><p style={{ margin: 0 }}>{s.report}</p></div>}

      <div className="card">
        <h2>Timeline</h2>
        <ol className="timeline">
          {s.timeline.map((e, i) => (
            <li key={i}><span className="t">{time(e.at)}</span><span>{e.kind}</span><span className="muted mono">{e.detail ? JSON.stringify(e.detail) : ''}</span></li>
          ))}
        </ol>
      </div>
    </>
  );
}

function Header({ id, stage, temporalUi, sub }: { id: string; stage: string | null; temporalUi: string; sub?: string }) {
  return (
    <>
      <div className="row"><h1 className="mono" style={{ fontSize: 18 }}>{id}</h1><StageBadge stage={stage} /></div>
      <p className="lede">{sub} {sub && '·'} <a href={temporalUi} target="_blank" rel="noreferrer">Open in Temporal UI</a></p>
    </>
  );
}

function Plan({ title, p, extra }: { title: string; p: NonNullable<DbOpsState['baseline']>; extra?: string }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <h3>{title} <span className={`badge ${p.uses_index ? 'ok' : 'warn'}`}>{p.uses_index ? 'index scan' : 'no index'}</span></h3>
      <div className="mono muted">{p.node_types.join(' → ')}</div>
      <div>Median {p.execution_ms.median} ms (min {p.execution_ms.min}, max {p.execution_ms.max}) over {p.runs} runs</div>
      {extra && <div><strong>{extra}</strong></div>}
    </div>
  );
}

function Approval({ s, me, canApprove, onDone }: { s: DbOpsState; me: string; canApprove: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (kind: 'approve' | 'reject') => {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/runs/${s.workflowId}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) });
    const j = await r.json();
    setMsg(r.ok ? (kind === 'approve' ? 'Approval sent. The Workflow will revalidate access before applying.' : 'Rejection sent.') : j.error);
    setBusy(false); onDone();
  };
  if (!canApprove) return <div className="banner info">Waiting for an approver (dbops-approver role).</div>;
  if (s.requestedBy === me) return <div className="banner info">Waiting for approval. You requested this run, so someone else must approve it.</div>;
  return (
    <div className="card" style={{ borderColor: 'var(--warn)' }}>
      <h2>Your approval is needed</h2>
      <p style={{ marginTop: 0 }}>Approving signs a grant for exactly the operation below, valid for a limited time. Compare the model&apos;s claims with the measurements first.</p>
      <input placeholder="Reason (optional, recorded on rejection)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={busy} onClick={() => act('approve')}>Approve</button>
        <button className="danger" disabled={busy} onClick={() => act('reject')}>Reject</button>
        {msg && <span className="muted">{msg}</span>}
      </div>
    </div>
  );
}
