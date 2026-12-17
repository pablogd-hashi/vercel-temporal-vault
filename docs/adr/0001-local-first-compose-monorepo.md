# ADR 0001: Local-first pnpm monorepo on Docker Compose

Date: 2026-12-17. Status: Accepted.

## Context
The brief requires a reproducible local environment before any Vercel deployment, independent lifecycles for the Worker and MCP server, and no Kubernetes. The repository folder is `vercel-temporal-vault`; the brief's suggested root name `durable-agent-lab/` is a layout suggestion.

## Decision
- A pnpm workspace at the repository root with `apps/web`, `services/{worker,mcp-server}`, `packages/{contracts,workflows,security}`.
- Docker Compose runs Temporal (CLI dev server image, SQLite in a volume), Keycloak, Vault, PostgreSQL, the Worker and two MCP server containers. Web runs on the host with `next dev`.
- `make` is the task runner; scripts in `scripts/` are POSIX shell or TypeScript run with `tsx`.
- Temporal's persistence is SQLite inside the Temporal container, so it is physically separate from the protected `ordersdb`.

## Consequences
- One `task up` brings up the lab. The dev server is not a production Temporal deployment; that is acceptable because the experiments target Worker, Activity and Workflow semantics, not server high availability.
- Killing the Worker container (Experiment 1) does not touch Temporal state.

## Alternatives
- Temporal's `docker-compose` repository with Cassandra/PostgreSQL/Elasticsearch: heavier, no extra value here.
- Separate repositories per service: more friction for a demonstration.
