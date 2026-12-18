# Quick start

Everything runs on your machine. No paid service or cloud account is needed.

## Prerequisites

- Docker Desktop, with a few gigabytes of free disk
- Node.js 22 or later, and pnpm
- Terraform 1.11 or later
- [Task](https://taskfile.dev) 3.x (`brew install go-task`)
- Optional: [Ollama](https://ollama.com) with a model that supports tool calling, such as `qwen2:7b`

## Set up the lab

```bash
task setup
```

The first run takes about three minutes. It:

1. Installs the Node dependencies.
1. Generates local secrets into `.env.local`. The file is git-ignored and never leaves your machine.
1. Starts Temporal, Keycloak, Vault, PostgreSQL and the two MCP servers in Docker Compose, and waits for their health checks.
1. Configures Vault with Terraform: JWT auth, the database secrets engine, the Transit secrets engine and its key. It then rotates the database root credential, so only Vault knows it.
1. Builds and starts the Temporal Worker with the scripted mock model and payload encryption on.

Check that it works:

```bash
task test     # tests against the running stack, no LLM calls
task exp-0    # one full run: investigate, propose a refund, approve, issue, verify
```

`task exp-0` approves the change itself, as a stand-in for a person, and prints a link to the run in the Temporal UI.

## Open the playground

```bash
task lab
```

Open <http://localhost:3000>.

- Sign in as `alice` to start a run.
- Sign in as `bob` to approve it and to use the lab controls.
- Passwords are `KC_ALICE_PASSWORD` and `KC_BOB_PASSWORD` in `.env.local`.
- A requester can't approve their own run.

The default scenario is *Recover execution but deny access*. The [demo guide](demo-guide.md) walks through it in 90 seconds.

![The playground waiting for approval](images/playground-1-waiting-for-approval.png)

The run page has four parts:

- **Overview.** The Workflow state from Temporal and, separately, whether a Worker is polling. A stopped Worker pauses a run; it doesn't fail it.
- **Timeline.** Events from Temporal Event History, the MCP servers, the Worker, Vault's audit log and PostgreSQL's log. Events matched to the run by time rather than by ID are marked. Model output is shown as a claim, not as reasoning.
- **Security controls.** The current state of the Worker, its OAuth client, the approver role, the approval grant, the Vault policy, database leases and sessions, Transit and the table metadata. A value the lab can't observe shows as unknown.
- **Guided scenario.** Steps with buttons for the lab actions they need. The outcome panel checks each expected result against the evidence and reports held, did not hold or inconclusive.

`task web` runs the same frontend without lab controls. `task lab-reset` restores the starting state without deleting any run.

### Lab controls

The controls are real: stopping the Worker kills its container, and removing the remediation permission rewrites the Vault policy. They run in `lab-admin`, a separate process that listens on `127.0.0.1` only and accepts fifteen named actions. None takes a command, a path, a policy or SQL. Web calls it only in lab mode, and only for a user with the `dbops-lab-operator` role. See [ADR 0010](adr/0010-local-lab-admin-service.md).

Never expose lab mode beyond your machine.

### Scenarios

| # | Scenario | In the playground |
|---|---|---|
| 1 | Kill the Worker | Guided |
| 2 | Outlive the credentials | Description and evidence |
| **3** | **Recover execution but deny access (default)** | **Guided, with a checked outcome** |
| 4 | Revoking credentials versus revoking permissions | Description and evidence |
| 5 | Stale authorisation (a known limitation) | Description and evidence |
| 6 | Prompt injection | Description and evidence |
| 7 | Crash after commit | Description and evidence |
| 8 | Encryption introduces an availability dependency | Description and evidence |

The controls for every scenario work from the security controls panel. `task exp-0` to `task exp-7` run each one as a script.

## Use a local model

The mock model makes runs repeatable. To see what a real model does, point the Worker at Ollama:

```bash
ollama pull qwen2:7b    # skip if you already have it
task worker-ollama      # restarts the Worker with MODEL_PROVIDER=ollama
task exp-0
```

`MODEL_ID=<model> task worker-ollama` picks another model, which must support tool calling. A small local model sometimes skips a step or invents a value. The Workflow still stops for approval, and the tools reject invalid input. See [Experiment 0 with a real model](experiments/0-baseline-ollama/). `task worker-up` goes back to the mock model.

## Turn payload encryption off

Set `PAYLOAD_CODEC=none` in `.env.local` and run `task worker-up`. Web and the experiments read the same setting. How encryption works is in [Architecture](architecture.md#10-payload-encryption-with-vault-transit).

## Useful tasks

| Task | What it does |
|---|---|
| `task --list` | Lists every task |
| `task lab` | Runs the playground with lab controls on 127.0.0.1 |
| `task lab-reset` | Restores policies, clients, roles and table metadata, and starts the Worker |
| `task exp-1` … `task exp-7` | Runs a failure experiment |
| `task logs -- worker` | Follows a service's logs |
| `task down` | Stops the containers and keeps the data |
| `task reset` | Destroys this lab's containers, volumes, Terraform state and `.env.local` |

The experiment tasks overwrite the evidence in `docs/experiments/`. `git checkout docs/experiments` restores the recorded results.

## Troubleshooting

- **Vault restarted.** Vault runs in dev mode and keeps its state, including the Transit key, in memory. Run `task reset`, then `task setup`. Histories encrypted with the old key can no longer be read.
- **The Worker exited.** A Worker that can't reach Vault Transit exits rather than lose data. Start it from the playground or with `task worker-up`.
- **A run is stuck waiting.** Check that a Worker is polling: the overview shows it, separately from the Workflow state.
