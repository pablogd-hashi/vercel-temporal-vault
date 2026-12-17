'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function StartRun() {
  const router = useRouter();
  const [request, setRequest] = useState('Investigate why the orders database is experiencing slow queries and propose a remediation.');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function start() {
    setBusy(true); setError(null);
    const r = await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request }) });
    const j = await r.json();
    if (!r.ok) { setError(j.error ?? 'could not start'); setBusy(false); return; }
    router.push(`/runs/${j.workflowId}`);
  }
  return (
    <div className="card">
      <h2>New investigation</h2>
      <textarea rows={2} maxLength={500} value={request} onChange={(e) => setRequest(e.target.value)} aria-label="Request" />
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Start'}</button>
        {error && <span className="badge bad">{error}</span>}
      </div>
    </div>
  );
}
