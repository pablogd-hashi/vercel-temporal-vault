import { getSession } from '@/lib/session';
import { json } from '@/lib/guard';
import { validId, assertBrowserSafe } from '@/lib/runs';
import { readExecution } from '@/lib/execution';
import { labMode, labAdmin, LabUnavailable } from '@/lib/lab';
import { toExecEvents } from '@/lib/lab-events';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await getSession())) return json({ error: 'sign in first' }, 401);
  const { id } = await ctx.params;
  if (!validId(id)) return json({ error: 'invalid run id' }, 400);
  const x = await readExecution(id);
  if (!x) return json({ error: 'run not found' }, 404);
  let lab: { available: boolean; reason?: string; database?: unknown } = { available: false, reason: 'Lab mode is off: infrastructure events (MCP, Vault, PostgreSQL, Worker logs) are not shown.' };
  if (labMode()) {
    try {
      const since = new Date(Date.parse(x.startTime) - 2000).toISOString().replace(/\.\d+Z$/, '.000Z');
      const until = x.closeTime ? new Date(Date.parse(x.closeTime) + 5000).toISOString() : undefined;
      const [ev, db, actions] = await Promise.all([
        labAdmin('GET', `/events?workflowId=${id}&since=${since}${until ? `&until=${until}` : ''}`),
        labAdmin('GET', `/database?workflowId=${id}`),
        labAdmin('GET', '/actions'),
      ]);
      const titles = Object.fromEntries(((actions.json as any[]) ?? []).map((a) => [a.name, a.title]));
      titles['lab.reset'] = 'Reset the lab';
      if (ev.status === 200) x.events = [...x.events, ...toExecEvents(ev.json, titles)].sort((a, b) => a.at.localeCompare(b.at));
      lab = { available: true, database: db.status === 200 ? db.json : undefined };
    } catch (e) {
      lab = { available: false, reason: e instanceof LabUnavailable ? e.message : 'lab-admin request failed' };
    }
  }
  return json(assertBrowserSafe({ ...x, lab }));
}
