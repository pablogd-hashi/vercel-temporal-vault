import { getSession } from '@/lib/session';
import { json } from '@/lib/guard';
import { workerAvailability } from '@/lib/execution';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await getSession())) return json({ error: 'sign in first' }, 401);
  try { return json(await workerAvailability()); } catch { return json({ error: 'Temporal is not reachable' }, 503); }
}
