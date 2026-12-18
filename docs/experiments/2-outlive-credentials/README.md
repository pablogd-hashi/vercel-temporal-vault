# Experiment 2: Outlive the credentials

Date: 2026-12-18. Script: [`experiments/exp2-outlive-credentials.ts`](../../../experiments/exp2-outlive-credentials.ts) (`task exp-2`, about 2 minutes). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

The Workflow can wait for approval longer than any database credential lives, because it holds no credential while it waits. After approval it gets new credentials rather than renewing old ones. Durable execution does not extend authorisation either: if the approval grant expires before the refund is issued, the refund is denied.

## Setup

- The Vault database roles issue credentials with a 60-second TTL. The MCP servers take one credential per tool call and revoke it when the call ends.
- Case A withholds approval for 90 s after the Workflow reaches `WAITING_FOR_APPROVAL`.
- Case B signs a grant with a 5-second TTL and holds `revalidateAccess` with the pause fault, so the grant expires between approval and revalidation.

## Result

All 16 checks passed ([`summary.json`](evidence/summary.json)).

- **A:** the approval arrived 91 s after the last inspection credential was issued. At that moment no database role or session from the inspection phase existed. After approval, new credentials were issued for revalidation, the refund and verification; none was renewed and no renewal was requested. The Workflow completed with one ledger row.
- **B:** `revalidate_access` refused the expired grant with `ApprovalInvalid` (`approval expired`), which is not retried. The Workflow ended `ACCESS_DENIED`, `issueRefund` was never scheduled, no remediation credential was issued, and there was no ledger row or refund.
- **Vault:** 10 leases issued and 10 revoked by the MCP servers. No credential in Event History.

## What it shows

Recovering or resuming the Workflow never depends on recovering a database credential. The only authorising artefact persisted in history is the signed approval grant, and its expiry applies however long the Workflow waits.
