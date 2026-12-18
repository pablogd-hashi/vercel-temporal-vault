'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { SCENARIOS } from './scenarios';

export function StartRun() {
  const router = useRouter();
  const [request, setRequest] = useState('Customer 77 says order 1042 arrived damaged (support ticket 501). Investigate and propose a refund.');
  const [scenario, setScenario] = useState('recover-deny');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sc = SCENARIOS.find((s) => s.id === scenario)!;
  async function start() {
    setBusy(true); setError(null);
    const r = await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request }) });
    const j = await r.json();
    if (!r.ok) { setError(j.error ?? 'could not start'); setBusy(false); return; }
    router.push(`/runs/${j.workflowId}?scenario=${scenario}`);
  }
  return (
    <section className="panel start">
      <div className="panel-h"><h2>Start a scenario</h2></div>
      <div className="start-grid">
        <div>
          <label className="lbl" htmlFor="sc">Scenario</label>
          <select id="sc" value={scenario} onChange={(e) => setScenario(e.target.value)}>
            {SCENARIOS.map((s) => <option key={s.id} value={s.id}>{s.number}. {s.title}{s.steps ? '' : ' (manual)'}</option>)}
          </select>
          <p className="sc-sum">{sc.summary}</p>
          <ul className="exp">{sc.expected.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
        <div>
          <label className="lbl" htmlFor="rq">Agent request</label>
          <textarea id="rq" rows={3} maxLength={500} value={request} onChange={(e) => setRequest(e.target.value)} />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="primary" disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Start the agent'}</button>
            {error && <span className="badge bad">{error}</span>}
          </div>
          <p className="source">The workload is a real Temporal Workflow on the local stack. The scenario only chooses the guide shown next to it.</p>
        </div>
      </div>
    </section>
  );
}
