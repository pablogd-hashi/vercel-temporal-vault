import { getSession, can } from '@/lib/session';
import { json, sameOrigin } from '@/lib/guard';
import { rejectRun, validId, RunError } from '@/lib/runs';

export const runtime = 'nodejs';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = sameOrigin(req); if (refused) return refused;
  const s = await getSession();
  if (!s) return json({ error: 'sign in first' }, 401);
  if (!can.approve(s)) return json({ error: 'requires the dbops-approver role' }, 403);
  const { id } = await ctx.params;
  if (!validId(id)) return json({ error: 'invalid run id' }, 400);
  const body = await req.json().catch(() => ({}));
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : '';
  try { await rejectRun(id, s.username, reason); return json({ rejected: true }); }
  catch (e) { if (e instanceof RunError) return json({ error: e.message }, e.status); throw e; }
}
