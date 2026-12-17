# Durable Agent Lab

An interactive playground for exploring execution durability, MCP security and credential lifecycle in AI agents, built with the Vercel AI SDK, Temporal, the Model Context Protocol (MCP), HashiCorp Vault and PostgreSQL.

> Hypothesis: execution state should be durable; access to protected resources should be ephemeral and continuously authorised.

An AI operations assistant investigates a slow PostgreSQL query, proposes an index, waits for a human to approve it, then applies and verifies the change. Temporal keeps the agent's progress durable across crashes. Vault issues a short-lived database credential for each tool call and encrypts everything Temporal stores.

This repository is a disposable lab. It is not production-ready and must never be connected to a real database.

![Architecture](docs/diagrams/architecture.svg)

## Quick start

You need:

- Docker Desktop, with a few gigabytes of free disk
- Node.js 22 or later, and pnpm
- Terraform 1.11 or later
- [Task](https://taskfile.dev) 3.x (`brew install go-task`)
- Optional: [Ollama](https://ollama.com) with a model that supports tool calling, such as `qwen2:7b`

Clone the repository, then run:

```bash
task setup
```

`task setup` takes about three minutes the first time. It does the following:

1. Installs the Node dependencies.
1. Generates local secrets into `.env.local`. This file is git-ignored and never leaves your machine.
1. Starts Temporal, Keycloak, Vault, PostgreSQL and the two MCP servers in Docker Compose, and waits for their health checks.
1. Configures Vault with Terraform: JWT auth, the database secrets engine, the Transit secrets engine and its key. It then rotates the database root credential, so only Vault knows it.
1. Builds and starts the Temporal Worker. The Worker uses the scripted mock model, and payload encryption is on.

Check that everything works:

```bash
task test     # 94 tests against the running stack, no LLM calls
task exp-0    # one full run: diagnose, propose, approve, apply, verify
```

`task exp-0` approves the change itself, as a stand-in for a person. It prints a link to the run in the Temporal UI.

### Open the playground

```bash
task lab
```

Open <http://localhost:3000>. Sign in as `alice` to start a run, then as `bob` to approve it and to use the lab controls. Their passwords are `KC_ALICE_PASSWORD` and `KC_BOB_PASSWORD` in `.env.local`. A requester cannot approve their own run.

For a 90-second walkthrough of the default scenario, see the [demo guide](docs/demo-guide.md). `task web` runs the same frontend without lab controls. `task lab-reset` puts the lab back in its starting state without deleting any run.

![The playground after Scenario 3: the Workflow recovered, Vault refused the remediation credential](docs/images/playground-3-access-denied.png)

The run page shows:

- **Overview.** The Workflow state from Temporal, and, separately, whether a Worker is polling. A stopped Worker pauses a run; it does not fail it.
- **Execution timeline.** Events from Temporal Event History, the MCP servers, the Worker, Vault's audit log and PostgreSQL's log, joined to the run. Events matched to a run by time rather than by ID say so. Model output is shown as a claim, never as reasoning.
- **Security controls.** What each control looks like right now: Worker, OAuth client, approver role, approval grant, Vault policy, database leases and sessions, Transit, table metadata. A value the lab cannot observe shows as unknown.
- **Guided scenario.** Steps for one failure, with buttons for the lab actions it needs. The outcome panel checks each expected result against the evidence and reports held, did not hold or inconclusive. Nothing in it is hardcoded.

### Lab controls

The lab controls are real. Stopping the Worker kills its container; removing the remediation permission rewrites the Vault policy. They run in `lab-admin`, a separate local process that listens on `127.0.0.1` only. Web calls it only in lab mode and only for a user with the `dbops-lab-operator` role. Every action is one of fifteen named actions; none takes a command, a path, a policy or SQL. Actions that change security or infrastructure need confirmation. See [ADR 0010](docs/adr/0010-local-lab-admin-service.md).

Never expose lab mode outside your machine.

### Scenarios

| # | Scenario | Guided in the playground |
|---|---|---|
| 1 | Kill the Worker | Yes |
| 2 | Outlive the credentials | Description and evidence links |
| **3** | **Recover execution but deny access (default)** | **Yes, with a checked outcome** |
| 4 | Revoking credentials versus revoking permissions | Description and evidence links |
| 5 | Stale authorisation (a known limitation, not fixed) | Description and evidence links |
| 6 | Prompt injection | Description and evidence links |
| 7 | Crash after commit | Description and evidence links |
| 8 | Encryption introduces an availability dependency | Description and evidence links |

The other scenarios' controls work from the security controls panel; only their step lists and outcome checks are not built yet. The scripted experiments below cover all of them.

### Use a local model

The mock model makes the runs repeatable. To see what a real model does, point the Worker at Ollama:

```bash
ollama pull qwen2:7b    # skip if you already have it
task worker-ollama      # restarts the Worker with MODEL_PROVIDER=ollama
task exp-0
```

To use a different model, run `MODEL_ID=<model> task worker-ollama`. The model must support tool calling. A small local model sometimes skips a step or invents a value. The Workflow still stops for approval, and the tools reject invalid input. See [Experiment 0 with a real model](docs/experiments/0-baseline-ollama/). Run `task worker-up` to go back to the mock model.

### Useful tasks

| Task | What it does |
|---|---|
| `task --list` | Lists every task |
| `task lab` | Runs the playground with lab controls on 127.0.0.1 |
| `task lab-reset` | Restores policies, clients, roles and table metadata, and starts the Worker |
| `task exp-1` … `task exp-7` | Runs a failure experiment (see [Experiments](#experiments)) |
| `task logs -- worker` | Follows a service's logs |
| `task down` | Stops the containers and keeps the data |
| `task reset` | Destroys this lab's containers, volumes, Terraform state and `.env.local` |

The experiment tasks overwrite the evidence in `docs/experiments/`. Run `git checkout docs/experiments` to restore the recorded results.

Vault runs in dev mode and keeps its state in memory. If the Vault container restarts, run `task reset` and then `task setup`.

## How Vault Transit encrypts Temporal's data

Temporal records every step of a Workflow in its Event History: the user's request, the model's prompts and replies, tool results and query plans. That record is what makes the agent durable. It also means anyone who can read Temporal's database or UI can read all of it.

The lab encrypts that data with Vault's **Transit secrets engine**. Transit is encryption as a service. Vault holds the key, and applications send it plaintext and get ciphertext back, or the reverse. The key never leaves Vault.

![Payload encryption with Vault Transit](docs/diagrams/payload-encryption.svg)

1. **A codec runs in every Temporal client.** The Temporal SDK lets you plug in a payload codec, which transforms data before it leaves the process. The Worker and Web both use `VaultTransitCodec` ([`packages/security/src/codec.ts`](packages/security/src/codec.ts)).
1. **Each process logs in to Vault with its own identity.** The Worker uses the Keycloak client `dbops-worker-codec`, and Web uses `web-codec`. Each gets a Keycloak token whose audience is Vault, and exchanges it through Vault's JWT auth method for a short-lived Vault token.
1. **The codec sends payloads to Transit.** Before data goes to Temporal, the codec calls `transit/encrypt/dal-payloads` in one batch. Vault returns ciphertext such as `vault:v1:…`, and that is what Temporal stores. Reading works the other way, through `transit/decrypt/dal-payloads`.
1. **The Temporal server never sees plaintext.** It stores, replays and delivers ciphertext, and it doesn't need the key to do its job.

Terraform creates the key ([`infrastructure/terraform/main.tf`](infrastructure/terraform/main.tf)). The key is `aes256-gcm96`, can't be exported and can't be deleted. Both codec identities share the `payload-codec` policy, which allows only two things:

```hcl
path "transit/encrypt/dal-payloads" { capabilities = ["update"] }
path "transit/decrypt/dal-payloads" { capabilities = ["update"] }
```

The codec identities are kept apart from the identities the agent uses to reach its tools. The Worker's MCP client still can't get a Vault token at all. Database credentials come only from the MCP servers, through their own Vault roles.

### What stays visible

Temporal has to read some data to work, so the codec can't encrypt it:

- **Search attributes.** The stage name, `DbOpsStage`, is visible so you can filter runs by stage. Keep sensitive data out of search attributes.
- **Names and timings.** Workflow and Activity type names, timestamps and attempt counts.
- **Failures the server writes itself.** For example, `activity StartToClose timeout`. Failures the SDK reports are encrypted, because the lab sets `encodeCommonAttributes`.

### What it costs

- **Vault is on the critical path.** Every Workflow and Activity task calls Vault. In [Experiment 7](docs/experiments/7-payload-codec/), the Worker process exited when Vault refused to encrypt. The run resumed without losing anything once the Worker restarted. A real deployment needs a supervisor that restarts the Worker.
- **Losing the key means losing the history.** In dev mode Vault keeps the key in memory, so restarting Vault makes every encrypted history unreadable. Rotating the key is safe, because old key versions still decrypt.
- **The Worker and Web can decrypt everything.** The codec protects history from people who can read Temporal. It doesn't protect it from the processes that hold a codec identity.
- **The Temporal UI shows ciphertext.** The lab doesn't include a codec server for the UI.

To turn encryption off, set `PAYLOAD_CODEC=none` in `.env.local` and run `task worker-up`. Web and the experiments read the same setting. For the full decision, see [ADR 0009](docs/adr/0009-vault-transit-payload-codec.md).

## Experiments

Each experiment injects a failure and records what happened, including failures.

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

- [Demo guide](docs/demo-guide.md)
- [Progress](docs/progress.md)
- [Research findings](docs/research.md)
- [Architecture](docs/architecture.md)
- [Threat model](docs/threat-model.md)
- [Architecture decision records](docs/adr/README.md)
- [Deployment notes](docs/deployment.md)
- [Implementation plan](docs/implementation-plan.md)
