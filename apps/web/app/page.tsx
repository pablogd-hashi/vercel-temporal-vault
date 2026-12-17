import Link from 'next/link';
import { getSession, can } from '@/lib/session';
import { listRuns } from '@/lib/runs';
import { StartRun } from '@/components/StartRun';
import { StageBadge } from '@/components/Stage';

export const dynamic = 'force-dynamic';

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const s = await getSession();
  const { error } = await searchParams;
  if (!s) {
    return (
      <>
        <h1>PostgreSQL operations assistant</h1>
        <p className="lede">An AI agent that diagnoses a slow query, proposes an index and applies it only after a person approves. Execution state is durable; database access is short-lived and checked again before every change.</p>
        {error && <div className="banner bad">Sign-in failed ({error}). Try again.</div>}
        <a className="button" href="/api/auth/login">Sign in with Keycloak</a>
        <p className="muted" style={{ marginTop: 16 }}>Local lab users: <code>alice</code> (requester) and <code>bob</code> (requester and approver). Passwords are in <code>.env.local</code>.</p>
      </>
    );
  }
  let runs: Awaited<ReturnType<typeof listRuns>> = [];
  let temporalError: string | null = null;
  try { runs = await listRuns(); } catch { temporalError = 'Temporal is not reachable. Start the stack with task up.'; }
  return (
    <>
      <h1>Runs</h1>
      <p className="lede">Each run is a Temporal Workflow. The list comes from Temporal visibility, so it works even when no Worker is running.</p>
      {temporalError && <div className="banner bad">{temporalError}</div>}
      {can.request(s) ? <StartRun /> : <div className="banner info">Your account cannot start runs (needs dbops-requester).</div>}
      <div className="card">
        <table>
          <thead><tr><th>Workflow</th><th>Stage</th><th>Temporal status</th><th>Started</th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.workflowId}>
                <td><Link href={`/runs/${r.workflowId}`} className="mono">{r.workflowId}</Link></td>
                <td><StageBadge stage={r.stage} /></td>
                <td className="muted">{r.status.toLowerCase()}</td>
                <td className="muted">{new Date(r.startTime).toLocaleString('en-GB')}</td>
              </tr>
            ))}
            {!runs.length && !temporalError && <tr><td colSpan={4} className="muted">No runs yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
