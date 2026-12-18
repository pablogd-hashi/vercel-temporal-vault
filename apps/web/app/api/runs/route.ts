import { getSession, can } from '@/lib/session';
import { json, sameOrigin } from '@/lib/guard';
import { listRuns, startRun } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await getSession())) return json({ error: 'sign in first' }, 401);
  return json({ runs: await listRuns() });
}

export async function POST(req: Request) {
  const refused = sameOrigin(req); if (refused) return refused;
  const s = await getSession();
  if (!s) return json({ error: 'sign in first' }, 401);
  if (!can.request(s)) return json({ error: 'requires the dbops-requester role' }, 403);
  const body = await req.json().catch(() => ({}));
  const request = typeof body.request === 'string' && body.request.trim() ? body.request.trim().slice(0, 500)
    : 'Customer 77 says order 1042 arrived damaged (support ticket 501). Investigate and propose a refund.';
  return json({ workflowId: await startRun(request, s.username) }, 201);
}
