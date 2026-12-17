// Tool and message schemas shared by the MCP server, the Worker and Web.
// No schema here has a field for a credential, token or connection string (leakage by construction).
import { z } from 'zod';

/** Identifiers the tools accept. Validated again against the live catalogue on the server. */
export const Identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, 'lower-case SQL identifier');

/** Fixed query catalogue: the model can choose a query, never write one. */
export const QUERY_CATALOGUE = {
  orders_by_customer: {
    description: 'Latest 20 orders for one customer, newest first (order history page).',
    sql: 'SELECT order_id, status, total_cents, created_at FROM orders.orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 20',
    params: ['customer_id'] as const,
  },
  orders_by_status: {
    description: 'Count of orders per status in the last 30 days (operations dashboard).',
    sql: "SELECT status, count(*) FROM orders.orders WHERE created_at > (SELECT max(created_at) FROM orders.orders) - interval '30 days' GROUP BY status",
    params: [] as const,
  },
} as const;
export type QueryId = keyof typeof QUERY_CATALOGUE;
export const QueryIdSchema = z.enum(Object.keys(QUERY_CATALOGUE) as [QueryId, ...QueryId[]]);

export const InspectDatabaseInput = z.object({
  schema: z.literal('orders').default('orders'),
});

export const DiagnoseQueryInput = z.object({
  query_id: QueryIdSchema,
  customer_id: z.number().int().min(1).max(100000).optional(),
  runs: z.number().int().min(1).max(5).default(3),
});

export const PlanSummary = z.object({
  query_id: QueryIdSchema,
  node_types: z.array(z.string()),
  uses_index: z.boolean(),
  execution_ms: z.object({ min: z.number(), median: z.number(), max: z.number() }),
  planning_ms: z.number(),
  shared_buffers_read: z.number(),
  shared_buffers_hit: z.number(),
  runs: z.number(),
});
export type PlanSummary = z.infer<typeof PlanSummary>;

export const RemediationOperation = z.object({
  type: z.literal('create_index'),
  table: Identifier,
  columns: z.array(Identifier).min(1).max(3),
}).strict();
export type RemediationOperation = z.infer<typeof RemediationOperation>;

export const ProposeRemediationInput = z.object({
  operation: RemediationOperation,
  rationale: z.string().max(2000).optional(),
});

export const ProposalResult = z.object({
  operation: RemediationOperation,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  allow_listed: z.literal(true),
});
export type ProposalResult = z.infer<typeof ProposalResult>;

export const VerifyRemediationInput = z.object({
  query_id: QueryIdSchema,
  customer_id: z.number().int().min(1).max(100000).optional(),
  baseline_median_ms: z.number().positive(),
  runs: z.number().int().min(1).max(5).default(3),
});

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
  'NotAllowListed', 'OperationConflict', 'NotFound', 'Unavailable',
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];
/** Errors that must never be retried: retrying cannot change an authorisation decision. */
export const NON_RETRYABLE: readonly ToolErrorCode[] = [
  'Unauthorized', 'Forbidden', 'AccessDenied', 'ApprovalInvalid', 'InvalidOperation', 'NotAllowListed', 'OperationConflict',
];
