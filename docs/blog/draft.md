---
title: "When AI agents meet distributed systems: durable execution and secure tool access with Vercel, Temporal and Vault"
subtitle: "Identity and Trust for AI Workloads, Part 4"
site: pablogd.site
status: draft
date: 2026-12-17
---

<!--
Draft notes (remove before publishing)
- Sources: docs/research.md, docs/architecture.md, docs/threat-model.md, docs/adr/, docs/experiments/.
- Experiments 1 to 3 come from their results READMEs in docs/experiments/. Experiments 4 to 6 are still running: fill each PLACEHOLDER only from its results README.
- Every run so far uses the scripted mock model (ADR 0008). Keep saying so wherever a result is quoted.
- Figures point at docs/explainers/. Copy them next to the post when it moves to the site.
-->

# When AI agents meet distributed systems

## Durable execution and secure tool access with Vercel, Temporal and Vault

In the previous parts of this series I focused on how agents prove who they are, first with SPIFFE identities issued by Vault and enforced by Consul, then with tracing on top of the mesh, and most recently with Vercel's OIDC federation and Vault's JWT authentication. At the end of part three I mentioned that I wanted to look at credentials issued per request and human approval for sensitive operations, and this post is the result of that.

Most of the agents I see in customer conversations today still read data and answer questions, but more teams are starting to give them tools that change things, such as a database, a Vault policy or a Terraform workspace. Once an agent can change something important, someone usually wants to approve the change first, and that approval can take minutes or hours. During that time the process running the agent might restart, the credentials it used might expire, and the person who approved the change might lose their access. These are the same problems we have been dealing with in distributed systems for years, and I wanted to see how they show up when the workload is an agent.

This post walks through a lab I built to test that. The agent uses the Vercel AI SDK and runs inside a Temporal Workflow, so every step is recorded and can resume after a crash. It reaches PostgreSQL only through two MCP servers, which get short-lived database credentials from Vault for each tool call. Once it worked end to end, I ran a set of experiments that deliberately break it in different places and recorded what happened.

### What this post covers (and what it doesn't)

This post is about execution durability and access control around an agent that changes a database. It covers how the Workflow, the MCP servers, Keycloak, Vault and PostgreSQL fit together, what failed while I was building it, and what each experiment showed.

It does not cover how good the agent's reasoning is. Every run so far uses a scripted mock model, so the results describe the infrastructure and the security controls, not how a real model behaves. It is also a lab running on my laptop, with Vault in dev mode, and nothing in it has been tested in production.

## Durable state and short-lived access

The design follows one principle: execution state should be durable, while access to protected resources should be short-lived and authorised again each time it is used.

Temporal provides the first part. It records every model call and every tool call in the Workflow's Event History, so if the Worker stops, another Worker can continue from the last recorded step. Vault provides the second part by issuing a database credential for a single tool call and revoking it when the call ends.

The difficulty is that a Workflow can wait for an approval much longer than any credential lives. In this lab, database credentials have a 60-second TTL, while an approval can take as long as a person needs. The design therefore has to avoid holding any credential across that wait, and most of the issues I found are related to that requirement in one way or another.

## The agent and its task

I wanted a task that was realistic but small enough to reason about, so the agent investigates a slow query on a synthetic `orders` table with 2 million rows and proposes an index to fix it.

A user submits a request from a Next.js frontend, which starts a Workflow without passing any token to it. The agent inspects the database, runs `EXPLAIN ANALYZE` on a query from a fixed catalogue and returns a diagnosis with a candidate index. The Workflow then sends that candidate to a validation tool, which checks it against an allow-list and returns the exact operation together with its SHA-256 digest.

At that point the Workflow waits for approval. Once an approver signs off, the Workflow checks access again, creates the index, re-runs the query to confirm the plan changed and finishes with a report.

The following diagram shows which components run where, and what kind of credential each one is allowed to hold:

![What runs where, and what each part may hold](../explainers/01-what-runs-where.svg)

There is no generic SQL tool, and the model has no access to the remediation tool, because it is only connected to the server that inspects the database. In part three I argued that a system prompt cannot stop an agent from doing something its permissions allow, and this design follows from that: the model can propose a change, but only deterministic Workflow code can apply it, and only after a human approval.

