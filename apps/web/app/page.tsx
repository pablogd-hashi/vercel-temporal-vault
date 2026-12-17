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
        <h1>Durable Agent Lab</h1>
        <p className="lede">An interactive playground for execution durability, MCP security and credential lifecycle. An AI agent investigates a slow PostgreSQL query and proposes an index; you break the infrastructure around it and watch which guarantees hold.</p>
        {error && <div className="banner bad">Sign-in failed ({error}). Try again.</div>}
        <a className="button" href="/api/auth/login">Sign in with Keycloak</a>
        <p className="muted" style={{ marginTop: 16 }}>Local lab users: <code>alice</code> (requester) and <code>bob</code> (requester, approver and lab operator). Passwords are in <code>.env.local</code>.</p>
      </>
    );
  }
  let runs: Awaited<ReturnType<typeof listRuns>> = [];
  let temporalError: string | null = null;
  try { runs = await listRuns(); } catch { temporalError = 'Temporal is not reachable. Start the stack with task up.'; }
  return (
    <>
      <h1>Durable Agent Lab</h1>
      <p className="lede">Start the agent, then break the infrastructure around it: stop the Worker, revoke credentials, remove permissions. The default scenario shows that a Workflow can recover while access stays denied.</p>
      {temporalError && <div className="banner bad">{temporalError}</div>}
      {can.request(s) ? <StartRun /> : <div className="banner info">Your account cannot start runs (needs dbops-requester).</div>}
      <section className="panel">
        <div className="panel-h"><h2>Runs</h2><span className="muted">from Temporal visibility; works with no Worker running</span></div>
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
      </section>
    </>
  );
}
