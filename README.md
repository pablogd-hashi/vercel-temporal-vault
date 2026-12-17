# When AI agents meet distributed systems

An engineering experiment in durable execution and secure tool access for AI agents, using the Vercel AI SDK, Temporal, the Model Context Protocol, HashiCorp Vault and PostgreSQL.

> Hypothesis: execution state should be durable; access to protected resources should be ephemeral and continuously authorised.

This repository is a disposable lab. It is not production-ready and must never be connected to a real database.

![Architecture](docs/diagrams/architecture.svg)

## Status
Phase 0 (research and design) and Phase 1 (local infrastructure) are complete. See [`docs/progress.md`](docs/progress.md).

## Documents
- [Research findings](docs/research.md)
- [Architecture](docs/architecture.md)
- [Threat model](docs/threat-model.md)
- [Architecture decision records](docs/adr/README.md)
- [Implementation plan](docs/implementation-plan.md)
- Experiments: [`docs/experiments/`](docs/experiments/)

## Quick start
Requires Docker, Node 22+, pnpm and Terraform 1.11+.

```bash
pnpm install
make up          # generates .env.local and starts the stack
make bootstrap   # configures Vault with Terraform
make spikes      # Phase 1 verification checks
```

`make reset` destroys everything, including generated secrets.