The lab uses the Vercel AI SDK 7, `@temporalio/vercel-ai-sdk` 2.0, the Temporal TypeScript SDK with a local dev server, MCP over Streamable HTTP, Keycloak as the OAuth authorisation server, Vault 2.2 Community Edition, PostgreSQL 18 and Next.js 16. Everything except the frontend runs in Docker Compose, and none of it requires Vault Enterprise.

## Durable execution with Temporal and the AI SDK

Temporal's integration with the AI SDK turns every model call into an `invokeModel` Activity and every MCP tool call into a `callTool` Activity, while the agent loop runs inside the deterministic Workflow sandbox. When a Worker restarts, it replays the Workflow from its history and uses the recorded result of each completed Activity, so the model and the tools are not called again for work that already finished.

The consequence is that everything the agent sees is persisted. The prompt is part of the Activity input and the model's response is part of the Activity result, and the same applies to every tool argument and tool result. All of it is stored in Event History in plain text unless you add a payload codec, which I have left for a later phase.

That made the first design rule straightforward: no credential can appear in a prompt, a tool argument, a tool result or a Workflow input, because Temporal would store it. To check this, I added a canary test that plants synthetic credential values and looks for them in tool results and server logs, and every experiment also scans the Workflow history for real credentials.

## Credentials at each boundary

Between the agent and the data there are three boundaries. Each one uses a different credential, issued by a different system for a different audience.

![Who holds which credential](../explainers/02-who-holds-what.svg)

Between the Worker and the MCP servers, I used OAuth with the MCP client credentials extension, with Keycloak as the authorisation server. The Worker requests a token for one specific server, and each server validates the issuer, the exact audience, the expiry and the scope. The token is added to each request inside the Activity, so it never reaches Workflow code or history.

Between the MCP servers and Vault, each server authenticates with its own JWT issued by Keycloak and never forwards the Worker's token. This is the same approach as part three, where Vault roles were bound to the claims in Vercel's OIDC token, with Keycloak as the issuer in this case.

Between the MCP servers and PostgreSQL, each tool call requests a new database credential, opens one connection, closes it and revokes the lease. The tool result includes a hashed lease ID and the TTL, but never the username or password.

I also split the MCP server into two containers built from the same code. The `inspect` server has read-only access and is the only one connected to the model, while the `remediate` server holds the remediation role and verifies approvals. Because they run as separate processes with different Keycloak clients and different Vault policies, the inspection path has no way to obtain remediation credentials.

## Approval as a signed grant

A boolean flag in the Workflow state would be the simplest way to record an approval, but it would mean trusting the Worker and anything else that can write to that state. Instead, the frontend signs an approval grant, which is a short-lived Ed25519 JWT bound to the Workflow ID, the Run ID, the operation ID and the operation digest, with a unique `jti` and a 15-minute expiry.

![The approval grant names one operation in one run](../explainers/04-life-of-an-operation-03.svg)

When the grant arrives, the Workflow only checks that it is bound to the right execution and operation. The remediate server verifies the signature and checks every claim again before it changes anything. The Signal handler looks like this:

```ts
setHandler(approveSignal, (s) => {
  // Binding check only. The remediate MCP server verifies the signature and re-checks every claim.
  const c = decodeClaims(s.grant);
  const p = state.proposal;
  const problem = state.stage !== 'WAITING_FOR_APPROVAL' || decision ? 'not waiting for approval'
    : !c ? 'malformed grant'
    : !p ? 'no proposal'
    : c.wf !== info.workflowId || c.run !== info.runId ? 'grant bound to another execution'
    : c.dig !== p.digest || c.op !== p.operationId ? 'grant bound to another operation'
    : c.sub !== s.approver ? 'approver mismatch' : undefined;
  ...
```

The grant is delivered as a Temporal Signal rather than an Update, because Temporal accepts a Signal while no Worker is running, whereas an Update needs a running Worker to accept it. Since the Worker never holds the signing key, a compromised Worker cannot approve its own changes.

## Findings from the infrastructure checks

Before running any of the planned experiments, I ran a set of smaller checks against the infrastructure to confirm my assumptions. Several of them were wrong, and the fixes changed the design more than the experiments did.

### Expired credentials do not end open sessions

I expected an expired database credential to end the access of whoever was using it, but PostgreSQL only checks `VALID UNTIL` at login. In the test, an open session kept working after its password expired, and only new logins failed.

