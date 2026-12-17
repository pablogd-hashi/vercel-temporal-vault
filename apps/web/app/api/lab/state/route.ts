import { getSession } from '@/lib/session';
import { json } from '@/lib/guard';
import { assertBrowserSafe } from '@/lib/runs';
import { labMode, labAdmin, canOperate, LabUnavailable } from '@/lib/lab';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await getSession();
  if (!s) return json({ error: 'sign in first' }, 401);
  if (!labMode()) return json({ labMode: false }, 200);
  try {
    const [state, actions] = await Promise.all([labAdmin('GET', '/state'), labAdmin('GET', '/actions')]);
    return json(assertBrowserSafe({ labMode: true, canOperate: canOperate(s), state: state.json, actions: actions.json }));
  } catch (e) {
    return json({ labMode: true, canOperate: canOperate(s), error: e instanceof LabUnavailable ? e.message : 'lab-admin request failed' }, 200);
  }
}
