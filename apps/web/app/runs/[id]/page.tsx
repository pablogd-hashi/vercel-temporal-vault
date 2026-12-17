import { notFound, redirect } from 'next/navigation';
import { getSession, can } from '@/lib/session';
import { validId } from '@/lib/runs';
import { Playground } from '@/components/Playground';

export const dynamic = 'force-dynamic';

export default async function RunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ scenario?: string }> }) {
  const s = await getSession();
  if (!s) redirect('/api/auth/login');
  const { id } = await params;
  if (!validId(id)) notFound();
  const { scenario } = await searchParams;
  return <Playground workflowId={id} me={s.username} canApprove={can.approve(s)} scenarioId={scenario} />;
}
