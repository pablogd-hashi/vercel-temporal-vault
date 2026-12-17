# Research findings

Phase 0 research for *When AI agents meet distributed systems*. Researched on 2026-12-17 against official documentation, published npm packages and upstream source. Where a claim could not be verified, it is marked **unverified** and becomes an item to test in an experiment rather than an assumption.

## 1. Versions verified

| Component | Version pinned | How verified | Notes |
|---|---|---|---|
| Node.js | 22.x LTS (local: 22.17.0) | `node --version`, `npm view ai engines` | AI SDK 7 requires `node >=22`. |
| Vercel AI SDK (`ai`) | 7.1.10 | `npm view ai version` | v7 is ESM-only. Agent loops use `stopWhen` with `isStepCount(n)`; structured output uses `Output.object` inside `generateText`. |
| `@ai-sdk/mcp` | 2.0.117 | npm | `createMCPClient` with HTTP transport, custom `headers` and an optional OAuth `authProvider`. |
| `@temporalio/vercel-ai-sdk` | 2.0.0 (17 Nov 2026) | npm, package README | Renamed from `@temporalio/ai-sdk`, which is now a deprecated forwarding package (last 1.25.0). README states **"Release stage: Generally Available"**. |
| Temporal TypeScript SDK | 1.28.0 | npm | `@temporalio/{client,worker,workflow,activity,testing}`. |
| Temporal CLI dev server | image `temporalio/temporal:1.10.2` (local CLI 1.8.2 bundles Server 1.31.2, UI 2.50.1) | Docker Hub | Used as the local Temporal Service (SQLite persistence in a volume). |
| MCP specification | 2026-07-28 | modelcontextprotocol.io | `latest` resolves to 2026-07-28. |
| `@modelcontextprotocol/sdk` | 1.32.2 | npm | Server-side Streamable HTTP transport. |
| HashiCorp Vault CE | 2.2.2 (image `hashicorp/vault:2.2.2`) | releases.hashicorp.com, Docker Hub | Local CLI is older (1.18.3); scripts must use the container CLI or the API. |
| Keycloak | 26.8.3 | quay.io tags | Authorisation server for Boundary A (see ADR 0003). |
| PostgreSQL | 18.7 (image `postgres:18.7-alpine`) | postgresql.org, Docker Hub | PostgreSQL 19 was released on 2026-11-19; 18 was chosen as the more settled major. |
| Next.js | 16.5.3 | npm | Requires Node `>=20.9.0`. |
| Zod | 4.x | npm | Schemas shared between MCP server, worker and web. |
| TypeScript | 5.9.3 | npm dist-tags | `latest` is 7.0.2 (the native Go compiler). Pinned to 5.9 to avoid an untested compiler change under the Temporal workflow bundler; revisit after Phase 3. |
| Terraform | 1.16.0 (local) | `terraform version` | Vault provider version pinned in Phase 1. |

## 2. Temporal integration with the AI SDK

