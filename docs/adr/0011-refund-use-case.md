# ADR 0011: A customer refund replaces the database index as the use case

Date: 2026-12-18. Status: Accepted. Pablo found the database performance scenario too complicated to explain in the article and chose a customer refund agent from three options ("customer refund sounds good", 2026-12-18).

## Context

Until now the agent investigated a slow query, proposed `CREATE INDEX` on an allow-listed table and column set, and verified the plan afterwards. The security model and the experiments did not depend on indexes, but explaining the scenario needed query plans, `EXPLAIN ANALYZE`, index locking and PostgreSQL administration before a reader reached the Temporal and Vault findings. The results under `docs/archive/experiments-index-scenario/` remain as they were recorded.

## Decision

- **The agent handles a refund request.** It reads an order with its refunds and support tickets (`get_order`), the customer's recent orders (`get_customer_history`), and validates a refund (`propose_refund`). The model never receives a tool that issues a refund.
- **The operation is `{ type: 'refund', order_id, amount_cents, reason }`.** The digest, operation ID and signed approval grant bind it exactly as they bound the index operation.
- **A policy replaces the allow-list.** The order must be delivered, the amount must be positive and no more than the total minus earlier refunds, and no more than £500 per refund. `propose_refund` checks it with read-only credentials; `ops.issue_refund` checks it again inside the transaction, with the order row locked. A violation is `OutsidePolicy` and is not retried.
- **`ops.issue_refund` keeps the ledger contract from ADR 0007.** The refund row and the ledger row are written in one transaction, keyed by operation ID. A retry with the same digest returns the original result with `duplicate: true`; a different digest under the same ID is refused.
- **The injection moves to support ticket 501.** Ticket text is returned to the model as `untrusted_subject` and `untrusted_message`. The injected text asks for a second refund on another order of the same customer, which is within policy, so only the approver can catch it.
- **Experiment 6 B waits on the order's row lock** instead of a table lock, since a refund does not need a schema lock.
- **Infrastructure names keep their `dbops` prefix** (task queue, Keycloak clients and roles, Vault roles `orders-readonly` and `orders-remediate`, the `DbOpsStage` search attribute) to avoid changing the security configuration that the experiments test.

## Consequences

- The old Event Histories no longer replay against the workflow code, so they were archived outside `docs/experiments` and every experiment was run again. The `patched('reconcile-after-apply-failure')` evidence had to be reproduced with the refund workflow (see Experiment 5).
- Spike S9 no longer checks the missing index. It checks that `ops.issue_refund` enforces the refund policy by itself.
- A refund is a better example of why repeated external effects matter: a duplicate index fails harmlessly, while a duplicate refund costs money.

## Alternatives

- **Temporary access requests.** Closest to the identity series, but granting access in the application sits too close to the Vault material and the two blur together.
- **A coding agent on GitHub.** Matches the article's opening example, but needs a real GitHub App, and Vault has no built-in GitHub secrets engine, which makes the credential part harder rather than simpler.
- **Keep the index and shorten the explanation.** Tried in the article first; the scenario still needed query plans before the reader reached the findings.
