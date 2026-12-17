export const MAIN_PATH = ['SUBMITTED', 'INSPECTING', 'DIAGNOSING', 'PROPOSING_REMEDIATION', 'WAITING_FOR_APPROVAL',
  'REVALIDATING_ACCESS', 'APPLYING_REMEDIATION', 'VERIFYING', 'COMPLETED'] as const;
const BAD = ['FAILED', 'ACCESS_DENIED', 'REJECTED', 'CANCELLED'];

export function StageBadge({ stage }: { stage: string | null }) {
  if (!stage) return <span className="badge">unknown</span>;
  const cls = stage === 'COMPLETED' ? 'ok' : BAD.includes(stage) ? 'bad' : stage === 'WAITING_FOR_APPROVAL' ? 'warn' : 'info';
  return <span className={`badge ${cls}`}>{stage.replaceAll('_', ' ').toLowerCase()}</span>;
}

/** Stage path. A terminal failure stage is shown after the last stage reached. */
export function StagePath({ stage, reached }: { stage: string; reached: string[] }) {
  const terminalBad = BAD.includes(stage);
  return (
    <div className="stages" aria-label="Workflow stages">
      {MAIN_PATH.map((s) => (
        <span key={s} className={s === stage ? 'now' : reached.includes(s) ? 'done' : ''}>{s.replaceAll('_', ' ').toLowerCase()}</span>
      ))}
      {terminalBad && <span className="end-bad">{stage.replaceAll('_', ' ').toLowerCase()}</span>}
    </div>
  );
}
