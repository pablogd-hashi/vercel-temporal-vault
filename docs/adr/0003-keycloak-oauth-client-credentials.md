# ADR 0003: Keycloak and OAuth client credentials for Worker to MCP

Date: 2026-12-17. Status: Accepted, pending Phase 2 verification.

## Context
MCP authorisation for HTTP servers is OAuth 2.1 with RFC 9728 metadata and audience validation. Machine-to-machine access is the Stable `io.modelcontextprotocol/oauth-client-credentials` extension. The brief forbids an insecure home-made OAuth provider and token passthrough.

## Options considered
1. **Keycloak (chosen).** Open source, runs in Compose, supports client credentials, OIDC discovery, JWKS, audience mappers, and (experimentally) RFC 8707. Also serves as the user IdP for Web and as the trusted JWT issuer for Vault (Boundary B).
2. Vault identity tokens (`identity/oidc/token`) as MCP access tokens. Vault would become an OAuth-like issuer without a token endpoint conforming to the MCP extension. Not standards-aligned for Boundary A.
3. Hosted IdP (Auth0, Okta, Entra ID). Standards-complete but external and possibly paid; needs Pablo's approval. Documented as the production path.
4. Shared static API key. Rejected: no audience, no expiry.

## Decision
- Keycloak realm `lab` with confidential clients `dbops-worker`, `mcp-inspect`, `mcp-remediate`, and public client `web` (auth code + PKCE).
- The Worker requests tokens with `grant_type=client_credentials&resource=<server URL>&scope=mcp:<mode>`.
- Each MCP server validates `iss`, exact `aud`, `exp`, scope, and `azp=dbops-worker`.
- If Keycloak 26.8.3 does not honour `resource` for client credentials, fall back to a dedicated client scope per server with a hard-coded audience mapper. The Worker still sends `resource` as the extension requires. The outcome is recorded here and in `research.md`.
- Local client authentication uses client secrets (bootstrap secrets in git-ignored `.env.local`). Private-key JWT (RFC 7523), recommended by the extension, is a documented hardening step.

## Consequences
- One more container (~700 MB RAM).
- Keycloak's dev mode (`start-dev`, H2) is not production configuration.
