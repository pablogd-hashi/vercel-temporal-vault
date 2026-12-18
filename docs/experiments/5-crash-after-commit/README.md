# Experiment 5: Crash after commit

Date: 2026-12-17. Script: [`experiments/exp5-crash-after-commit.ts`](../../../experiments/exp5-crash-after-commit.ts) (`task worker-up && task exp-5`). Evidence: [`evidence/`](evidence/), first run in [`evidence/run-1/`](evidence/run-1/). Model: deterministic mock.

## Hypothesis

Temporal gives at-least-once execution for Activities, not exactly-once external effects. If the Worker dies after the database change commits but before Temporal records the result, the Activity runs again. The design must turn that second execution into a no-op that reports the original result, and the Workflow's final state must match the database.

![The window between the change being saved and Temporal recording the Activity](../../images/commit-window.png)

*The window between the change being saved and Temporal recording the Activity.*

## Setup

- `apply_remediation` calls the `SECURITY DEFINER` function `ops.apply_create_index`. It builds the index and writes the ledger row in one transaction, keyed by `operation_id` (ADR 0007).
- A repeat call with the same `operation_id` and digest returns the stored result, marked `duplicate`.
- The fault file `crash-after-commit` makes the Worker `SIGKILL` itself right after `apply_remediation` returns. At that point the server has committed and replied, but the Worker has not reported completion to Temporal. The Worker deletes the file first, so the fault fires once.
- The script restarts the Worker container after it exits.
- `applyRemediation` has a heartbeat timeout of 30 s and up to 5 attempts.

## Failure injection

| Case | Grant TTL | Effect |
|---|---|---|
| A | 15 minutes | The grant is still valid when Temporal retries |
| B | 20 s | The grant has expired by the retry. Detection takes about 30 s (the heartbeat timeout) |

## Expected behaviour

- A: attempt 2 gets a fresh remediation credential, and the function returns the attempt 1 result. The Workflow records `already_committed` and completes. There is one ledger row and one index.
- B: attempt 2 is refused (`ApprovalInvalid`) and not retried. The change exists all the same. The Workflow must report what happened in the database, not the refusal.

## Observed behaviour

### Run 1: case B failed

The first run passed 11 of 12 checks ([`run-1/summary.json`](evidence/run-1/summary.json)). It failed this one:

```
FAIL B: the Workflow's final state agrees with the database (change exists):
     {"workflowStage":"ACCESS_DENIED","ledgerRows":1,"indexes":1}
```

The index existed and the ledger recorded it as committed by attempt 1. But the Workflow reported `ACCESS_DENIED`, because it took the retry's refusal as the outcome. An operator looking at the Workflow would conclude that nothing changed. The Workflow is wrong, not the database, and Temporal's guarantees do not cover this: Temporal faithfully recorded a refused Activity.

### Fix

When `applyRemediation` fails for any reason, the Workflow now reads the ledger through a new `getOperationStatus` Activity before reporting.

- **The status read:** it uses the remediate server's `get_operation_status` tool. That tool needs an approval grant bound to the operation, with a valid signature, but it does not enforce expiry. It reads with `orders-readonly` credentials.
- **If the ledger has a record:** the Workflow records `operation.reconciled` with the failure code, sets `application.reconciled = true` and goes on to verification.
- **If there is no record:** it ends `ACCESS_DENIED` or `FAILED` as before.

### Run 2: replay caught the fix

The fix changed the Workflow's command sequence. `tests/workflow-replay.test.ts` then failed on the run 1 history:

```
[TMPRL1100] Nondeterminism error: Activity machine does not handle this event:
HistoryEvent(id: 95, UpsertWorkflowSearchAttributes)
```

The fix is wrapped in `patched('reconcile-after-apply-failure')`. The run 2 history was recorded by the unpatched fix, so it then failed in the opposite direction:

```
UpsertWorkflowSearchAttributesMachine does not handle HistoryEvent(id: 95, ActivityTaskScheduled)
```

I discarded the run 2 evidence and reran with the patched code.

### Reference run (run 3): all 12 checks passed

[`summary.json`](evidence/summary.json), [`cases.json`](evidence/cases.json)

