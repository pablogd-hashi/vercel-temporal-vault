# ADR 0007: Transactional operation ledger for idempotency

Date: 2026-12-17. Status: Accepted.

## Context
Activities are at-least-once. A crash after commit and before Temporal records completion causes a retry (Experiment 5).

## Decision
- Table `ops.operation_ledger(operation_id PK, digest, approval_jti UNIQUE, workflow_id, run_id, approved_by, status, result jsonb, committed_at, attempt, db_user)`.
- `apply_remediation` runs `BEGIN; INSERT ledger ...; CREATE INDEX <deterministic name> ...; COMMIT;`. A unique violation on `operation_id` means already committed: return the stored result with `duplicate_prevented=true`.
- Use plain `CREATE INDEX` (not `CONCURRENTLY`) because `CONCURRENTLY` cannot run in a transaction block. It blocks writes to the table during the build; acceptable on the sandbox and measured.
- Whether an already-committed result can be returned after remediation access has been revoked is decided by evidence in Experiment 6. Initial position: returning a recorded result is a read, not a new mutation, and requires a valid approval grant for that operation and MCP remediate scope, but not remediation database credentials.

## Consequences
No claim of exactly-once. The guarantee is: at most one committed mutation per `operation_id`.
