// Canonical form and digests of a remediation operation. Uses node:crypto, so it is not
// imported by Workflow code; Activities compute digests and pass the strings in.
import { createHash } from 'node:crypto';
import type { RemediationOperation } from './schemas.ts';

/** Stable JSON: fixed key order; column order is significant for an index and is preserved. */
export function canonicalOperation(op: RemediationOperation): string {
  return JSON.stringify({ type: op.type, table: op.table, columns: [...op.columns] });
}
export function operationDigest(op: RemediationOperation): string {
  return createHash('sha256').update(canonicalOperation(op)).digest('hex');
}
/** Operation ID binds the digest to one Workflow execution. */
export function operationId(workflowId: string, digest: string): string {
  return createHash('sha256').update(`${workflowId}\n${digest}`).digest('hex');
}
export function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}
