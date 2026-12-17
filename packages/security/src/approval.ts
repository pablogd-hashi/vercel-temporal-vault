// Approval grants (ADR 0004): EdDSA JWTs signed by Web, verified by the remediate MCP server.
// The Worker never holds the private key, so it cannot forge an approval.
import { SignJWT, jwtVerify, importPKCS8, importSPKI, errors as joseErrors } from 'jose';
import { randomUUID } from 'node:crypto';
import { ApprovalGrantClaims, type RemediationOperation } from '@dal/contracts';
import { operationDigest, operationId } from '@dal/contracts/digest';
import { LabError } from './errors.ts';

export const APPROVAL_ISSUER = 'dal-web';
export const APPROVAL_AUDIENCE = 'dal-mcp-remediate';

const pemFromB64 = (b64: string) => Buffer.from(b64, 'base64').toString('utf8');

export async function signApprovalGrant(privateKeyB64: string, input: {
  approver: string; workflowId: string; runId: string; digest: string; operationId: string; ttlSeconds?: number;
}): Promise<string> {
  const key = await importPKCS8(pemFromB64(privateKeyB64), 'EdDSA');
  return new SignJWT({ wf: input.workflowId, run: input.runId, op: input.operationId, dig: input.digest })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'dal-approval+jwt' })
    .setIssuer(APPROVAL_ISSUER).setAudience(APPROVAL_AUDIENCE).setSubject(input.approver)
    .setJti(randomUUID()).setIssuedAt().setExpirationTime(`${input.ttlSeconds ?? 900}s`)
    .sign(key);
}

export interface ExpectedBinding { workflowId: string; runId: string; operation: RemediationOperation; }

/**
 * Verify a grant against the exact operation being executed. Recomputes the digest and
 * operation ID from the request; never trusts the caller's copies.
 * allowExpired: used only to read the recorded result of an already-committed operation (ADR 0007).
 */
export async function verifyApprovalGrant(publicKeyB64: string, grant: string, expected: ExpectedBinding,
  opts: { allowExpired?: boolean } = {}): Promise<ApprovalGrantClaims> {
  const key = await importSPKI(pemFromB64(publicKeyB64), 'EdDSA');
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(grant, key, {
      issuer: APPROVAL_ISSUER, audience: APPROVAL_AUDIENCE, algorithms: ['EdDSA'], typ: 'dal-approval+jwt',
      currentDate: opts.allowExpired ? new Date(0) : undefined,
    }));
  } catch (e) {
    const reason = e instanceof joseErrors.JWTExpired ? 'approval expired' : 'approval signature or claims invalid';
    throw new LabError('ApprovalInvalid', reason, 403);
  }
  const parsed = ApprovalGrantClaims.safeParse(payload);
  if (!parsed.success) throw new LabError('ApprovalInvalid', 'approval claims malformed', 403);
  const c = parsed.data;
  const digest = operationDigest(expected.operation);
  if (c.wf !== expected.workflowId) throw new LabError('ApprovalInvalid', 'approval bound to a different workflow', 403);
  if (c.run !== expected.runId) throw new LabError('ApprovalInvalid', 'approval bound to a different run', 403);
  if (c.dig !== digest) throw new LabError('ApprovalInvalid', 'operation differs from the approved operation', 403);
  if (c.op !== operationId(expected.workflowId, digest)) throw new LabError('ApprovalInvalid', 'operation ID mismatch', 403);
  return c;
}
