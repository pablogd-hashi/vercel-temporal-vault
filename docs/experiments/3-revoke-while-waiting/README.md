# Experiment 3: Revoke access while waiting

Date: 2026-12-18. Script: [`experiments/exp3-revoke-while-waiting.ts`](../../../experiments/exp3-revoke-while-waiting.ts) (`task exp-3`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

While a Workflow waits for approval, an administrator removes access in Vault, in Keycloak or from the approver. When the Workflow resumes, it must not issue the refund with access that no longer exists.

## Setup

A script acts as the operator with the Vault dev root token and the Keycloak bootstrap admin, which no service uses. Every change is undone in a `finally` block and the undo is checked.

| Case | Revocation | When |
|---|---|---|
| A | Vault: remove `database/creds/orders-remediate` from the `mcp-remediate` policy | While the Workflow waits for approval |
| B | Keycloak: disable the Worker's client, `dbops-worker` | While waiting, then approve at once |
| B2 | Client still disabled; restart the Worker (empty token cache) and start a new Workflow | After B |
| C | Keycloak: remove bob's `dbops-approver` role | After bob signed the grant, while revalidation is held |

B and C are recorded as observations, because nothing in the design re-checks a cached token or the approver's role.

## Result

All 13 checks passed ([`summary.json`](evidence/summary.json)); two are observations that confirm gaps.

| Case | Outcome |
|---|---|
| A | `ACCESS_DENIED` at revalidation: `AccessDenied`, "remediation credentials not permitted by current Vault policy". Not retried. No remediation credential, no ledger row |
| B | A new token request for the disabled client was refused (`401 invalid_client`). The approved Workflow still **completed**, using an access token issued before the client was disabled. One ledger row, one remediation lease |
| B2 | With an empty token cache, the new Workflow ended `ACCESS_DENIED` (`Unauthorized`) and no database credential was issued |
| C | The refund was **issued** although bob no longer held the approver role. The ledger records `approved_by: bob` |

## Findings

1. **Vault policy is checked at use.** Removing the permission while the Workflow waited was enough to stop the refund, because the MCP server asks Vault for a credential at the moment of each call.
2. **A cached OAuth token outlives disabling its client** until it expires (5 minutes here). MCP servers validate JWTs locally, so they cannot see the change. Shorter token lifetimes or introspection would narrow the window.
3. **An approval stays valid after the approver loses the role** until the grant expires (15 minutes by default). Neither the Workflow nor the remediate server checks the role again.