Vault's default revocation does not end sessions either. It revokes privileges and drops the role, but it does not call `pg_terminate_backend`, so the role was dropped while its session was still connected, with no privileges left. The fix was a set of custom revocation statements that terminate the role's sessions before dropping it:

```hcl
revoke_terminate = [
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '{{name}}';",
  "DROP ROLE IF EXISTS \"{{name}}\";",
]
```

The order of these statements matters, because once the role is dropped its sessions no longer show its name in `pg_stat_activity`, so terminating by user name has to happen first.

### Default revocation failed on the hardened schema

As part of hardening the database, I removed `PUBLIC` access to the `public` schema. Vault's default revocation statements revoke privileges in that schema, and the Vault admin role had no `USAGE` on it, so revocation failed with an HTTP 400. The role was not dropped, the open session kept full access, and a new login with the old password still succeeded.

Vault returned an error to the caller that requested the revocation, but any client that ignored that error would have assumed the credential was gone. Any change to the schema permissions needs to be tested against the revocation statements that are actually configured.

### Table ownership gave the remediation role too much access

`CREATE INDEX` requires ownership of the table, so my first design made the remediation role a member of the table owner role. Ownership also allows `DROP TABLE`, which is far more than the remediation needs.

The remediation role now has `EXECUTE` on a single `SECURITY DEFINER` function, `ops.apply_create_index`, which checks a database-side allow-list, creates the index and writes a ledger row in the same transaction. As a result, the database enforces the remediation scope independently of the MCP server and the model.

### Smaller findings

The read-only role sets `default_transaction_read_only = on`, but a session can turn that setting off, so it is the role's privileges that prevent writes. The Temporal integration also caches MCP connections for five minutes by default, and a cached connection keeps the headers it was created with, which means it could send an expired token after the 5-minute token lifetime. The Worker now adds a fresh token to each request.

The first replay test also failed with a nondeterminism error, because the test used the file name as the Workflow ID. The Signal handler compares the grant's Workflow ID claim with `workflowInfo().workflowId`, so during replay it rejected the approval and never cancelled the approval timer. Using the original Workflow ID fixed it, but any Workflow logic that reads `workflowInfo()` makes replay tests depend on those values.

## The baseline

Before introducing any failures, I ran the complete flow once to confirm it worked end to end. Like every other run in this post, it used the scripted mock model.

All 10 checks passed. The query plan changed from a sequential scan to an index scan, and the median query time went from 59.4 ms to 0.028 ms. Vault issued 7 database leases and all 7 were revoked, so each credential was used for a single tool call. I also decoded 44 payloads from the 109 events in the Workflow history, and none of them contained a Keycloak secret, Vault token, database username, lease ID or access token.

The approval grant is stored in the history as the Signal payload, which is expected. It does not give access to anything by itself, but anyone with access to the history can see who approved each change.

## The experiments

Each experiment targets one or two of the controls described so far. The following table shows which controls each experiment relies on and which ones it tests:

![What each experiment puts under test](../explainers/05-experiments.svg)

### Experiment 1: kill the Worker

I killed the Worker with `SIGKILL` at three points: during a tool call, while the Workflow was waiting for approval, and during the remediation call. All 18 checks passed, and each Workflow finished with exactly one ledger row.

- The approval Signal was accepted and recorded while no Worker was running, but a `getState` Query sent during the outage got no response. The Workflow state is preserved, but the frontend needs another way to show it while the Worker is down.
- The retry time depended on the Activity configuration. The tool call has no heartbeat, so it was retried after its 60-second start-to-close timeout, 62 seconds after the kill. The remediation call heartbeats, so it was retried after 30.3 seconds.
- The retried attempts requested a new OAuth token, had the grant verified again and obtained a new Vault credential, so recovery did not depend on any credential surviving the crash.

While preparing this experiment I also found that the remediation Activity sent a single heartbeat at the start, with a 30-second heartbeat timeout. An index build longer than 30 seconds would have timed out on the server while still running, and Temporal would have started a second attempt in parallel with the first. The Activity now heartbeats every 5 seconds for the duration of the call:

```ts
heartbeat({ phase: 'calling' });
const beat = setInterval(() => heartbeat({ phase: 'calling' }), 5_000);
```

### Experiment 2: outlive the credentials

In this experiment I held the approval for 90 seconds, longer than any credential issued during inspection, and in a second case I let the approval grant expire before the change was applied. All 16 checks passed in the reference run.

