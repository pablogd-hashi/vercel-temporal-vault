# Experiment 6: Revoke access between attempts

Date: 2026-12-18. Script: [`experiments/exp6-revoke-between-attempts.ts`](../../../experiments/exp6-revoke-between-attempts.ts) (`task exp-6`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

Temporal retries a failed Activity with the same input. Whether a retry can still issue the refund depends on what was revoked: an existing credential, or the permission to obtain another.

## Setup

| Case | Injection |
|---|---|
| A | `issueRefund` attempt 1 fails with an injected retryable error before reaching the server. Before attempt 2, the operator removes `orders-remediate` from the `mcp-remediate` Vault policy |
| B | An open transaction holds order 1042's row lock, so attempt 1 waits inside `ops.issue_refund` (`SELECT ... FOR UPDATE`). The operator then revokes every `orders-remediate` lease (`sys/leases/revoke-prefix`). The policy is unchanged |

## Result

All 13 checks passed ([`summary.json`](evidence/summary.json)).

- **A:** attempt 2 was denied by Vault (`AccessDenied`, "vault denied credentials for orders-remediate") and not retried. The Workflow read the ledger, found nothing, and ended `ACCESS_DENIED`. No remediation credential, ledger row or refund.
- **B:** attempt 1 was waiting on the lock (`wait_event_type = Lock`) when the leases were revoked. Revocation terminated its session and the transaction rolled back. Temporal retried, attempt 2 obtained a new credential (a different lease) and committed. One ledger row, written by attempt 2, one refund, and the Workflow completed.

## Finding

Revoking a lease ends what an existing credential is doing; it does not stop the identity from obtaining another one, and Temporal's retry will ask for one within seconds. To stop an operation, remove the permission in the policy. Revoking leases is still useful to end a session that is in progress.
