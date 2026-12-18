# Architecture decision records

| ADR | Title | Status |
|---|---|---|
| [0001](0001-local-first-compose-monorepo.md) | Local-first pnpm monorepo on Docker Compose | Accepted |
| [0002](0002-temporal-vercel-ai-sdk-plugin.md) | Use `@temporalio/vercel-ai-sdk` for the agent loop | Accepted |
| [0003](0003-keycloak-oauth-client-credentials.md) | Keycloak and OAuth client credentials for Worker to MCP | Accepted, pending Phase 2 verification of RFC 8707 |
| [0004](0004-signals-and-signed-approval-grants.md) | Approval as a signed, bound grant delivered by Signal | Accepted |
| [0005](0005-split-mcp-server-identities.md) | Split inspect and remediate MCP servers with separate Vault identities | Accepted |
| [0006](0006-vault-dev-mode-terraform.md) | Vault dev mode configured by Terraform | Accepted |
| [0007](0007-transactional-idempotency-ledger.md) | Transactional operation ledger for idempotency | Accepted |
| [0008](0008-configurable-model-provider-mock-default.md) | Configurable model provider, mock by default | Accepted |
| [0009](0009-vault-transit-payload-codec.md) | Encrypt Temporal payloads with Vault Transit | Accepted |
| [0010](0010-local-lab-admin-service.md) | A local lab-admin service for the interactive playground | Accepted |
| [0011](0011-refund-use-case.md) | A customer refund replaces the database index as the use case | Accepted |

Format: context, decision, consequences, alternatives. Superseded ADRs stay in place with a pointer to their replacement.
