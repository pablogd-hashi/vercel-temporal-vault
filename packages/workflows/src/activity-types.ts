// Activity signatures shared by Workflow code and the Worker. Types only: no runtime imports.
import type { RemediationOperation, LeaseMetadata, PlanSummary, QueryId } from '@dal/contracts';

export interface PlanResult extends PlanSummary { lease?: LeaseMetadata }
export interface ProposalOutcome { operation: RemediationOperation; digest: string; operationId: string }
export interface Binding { workflowId: string; runId: string; operation: RemediationOperation; grant: string }
export interface RevalidateOutcome { authorised: boolean; approvedBy: string; approvalExpiresAt: string; capabilities: string[] }
export interface ApplyOutcome {
  operationId: string;
  status: 'committed' | 'already_committed';
  attempt: number;
  result: Record<string, unknown>;
  lease?: LeaseMetadata;
  /** Set when this attempt recovered the result of an earlier committed attempt. */
  recovered?: boolean;
  /** Set when the result was read from the ledger after the apply Activity itself failed. */
  reconciled?: boolean;
}
export interface OperationStatus { operationId: string; recorded: boolean; attempt?: number; committedAt?: string; result?: Record<string, unknown>; lease?: LeaseMetadata }

export interface DbOpsActivities {
  measureQuery(a: { workflowId: string; queryId: QueryId; customerId?: number }): Promise<PlanResult>;
  proposeRemediation(a: { workflowId: string; operation: { type: 'create_index'; table: string; columns: string[] } }): Promise<ProposalOutcome>;
  revalidateAccess(b: Binding): Promise<RevalidateOutcome>;
  applyRemediation(b: Binding): Promise<ApplyOutcome>;
  getOperationStatus(b: Binding): Promise<OperationStatus>;
  verifyRemediation(a: { workflowId: string; queryId: QueryId; customerId?: number; baselineMedianMs: number }): Promise<PlanResult & { improved: boolean; speedup: number }>;
}
