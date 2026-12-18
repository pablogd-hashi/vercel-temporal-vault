# Experiment 0: Baseline

Date: 2026-12-17. Script: [`experiments/exp0-baseline.ts`](../../../experiments/exp0-baseline.ts) (`task exp-0`). Evidence: [`evidence/`](evidence/). Workflow `dbops-cd697be9-4e3d-495d-baea-0664be9445a0`.

**Model: deterministic mock** (`MODEL_PROVIDER=mock`, ADR 0008). The agent's tool choices are scripted, so this run establishes the infrastructure, security and durability baseline, not model behaviour. A real-model run is pending a provider choice.

## Hypothesis
The complete workflow runs end to end with every external call recorded as an Activity, credentials issued just in time and revoked, and no credential in persisted history.

## Setup
Compose stack after `task reset && task up && task bootstrap`; Worker on the host (`scripts/worker-host.sh`); database reset (no `dal_` indexes, empty ledger). The script plays Web's role for approval: it signs a grant with Web's key and sends the `approve` Signal.

## Failure injection
None.

## Expected behaviour
Stages advance from `INSPECTING` to `COMPLETED`; the agent calls `inspect_database`, `diagnose_query` and `propose_remediation`; the Workflow waits for approval; one index is created and recorded once; the query plan changes from a sequential scan to an index scan.

## Observed behaviour
All 10 checks passed ([`summary.json`](evidence/summary.json)).

| Measure | Observed |
|---|---|
| Stage sequence | `SUBMITTED, INSPECTING, DIAGNOSING, PROPOSING_REMEDIATION, WAITING_FOR_APPROVAL, REVALIDATING_ACCESS, APPLYING_REMEDIATION, VERIFYING, COMPLETED` ([`final-state.json`](evidence/final-state.json)) |
| Agent tool calls | `inspect_database`, `diagnose_query`, `propose_remediation` (each an `inspect-callTool` Activity) |
| Query before | `Limit > Gather Merge > Sort > Seq Scan on orders`; median 59.4 ms (min 48.0, max 88.5) over 5 runs |
| Remediation | `CREATE INDEX dal_orders_f110802dabff ON orders.orders (customer_id, created_at)`, built in 1.66 s, attempt 1 |
| Query after | `Limit > Index Scan on orders using dal_orders_f110802dabff`; median 0.028 ms (min 0.024, max 1.127) |
| Ledger | One row bound to this Workflow and approver `bob` ([`ledger.json`](evidence/ledger.json)) |
| Vault leases | 7 issued (6 `orders-readonly`, 1 `orders-remediate`), 7 revoked ([`vault-audit.json`](evidence/vault-audit.json)) |
| Event History | 109 events, 44 payloads decoded and scanned: no Keycloak secret, Vault token, Vault-generated username, lease ID, connection string or access token. The approval grant is present, by design, as the `approve` Signal payload |
| Wall-clock time | 6.4 s including approval (mock model) |

Timings are from one run on one laptop and are indicative only.

## Automated assertions
`experiments/exp0-baseline.ts` asserts each row above. `tests/workflow-replay.test.ts` replays this history against the current Workflow code.

## Logs and execution history
- Temporal history: [`history.json`](evidence/history.json) (Temporal UI: `http://localhost:28233/namespaces/default/workflows/dbops-cd697be9-4e3d-495d-baea-0664be9445a0`).
- Vault audit summary (path, role, identity, hashed lease ID): [`vault-audit.json`](evidence/vault-audit.json).
- PostgreSQL connection and disconnection lines with usernames hashed: [`postgres-connections.log`](evidence/postgres-connections.log).

## Findings
1. **The replay harness must use the original Workflow ID.** The first replay test failed with `TMPRL1100 Nondeterminism error: No command scheduled for event TimerCanceled`. The test passed the file name as the Workflow ID; the `approve` Signal handler compares the grant's `wf` claim with `workflowInfo().workflowId`, so in replay it rejected the Signal and never cancelled the approval timer. With the original Workflow ID, replay succeeds. Any Workflow logic that depends on `workflowInfo()` makes replay tests sensitive to these values.
2. **The approval grant is persisted in history.** It is not a database, Vault or MCP credential, it is bound to one operation, and it expires after 15 minutes, but anyone with history access can read who approved what. Phase 6 (payload encryption) is the mitigation for its confidentiality.
3. **The workflow bundle needed `dynamicImportMode: 'eager'`.** `ai` imports `@vercel/oidc` dynamically through the gateway provider, which webpack split into a separate chunk that the Workflow sandbox cannot load (`Automatic publicPath is not supported`).

## Security implications
The model never received a credential: tool results carry only lease metadata. The Workflow and its history carry the approval grant but no credentials. Each credential lived for one tool call.

## Known limitations
- Mock model: no evidence about real model decisions yet.
- Worker ran on the host for this run; Experiment 1 runs it in Compose so it can be killed.
