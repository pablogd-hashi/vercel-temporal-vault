// Tool and message schemas shared by the MCP server, the Worker and Web.
// No schema here has a field for a credential, token or connection string (leakage by construction).
import { z } from 'zod';

export const REFUND_REASONS = ['damaged', 'not_delivered', 'wrong_item', 'late_delivery', 'other'] as const;
export const RefundReason = z.enum(REFUND_REASONS);
export const OrderId = z.number().int().min(1).max(1_000_000);

export const GetOrderInput = z.object({ order_id: OrderId });
export const GetCustomerHistoryInput = z.object({ customer_id: z.number().int().min(1).max(1_000_000) });

/** The one operation the remediation path can perform: a refund on one order. */
export const RemediationOperation = z.object({
  type: z.literal('refund'),
  order_id: OrderId,
  amount_cents: z.number().int().min(1).max(10_000_000),
  reason: RefundReason,
}).strict();
export type RemediationOperation = z.infer<typeof RemediationOperation>;

export const ProposeRemediationInput = z.object({
  operation: RemediationOperation,
  rationale: z.string().max(2000).optional(),
});

export const ProposalResult = z.object({
  operation: RemediationOperation,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  within_policy: z.literal(true),
});
export type ProposalResult = z.infer<typeof ProposalResult>;

/** Lease metadata safe to show anywhere: no username, password or full lease ID. */
export const LeaseMetadata = z.object({
  role: z.string(),
  lease_id_hash: z.string(),
  ttl_seconds: z.number(),
  issued_at: z.string(),
  revoked: z.boolean(),
});
export type LeaseMetadata = z.infer<typeof LeaseMetadata>;

export const ApprovalBinding = z.object({
  workflow_id: z.string().min(1).max(200),
  run_id: z.string().min(1).max(200),
  approval_grant: z.string().min(20).max(4096),
});

export const ApplyRemediationInput = ApprovalBinding.extend({
  operation: RemediationOperation,
  attempt: z.number().int().min(1).max(100),
});

export const RevalidateAccessInput = ApprovalBinding.extend({
  operation: RemediationOperation,
});

export const OperationStatusInput = ApprovalBinding.extend({
  operation: RemediationOperation,
});

/** Claims of the approval grant signed by Web (ADR 0004). */
export const ApprovalGrantClaims = z.object({
  iss: z.literal('dal-web'),
  aud: z.literal('dal-mcp-remediate'),
  sub: z.string().min(1),
  wf: z.string().min(1),
  run: z.string().min(1),
  op: z.string().regex(/^[a-f0-9]{64}$/),
  dig: z.string().regex(/^[a-f0-9]{64}$/),
  jti: z.string().min(16),
  iat: z.number(),
  exp: z.number(),
});
export type ApprovalGrantClaims = z.infer<typeof ApprovalGrantClaims>;

/** Error codes the MCP servers return; the Worker maps them to retry decisions. */
export const TOOL_ERROR_CODES = [
  'Unauthorized', 'Forbidden', 'AccessDenied', 'ApprovalInvalid', 'InvalidOperation',
  'OutsidePolicy', 'OperationConflict', 'NotFound', 'Unavailable',
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];
/** Errors that must never be retried: retrying cannot change an authorisation decision. */
export const NON_RETRYABLE: readonly ToolErrorCode[] = [
  'Unauthorized', 'Forbidden', 'AccessDenied', 'ApprovalInvalid', 'InvalidOperation', 'OutsidePolicy', 'OperationConflict',
];
