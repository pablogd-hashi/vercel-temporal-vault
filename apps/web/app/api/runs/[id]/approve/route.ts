import { getSession, can } from '@/lib/session';
import { json, sameOrigin } from '@/lib/guard';
import { approveRun, validId, RunError } from '@/lib/runs';

export const runtime = 'nodejs';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = sameOrigin(req); if (refused) return refused;
  const s = await getSession();
  if (!s) return json({ error: 'sign in first' }, 401);
  if (!can.approve(s)) return json({ error: 'requires the dbops-approver role' }, 403);
  const { id } = await ctx.params;
  if (!validId(id)) return json({ error: 'invalid run id' }, 400);
  try {
    // The grant itself is never returned to the browser.
    return json({ approved: true, ...(await approveRun(id, s.username)) });
  } catch (e) {
    if (e instanceof RunError) return json({ error: e.message }, e.status);
    throw e;
  }
}
