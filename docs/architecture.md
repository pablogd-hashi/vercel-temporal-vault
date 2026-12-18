# Architecture

Status: design agreed in Phase 0 (2026-12-17), updated to match the implementation (2026-12-18). Decisions are recorded in [`docs/adr/`](adr/). Research behind each decision is in [`research.md`](research.md).

Central hypothesis: **execution state should be durable; access to protected resources should be ephemeral and continuously authorised.**


## 1. Components

![The components of the lab and what each one talks to](images/stack.png)

| Component | Runs where | Owns | Never holds |
|---|---|---|---|
| **Web** (Next.js 16, `apps/web`) | Locally with `next dev`; later Vercel | User sign-in (OIDC), starting Workflows, reading state via Queries, signing approvals | Durable state, DB credentials, Vault tokens, MCP tokens |
| **Temporal Service** (`temporalio/temporal` dev server) | Docker Compose | Event History, timers, task queues, Temporal UI | Credentials of any kind (by design, and checked by a leakage test) |
| **Worker** (`services/worker`) | Docker Compose, independent of Web | Workflow code, AI SDK agent loop, model calls, MCP client | Vault tokens, DB credentials |
| **MCP inspect server** (`services/mcp-server`, mode `inspect`) | Docker Compose, internal network | Read-only tools, proposal validation | Remediation credentials |
| **MCP remediate server** (same code, mode `remediate`) | Docker Compose, internal network | `issue_refund`, approval verification, operation ledger | Read-only role is not needed; holds the refund role only |
| **Keycloak** | Docker Compose | Authorisation server (OAuth 2.1 / OIDC) for users, Worker and MCP servers | Database credentials |
| **Vault** (dev mode) | Docker Compose | JWT auth, policies, database secrets engine, leases, Transit key for payload encryption, audit log | Nothing is stored in KV; no static application secrets |
| **PostgreSQL `ordersdb`** | Docker Compose | Synthetic customers, orders, refunds and support tickets; refund policy; operation ledger | Temporal persistence (Temporal uses its own SQLite file) |
| **lab-admin** (`services/lab-admin`) | On the host, 127.0.0.1 only, started by `task lab` | Failure injection and observation for the playground ([section 11](#11-playground-and-lab-admin)) | Never deployed; holds the same operator credentials as the experiment scripts |

The Worker and both MCP servers are long-running processes that do not depend on the Web lifecycle.

## 2. Request lifecycle

![Figure 1: Durable agent lab architecture](diagrams/architecture.svg)

*Figure 1. Badges match the numbered steps below. Source: [`diagrams/architecture.yaml`](diagrams/architecture.yaml), built with the HVD diagram style; dark variant `architecture-dark.svg`, editable `architecture.drawio`. Flight icons have no Temporal or Keycloak mark, so those tiles use neutral icons.*

1. A signed-in user submits a refund request (by default: customer 77 says order 1042 arrived damaged, support ticket 501). Web starts `refundAgentWorkflow` with Workflow ID `refund-<uuid>` and the user's subject (`sub`) as `requestedBy`. No token is passed.
2. **INVESTIGATING / ASSESSING.** The Workflow runs an AI SDK `generateText` loop with `TemporalProvider` and the tools of `TemporalMCPClient({ name: 'inspect' })`: `get_order`, `get_customer_history` and `propose_refund`. Each model call and each tool call is an Activity, recorded in history. `stopWhen` bounds the loop.
3. **PROPOSING_REFUND.** A second model call returns a structured assessment with a proposed refund (`Output.object`). The Workflow then calls `propose_refund` deterministically (not via the model). The server checks the refund policy with read-only credentials and returns a **canonical operation** and its SHA-256 **digest**. The Workflow derives `operationId = sha256(workflowId + digest)`.
4. **WAITING_FOR_APPROVAL.** The Workflow blocks on `condition()` with a configurable timeout. No Worker needs to run while it waits.
5. The approver reviews the canonical operation in Web. Web verifies the user's session and role, re-reads the proposal (with the `getState` Query, or from Event History when no Worker is running, because a Query needs a Worker), and signs an **approval grant**: a short-lived Ed25519 JWT with `aud=mcp-remediate`, `sub`, `workflowId`, `runId`, `operationId`, `digest`, `jti`, `exp`. Web sends it to the Workflow with the `approve` Signal. Rejection and cancellation are Signals carrying the approver's subject.
6. **REVALIDATING_ACCESS.** An Activity asks the remediate server to pre-check: approval signature and binding, Keycloak token scope, and a fresh Vault login with a capability check on `database/creds/orders-remediate`. Access-denied is non-retryable.
7. **ISSUING_REFUND.** An Activity calls `issue_refund(operationId, operation, approvalGrant)`. The server re-verifies everything, obtains a fresh credential and calls `ops.issue_refund`, which in **one PostgreSQL transaction** locks the order, checks the ledger and the policy, inserts the refund and the ledger row (keyed by `operationId`). It closes the connection and revokes the lease.
8. **VERIFYING.** `verifyRefund` reads the order back with fresh read-only credentials and counts the refunds recorded for this operation.
9. **COMPLETED.** A final report (structured) is stored as the Workflow result.

![The life of one approved operation](images/approval-grant.png)

*The approval grant names one operation in one run. It is a decision, not a credential ([ADR 0004](adr/0004-signals-and-signed-approval-grants.md)).*

Failure states: `REJECTED`, `CANCELLED`, `FAILED`, `ACCESS_DENIED`. Every stage change is exposed through the `getState` Query and the `DbOpsStage` search attribute.

## 3. Identities

![Who holds which credential](images/02-who-holds-what.png)

*Who issues, holds and verifies each credential. Detail and test evidence: [durable-access.md](durable-access.md).*

The six identities in the brief are kept separate.

| # | Identity | Issued by | Presented to | Form | Lifetime |
|---|---|---|---|---|---|
| 1 | **User** (requester, approver) | Keycloak realm `lab`, auth code + PKCE | Web only | OIDC session (server-side cookie) | Session |
| 2 | **Worker workload** | Keycloak confidential client `dbops-worker` | Keycloak token endpoint | Client credentials (local: client secret; recommended: private-key JWT) | Bootstrap secret |
| 3 | **MCP client access token** | Keycloak, `client_credentials` + `resource` | One MCP server | JWT, `aud` = that server's URL, scope `mcp:inspect` or `mcp:remediate` | 5 min |
| 4 | **MCP server authorisation** | Server code | n/a | Audience, issuer, expiry and scope checks per tool, plus approval grant for remediation | Per request |
| 5 | **MCP server workload identity to Vault** | Keycloak clients `mcp-inspect` / `mcp-remediate`, `aud=vault` | Vault JWT auth (`jwks_url`) | JWT, never the Worker's token | 5 min, exchanged for a Vault token of 2 min, `token_num_uses` bounded |
| 6 | **Database credentials** | Vault database secrets engine | PostgreSQL | Dynamic role `v-…`, password | 60 s TTL target (Experiment 2) |

![Who issues, holds and verifies each credential](images/who-holds-what.png)

Every credential lives for minutes or less. The Workflow can wait for a day, so it never holds one: each step obtains what it needs when it runs.

![How long each piece lives](images/lifetimes.png)

The **approval grant** is a seventh artefact: a bound, single-use authorisation decision, not an identity credential. It is signed by Web, not by the Worker, so a compromised Worker cannot forge approval.

## 4. Security boundaries

### Boundary A: Worker to MCP servers

- MCP Streamable HTTP over the Compose internal network. Servers are not published on host ports except when explicitly enabled for debugging.
- Servers are OAuth resource servers. They publish RFC 9728 metadata at `/.well-known/oauth-protected-resource`, return 401 with `WWW-Authenticate: Bearer resource_metadata=…` and 403 `insufficient_scope`.
- Tokens are validated with Keycloak's JWKS: signature, `iss`, `aud` exactly equal to the server's own resource URL, `exp`, `azp`/`client_id` = `dbops-worker`, and scope.
- The Worker obtains tokens inside the MCP client factory (in the Activity), using the OAuth client credentials extension. It requests `resource=<server URL>`. If Keycloak ignores `resource`, a per-server client scope with an audience mapper produces the same `aud` (ADR 0003).
- Tokens are injected per HTTP request by a `fetch` wrapper and cached in Worker memory only until shortly before expiry. They never appear in `clientArgs`, tool inputs or results.
- No token passthrough: the MCP server never forwards the Worker's token to Vault or anywhere else.

### Boundary B: MCP servers to Vault

![The MCP server obtains a short-lived credential from Vault when it needs the database](images/where-vault-fits.png)

- Each server mode has its own Keycloak client and its own Vault JWT role (`mcp-inspect`, `mcp-remediate`), with `bound_audiences=["vault"]` and `bound_claims.azp` set to that client.
- Policies: `mcp-inspect` may read only `database/creds/orders-readonly`; `mcp-remediate` may read only `database/creds/orders-remediate` and renew or revoke its own leases. Neither has `sys/` access beyond `sys/capabilities-self`.
- The inspection path physically cannot obtain remediation credentials: it is a different process with a different Keycloak client secret and a Vault role whose policy does not include the remediation path.
- Vault evaluates policy on every request. Removing a path from a policy stops the next credential request at once. Revoking a lease ends only the credential in use: a retry obtains a new one while the policy still allows it ([Experiment 6](experiments/6-revoke-between-attempts/)).

![Revoking a credential versus revoking a permission](images/lease-vs-policy.png)

- Residual trust: both server modes are built from the same image. Anyone who can change the image or the Compose file can give the inspect container the remediate secret. That is an operator-level compromise, outside the boundary (threat model T16).
- Local bootstrap uses Keycloak client secrets generated by `scripts/bootstrap.sh` and written to a git-ignored `.env.local`. AppRole is the documented alternative if no trusted JWT issuer exists.

### Boundary C: MCP servers to PostgreSQL

- Credentials are requested just in time, per tool invocation, used for one connection, and the lease is revoked when the connection closes (best effort; expiry is the backstop).
- Read-only role: `pg_read_all_stats`, `SELECT` on schema `orders`, `default_transaction_read_only = on`, statement timeout.
- Refund role (`orders-remediate`): member of `NOLOGIN` role `orders_remediator`, whose only privilege is `EXECUTE` on `ops.issue_refund`. That `SECURITY DEFINER` function (owned by `orders_owner`) enforces the refund policy, inserts the refund and writes the ledger row in the caller's transaction. Direct inserts, `DROP TABLE` and ledger reads are denied (Phase 1 spikes S5 and S9). In the earlier index version, a design that made the role a member of the table owner was dropped because ownership also allows `DROP TABLE`.
- Custom revocation statements terminate the role's open sessions before dropping it (ADR 0005). Phase 1 spikes showed that neither `VALID UNTIL` nor Vault's default revocation disconnects an open session, and that the default revocation fails outright on this hardened schema ([spike results](experiments/phase-1-spikes/README.md)).
- Credentials and connection strings never leave the server process. Tool results carry lease metadata only (`lease_id` prefix hash, TTL, issue time), never the username, password or full lease ID.

## 5. Tools

| Tool | Server | Model can call? | Effect |
|---|---|---|---|
| `get_order` | inspect | yes | Returns the order, its refunds, the amount still refundable and its support tickets. Ticket text is returned as `untrusted_subject` and `untrusted_message` |
| `get_customer_history` | inspect | yes | Returns the customer's 20 most recent orders with refunded amounts |
| `propose_refund` | inspect | yes (and called again deterministically by the Workflow) | Checks a refund against the policy, returns the canonical operation and digest. No database change |
| `issue_refund` | remediate | **no** | Requires remediate scope, a valid approval grant bound to the operation, fresh Vault authorisation. Idempotent by `operationId` |
| `get_operation_status` | remediate | no | Returns the recorded result of an operation for a grant bound to it, including an expired one |
| `revalidate_access` | remediate | no | Checks the grant and the server's current Vault capability without touching the database |

There is no generic SQL tool. Tool inputs are integers or enums validated by Zod schemas, and every query is parameterised.

## 6. Workflow design

The agent loop is an ordinary AI SDK `generateText` call in Workflow code. `TemporalProvider` turns each model call into an `invokeModel` Activity, and `TemporalMCPClient` turns each tool call into an `inspect-callTool` Activity. The real provider and MCP connections live on the Worker, registered through `AiSdkPlugin` ([ADR 0002](adr/0002-temporal-vercel-ai-sdk-plugin.md)).

![The same agent loop, with and without Temporal](images/agent-loop.png)

If the Worker dies, another Worker replays Event History. Activities that completed are not run again; their results come from history. An Activity that was running is retried after its timeout.

![A new Worker replays the history](images/temporal-replay.png)

- One Workflow type, `refundAgentWorkflow` (`packages/workflows/src/refund-agent.ts`), with explicit stage state machine (`packages/contracts/src/stages.ts`).
- Signals: `approve(grant)`, `reject(reason)`, `cancel(reason)`. Signals are used rather than Updates because Signals are accepted while no Worker is running (ADR 0004). The Workflow validates each Signal (digest and operation ID must match, approver must not be absent) and records rejected Signals in state.
- Query: `getState` returns stage, timeline, assessment, proposal, approval status, lease metadata and errors.
- Activities and their policies:

| Activities | startToClose | Retry | Non-retryable types |
|---|---|---|---|
| `invokeModel` (plugin) | 2 min | 3 attempts, 2 s initial | The common list below |
| `inspect-listTools`, `inspect-callTool` (plugin) | 1 min | 3 attempts | The common list |
| `proposeRefund`, `getOperationStatus`, `verifyRefund` | 1 min | 3 attempts, 1 s initial | The common list |
| `revalidateAccess` | 30 s | 3 attempts, 1 s initial | The common list |
| `issueRefund` | 5 min, heartbeat timeout 30 s (heartbeats every 5 s) | 5 attempts, 2 s initial, backoff 2 | The common list |

The common list is `Unauthorized`, `Forbidden`, `AccessDenied`, `ApprovalInvalid`, `InvalidOperation`, `OutsidePolicy` and `OperationConflict` (`packages/workflows/src/refund-agent.ts`). Authorisation failures end the run as `ACCESS_DENIED`, not `FAILED`.

- **Crash after commit.** If the Worker dies after PostgreSQL commits the refund but before Temporal records the Activity as completed, Temporal runs `issueRefund` again. The refund and its ledger row are written in one transaction, keyed by `operationId`, so the retry returns the stored result. When `issueRefund` fails for any reason, the Workflow reads the ledger with `getOperationStatus` before deciding the outcome. That path is behind `patched()` so older histories still replay ([ADR 0007](adr/0007-transactional-idempotency-ledger.md), [Experiment 5](experiments/5-crash-after-commit/)). The result is at most one refund per operation, not exactly-once execution.

![The window between the change being saved and Temporal recording it](images/commit-window.png)

- Failure injection points are environment-controlled in the Worker and MCP server only, and are disabled unless `LAB_FAULTS_ENABLED=true`. They are never reachable from Web.

## 7. Data that is persisted, and where

| Data | Temporal history | Web | Logs | MCP result |
|---|---|---|---|---|
| User request text | yes (encrypted since Phase 6) | yes | yes (truncated) | no |
| Prompts and model output | yes (encrypted since Phase 6) | summary | no (IDs only) | n/a |
| Tool arguments and results | yes (encrypted since Phase 6) | yes | IDs only | yes |
| Approval grant (signed JWT) | yes (Signal payload) | transient | `jti` only | no |
| MCP access token | **no** | **no** | **no** | **no** |
| Vault token | **no** | **no** | **no** | **no** |
| DB username or password | **no** | **no** | **no** | **no** |
| Lease metadata | hashed lease ID, TTL | yes | hashed lease ID | yes |

Since Phase 6, every payload in Temporal history is encrypted with Vault Transit ([ADR 0009](adr/0009-vault-transit-payload-codec.md)), including failure messages. Search attributes (`DbOpsStage`), Activity and Workflow type names, timings and server-generated timeout messages stay in plaintext.

A canary test injects synthetic credential values and scans history, logs and Web responses for them.

## 8. Observability

- Structured JSON logs (pino) with `workflowId`, `runId`, `activityId`, `attempt`, `toolCallId`, `operationId`, `leaseIdHash`, `traceId`. A redaction list removes `authorization`, `password`, `token`, `secret` and connection strings.
- Correlation: the Worker sends `x-correlation-id` (Workflow ID, Activity ID, attempt) to MCP servers. MCP servers attach it to Vault requests as request metadata in the log and to PostgreSQL as `application_name`, so it shows in `pg_stat_activity` and the ledger.
- Evidence sources: Temporal history export (`temporal workflow show --output json`), Vault audit log (file device, HMAC'd secrets), PostgreSQL logs with `log_connections` and `log_disconnections`, the ledger table.
- The playground's timeline reads these sources for one run ([section 11](#11-playground-and-lab-admin)). Vault and PostgreSQL events are joined to a run by lease hash where the MCP server logged one, otherwise by time; the timeline marks which.
- OpenTelemetry is deferred. It would add a collector and backend for little gain over correlated logs at this size.

## 9. Deployment

Local first: everything runs in Docker Compose except Web, which runs with `next dev` on loopback (`task web`). See [deployment](deployment.md) for the local steps, what Web holds, and the options for Vercel. The Vercel option is Pablo's decision (research section 6). In every option the Worker, MCP servers, Vault and PostgreSQL stay private, and Web reaches only the Temporal frontend endpoint and the OIDC provider.

## 10. Payload encryption with Vault Transit

Temporal records every step of a Workflow in its Event History: the user's request, the model's prompts and replies, tool results and query plans. That record makes the agent durable, and it means anyone who can read Temporal's database or UI can read all of it.

The lab encrypts that data with Vault's Transit secrets engine. Vault holds the key; applications send plaintext and get ciphertext back, or the reverse. The key never leaves Vault ([ADR 0009](adr/0009-vault-transit-payload-codec.md)).

![Payload encryption with Vault Transit](diagrams/payload-encryption.svg)

1. **A codec runs in every Temporal client.** The Worker and Web both use `VaultTransitCodec` ([`packages/security/src/codec.ts`](../packages/security/src/codec.ts)).
1. **Each process logs in to Vault with its own identity.** The Worker uses the Keycloak client `dbops-worker-codec` and Web uses `web-codec`. Each gets a token whose audience is Vault and exchanges it through Vault's JWT auth method for a short-lived Vault token.
1. **The codec sends payloads to Transit.** Before data goes to Temporal, the codec calls `transit/encrypt/dal-payloads` in one batch, and Temporal stores the ciphertext (`vault:v1:…`). Reading goes through `transit/decrypt/dal-payloads`.
1. **The Temporal server never sees plaintext.** It stores, replays and delivers ciphertext without the key.

Terraform creates the key (`aes256-gcm96`, not exportable, deletion not allowed). Both codec identities share the `payload-codec` policy:

```hcl
path "transit/encrypt/dal-payloads" { capabilities = ["update"] }
path "transit/decrypt/dal-payloads" { capabilities = ["update"] }
```

The Worker's MCP-facing client still can't get a Vault token at all. Database credentials come only from the MCP servers, through their own Vault roles.

![The Temporal UI without a codec server](images/temporal-ui-encrypted-history.png)

*The Temporal UI has no codec server here, so inputs and results show as ciphertext. Event types and timings stay readable.*

**What stays visible.** Search attributes (`DbOpsStage`), Workflow and Activity type names, timings, attempt counts, and failures the server writes itself, such as `activity StartToClose timeout`. Failures the SDK reports are encrypted, because the lab sets `encodeCommonAttributes`.

**What it costs.**

- **Vault is on the execution path.** Every Workflow and Activity task calls Vault. In [Experiment 7](experiments/7-payload-codec/) the Worker exited when Vault refused to encrypt, and the run resumed without losing anything once the Worker restarted. A real deployment needs a supervisor that restarts the Worker.
- **Losing the key means losing the history.** Dev-mode Vault keeps the key in memory. Rotating the key is safe, because old versions still decrypt.
- **The Worker and Web can decrypt everything.** The codec protects history from people who can read Temporal, not from processes that hold a codec identity.

![Encryption adds Vault to the execution path](images/codec-dependency.png)

![The Temporal UI without a codec server](images/temporal-ui-encrypted-history.png)

*A playground run in the Temporal UI with no codec server configured. Inputs and results start with `dmF1bHQ6djE6`, which is `vault:v1:` in base64, and failures show only `Encoded failure`. Event types, activity types and timings stay readable.*

## 11. Playground and lab-admin

The playground (`task lab`) shows one run at a time from authoritative sources and lets an operator inject failures. The page polls every 2 seconds and rebuilds its view each time, so a dropped connection loses nothing.

- **Workflow state** comes from Event History and `describe`, which work without a Worker. Worker availability comes from the task queue's pollers and is shown separately.
- **Infrastructure state and events** come from `lab-admin`, a local process that holds the same operator credentials as the experiment scripts (Vault dev root token, Keycloak admin, `docker compose`). Web never holds them.
- **Lab actions** are a fixed list of fifteen named actions. Web calls `lab-admin` only when `LAB_MODE=true` and only for a user with the `dbops-lab-operator` role. `lab-admin` requires a bearer token, refuses requests with an `Origin` header and listens on `127.0.0.1` only. Restored policies come from the Terraform source, not from runtime state.
- **Outcome checks** compare each expected result of a scenario with the evidence and report held, did not hold or inconclusive.

See [ADR 0010](adr/0010-local-lab-admin-service.md). Lab mode must never be exposed beyond the local machine.
