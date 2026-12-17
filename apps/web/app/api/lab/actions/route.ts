import { getSession } from '@/lib/session';
import { json, sameOrigin } from '@/lib/guard';
import { assertBrowserSafe } from '@/lib/runs';
import { labAdmin, canOperate, labMode, LabUnavailable } from '@/lib/lab';

export const runtime = 'nodejs';
const NAME = /^[a-z0-9.-]{3,64}$/;

export async function POST(req: Request) {
  const refused = sameOrigin(req); if (refused) return refused;
  const s = await getSession();
  if (!s) return json({ error: 'sign in first' }, 401);
  if (!labMode()) return json({ error: 'lab mode is off' }, 404);
  if (!canOperate(s)) return json({ error: 'requires the dbops-lab-operator role' }, 403);
  const body = await req.json().catch(() => ({}));
  if (typeof body.action !== 'string' || !NAME.test(body.action)) return json({ error: 'invalid action' }, 400);
  try {
    // lab-admin re-checks the name against its fixed list and enforces confirmation.
    const r = await labAdmin('POST', '/actions', { user: s.username, body: { action: body.action, confirm: body.confirm === true }, timeoutMs: 120_000 });
    return json(assertBrowserSafe(r.json), r.status);
  } catch (e) { return json({ error: e instanceof LabUnavailable ? e.message : 'lab-admin request failed' }, 503); }
}
