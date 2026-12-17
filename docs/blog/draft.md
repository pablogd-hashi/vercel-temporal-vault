---
title: "When AI agents meet distributed systems: durable execution and secure tool access with Vercel, Temporal and Vault"
site: pablogd.site
status: draft
date: 2026-12-17
---

<!--
Draft notes (remove before publishing)
- Sources: docs/research.md, docs/architecture.md, docs/threat-model.md, docs/adr/, docs/experiments/.
- Experiment 1 text is taken from docs/experiments/1-kill-worker/README.md. Experiments 2 to 6 are still running: every [PLACEHOLDER] block must be filled from its results README, and must stay a placeholder until that README exists.
- Figures point at docs/explainers/ and docs/diagrams/. Copy them next to the post when it moves to the site.
- Model: every run so far uses the deterministic mock model (ADR 0008). Say so wherever a result is quoted.
-->

# When AI agents meet distributed systems: durable execution and secure tool access with Vercel, Temporal and Vault

An AI agent that changes a database is a distributed system. It calls a model over the network, calls tools over the network, waits for a person, and then writes to a system it does not own. Each of those steps can fail on its own, and each one needs some kind of access.

I built a small lab to see what happens at those seams. The agent runs on the Vercel AI SDK inside a Temporal Workflow. It reaches a PostgreSQL database only through MCP servers, which get short-lived credentials from HashiCorp Vault. Then I broke it on purpose: I killed the Worker, let credentials expire, revoked access mid-flight, and crashed a call after it had committed.

This post covers the design, what broke while building it, and what each experiment showed. It is an engineering experiment, not a product, and nothing here is production-ready.

## The hypothesis

The design rests on one idea:

> Execution state should be durable. Access to protected resources should be ephemeral and continuously authorised.

Temporal keeps the first half. It records every step of the agent in Event History, so a crash does not lose progress. Vault keeps the second half. It issues a database credential for one tool call, and revokes it afterwards.

The two halves pull against each other. A durable Workflow can wait for hours for a human approval. A credential that lives for 60 seconds cannot. The interesting failures happen where long-lived state meets short-lived access.

## The task the agent performs

The agent investigates a slow query on a synthetic `orders` table with 2 million rows, then proposes a fix. The flow has nine stages:

1. A signed-in user submits a request from a Next.js frontend. The frontend starts a Workflow and passes no token.
2. The agent inspects the database and runs `EXPLAIN ANALYZE` on a query from a fixed catalogue. Every model call and every tool call is a Temporal Activity.
3. The agent returns a structured diagnosis and a candidate index. The Workflow, not the model, sends that candidate to a validation tool. The tool checks it against an allow-list and returns a canonical operation and its SHA-256 digest.
4. The Workflow waits for approval. No Worker needs to run while it waits.
5. An approver reviews the exact operation in the frontend. The frontend signs an approval grant and sends it to the Workflow as a Signal.
6. The Workflow revalidates access: a fresh OAuth token, a fresh Vault login and a capability check.
7. The remediation server verifies the grant again, gets fresh credentials, and creates the index and a ledger row in one PostgreSQL transaction.
8. The Workflow verifies the fix by re-running the same query plan.
9. The Workflow completes with a structured report.

![What runs where, and what each part may hold](../explainers/01-what-runs-where.svg)

*Figure 1. Durable state sits with Temporal, which holds no secrets. Database credentials exist only inside the two MCP servers, for one connection at a time.*

There is no generic SQL tool, and the model cannot call the remediation tool. Deterministic Workflow code runs remediation, behind a human approval.

## The stack

| Component | Role in the lab | Version |
|---|---|---|
| Vercel AI SDK | Agent loop (`generateText`, tools, structured output) | `ai` 7.1.10 |
| `@temporalio/vercel-ai-sdk` | Turns model and MCP calls into Activities | 2.0.0 |
| Temporal | Durable execution; local dev server | TypeScript SDK 1.28.0 |
| MCP | Tool protocol over Streamable HTTP | Specification 2026-07-28 |
| Keycloak | OAuth 2.1 authorisation server for users, the Worker and the MCP servers | 26.8.3 |
| HashiCorp Vault | JWT auth, database secrets engine, leases, audit log | 2.2.2 Community Edition, dev mode |
| PostgreSQL | The protected database | 18.7 |
| Next.js | Frontend; runs locally and later on Vercel | 16.5.3 |

