# Experiment 5: Crash after commit

Date: 2026-12-18. Script: [`experiments/exp5-crash-after-commit.ts`](../../../experiments/exp5-crash-after-commit.ts) (`task exp-5`). Evidence: [`evidence/`](evidence/) (reference run) and [`evidence/run-1/`](evidence/run-1/) (the run without reconciliation). Model: deterministic mock.

## Hypothesis

The Worker kills itself (`SIGKILL`) immediately after `issue_refund` has committed in PostgreSQL and returned, before Temporal records the Activity as completed. Temporal retries the Activity. The refund must not be issued twice, and the Workflow's final state must agree with the database.

| Case | Approval grant at the retry |
|---|---|
| A | Still valid (15-minute TTL) |
| B | Expired (20-second TTL; the retry starts after the 30 s heartbeat timeout) |

The refund and its ledger row are written in one transaction by `ops.issue_refund`, keyed by the operation ID (ADR 0007). The remediate server verifies the grant before it reads the ledger.

## Run 1: the code before the fix

To reproduce the original finding with the refund workflow, I removed the reconciliation from the Workflow, rebuilt the Worker and ran the experiment ([`run-1/summary.json`](evidence/run-1/summary.json)). Case A passed. Case B failed two checks:

```
FAIL B: the Workflow read the ledger and reconciled (operation.reconciled): undefined
FAIL B: the Workflow's final state agrees with the database (change exists):
     {"workflowStage":"ACCESS_DENIED","ledgerRows":1,"refunds":1}
```

The refund existed and the ledger recorded it as committed by attempt 1, but the Workflow reported `ACCESS_DENIED` because it took the retry's refusal as the outcome. Temporal recorded exactly what happened; the Workflow drew the wrong conclusion.

## The fix and the replay finding

When `issueRefund` fails for any reason, the Workflow now reads the ledger through `getOperationStatus` before reporting. That tool needs a grant bound to the operation with a valid signature, but does not enforce expiry, and reads with `orders-readonly` credentials. If the ledger has a record, the Workflow logs `operation.reconciled` and continues to verification.

The fix adds an Activity to the command sequence. With it unguarded, `tests/workflow-replay.test.ts` failed on the run 1 history:

```
Nondeterminism error: Activity machine does not handle this event:
HistoryEvent(id: 89, UpsertWorkflowSearchAttributes)
```

It also failed on histories recorded with the guarded fix. Wrapping the new path in `patched('reconcile-after-apply-failure')` makes all of them replay: the run 1 history down the old path, the others down the new one. The replay test runs on every history under `docs/experiments`.

## Reference run: all 12 checks passed

[`summary.json`](evidence/summary.json), [`cases.json`](evidence/cases.json)

| | Case A | Case B |
|---|---|---|
| Attempt 1 | Committed. The Worker crashed 0.5 s after approval | Committed. The Worker crashed 0.5 s after approval |
| Attempt 2 | After the heartbeat timeout. The server logged `operation.duplicate_prevented`; status `already_committed` | After the heartbeat timeout. The server logged `operation.denied` (`ApprovalInvalid`). Failed, not retried |
| Reconciliation | Not needed | `getOperationStatus` found the row committed by attempt 1; the Workflow logged `operation.reconciled` |
| Remediation credentials | 2, one per attempt | 1; attempt 2 was refused before it got one |
| Ledger rows and refunds | 1 and 1 | 1 and 1 |
| Final stage | `COMPLETED` | `COMPLETED` |

## Findings

1. **Idempotency by operation ID worked** because the refund and its record share a transaction. An operation that cannot run in one transaction would lose this.
2. **Idempotency is not enough; the Workflow has to reconcile.** A retry can fail for reasons unrelated to the operation, such as an expired grant or revoked access. A failed retry does not mean a failed operation, and the ledger is the source of truth.
3. **Changing Workflow code changes what in-flight executions replay.** Without the replay test, the fix would have broken Workflows retrying `issueRefund` during a deployment.
4. **Not exactly-once.** The refund was written once, but the Activity ran twice and, in case A, two credentials were issued. The guarantee is at most one refund per operation ID and an accurate report.