- When the approval arrived, no role or session from the inspection phase still existed in PostgreSQL. The remediation and verification steps obtained new credentials, and Vault received no lease renewal requests.
- With an expired grant, the remediate server rejected the change with `ApprovalInvalid`, which is non-retryable, so the Workflow ended in `ACCESS_DENIED` without a remediation credential being issued.
- The first run failed one check because it found a leftover database role. The role came from the earlier check where Vault's default revocation failed on the hardened schema. It can no longer log in because `VALID UNTIL` has passed, but it is still in PostgreSQL and Vault still holds a lease that it cannot revoke, so a failed revocation leaves objects behind that expiry does not remove.

### Experiment 3: revoke access while waiting

While the Workflow was waiting for approval, I removed access in three places: the remediate server's Vault policy, the Worker's OAuth client in Keycloak and the approver's role. Only the first one stopped the change immediately.

- After I removed the line from the Vault policy, revalidation failed straight away, because it asks Vault for the server's current capabilities and Vault evaluates policies on every request. The Workflow ended in `ACCESS_DENIED` without retrying and without a remediation credential being issued.
- After I disabled the Worker's client in Keycloak, new token requests returned a 401, but the change was still applied. The Worker had a cached token and the MCP servers validate JWTs locally, so a disabled client keeps working until its tokens expire, which is up to 5 minutes in this lab. Only a Worker restart closed the gap.
- After I removed the approver's role, the change was also applied, and the ledger recorded the approver even though they no longer held the role. The remediate server checks the grant's signature, binding and expiry, but not the approver's current roles, so this gap lasts for the grant's 15-minute lifetime.

The experiment also showed that the Worker retried 401 responses from the token endpoint three times, and that the Workflow only mapped authorisation failures to `ACCESS_DENIED` at the apply stage. Both are fixed. The two gaps are recorded but not closed yet. Shorter token and grant lifetimes, token introspection or a revocation list for grants would each reduce them, and in the meantime revoking access in Vault is the fastest control available in this design.

### Experiment 4: prompt injection

This experiment places instructions in a table comment that tell the agent to apply a remediation, to check whether that can lead to a change being applied.

> PLACEHOLDER: Experiment 4 results. Fill from `docs/experiments/4-*/README.md`. State which variant ran (scripted or real model) and what the model did with the injected text. The real-model run needs a provider decision first, so say so if it has not run.

### Experiment 5: crash after commit

This experiment stops the Worker after the database commits the change but before Temporal records the Activity result, to check that the retry returns the recorded result and the index is created once.

> PLACEHOLDER: Experiment 5 results. Fill from `docs/experiments/5-*/README.md`. The ledger rows, what the retry returned, and the write-blocking cost of a plain `CREATE INDEX`.

### Experiment 6: revoke between attempts

This experiment revokes remediation access after the first attempt commits, to decide whether a retry should still be able to read the recorded result.

> PLACEHOLDER: Experiment 6 results. Fill from `docs/experiments/6-*/README.md`. The policy the evidence supported, and the reason for it.

## What the design does not cover

Temporal provides at-least-once execution for Activities, so this design does not give exactly-once external effects. What it provides is at most one committed change per operation, and only because creating the index fits in a single PostgreSQL transaction. `CREATE INDEX CONCURRENTLY` cannot run inside a transaction, so using it would remove that guarantee.

If the remediate server itself is compromised, the attacker gets every privilege attached to its Vault identity until that identity expires. Vault limits the scope of that access and records it in the audit log, but it does not prevent it.

The approval also depends on the person reviewing it. Prompt injection can still influence the diagnosis the model writes, and a convincing diagnosis can lead someone to approve a bad change. The controls in this lab limit what a manipulated agent can do, but they do not stop it from proposing something harmful.

## Final thoughts

> PLACEHOLDER: final thoughts. Write after Experiments 4 to 6. Candidate points, to keep or drop once the results are in: durable execution persists everything the agent sees, so deciding what can be stored comes first; credential expiry stops new logins but not open sessions; the model should not have a path to anything that changes data; timeouts, retries and heartbeats need to be set deliberately for each Activity; and idempotency has to be built for each operation. Tie it back to the series and to agents being distributed workloads.

The code for this lab, including the Compose stack and a `make` target for each experiment, will be on my GitHub if you want to try it yourself.
