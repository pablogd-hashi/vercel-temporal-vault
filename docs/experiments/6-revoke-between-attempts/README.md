# Experiment 6: Revoke between attempts

Date: 2026-12-17. Script: [`experiments/exp6-revoke-between-attempts.ts`](../../../experiments/exp6-revoke-between-attempts.ts) (`task worker-up && task exp-6`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

Each Activity attempt is authorised on its own, so revoking access between two attempts stops the second one. Temporal's retry policy cannot get around a revocation. Revoking a lease, by contrast, ends only the credential in use. If the policy still allows it, the next attempt gets a new one.

![Revoking a lease ends one credential; removing the policy stops the next one](../../images/lease-vs-policy.png)

*Revoking a lease ends one credential; removing the policy stops the next one.*

## Setup

- The Worker runs in Compose, with faults enabled.
- `applyRemediation` makes up to 5 attempts, starting at a 2 s retry interval, with a 30 s heartbeat timeout.
- Database leases use custom revocation statements, which terminate the role's sessions and then drop the role (Phase 1 spike S8).
- The operator actions use the Vault dev root token, as in Experiment 3.

## Failure injection

| Case | Injection |
|---|---|
| A | The fault file `fail-once-applyRemediation` makes attempt 1 fail with a retryable error before it sends any MCP request. The fault `pause-activity-applyRemediation` holds attempt 2 before its MCP request. While attempt 2 is held, the operator removes `database/creds/orders-remediate` from the `mcp-remediate` policy, then releases it |
| B | A superuser transaction holds `ROW EXCLUSIVE` on `orders.orders`, so attempt 1's `CREATE INDEX` waits on a lock inside `ops.apply_create_index`. The operator then revokes every lease under `database/creds/orders-remediate` (`sys/leases/revoke-prefix`). The policy is not changed |

## Expected behaviour

- A: attempt 2 is refused by Vault (`AccessDenied`, non-retryable). The Workflow checks the ledger, finds nothing, and ends `ACCESS_DENIED`. No remediation credential is issued.
- B: revocation terminates attempt 1's session and the transaction rolls back. Attempt 2 gets a new credential and commits. One ledger row, written by attempt 2.

## Observed behaviour

All 13 checks passed on the first run ([`summary.json`](evidence/summary.json), [`cases.json`](evidence/cases.json)).

### Case A

- **Attempt 1:** failed with `injected transient failure (fail-once fault)`.
- **Attempt 2:** was held, the policy was changed, then it was released.
  - The remediate server's request for `orders-remediate` credentials was denied by Vault. One denied request appears in the Vault audit.
  - The tool returned `AccessDenied: vault denied credentials for orders-remediate`.
  - The Activity failed with no third attempt.
- **Outcome:**
  - `getOperationStatus` found no record, so the Workflow ended `ACCESS_DENIED`.
  - No `orders-remediate` lease was issued in the whole case. Attempt 1 never reached the server.
  - There was no ledger row and no index.
  - The policy was restored.

### Case B

- **The revocation:** attempt 1 was waiting on a `Lock` wait event inside `apply_create_index` when the leases were revoked.
- **Attempt 1:** PostgreSQL logged `FATAL: terminating connection due to administrator command`, in `PL/pgSQL function ops.apply_create_index(...) line 32 at EXECUTE`. That is the `CREATE INDEX`.
  - Within 500 ms the backend was gone.
  - The MCP server returned `Unavailable: internal error` (`tool.error`), which is retryable.
- **Attempt 2:** started after the retry interval, got a new lease (a different lease hash) and committed. The ledger records `attempt = 2`.
- **Result:** one index, and the Workflow completed.

## Findings

1. **Policy revocation stops retries.**
   - **What happened:** Temporal retried as configured. The retry was re-authorised from scratch and refused, and the refusal was non-retryable.
   - **Why it works:** the Worker holds no database or Vault credential, so a retry has nothing to fall back on. This is the case T17 describes.
2. **Lease revocation is a kill switch for one execution, not for the agent.**
   - **What it does:** revoking the lease stopped an in-flight database change mid-statement and rolled it back, because the custom revocation statements terminate sessions. With Vault's default revocation, the session would have kept running (spike S7b).
   - **What it does not do:** stop the next attempt. Temporal retried, and the remediate server, still allowed by policy, got a new credential and applied the change seconds later.
   - **To stop the agent:** revoke the policy (case A) or disable the Vault role. Revoking leases alone is not enough.
3. **A terminated session shows up as a generic error.** The MCP server reported `internal error`, so the Workflow and operators cannot tell an administrative termination from a bug. Mapping SQLSTATE `57P01` (`admin_shutdown`) to a specific, retryable code would make the history clearer. Not changed yet.
4. **The rollback was clean.** A plain `CREATE INDEX` inside the function's transaction left nothing behind. A `CONCURRENTLY` build, which cannot run in a transaction, would have left an `INVALID` index.

## Automated assertions

- 13 checks in the script.
- `tests/workflow-replay.test.ts` replays both histories.

## Security implications

- **Revocation stops the next attempt:** the combination works as intended. There is no long-lived credential in the Worker, credentials are issued per attempt, and authorisation failures are non-retryable.
- **What operators need to know:** the revocation control has to match the intent.
  - To stop this execution now: revoke the leases.
  - To stop this identity from changing anything: change the policy.
  - Both: change the policy, then revoke the leases.

## Known limitations

- Case B makes the window deterministic by holding a lock. Without it, the window is the 1 to 2 s index build.
- I did not test revoking the remediate server's Vault token mid-call (`auth/token/revoke`). Its leases are children of that token, so revoking the token revokes them as well.