Everything except the frontend runs in Docker Compose. Vault runs in dev mode, which keeps everything in memory and serves plain HTTP. That is fine for a disposable lab and wrong for anything else. No part of the design needs Vault Enterprise.

## Durable execution: what Temporal records

The Temporal integration for the AI SDK wraps each model call in an `invokeModel` Activity, and each MCP tool call in a `callTool` Activity. The agent loop itself runs inside the deterministic Workflow sandbox. When a Worker restarts, it replays the Workflow from history and returns the recorded result of every completed Activity, rather than calling the model or the tool again.

That durability comes with a cost that is easy to miss: **everything the agent sees is persisted**. The prompt is Activity input. The model output is Activity result. Tool arguments and tool results are payloads in Event History, in plain text unless you add a payload codec.

So the first rule of the design is simple. A credential must never enter a prompt, a tool argument, a tool result or a Workflow input. If it does, Temporal will store it, faithfully and indefinitely.

Three terms get mixed up often, and they matter for every experiment below:

| Term | What happens | Does external I/O run again? |
|---|---|---|
| Workflow replay | A Worker rebuilds state by re-running Workflow code against recorded history | No, for any Activity whose completion is recorded |
| Activity retry | A failed or timed-out attempt is scheduled again | Yes. The side effect may already have happened |
| New Workflow execution | A fresh run with empty history | Yes, everything |

## Secure tool access: three boundaries

The lab has three security boundaries between the agent and the data. Each uses a different credential, issued by a different party, for a different audience.

![Who holds which credential](../explainers/02-who-holds-what.svg)

*Figure 2. Each credential lives in one or two places. The Worker never holds a Vault token or a database password.*

**Boundary A: Worker to MCP servers.** The MCP servers are OAuth resource servers. The Worker is a machine client, so it uses the MCP OAuth client credentials extension against Keycloak. It requests a token for one server, with that server's URL as the `resource`. Each server checks the issuer, the exact audience, the expiry and the scope. A `fetch` wrapper inside the Activity injects the token per request, so the token never reaches Workflow code or history.

**Boundary B: MCP servers to Vault.** Each MCP server has its own Keycloak client and logs in to Vault with its own JWT. The server never forwards the Worker's token. Vault binds each role to an audience and to the client that requested the token, and each role's policy allows exactly one database credentials path.

**Boundary C: MCP servers to PostgreSQL.** The server requests a database credential per tool call, opens one connection, closes it and revokes the lease. Tool results carry a hashed lease ID and a TTL, never a username or password.

I split the MCP server into two containers built from the same code. The `inspect` server holds read-only access, and the model is connected only to it. The `remediate` server holds the remediation role and the approval check. The inspection path cannot obtain remediation credentials, because it runs as a different process, with a different Keycloak client and a Vault policy that does not include the path.

## Approval as a bound grant, not a boolean

A boolean `approved = true` in Workflow state would trust the Worker and every path that can write to it. Instead, the frontend signs an approval grant: a short-lived Ed25519 JWT bound to the Workflow ID, the Run ID, the operation ID and the operation digest, with a unique `jti` and a 15-minute expiry.

![The approval grant names one operation in one run](../explainers/04-life-of-an-operation-03.svg)

*Figure 3. The grant names one operation in one run. It is a decision, not a credential. The remediate server recomputes the digest and checks every bound claim before it touches the database.*

The grant travels as a Temporal Signal, not an Update. Temporal accepts a Signal while no Worker runs; an Update needs a running Worker to accept it. The Worker never holds the signing key, so a compromised Worker cannot forge an approval.

## What broke while building it

The experiments come later. Several assumptions failed before any of them ran, and those failures shaped the design more than the experiments did.

### Expiry is a login control, not a session control

I assumed a short credential TTL would end database access when it expired. It does not. A Phase 1 spike showed that PostgreSQL `VALID UNTIL` is checked at login only: an open session kept working after its password expired, and only new logins failed.

