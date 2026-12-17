# Architecture

Status: design for Phase 1 to 5, agreed in Phase 0 (2026-12-17). Decisions are recorded in [`docs/adr/`](adr/). Research behind each decision is in [`research.md`](research.md).

Central hypothesis: **execution state should be durable; access to protected resources should be ephemeral and continuously authorised.**


## 1. Components

| Component | Runs where | Owns | Never holds |
|---|---|---|---|
| **Web** (Next.js 16, `apps/web`) | Locally with `next dev`; later Vercel | User sign-in (OIDC), starting Workflows, reading state via Queries, signing approvals | Durable state, DB credentials, Vault tokens, MCP tokens |
| **Temporal Service** (`temporalio/temporal` dev server) | Docker Compose | Event History, timers, task queues, Temporal UI | Credentials of any kind (by design, and checked by a leakage test) |
| **Worker** (`services/worker`) | Docker Compose, independent of Web | Workflow code, AI SDK agent loop, model calls, MCP client | Vault tokens, DB credentials |
| **MCP inspect server** (`services/mcp-server`, mode `inspect`) | Docker Compose, internal network | Read-only tools, proposal validation | Remediation credentials |
| **MCP remediate server** (same code, mode `remediate`) | Docker Compose, internal network | `apply_remediation`, approval verification, operation ledger | Read-only role is not needed; holds remediation role only |
| **Keycloak** | Docker Compose | Authorisation server (OAuth 2.1 / OIDC) for users, Worker and MCP servers | Database credentials |
| **Vault** (dev mode) | Docker Compose | JWT auth, policies, database secrets engine, leases, audit log | Nothing is stored in KV; no static application secrets |
| **PostgreSQL `ordersdb`** | Docker Compose | Synthetic orders data, operation ledger | Temporal persistence (Temporal uses its own SQLite file) |

The Worker and both MCP servers are long-running processes that do not depend on the Web lifecycle.

## 2. Request lifecycle

![Figure 1: Durable agent lab architecture](diagrams/architecture.svg)

*Figure 1. Badges match the numbered steps below. Source: [`diagrams/architecture.yaml`](diagrams/architecture.yaml), built with the HVD diagram style; dark variant `architecture-dark.svg`, editable `architecture.drawio`. Flight icons have no Temporal or Keycloak mark, so those tiles use neutral icons.*

1. A signed-in user submits a request. Web starts `dbOpsAgentWorkflow` with Workflow ID `dbops-<uuid>` and the user's subject (`sub`) as `requestedBy`. No token is passed.
2. **INSPECTING / DIAGNOSING.** The Workflow runs an AI SDK `generateText` loop with `temporalProvider` and the tools of `TemporalMCPClient({ name: 'inspect' })`. Each model call and each tool call is an Activity, recorded in history. `stopWhen` bounds the loop.
3. **PROPOSING_REMEDIATION.** A second model call returns a structured diagnosis and a candidate remediation (`Output.object`). The Workflow then calls `propose_remediation` deterministically (not via the model). The server validates the candidate against an allow-list and returns a **canonical operation** and its SHA-256 **digest**. The Workflow derives `operationId = sha256(workflowId + digest)`.
4. **WAITING_FOR_APPROVAL.** The Workflow blocks on `condition()` with a configurable timeout. No Worker needs to run while it waits.
5. The approver reviews the canonical operation in Web. Web verifies the user's session and role, re-reads the proposal via Query, and signs an **approval grant**: a short-lived Ed25519 JWT with `aud=mcp-remediate`, `sub`, `workflowId`, `runId`, `operationId`, `digest`, `jti`, `exp`. Web sends it to the Workflow with the `approve` Signal. Rejection and cancellation are Signals carrying the approver's subject.
6. **REVALIDATING_ACCESS.** An Activity asks the remediate server to pre-check: approval signature and binding, Keycloak token scope, and a fresh Vault login with a capability check on `database/creds/orders-remediate`. Access-denied is non-retryable.
7. **APPLYING_REMEDIATION.** An Activity calls `apply_remediation(operationId, operation, approvalGrant)`. The server re-verifies everything, then obtains fresh remediation credentials, and in **one PostgreSQL transaction** inserts the ledger row (keyed by `operationId`, unique `jti`) and runs `CREATE INDEX`. It closes the connection and revokes the lease.
8. **VERIFYING.** `verify_remediation` re-runs the same predefined query plan with fresh read-only credentials and compares it with the diagnosis baseline.
9. **COMPLETED.** A final report (structured) is stored as the Workflow result.

Failure states: `REJECTED`, `CANCELLED`, `FAILED`, `ACCESS_DENIED`. Every stage change is exposed through the `getState` Query and the `DbOpsStage` search attribute.

## 3. Identities

The six identities in the brief are kept separate.

| # | Identity | Issued by | Presented to | Form | Lifetime |
|---|---|---|---|---|---|
| 1 | **User** (requester, approver) | Keycloak realm `lab`, auth code + PKCE | Web only | OIDC session (server-side cookie) | Session |
| 2 | **Worker workload** | Keycloak confidential client `dbops-worker` | Keycloak token endpoint | Client credentials (local: client secret; recommended: private-key JWT) | Bootstrap secret |
| 3 | **MCP client access token** | Keycloak, `client_credentials` + `resource` | One MCP server | JWT, `aud` = that server's URL, scope `mcp:inspect` or `mcp:remediate` | 5 min |
| 4 | **MCP server authorisation** | Server code | n/a | Audience, issuer, expiry and scope checks per tool, plus approval grant for remediation | Per request |
| 5 | **MCP server workload identity to Vault** | Keycloak clients `mcp-inspect` / `mcp-remediate`, `aud=vault` | Vault JWT auth (`jwks_url`) | JWT, never the Worker's token | 5 min, exchanged for a Vault token of 2 min, `token_num_uses` bounded |
| 6 | **Database credentials** | Vault database secrets engine | PostgreSQL | Dynamic role `v-…`, password | 60 s TTL target (Experiment 2) |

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

