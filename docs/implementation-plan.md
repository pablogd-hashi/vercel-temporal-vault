# Implementation plan

Each phase ends with its tests passing and `docs/progress.md` updated. A phase is not marked complete on the strength of code alone.

## Phase 0: Research and design (done when reviewed)
- [x] Verify versions and integration maturity ([research.md](research.md))
- [x] Architecture, threat model, ADRs 0001 to 0008
- [x] Figure 1 in HVD style (further figures as phases need them)
- [ ] Diagrams in HVD style (hvd-diagram skill): logical architecture, identities and boundaries, workflow sequence, state machine

## Phase 1: Infrastructure
1. Root workspace: `package.json`, `pnpm-workspace.yaml`, pinned versions, `tsconfig.base.json`, `.gitignore`, `.env.example`, `Makefile` (replaced by `Taskfile.yml` on 2026-12-17).
2. Compose: `temporal` (dev server + UI, SQLite volume, `DbOpsStage` search attribute), `keycloak` (realm import), `vault` (dev, audit volume), `ordersdb` (PostgreSQL 18.7, `log_connections`, `log_disconnections`, `pg_stat_statements`). Health checks on all.
3. `infrastructure/postgres`: schema `orders` (customers, orders, order_items), seed generator (~2 to 5 million orders, deterministic seed), roles `orders_owner` (NOLOGIN), `vault_admin`, schema `ops` with `operation_ledger`, and a malicious-comment toggle for Experiment 4.
4. `infrastructure/keycloak/realm-lab.json`: clients, scopes, audience mappers, users `alice` (requester) and `bob` (approver), experimental RFC 8707 feature flag.
5. `infrastructure/terraform`: Vault JWT auth, policies, database engine, roles, audit device.
6. `scripts/bootstrap.sh`: generate secrets into `.env.local`, apply Terraform, rotate the Vault database root password, write Web's approval key pair.
7. Verification spikes (scripted, results recorded in `docs/experiments/phase-1-spikes.md`):
   - Read-only role cannot write; remediation role can create an index; neither can read `ops` beyond its grants.
   - Session survival after `VALID UNTIL` passes, after default revocation, after custom revocation.
   - Temporal reachable, UI reachable.
   - Baseline query timing and plan (sequential scan) captured.

## Phase 2: Secure MCP server
1. `packages/contracts`: Zod schemas for tool inputs and outputs, stages, operations, approval grant claims, canonical digest.
2. `packages/security`: JWT validation (jose, JWKS), scope checks, approval grant sign/verify, redaction, Vault client (minimal `fetch`-based: JWT login, read creds, revoke lease, capabilities-self).
3. `services/mcp-server`: MCP SDK Streamable HTTP server, RFC 9728 metadata, auth middleware, tool registration per mode, Vault credential lifecycle, structured logs.
4. Tests (Vitest, against the Compose stack):
   - Unit: validation, digest canonicalisation, grant verification, redaction.
   - MCP auth: missing token, expired, wrong audience, wrong issuer, wrong scope, inspect token at remediate server.
   - Approval binding: forged, expired, wrong digest, wrong workflow, replayed `jti`.
   - Vault: inspect identity denied remediation path; credentials revoked after tool call.
   - Leakage canary over tool results and logs.
5. Record the Keycloak RFC 8707 outcome in ADR 0003.

## Phase 3: Durable agent
1. `packages/workflows`: `dbOpsAgentWorkflow`, Signals, Query, stage machine, explicit Activity options.
2. `services/worker`: `AiSdkPlugin` with configured provider and `inspect` MCP factory (token-injecting `fetch`), project Activities calling `mcp-remediate`, fault-injection hooks (disabled by default).
3. Mock model scripts producing a realistic tool sequence.
4. Tests: Workflow tests with `TestWorkflowEnvironment` (time skipping for approval timeout), replay test from a recorded history, end-to-end baseline with the mock model.
5. **Experiment 0** with the mock model; then with a real model once Pablo provides a provider and key.

## Phase 4: Experiments 1 to 6
`experiments/` holds one script per experiment that sets up, injects the fault, collects evidence (history JSON, Vault audit lines, PostgreSQL log lines, ledger rows) into `docs/experiments/<n>-<name>/evidence/`, and asserts outcomes. Each result document follows the template in `docs/experiments/TEMPLATE.md`. Architecture issues found are fixed and recorded, not hidden.

## Phase 5: Frontend
Next.js app: submission, live state via polling the `getState` Query, timeline, diagnosis and proposal, approval controls (Keycloak sign-in), before/after metrics, lease metadata, IDs and Temporal UI links, experiments view rendering the result documents. Dark and light themes. Deployment option chosen with Pablo.

## Phase 6 (optional): Vault Transit payload codec
Codec in `packages/security`, codec server for Temporal UI, measurements of latency and size, inspection of persisted payloads, documentation of visible metadata and the availability dependency.

## Decisions requiring Pablo
| Decision | When | Default until answered |
|---|---|---|
| LLM provider and key for real runs | Phase 3 | Mock model only |
| Vercel to Temporal connectivity (Temporal Cloud is paid after credits) | Phase 5 | Local `next dev` only |
| Hosted IdP instead of Keycloak for deployment | Phase 5 | Keycloak locally |