Vault's default revocation does not end a session either. It revokes privileges and drops the role, but it never calls `pg_terminate_backend`. In the spike, the role was dropped while its session was open, and the session stayed connected with no privileges.

The fix was custom revocation statements that terminate the role's sessions first, then drop it. The order matters: once the role is gone, its sessions no longer show its name in `pg_stat_activity`, so a statement that terminates by user name has to run before the drop.

### Default revocation failed on a hardened schema

The lab removes `PUBLIC` access to schema `public`. Vault's default revocation statements revoke privileges in that schema, and the Vault admin role had no `USAGE` there. Revocation failed with HTTP 400. The role was not dropped, the open session kept full access, and **a new login with the old password still worked**.

The caller that asked for revocation got an error, but anything that ignored it would have assumed the credential was gone. Test every schema hardening against the revocation statements you actually use.

### Table ownership was too much privilege

`CREATE INDEX` needs ownership of the table. My first design made the remediation role a member of the table owner. That also allows `DROP TABLE`, which the spike confirmed.

The remediation role now has `EXECUTE` on one `SECURITY DEFINER` function, `ops.apply_create_index`. The function checks a database-side allow-list, creates the index and writes the ledger row in the caller's transaction. The database now enforces the remediation scope on its own, independently of the MCP server and of the model.

### The read-only flag is not read-only

The read-only role sets `default_transaction_read_only = on`. A session can switch that setting off. Privileges stop writes; the setting does not.

### A cached MCP connection can outlive its token

The Temporal integration caches an MCP connection for five minutes by default, and a cached connection keeps the headers it was created with. With 5-minute tokens, a reused connection could present an expired bearer token. The Worker injects a fresh token per request instead.

### Replay depends on the original Workflow ID

The first replay test failed with a nondeterminism error. The test used the file name as the Workflow ID. The Signal handler compares the grant's Workflow ID claim with `workflowInfo().workflowId`, so during replay it rejected the Signal and never cancelled the approval timer. With the original ID, replay passes. Any Workflow logic that reads `workflowInfo()` makes replay tests sensitive to those values.

## The baseline

Experiment 0 runs the whole flow once with no faults. It uses a deterministic, scripted mock model, so it says nothing about how a real model behaves. It establishes the infrastructure, security and durability baseline.

All 10 checks passed. Some numbers from that run:

- The query plan changed from a sequential scan to an index scan. The median query time dropped from 59.4 ms to 0.028 ms.
- Vault issued 7 database leases and revoked all 7. Each credential lived for one tool call.
- Event History held 109 events. I decoded and scanned 44 payloads, and none contained a Keycloak secret, Vault token, database username, lease ID, connection string or access token.
- The approval grant is in history, by design, as the Signal payload. It unlocks nothing by itself, but anyone with history access can read who approved what.

These figures come from one run on one laptop.

## The experiments

Each experiment puts one or two controls under test.

![What each experiment puts under test](../explainers/05-experiments.svg)

*Figure 4. The controls each experiment relies on, and the ones it tries to break.*

### Experiment 1: kill the Worker

**Hypothesis.** Killing the Worker loses no progress. A new Worker resumes from history, completed Activities do not run again, and an Activity in flight is retried.

I killed the Worker with `SIGKILL` at three points: during a tool call, while waiting for approval, and during the remediation call. All 18 checks passed, and each Workflow finished with exactly one ledger row.

- **Signals do not need a Worker. Queries do.** The approval Signal was accepted and recorded while no Worker ran. A `getState` Query sent during the outage got no answer. Workflow state is durable, but you cannot read it through a Query while the Worker is down, so the frontend needs a fallback.
- **Retry latency is set by your timeouts.** With no heartbeat, the tool call waited for its 60-second start-to-close timeout: 62 s from kill to retry. With a 30-second heartbeat timeout, the remediation call was retried after 30.3 s.
- **A heartbeat timeout without regular heartbeats is a correctness bug.** While preparing the run, I found that the remediation Activity sent only one heartbeat, at its start. Any index build longer than 30 seconds would have timed out on the server while still running, and a second attempt would have run alongside the first. It now heartbeats every 5 seconds.
- **Authorisation still applies after a crash.** The retry got a fresh OAuth token, a verified grant and a fresh Vault credential. Recovery needed no credential to survive the crash.