| | Case A | Case B |
|---|---|---|
| Attempt 1 | Committed. The Worker crashed 9 s after approval | Committed. The Worker crashed 3 s after approval |
| Attempt 2 | Started after the heartbeat timeout. The server logged `operation.duplicate_prevented`. Status `already_committed` | Started after the heartbeat timeout. The server logged `operation.denied ApprovalInvalid`. Failed, and not retried |
| Reconciliation | Not needed | `getOperationStatus` found the ledger row committed by attempt 1. The Workflow logged `operation.reconciled` (`applyFailure: ApprovalInvalid`) |
| Remediation credentials | 2: one per attempt | 1: attempt 2 was refused before it got a credential |
| Ledger rows and indexes | 1 and 1 | 1 and 1 |
| Final stage | `COMPLETED`. Verification used the index | `COMPLETED`. Verification used the index |
| Event History | No credentials | No credentials |

## Findings

1. **Idempotency by operation ID worked.** Case A shows the core property: the second execution of a committed operation does nothing and returns the original result. This holds because the change and its ledger row are in one transaction. A remediation that cannot run in a transaction, such as `CREATE INDEX CONCURRENTLY`, would lose this property (ADR 0007).
2. **Idempotency is not enough. The Workflow also has to reconcile.** A retry can fail for a reason unrelated to the change, such as an expired grant, revoked access or a network error. When that happens, the Workflow's result can contradict the database. A retry that fails does not mean the operation failed. The ledger is the source of truth, and the Workflow has to read it.
3. **Authorisation and idempotency interact.**
   - **Where the check runs:** the remediate server verifies the grant before it looks at the ledger.
   - **Why that order:** a refusal does not reveal whether an operation exists to a caller who is not authorised.
   - **What it costs:** an authorised but expired retry cannot learn the outcome through `apply_remediation`. The separate status read, which allows expired grants, is the deliberate exception.
   - **What it exposes:** anyone holding a once-valid grant can read that operation's recorded result, but cannot change anything.
4. **The replay test earned its place.** Without it, the reconciliation change would have broken in-flight Workflows, the ones waiting in `applyRemediation` retries, at deployment.
5. **Not exactly-once.** The database change ran once. Two Activity executions happened, and two remediation credentials were issued in case A. The guarantee is "at most one commit per operation ID, and an accurate report". It is not exactly-once execution.

## Automated assertions

- 12 checks in the script.
- `tests/workflow-replay.test.ts` replays [`run-1/history-B.json`](evidence/run-1/history-B.json), which runs the patched code down the old path, and the reference histories, which run it down the new path.

## Security implications

- The retry in case A got a new credential and was re-authorised in full. No credential or session survived the crash.
- In case B, an expired grant was refused for the mutation even though the operation had already succeeded. The approval's time limit held during crash recovery.
- `get_operation_status` widens read access slightly, as described in finding 3. It returns ledger metadata only: operation ID, digest, attempt, time and result. It never returns credentials.

## Known limitations

- **One crash point:** after the server commits and replies. A crash while the server is still building the index is a different case. The server would finish and commit, and the retry would find either the committed row or, if it overlapped, a lock wait. That case is not tested.
- **Recovery took about 30 s:** this is the heartbeat timeout. A longer timeout would mean slower recovery, and a shorter one would risk false timeouts during long builds (see Experiment 1).

## Rerun with the payload codec on (Phase 6)

Date: 2026-12-17. Evidence: [`evidence-codec/`](evidence-codec/) (all 12 checks passed) and [`evidence-codec-run-1/`](evidence-codec-run-1/) (10 of 12).

In the first rerun, case B did not behave as designed: the retried apply was accepted as a duplicate (`operation.duplicate_prevented`) instead of being refused for an expired grant. The cause was clock skew, not the codec:

- The script recorded `approvedAt` as 11:56:16 on the Mac, after its Signal call returned. The Temporal server recorded the Signal at 11:55:26, and the remediate server logged the commit at 11:55:27. The Mac's clock was about 50 s ahead of the Docker VM's at that moment.
- The grant was signed with the Mac's clock (TTL 20 s) and checked with the VM's clock. Seen from the VM, it was valid until about 11:56:36. The retry arrived at 11:56:30, so it was still valid.
- A few minutes later both clocks agreed to the second, and the rerun passed.

**Finding:** grant expiry depends on the signer's and the verifier's clocks agreeing. Fifty seconds of skew extended a 20 s grant to about 70 s. With the default 15-minute TTL that is a small change in proportion, but it is not bounded by anything in the design. A real deployment needs synchronised clocks, and could bound the grant's life on the verifier side too, for example by refusing a grant whose `iat` is in the future.
