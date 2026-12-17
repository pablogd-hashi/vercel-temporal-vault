# ADR 0006: Vault dev mode configured by Terraform

Date: 2026-12-17. Status: Accepted.

## Context
Vault must be a meaningful security component and reproducible. Production Vault setup is not the subject.

## Decision
- Run `hashicorp/vault:2.2.2` in dev mode inside Compose, clearly labelled disposable.
- Terraform (`infrastructure/terraform`) configures: JWT auth backed by Keycloak JWKS, roles, policies, the database secrets engine, the PostgreSQL connection, the `orders-readonly` and `orders-remediate` roles with custom creation and revocation statements, a file audit device, and (Phase 6) Transit.
- Terraform runs with the dev root token from the environment, only during bootstrap. Application code never sees it.
- The database connection's bootstrap password is the PostgreSQL `vault_admin` password; Terraform state therefore contains it. State is local, git-ignored, and destroyed by `task reset`. After configuration, `scripts/bootstrap.sh` calls `database/rotate-root/ordersdb` so the password in state is no longer valid.
- Terraform never reads dynamic credentials.

## Why dev mode is not production-ready
In-memory storage (everything lost on restart), auto-unsealed, root token known, HTTP without TLS, single node, no audit device unless configured.

## Consequences
Restarting the Vault container loses configuration; `task bootstrap` re-applies it. Experiments must not restart Vault mid-run unless that is the point.
