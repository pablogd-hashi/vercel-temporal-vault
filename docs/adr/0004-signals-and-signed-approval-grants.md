# ADR 0004: Approval as a signed, bound grant delivered by Signal

Date: 2026-12-17. Status: Accepted.

## Context
Approval must not depend on the model, must be bound to the exact operation, must be authenticated and auditable, must not require a continuously running Worker, and must resist a compromised Worker.

## Decision
- Web authenticates the approver (Keycloak OIDC, role `dbops-approver`), re-reads the proposal through a Query, and signs an approval grant: EdDSA JWT with claims `iss=web`, `aud=mcp-remediate`, `sub`, `wf` (Workflow ID), `run` (Run ID), `op` (operation ID), `dig` (operation digest), `jti`, `iat`, `exp` (15 min after signing).
- Web sends it with the `approve` **Signal**. Signals are accepted by the Temporal Service even when no Worker is running; Updates are not.
- The Workflow checks that `op` and `dig` match its proposal (decoded, not verified, since the Workflow cannot hold keys meaningfully) and records the approver.
- The remediate MCP server **verifies** the signature with Web's public key and checks every bound claim against the request. The Worker never holds the signing key.
- `jti` is stored in the ledger in the same transaction as the mutation.

## Consequences
- The approval grant is persisted in history. It is not a credential to any resource, is bound to one operation, and expires. This is documented in the data-handling table.
- Web becomes the holder of a signing key (local: generated Ed25519 key in `.env.local`). Hardened options: Vault Transit `sign` with an ed25519 key (CE feature) or Vercel KMS (beta), both requiring network reach from Web to the signer.
- Signals give no synchronous error to the caller; Web polls the `getState` Query to show acceptance or rejection.

## Alternatives
- Update with validator: synchronous feedback, but fails while the Worker is down (Experiment 1 would block approvals).
- Approval as a boolean in the Workflow: trusts the Worker and the model path. Rejected.
