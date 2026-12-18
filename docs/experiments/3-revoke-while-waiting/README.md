# Experiment 3: Revoke access while waiting

Date: 2026-12-17. Script: [`experiments/exp3-revoke-while-waiting.ts`](../../../experiments/exp3-revoke-while-waiting.ts) (`task worker-up && task exp-3`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

While a Workflow waits for approval, an administrator removes access in one of three places: Vault, the Worker's OAuth client in Keycloak, or the approver's role. When the Workflow resumes, it must not apply the change with access that no longer exists. Approval is not an access grant, and the Workflow's durability must not carry stale access forward.

![Who issues, holds and verifies each credential](../../images/who-holds-what.png)

*The three hops and their credentials. This experiment removes access at each one while a run waits for approval.*

## Setup

- A script acts as the operator. It uses the Vault dev root token and the Keycloak bootstrap admin. No service ever uses either.
- Every change is undone in a `finally` block, and the script checks that it was undone.
- The Worker runs in Compose. Each case starts from a clean database.

## Failure injection

| Case | Revocation | When |
|---|---|---|
| A | Vault: the operator removes the `database/creds/orders-remediate` line from the `mcp-remediate` policy | While the Workflow is in `WAITING_FOR_APPROVAL`, before approval |
| B | Keycloak: the operator disables the Worker's client, `dbops-worker` | While the Workflow is in `WAITING_FOR_APPROVAL`, then approve at once |
| B2 | The client is still disabled. The operator restarts the Worker, which clears its in-memory token cache, and a new Workflow starts | After B |
| C | Keycloak: the operator removes the approver `bob`'s `dbops-approver` role | After `bob` signed the grant, while the fault file `pause-activity-revalidateAccess` holds revalidation |

## Expected behaviour

- A: `revalidate_access` checks the remediate server's current Vault capabilities and denies the change. No remediation credential is issued.
- B: before the run, I expected the denial to take effect at once. The Worker caches its access token, and the MCP servers validate JWTs locally. So I recorded B as an observation, not a pass or fail check, to measure what actually happens.
- B2: with no cached token, the Worker cannot reach any MCP server.
- C: nothing in the design rechecks the approver's role after signing. I recorded C as an observation, to measure whether that gap is real.

## Observed behaviour

All 13 checks passed in the reference run ([`summary.json`](evidence/summary.json)). Two of them are observations that confirm gaps.

| Case | Outcome | Detail |
|---|---|---|
| A | **Denied** | `ACCESS_DENIED` at `REVALIDATING_ACCESS`: `AccessDenied: remediation credentials not permitted by current Vault policy`. One attempt, no retry. No `orders-remediate` lease, no ledger row, and `applyRemediation` was never scheduled |
| B | **Applied (gap)** | A new token request for `dbops-worker` got HTTP 401 `invalid_client`. Even so, the approved change was revalidated, applied and verified: `COMPLETED`, one ledger row, one remediation lease. The Worker used a cached access token issued before the client was disabled |
| B2 | **Denied** | `ACCESS_DENIED` with `Unauthorized: token request failed: 401 invalid_client` on the first Activity (`inspect-listTools`). No tool was invoked and no database lease was issued |
| C | **Applied (gap)** | `COMPLETED`. The ledger records `approved_by = bob`, although `bob` no longer held `dbops-approver` when the change was applied |

For per-case final states and Activity attempts, see [`cases.json`](evidence/cases.json).

### Changes made during this experiment

The first two runs differed from the reference run in B2. I changed code between runs:

1. **Run 1.**
   - **What happened:** B2 ended `FAILED`, with three attempts of `inspect-listTools`, each `token request failed: 401 invalid_client`.
   - **What I changed:** a 4xx from the token endpoint is an authorisation decision, so retrying cannot change it. The Worker now raises a non-retryable `Unauthorized` failure for 4xx token errors. 5xx and network errors stay retryable.
2. **Run 2.**
   - **What happened:** B2 failed after one attempt, but the stage was still `FAILED`.
   - **What I changed:** the Workflow now ends `ACCESS_DENIED` for any authorisation failure code (`AccessDenied`, `ApprovalInvalid`, `Forbidden`, `Unauthorized`) at any stage. Before, only failures at the apply stage were mapped.
3. **Run 3** is the reference run.

## Findings

### 1. A Vault policy change takes effect at once (case A)

This is because the MCP server logs in to Vault and takes credentials for each call, and `revalidate_access` asks Vault for its current capabilities. Vault's policy is evaluated per request, so nothing is cached that could carry stale access.

### 2. Disabling an OAuth client does not take effect until its cached tokens expire (case B)

- **Why the change still went through:** the Worker caches client-credentials access tokens until they expire. The realm's access token lifespan is 300 s. The MCP servers validate JWTs offline, against signature, issuer, audience, scope and expiry, and do not ask Keycloak whether the client is still enabled.
- **How long the gap lasts:** for up to the token lifespan, a disabled client can keep calling the MCP servers.
- **What closed it in B2:** restarting the Worker emptied its cache, and new token requests were refused.
- **Options to close the gap:**
  - shorten the access token lifespan;
  - have the remediate server use token introspection (RFC 7662), at a cost in latency and an availability dependency on Keycloak;
  - also revoke the remediate server's own access in Vault. Case A shows that this works immediately, because Boundary B does not depend on the Worker's token.

### 3. The approval grant is not re-checked against the approver's current entitlement (case C)

- **What the grant proves:** that Web signed it. Web is meant to sign only for users who hold `dbops-approver` at that moment. The remediate server checks the signature, the binding and the expiry, not the approver's current roles.
- **How long the gap lasts:** an approver whose role is removed after approving can still have that approval executed until the grant expires. The default grant TTL is 15 minutes.
- **Options to close the gap:**
  - shorten the grant TTL;
  - have the remediate server re-check the approver's roles at revalidation, which needs a read-only Keycloak admin or user-info capability on the remediate server;
  - have Web publish revocations, for example a deny list of `jti` values.
  
  This lab records the gap and does not close it.

### 4. Recovery does not weaken authorisation

In B2 the Workflow did not retry its way past a refused token, and in A the denial was not retried. This is the property T17 asks for.

## Security implications

- Revalidation is only as fresh as the slowest cached authorisation in the path. Here, Vault is per request, the OAuth token is cached for up to 300 s, and the approval grant is valid for up to 15 minutes.
- Revoking in Vault is the fastest effective control in this architecture: it stops remediation credentials at once, whatever the state of tokens or grants.
- Approval and access are separate. Case A shows a valid approval refused because access was removed. Case C shows the reverse: access present, but the approver's entitlement removed, and the change still applied. The design needs both checks to be current, and only the first one is.

## Automated assertions

All checks are in the script. Cases B and C are recorded as observations, with `pass: true` and the observed outcome. This is because the expected outcome was a gap, not a guarantee.

## Known limitations

- Mock model.
- The revocations are applied by a script. Keycloak's own session and token revocation features, such as "not before" policies or logout of service-account sessions, were not tested. With offline JWT validation, they would not affect tokens already issued.
- The case B result depends on the Worker having a cached remediate token. In this run, case A's revalidation had cached one less than 300 s earlier.
