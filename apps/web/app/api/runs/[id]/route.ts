import { getSession } from '@/lib/session';
import { json } from '@/lib/guard';
import { readRun, validId, assertBrowserSafe } from '@/lib/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await getSession())) return json({ error: 'sign in first' }, 401);
  const { id } = await ctx.params;
  if (!validId(id)) return json({ error: 'invalid run id' }, 400);
  const view = await readRun(id);
  if (!view) return json({ error: 'run not found' }, 404);
  return json(assertBrowserSafe(view));
}
