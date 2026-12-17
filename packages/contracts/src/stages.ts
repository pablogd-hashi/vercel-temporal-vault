// Workflow stages (docs/architecture.md section 6). Imported by Workflow code: keep it pure.
export const STAGES = [
  'SUBMITTED', 'INSPECTING', 'DIAGNOSING', 'PROPOSING_REMEDIATION', 'WAITING_FOR_APPROVAL',
  'REVALIDATING_ACCESS', 'APPLYING_REMEDIATION', 'VERIFYING', 'COMPLETED',
  'REJECTED', 'CANCELLED', 'FAILED', 'ACCESS_DENIED',
] as const;
export type Stage = (typeof STAGES)[number];
export const TERMINAL_STAGES: readonly Stage[] = ['COMPLETED', 'REJECTED', 'CANCELLED', 'FAILED', 'ACCESS_DENIED'];