- Each server mode has its own Keycloak client and its own Vault JWT role (`mcp-inspect`, `mcp-remediate`), with `bound_audiences=["vault"]` and `bound_claims.azp` set to that client.
- Policies: `mcp-inspect` may read only `database/creds/orders-readonly`; `mcp-remediate` may read only `database/creds/orders-remediate` and renew or revoke its own leases. Neither has `sys/` access beyond `sys/capabilities-self`.
- The inspection path physically cannot obtain remediation credentials: it is a different process with a different Keycloak client secret and a Vault role whose policy does not include the remediation path.
- Residual trust: both server modes are built from the same image. Anyone who can change the image or the Compose file can give the inspect container the remediate secret. That is an operator-level compromise, outside the boundary (threat model T16).
- Local bootstrap uses Keycloak client secrets generated by `scripts/bootstrap.sh` and written to a git-ignored `.env.local`. AppRole is the documented alternative if no trusted JWT issuer exists.

### Boundary C: MCP servers to PostgreSQL

- Credentials are requested just in time, per tool invocation, used for one connection, and the lease is revoked when the connection closes (best effort; expiry is the backstop).
- Read-only role: `pg_read_all_stats`, `SELECT` on schema `orders`, `default_transaction_read_only = on`, statement timeout.
- Remediation role: member of `NOLOGIN` role `orders_remediator`, whose only privilege is `EXECUTE` on `ops.apply_create_index`. That `SECURITY DEFINER` function (owned by the table owner) checks a database-side allow-list, creates the index and writes the ledger row in the caller's transaction. Direct DDL, `DROP TABLE` and ledger reads are denied (Phase 1 spike S5). An earlier design that made the role a member of the table owner was dropped because ownership also allows `DROP TABLE`.
- Custom revocation statements terminate the role's open sessions before dropping it (ADR 0005). Phase 1 spikes showed that neither `VALID UNTIL` nor Vault's default revocation disconnects an open session, and that the default revocation fails outright on this hardened schema ([spike results](experiments/phase-1-spikes/README.md)).
- Credentials and connection strings never leave the server process. Tool results carry lease metadata only (`lease_id` prefix hash, TTL, issue time), never the username, password or full lease ID.

## 5. Tools

| Tool | Server | Model can call? | Effect |
|---|---|---|---|
| `inspect_database` | inspect | yes | Lists schemas, tables, row estimates, indexes, comments |
| `diagnose_query` | inspect | yes | Runs `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` for a query from a fixed catalogue (`query_id` enum), returns plan summary and timings |
| `propose_remediation` | inspect | yes (and called again deterministically by the Workflow) | Validates a candidate (`create_index` on allow-listed table and columns), returns canonical operation and digest. No database change |
| `verify_remediation` | inspect | no (Workflow only) | Re-runs a catalogue query and compares with a supplied baseline |
| `apply_remediation` | remediate | **no** | Requires remediate scope, valid approval grant bound to the operation, fresh Vault authorisation. Idempotent by `operationId` |
| `get_operation_status` | remediate | no | Returns the recorded result of an operation, subject to the policy decided in Experiment 6 |

There is no generic SQL tool. Identifiers are validated against the live catalogue and an allow-list, and SQL is built with quoted identifiers, never string-concatenated user input.

## 6. Workflow design

- One Workflow type, `dbOpsAgentWorkflow`, with explicit stage state machine (`packages/contracts/src/stages.ts`).
- Signals: `approve(grant)`, `reject(reason)`, `cancel(reason)`. Signals are used rather than Updates because Signals are accepted while no Worker is running (ADR 0004). The Workflow validates each Signal (digest and operation ID must match, approver must not be absent) and records rejected Signals in state.
- Query: `getState` returns stage, timeline, diagnosis, proposal, approval status, lease metadata and errors.
- Activities and their policies:

| Activity | startToClose | Retry | Non-retryable types |
|---|---|---|---|
| `invokeModel` (plugin) | 2 min | 3 attempts | `APICallError` (plugin decides) |
| `inspect-listTools` / `inspect-callTool` (plugin) | 1 min | 3 attempts | `Unauthorized`, `Forbidden` |
| `proposeRemediation` | 30 s | 3 attempts | `InvalidProposal`, `Forbidden` |
| `revalidateAccess` | 30 s | 3 attempts | `AccessDenied`, `ApprovalInvalid` |
| `applyRemediation` | 5 min, heartbeat 10 s | 5 attempts, 2 s initial | `AccessDenied`, `ApprovalInvalid`, `OperationConflict` |
| `verifyRemediation` | 2 min | 3 attempts | `Forbidden` |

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
- OpenTelemetry is deferred. It would add a collector and backend for little gain over correlated logs at this size.

## 9. Deployment

Local first: everything runs in Docker Compose except Web, which runs with `next dev` on loopback (`task web`). See [deployment](deployment.md) for the local steps, what Web holds, and the options for Vercel. The Vercel option is Pablo's decision (research section 6). In every option the Worker, MCP servers, Vault and PostgreSQL stay private, and Web reaches only the Temporal frontend endpoint and the OIDC provider.