Sources: [Temporal AI SDK integration guide](https://docs.temporal.io/develop/typescript/integrations/ai-sdk), [Temporal blog post](https://temporal.io/blog/building-durable-agents-with-temporal-and-ai-sdk-by-vercel), package README and compiled source of `@temporalio/vercel-ai-sdk@2.0.0` ([temporalio/ai-integrations](https://github.com/temporalio/ai-integrations)).

How it works (verified in source):

- The Worker registers `new AiSdkPlugin({ modelProvider, mcpClientFactories })`. The plugin adds Activities named `invokeModel`, `invokeModelStreaming`, `invokeEmbeddingModel`, and `<server>-listTools` / `<server>-callTool` for each MCP server.
- Workflow code imports `temporalProvider` and `TemporalMCPClient` from `@temporalio/vercel-ai-sdk/workflow`. `generateText` runs inside the deterministic Workflow sandbox; every model call becomes an `invokeModel` Activity, so its result is recorded in Event History and replayed rather than re-executed.
- `TemporalMCPClient({ name, clientArgs, activityOptions })` turns `tools/list` and `tools/call` into Activities. **The `clientArgs` value is passed as Activity input, so it is persisted in Event History.** It must never carry a token.
- The MCP client factory runs inside the Activity on the Worker. That is where a Boundary A access token can be obtained without entering history.
- **Connection reuse:** by default the Worker caches an MCP connection per `clientArgs` for 5 minutes (`mcpConnectionIdleTimeout`). A cached connection keeps the headers it was created with, so a cached bearer token could outlive its validity. We set `mcpConnectionIdleTimeout: 0` or use a `fetch` wrapper that injects a fresh token per request (decision in ADR 0003).
- Tools defined in Workflow code (with an `execute` function) run in the Workflow context and must call Activities for any I/O. MCP tools obtained via `TemporalMCPClient.tools()` already do.
- Non-retryable provider errors (`APICallError` with `isRetryable: false`, for example 400/401) become non-retryable `ApplicationFailure`s. 408/409/429/5xx are retried under the Activity retry policy.
- Model Activities heartbeat with a 10 s default `heartbeatTimeout`. The AI SDK `timeout` option does **not** work in the Workflow sandbox; use `startToCloseTimeout`.
- Raw HTTP request and response bodies are stripped from model Activity results, but the **prompt is in the Activity input and the model output is in the Activity result**. Both are therefore persisted in Event History in plaintext unless a payload codec is used (Phase 6).
- Streaming inside the Workflow is not incremental; live deltas go to external subscribers via Workflow Streams. We do not need token streaming and will not use it.

Maturity: the package itself declares GA. Its predecessor name, `@temporalio/ai-sdk`, is deprecated, and the official guide still uses the old name in places, so code samples from the blog post (`AiSDKPlugin`, `@temporalio/ai-sdk`) are out of date.

[`temporalio-labs/temporal-agent-kit`](https://github.com/temporalio-labs/temporal-agent-kit) describes itself as **Experimental** with changing APIs, and its npm SDK has no Node.js server. It is not used (ADR 0002).

## 3. Temporal execution semantics relevant to the experiments

Sources: [message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing), [retry policies](https://docs.temporal.io/encyclopedia/retry-policies), [testing suite](https://docs.temporal.io/develop/typescript/testing-suite), [data conversion](https://docs.temporal.io/dataconversion), [payload codec](https://docs.temporal.io/payload-codec).

- **Signals** are asynchronous and do not depend on a Worker being available. **Updates** are synchronous, can be validated before entering history, but must be acknowledged by a running Worker. **Queries** never add history and work on completed Workflows.
- Activity retry defaults: initial interval 1 s, coefficient 2.0, maximum interval 100 × initial, **unlimited attempts**. Unbounded retries are the default, so every Activity in this project sets `maximumAttempts` and `nonRetryableErrorTypes` explicitly. `ApplicationFailure.create({ nonRetryable: true })` is never retried regardless of policy.
- Workflow executions are not retried by default.
- `TestWorkflowEnvironment.createTimeSkipping()` exists for TypeScript and fast-forwards timers except while Activities run. It suits approval-timeout tests, not real credential expiry.
- Payload codecs run in the Client and Worker, so the Temporal Service sees only encoded bytes. The pages read did **not** list which metadata stays visible (search attributes, memo, Activity type names, failure messages). That is an open item for Phase 6.
- Payload and history size limits were not stated in the pages read. The Vercel AI SDK integration README separately states that Temporal rejects an Activity result over 2 MB.

Three different things that are often conflated:

| Term | What happens | Re-executes external I/O? |
|---|---|---|
| Workflow replay | A Worker rebuilds Workflow state by re-running Workflow code against recorded history. Recorded Activity results are returned from history. | No, for any Activity whose completion is recorded. |
| Activity retry | A failed or timed-out Activity attempt is scheduled again under its retry policy. | Yes. The external side effect may already have happened. |
| New Workflow execution | A fresh run with a new Run ID and empty history. | Yes, everything. |

## 4. MCP authorisation (specification 2026-07-28)

Sources: [authorisation](https://modelcontextprotocol.io/specification/latest/basic/authorization), [security best practices](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices), [extensions](https://modelcontextprotocol.io/extensions), [OAuth Client Credentials extension](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials.md).

- Authorisation is optional in MCP, but HTTP transports that implement it should follow the spec.
- An MCP server acting as an OAuth resource server **must** publish RFC 9728 Protected Resource Metadata, **must** validate that tokens were issued for it as the audience, **must** reject invalid or expired tokens with 401, and **must not** accept or pass through tokens not issued for it.
- Insufficient scope should return 403 with `WWW-Authenticate: Bearer error="insufficient_scope"` and the required `scope`.
- Clients **must** send the RFC 8707 `resource` parameter in token requests.
- Authorisation servers must publish RFC 8414 or OIDC discovery metadata and implement OAuth 2.1 (still an IETF draft).
- Dynamic Client Registration is deprecated in this revision; Client ID Metadata Documents or pre-registration are preferred.
- Machine-to-machine access is **not in the core spec**. It is the official, Stable extension `io.modelcontextprotocol/oauth-client-credentials`: `grant_type=client_credentials` plus `resource=<MCP server URI>`, with JWT bearer client assertions (RFC 7523) recommended over client secrets.
- The latest spec drops protocol-level sessions and talks about *state handle hijacking*: possession of a handle must not be treated as authentication.

Implication: our Worker is a confidential machine client. It uses the client credentials extension against a real authorisation server, not a home-made token issuer.

### Keycloak as the authorisation server

Sources: [Keycloak MCP integration guide](https://www.keycloak.org/securing-apps/mcp-authz-server), [AAIF write-up](https://aaif.io/blog/using-keycloak-as-an-mcp-authorization-server).

- Keycloak supports the client credentials grant and OIDC discovery.
- RFC 8707 `resource` support is **experimental** in recent Keycloak (26.7+ guide) and must be switched on; earlier guides list it as unsupported. Third-party sources disagree about how complete it is.
- The documented fallback is a client scope with an audience mapper fixed to the MCP server URL. If two MCP servers share a scope, a token for one is accepted by the other, so each server gets its own scope and audience.
- Whether the experimental `resource` support works for client credentials on 26.8.3 is **unverified** and will be tested in Phase 2.

## 5. Vault

Sources: [database secrets engine](https://developer.hashicorp.com/vault/docs/secrets/databases), [PostgreSQL plugin](https://developer.hashicorp.com/vault/docs/secrets/databases/postgresql) and [API](https://developer.hashicorp.com/vault/api-docs/secret/databases/postgresql), [leases](https://developer.hashicorp.com/vault/docs/concepts/lease), [lease API](https://developer.hashicorp.com/vault/api-docs/system/leases), [JWT auth](https://developer.hashicorp.com/vault/docs/auth/jwt), [AppRole](https://developer.hashicorp.com/vault/docs/auth/approle), [Transit](https://developer.hashicorp.com/vault/docs/secrets/transit), [Vault AI](https://developer.hashicorp.com/vault/ai), and the plugin source [`plugins/database/postgresql/postgresql.go`](https://github.com/hashicorp/vault/blob/main/plugins/database/postgresql/postgresql.go).

Dynamic PostgreSQL credentials:

- `creation_statements` are required. The documented pattern is `CREATE ROLE "{{name}}" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'` followed by grants.
- When `revocation_statements` are not set, the plugin's `defaultDeleteUser` (verified in source) runs: `REVOKE ALL PRIVILEGES ON ALL TABLES` and `SEQUENCES` in each schema, `REVOKE USAGE ON SCHEMA`, `REVOKE CONNECT ON DATABASE`, then `DROP ROLE IF EXISTS`. **It does not call `pg_terminate_backend`.**
- PostgreSQL documents `VALID UNTIL` as a password expiry checked at login. Neither the Vault nor the PostgreSQL documentation says what happens to an **already-open** session when the password expires or the role is dropped. Our hypothesis is that open sessions survive both. **Measured in Phase 1 ([spikes](experiments/phase-1-spikes/README.md)): open sessions survive `VALID UNTIL` expiry (S6) and survive the default `DROP ROLE` while losing their privileges (S7b). The default revocation fails entirely when `vault_admin` lacks `USAGE` on schema `public` (S7).**
- `password_authentication=scram-sha-256` lets Vault hash the password before sending it (PostgreSQL 10+).
- Lease defaults: TTL 1 h, max TTL 24 h unless set on the role. Expired leases are revoked automatically. `sys/leases/revoke` revokes immediately (queued unless `sync=true`). `revoke-prefix` requires `sudo`.

Workload authentication:

- JWT auth validates tokens against `jwks_url`, `oidc_discovery_url` or static keys (exactly one). Roles bind `bound_audiences` (exact match required when the token has `aud`), `bound_claims`, `user_claim`, and token TTL / `token_num_uses` / `token_bound_cidrs`.
- AppRole supports `secret_id_ttl`, `secret_id_num_uses`, `secret_id_bound_cidrs` and response-wrapped SecretIDs.
- Neither JWT nor AppRole auth carries an Enterprise label.

Transit: Community Edition supports ed25519 signing and verification, public key export, encrypt/decrypt, rotation, `min_decryption_version` and batch operations. CMAC, post-quantum and some other key types, and the data-key workflows are Enterprise-only. We need none of those.

Enterprise-only items to avoid: Vault MCP server (ENT, beta), Agentic IAM (ENT 2.1+), schedule-based root rotation, rootless PostgreSQL configuration (`self_managed`), Secrets Sync. **No part of the design requires Vault Enterprise.**

Vault dev mode is acceptable for this disposable lab only. It runs in memory, is unsealed with a known root token and serves plain HTTP. It is unsuitable for production (ADR 0006).

## 6. Vercel

Sources: [Secure Compute](https://vercel.com/docs/connectivity/secure-compute), [Static IPs](https://vercel.com/docs/connectivity/static-ips), [function limits](https://vercel.com/docs/functions/limitations).

- Secure Compute (VPC peering, PrivateLink, VPN) is **Enterprise-only**.
- Static IPs are Pro and Enterprise, at $100 per month per project. They are egress-only.
- Functions run for 300 s by default (800 s maximum on Pro). That is fine for starting Workflows and sending Signals, which are short RPCs. Vercel is not a place to run the Temporal Worker, which polls indefinitely; the brief already requires the Worker to live elsewhere.
- Vercel documents nothing about long-lived gRPC connections from Functions. Each request opens or reuses a Temporal client connection within a warm instance.

Options for the deployed frontend to reach Temporal without exposing the Worker, MCP servers, Vault or the database:

1. **Temporal Cloud** with an API key. Only the Temporal frontend endpoint is public, and it is Temporal's. Paid after a $150 / 90-day credit (pay-as-you-go thereafter). **Requires Pablo's approval.**
2. **Self-hosted Temporal behind an outbound tunnel** (for example Cloudflare Tunnel or Tailscale Funnel) with mTLS on the frontend port. Free tiers exist but it exposes a self-managed service.
3. **Local only.** Run `next dev` against local Temporal. No deployment.

Phase 1 to 4 use option 3. The deployment choice is deferred to Phase 5 and will be put to Pablo.

## 7. PostgreSQL

- Latest major: 19 (2026-11-19). Supported: 15 to 19.
- `DROP ROLE` fails if the role still owns objects or holds privileges in any database. Our remediation role therefore never owns objects: it becomes a member of a `NOLOGIN` owner role, and the index is owned by the table owner. This also keeps Vault's revocation from failing.
- `CREATE INDEX` requires table ownership (or membership of the owning role).
- `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block. Atomically recording an idempotency key with the mutation therefore forces a plain `CREATE INDEX`, which blocks writes to the table while it builds. This trade-off is recorded in ADR 0007 and measured in Experiment 5.

## 8. Incorrect or unsupported assumptions found

| Assumption in the brief or common usage | Finding |
|---|---|
| The package is `@temporalio/ai-sdk` with `AiSDKPlugin` (blog post). | Renamed to `@temporalio/vercel-ai-sdk`; class is `AiSdkPlugin`. |
| `temporal-agent-kit` is an official integration. | It is a labs project marked Experimental. |
| Human approval via an Update works with the Worker down. | Updates need a running Worker to be accepted. Signals do not. |
| MCP tool calls through the integration are invisible to history. | `clientArgs`, tool arguments and tool results are Activity payloads in history. |
| A cached MCP client always presents a valid token. | The integration reuses connections for 5 minutes by default. |
| The MCP core spec defines machine-to-machine auth. | It is a separate Stable extension. |
| Keycloak supports RFC 8707 out of the box. | Experimental and must be enabled; fallback is a per-server audience mapper. |
| Vault revocation terminates PostgreSQL sessions. | It does not. Measured: sessions stay connected (S7b); on a hardened schema the default revocation fails and the credential stays valid (S7). |
| `VALID UNTIL` disconnects users at expiry. | It does not. Measured: open session keeps working, new logins fail (S6). |
| Membership of the table owner is a safe way to allow `CREATE INDEX`. | It also allows `DROP TABLE`. Replaced with an allow-listed `SECURITY DEFINER` function (S5). |
| Atomic idempotency record plus `CREATE INDEX CONCURRENTLY`. | Not possible in one transaction. |
| Vault has a built-in MCP server to use here. | Vault's MCP server is Enterprise and beta. Not used. |
| Vercel can privately reach a self-hosted network. | Only with Enterprise Secure Compute. |
| AI SDK `timeout` option bounds model calls in a Workflow. | Not in the Workflow sandbox; use Activity timeouts. |

## 9. Open questions carried into implementation

1. ~~Does Keycloak 26.8.3 honour `resource` for client credentials?~~ Yes, when the scope maps to that audience; otherwise `invalid_target`. Without `resource`, multi-audience tokens are possible (manual probe; automated in Phase 2).
2. ~~Do PostgreSQL sessions survive password expiry and `DROP ROLE`?~~ Yes (Phase 1 spikes S6, S7b).
3. TypeScript 7 with the Temporal Workflow bundler: deferred; pinned to 5.9.
4. Which LLM provider and key will Pablo use for behavioural experiments? (Before Phase 3 real-model runs; tests use mock models.)
5. Which deployment option for Vercel to Temporal? (Phase 5)
