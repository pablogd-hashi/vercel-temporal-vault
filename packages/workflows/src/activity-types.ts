// Activity signatures shared by Workflow code and the Worker. Types only: no runtime imports.
import type { RemediationOperation, LeaseMetadata } from '@dal/contracts';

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
  /** Set when the result was read from the ledger after the refund Activity itself failed. */
  reconciled?: boolean;
}
export interface OperationStatus { operationId: string; recorded: boolean; attempt?: number; committedAt?: string; result?: Record<string, unknown>; lease?: LeaseMetadata }
export interface RefundCheck { orderId: number; refundedTotalCents: number; remainingCents: number; refundRecorded: boolean; refundsForOperation: number; lease?: LeaseMetadata }

export interface RefundActivities {
  proposeRefund(a: { workflowId: string; operation: RemediationOperation }): Promise<ProposalOutcome>;
  revalidateAccess(b: Binding): Promise<RevalidateOutcome>;
  issueRefund(b: Binding): Promise<ApplyOutcome>;
  getOperationStatus(b: Binding): Promise<OperationStatus>;
  verifyRefund(a: { workflowId: string; orderId: number; operationId: string }): Promise<RefundCheck>;
}
