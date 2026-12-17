# ADR 0007: Transactional operation ledger for idempotency

Date: 2026-12-17. Status: Accepted.

## Context
Activities are at-least-once. A crash after commit and before Temporal records completion causes a retry (Experiment 5).

## Decision
- Table `ops.operation_ledger(operation_id PK, digest, approval_jti UNIQUE, workflow_id, run_id, approved_by, status, result jsonb, committed_at, attempt, db_user)`.
- `apply_remediation` calls `ops.apply_create_index(...)`, a `SECURITY DEFINER` function that, in the caller's transaction, returns the stored result if `operation_id` already exists (refusing a different digest), checks the allow-list, runs `CREATE INDEX <deterministic name>` and inserts the ledger row. Verified in Phase 1 spike S5. A concurrent second attempt fails on the index name or the ledger key and re-reads the result.
- Use plain `CREATE INDEX` (not `CONCURRENTLY`) because `CONCURRENTLY` cannot run in a transaction block. It blocks writes to the table during the build; acceptable on the sandbox and measured.
- Whether an already-committed result can be returned after remediation access has been revoked is decided by evidence in Experiment 6. Initial position: returning a recorded result is a read, not a new mutation, and requires a valid approval grant for that operation and MCP remediate scope, but not remediation database credentials.

## Consequences
No claim of exactly-once. The guarantee is: at most one committed mutation per `operation_id`.

## Amendment (Experiment 5)

Idempotency alone left the Workflow able to report `ACCESS_DENIED` for a change that had committed (crash after commit, then the grant expired before the retry). The Workflow now reads the ledger with `getOperationStatus` whenever `applyRemediation` fails, and reports the recorded outcome. The change is guarded by `patched('reconcile-after-apply-failure')`.
