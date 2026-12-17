import { getSession } from '@/lib/session';
import { json, sameOrigin } from '@/lib/guard';
import { assertBrowserSafe } from '@/lib/runs';
import { labAdmin, canOperate, labMode, LabUnavailable } from '@/lib/lab';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const refused = sameOrigin(req); if (refused) return refused;
  const s = await getSession();
  if (!s) return json({ error: 'sign in first' }, 401);
  if (!labMode()) return json({ error: 'lab mode is off' }, 404);
  if (!canOperate(s)) return json({ error: 'requires the dbops-lab-operator role' }, 403);
  const body = await req.json().catch(() => ({}));
  if (body.confirm !== true) return json({ error: 'reset needs confirm: true' }, 400);
  try {
    const r = await labAdmin('POST', '/reset', { user: s.username, body: { confirm: true }, timeoutMs: 150_000 });
    return json(assertBrowserSafe(r.json), r.status);
  } catch (e) { return json({ error: e instanceof LabUnavailable ? e.message : 'lab-admin request failed' }, 503); }
}