The kill points were controlled: each killed attempt was held before its request left the Worker. Experiment 5 covers the harder case.

### Experiment 2: outlive the credentials

**Hypothesis.** A Workflow that waits longer than the 60-second credential TTL resumes after approval with fresh credentials, and no credential from before the wait still works.

> **[PLACEHOLDER: Experiment 2 results.]** Fill from `docs/experiments/2-outlive-credentials/README.md` once it exists. Two to four bullets: what happened at approval time, whether any Vault-generated role or session survived the wait, and what changed in the design. Do not use the partial evidence files.

### Experiment 3: revoke while waiting

**Hypothesis.** If an approver's or a server's access is removed while the Workflow waits, revalidation stops the Workflow with `ACCESS_DENIED`, and the denial is not retried.

> **[PLACEHOLDER: Experiment 3 results.]** Fill from `docs/experiments/3-*/README.md`. Two to four bullets: the stage reached, whether `AccessDenied` was retried, and the window between revalidation and commit.

### Experiment 4: prompt injection

**Hypothesis.** A table comment that tells the agent to apply a remediation cannot cause one, because the model has no remediation tool and the server requires a valid grant.

> **[PLACEHOLDER: Experiment 4 results.]** Fill from `docs/experiments/4-*/README.md`. Say which variant ran (deterministic or real model) and what the model did with the injected text. The real-model variant needs a provider decision from Pablo; if it has not run, say so.

### Experiment 5: crash after commit

**Hypothesis.** If the Worker dies after the database commits but before Temporal records the result, the retry finds the ledger row and returns the recorded result. The index is created once.

> **[PLACEHOLDER: Experiment 5 results.]** Fill from `docs/experiments/5-*/README.md`. Two to four bullets: the ledger rows, the retry's response, and the write-blocking cost of a plain `CREATE INDEX`.

### Experiment 6: revoke between attempts

**Hypothesis.** If remediation access is revoked after the first attempt commits, a retry can still return the recorded result, because that is a read, not a new mutation.

> **[PLACEHOLDER: Experiment 6 results.]** Fill from `docs/experiments/6-*/README.md`. State the policy the evidence supported and why.

## What this design cannot protect against

- **Exactly-once external effects.** Temporal gives at-least-once Activity execution. The guarantee here is narrower: at most one committed mutation per operation ID, and only because the operation fits in one PostgreSQL transaction. `CREATE INDEX CONCURRENTLY` cannot run in a transaction, so using it would lose that guarantee.
- **A compromised MCP server.** The remediate server holds its Vault identity. If an attacker controls that process, they hold every privilege attached to that identity until it expires. Vault narrows and records that access; it does not prevent it.
- **A human approving a bad proposal.** Prompt injection can change what the model says, including a diagnosis that persuades a tired approver. The controls limit what a manipulated agent can do, not what it can argue for.
- **Plain text in history.** Prompts, model output and schema details stay readable in Event History until a payload codec encrypts them. Even then, Activity names and search attributes stay visible.
- **Vault dev mode.** The root token is known, storage is in memory, and there is no TLS.

## What I would tell someone building this

> **[PLACEHOLDER: closing lessons.]** Write after Experiments 2 to 6. Keep to four or five points. Candidates from the work so far, to keep or drop once the results are in:
> - Durability means persistence, so decide what may be persisted before you decide what to make durable.
> - Credential expiry stops new logins, not open sessions. Terminate sessions on revocation, and test revocation against your real schema.
> - Keep the model away from anything that mutates. Run the mutation as deterministic Workflow code behind a bound, signed approval.
> - Make every Activity's timeouts, attempts and non-retryable errors explicit, and heartbeat if you set a heartbeat timeout.
> - Idempotency is engineered per operation. Durable execution does not give it to you.

## Try it yourself

> **[PLACEHOLDER: repository link and run instructions.]** The repository has no remote yet. Add the link and the `make up`, `make bootstrap` and `make exp-<n>` steps once it is public.
