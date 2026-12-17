import { notFound, redirect } from 'next/navigation';
import { getSession, can } from '@/lib/session';
import { validId } from '@/lib/runs';
import { config } from '@/lib/config';
import { RunView } from '@/components/RunView';

export const dynamic = 'force-dynamic';

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s) redirect('/api/auth/login');
  const { id } = await params;
  if (!validId(id)) notFound();
  return <RunView workflowId={id} me={s.username} canApprove={can.approve(s)} temporalUi={`${config.temporalUi}/namespaces/${config.temporalNamespace}/workflows/${id}`} />;
}
