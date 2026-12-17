# ADR 0005: Split inspect and remediate MCP servers with separate Vault identities

Date: 2026-12-17. Status: Accepted.

## Context
The brief asks whether the inspection path can obtain remediation credentials, and to document the trust boundary if one server can access both roles.

## Decision
- One codebase, two containers: `mcp-inspect` (MODE=inspect) and `mcp-remediate` (MODE=remediate). Each registers only its own tools.
- Each has its own Keycloak client, its own Vault JWT role and policy, and its own database role:
  - `mcp-inspect` -> `database/creds/orders-readonly`
  - `mcp-remediate` -> `database/creds/orders-remediate`
- The model is connected only to `mcp-inspect`.
- Revocation statements for both database roles terminate the role's backends before dropping it.
- The remediation database role can only execute the allow-listed `ops.apply_create_index` function (amended 2026-12-17 after Phase 1 spike S5; it was previously a member of the table owner role, which also allowed `DROP TABLE`).

## Consequences
- The model has no tool that reaches `mcp-remediate`. The Worker's Keycloak client can still request `mcp:remediate` scope, because the Workflow legitimately calls that server. Approval enforcement on the server is therefore the control for a compromised Worker, not token scope. This is stated in the threat model (T15).
- Operators who control the Compose definition can cross-wire secrets (T16).
