# Durable Agent Lab

A local playground for AI agents that run for a long time and touch real systems. It uses the Vercel AI SDK, Temporal, MCP, HashiCorp Vault and PostgreSQL.

A customer support agent reads an order and the customer's support ticket, proposes a refund and waits for a person to approve it. Temporal keeps its progress through crashes and long waits. Vault issues a database credential for each tool call that lasts 60 seconds, checks policy again before the refund is issued, and encrypts what Temporal stores.

This is a disposable lab. It isn't production-ready. Don't connect it to a real database.

![The components of the lab](docs/images/stack.png)

## Quick start

You need Docker, Node.js 22 with pnpm, Terraform and [Task](https://taskfile.dev).

```bash
task setup   # install, start the stack, configure Vault, start the Worker
task lab     # playground at http://localhost:3000
```

Sign in as `alice` to start a run and as `bob` to approve it. Passwords are in `.env.local`. The [quick start](docs/quickstart.md) has the details, and the [demo guide](docs/demo-guide.md) has a 90-second walkthrough.

![The default scenario: the Workflow recovered and Vault refused the credential](docs/images/playground-3-access-denied.png)

## Experiments

Each experiment injects a failure and records what happened, including failures.

![What each experiment puts under test](docs/images/experiments-matrix.png)

| # | Experiment | Result |
|---|---|---|
| 0 | [Baseline](docs/experiments/0-baseline/), and [with a local model](docs/experiments/0-baseline-ollama/) | Passes. The local model completed 3 of 4 runs |
| 1 | [Kill the Worker](docs/experiments/1-kill-worker/) | Recovers at every kill point |
| 2 | [Outlive the credentials](docs/experiments/2-outlive-credentials/) | No credential is held while waiting for approval |
| 3 | [Revoke access while waiting](docs/experiments/3-revoke-while-waiting/) | Vault policy revocation stops the change. Two gaps found |
| 4 | [Prompt injection](docs/experiments/4-prompt-injection/), and [with a local model](docs/experiments/4-prompt-injection-ollama/) | The approval gate held. The local model followed the injection in 2 of 3 runs |
| 5 | [Crash after commit](docs/experiments/5-crash-after-commit/) | One change, no duplicates, after a bug fix |
| 6 | [Revoke between attempts](docs/experiments/6-revoke-between-attempts/) | Revoking the policy stops retries. Revoking a lease doesn't |
| 7 | [Payload encryption](docs/experiments/7-payload-codec/) | Stored history is ciphertext. A codec outage crashes the Worker |

## Documents

- [Quick start](docs/quickstart.md)
- [Demo guide](docs/demo-guide.md)
- [Architecture](docs/architecture.md)
- [Durable execution and access: detailed findings](docs/durable-access.md)
- [Threat model](docs/threat-model.md)
- [Architecture decision records](docs/adr/README.md)
- [Research findings](docs/research.md)
- [Progress](docs/progress.md)
