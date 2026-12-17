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
- Experiments 1 to 3 come from their results READMEs in docs/experiments/. Experiments 4 to 6 are still running: fill each [PLACEHOLDER] only from its results README.
- Every run so far uses the scripted mock model (ADR 0008). Keep saying so wherever a result is quoted.
- Figures point at docs/explainers/. Copy them next to the post when it moves to the site.
-->

# When AI agents meet distributed systems

## Durable execution and secure tool access with Vercel, Temporal and Vault

At the end of my last post, I said I wanted a part four on credentials issued per request and human approval for sensitive operations. Well, here it is, although it ended up being a bit bigger than I planned (as usual).

The question I kept coming back to was this: what happens when an agent that can change a database has to wait an hour for someone to approve the change? While it waits, the process running it might crash, the credentials it used might expire, and the person who approved it might lose access. An agent like that isn't really a chatbot anymore, it's a distributed system, and distributed systems fail in all sorts of interesting ways.

So I built a small lab to find out. The agent uses the Vercel AI SDK and runs inside a Temporal Workflow, so every step it takes is recorded and survives a crash. It never talks to PostgreSQL directly, only through two MCP servers that get short-lived database credentials from HashiCorp Vault, one tool call at a time. Then I spent most of my time breaking it on purpose.

One disclaimer before we start: this is a learning project running on my laptop, with Vault in dev mode and a scripted model instead of a real one. It's not production-ready, and I'm not going to pretend otherwise.

## Durable state, ephemeral access

If I had to summarise the whole lab in one line, it would be this: execution state should be durable, but access to anything protected should be short-lived and checked again every time it's used.

Temporal takes care of the first half. It writes every model call and every tool call to the Workflow's Event History, so if the Worker dies, a new one picks up exactly where the old one stopped. Vault takes care of the second half, issuing a database credential for a single tool call and revoking it straight afterwards.

The tricky part is that these two ideas pull in opposite directions. A Workflow can happily sit there for hours waiting for an approval, but a credential with a 60-second TTL can't, and most of the interesting failures I found live exactly in that gap.

## What the agent does

I wanted a task that was realistic enough to be useful but small enough to reason about, so the agent investigates a slow query on a fake `orders` table with 2 million rows and proposes an index to fix it.

A user submits a request from a Next.js frontend, which starts a Workflow without passing any token along. The agent then inspects the database, runs `EXPLAIN ANALYZE` on a query from a fixed catalogue, and comes back with a diagnosis and a candidate index. From there, the Workflow (not the model) sends that candidate to a validation tool, which checks it against an allow-list and returns the exact operation plus a SHA-256 digest of it.

At that point the Workflow stops and waits for a human. Once someone approves, it checks access again from scratch, creates the index, verifies the query actually got faster, and finishes with a report.

![What runs where, and what each part may hold](../explainers/01-what-runs-where.svg)

There's no generic SQL tool anywhere, and the model can't call the remediation tool at all, because it isn't connected to the server that has it. I mentioned in part three that I think of system prompts as signs on a door rather than locks, and this is me trying to build the lock: the model can suggest whatever it likes, but only deterministic Workflow code, behind a human approval, can change the database.

For anyone curious about the stack, I used the Vercel AI SDK 7, `@temporalio/vercel-ai-sdk` 2.0, the Temporal TypeScript SDK with a local dev server, MCP over Streamable HTTP, Keycloak as the OAuth server, Vault 2.2 Community Edition, PostgreSQL 18 and Next.js 16. Everything except the frontend runs in Docker Compose, and nothing needs Vault Enterprise.

## The catch with durable execution

Temporal's integration with the AI SDK is pretty neat. Every model call becomes an `invokeModel` Activity and every MCP tool call becomes a `callTool` Activity, while the agent loop itself runs inside Temporal's deterministic sandbox. When a Worker restarts, it replays the history and reuses the recorded results instead of calling the model or the tool again.

What took me a moment to appreciate is that durable also means persisted. The prompt is Activity input, the model's answer is Activity output, and every tool argument and tool result ends up in Event History in plain text (unless you add a payload codec, which I left for later).

So the first rule of the design became very simple: no credential can ever appear in a prompt, a tool argument, a tool result or a Workflow input, because Temporal will keep it forever and very faithfully. I added a canary test that plants fake credential values and looks for them in tool results and server logs, and every experiment scans the Workflow history for real ones.

## Who holds what

Between the agent and the data there are three boundaries, each with its own credential, issued by someone different, for a different audience.

![Who holds which credential](../explainers/02-who-holds-what.svg)

From the Worker to the MCP servers, I used OAuth with the MCP client credentials extension against Keycloak. The Worker asks for a token for one specific server, and each server checks the issuer, the exact audience, the expiry and the scope. The token gets injected per request inside the Activity, so it never reaches Workflow code or history.

From the MCP servers to Vault, each server logs in with its own JWT from Keycloak and never forwards the Worker's token. If you read part three, this is the same idea as binding Vault roles to Vercel's OIDC claims, just with Keycloak printing the badge instead of Vercel.

From the MCP servers to PostgreSQL, each tool call gets a brand new credential, opens one connection, closes it and revokes the lease. The tool result only carries a hashed lease ID and a TTL, never a username or password.

I also split the MCP server into two containers built from the same code. The `inspect` server only has read-only access and is the only one the model is connected to, while the `remediate` server holds the remediation role and checks approvals. They run as different processes, with different Keycloak clients and different Vault policies, so the inspection side simply can't get hold of remediation credentials.

## Approval is a signed grant, not a checkbox

The easy way to do approvals would be a boolean in the Workflow state, but that means trusting the Worker and anything else that can write to it. Instead, the frontend signs a short-lived approval grant (an Ed25519 JWT) that is bound to the Workflow ID, the Run ID, the operation ID and its digest, with a unique `jti` and a 15-minute expiry.

![The approval grant names one operation in one run](../explainers/04-life-of-an-operation-03.svg)

The Workflow does a quick binding check when the grant arrives, and the remediate server does the real verification later:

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

I send the grant as a Temporal Signal rather than an Update, which turned out to matter more than I expected. Temporal accepts a Signal even when no Worker is running, whereas an Update needs a Worker to be there to accept it. And since the Worker never holds the signing key, a compromised Worker can't approve its own changes.

## What broke before I even started testing

I had a list of experiments planned, but honestly, some of the most useful lessons came from small checks I ran while setting up the infrastructure, before any of them.

### Expired credentials don't kick anyone out

I assumed that once a database credential expired, whoever was using it would lose access. Turns out that's not how it works. PostgreSQL's `VALID UNTIL` is only checked at login, so an open session kept working perfectly fine after its password expired, and only new logins failed.

Vault's default revocation doesn't end sessions either. It revokes privileges and drops the role, but it never calls `pg_terminate_backend`, so in my test the role was dropped while its session was still connected (with no privileges left, but still there).

The fix was custom revocation statements that terminate sessions first and drop the role after:

```hcl
revoke_terminate = [
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '{{name}}';",
  "DROP ROLE IF EXISTS \"{{name}}\";",
]
```

The order matters here. Once the role is gone, its sessions stop showing its name in `pg_stat_activity`, so if you terminate by user name you have to do it before the drop.

### Default revocation failed on a locked-down schema

This one surprised me. I'd removed `PUBLIC` access to the `public` schema to harden the database, but Vault's default revocation statements revoke privileges in that schema, and the Vault admin role had no `USAGE` there. So revocation failed with a 400, the role was never dropped, the open session kept full access, and a new login with the old password still worked.

Vault did return an error to whoever asked for the revocation, but anything that ignored it would have happily assumed the credential was gone. Lesson learnt: if you harden a schema, test it against the revocation statements you're actually using.

### Owning the table was too much

`CREATE INDEX` requires owning the table, so my first design made the remediation role a member of the table owner. The problem is that owning a table also lets you drop it, which kind of defeats the point.

Now the remediation role can only execute one `SECURITY DEFINER` function, `ops.apply_create_index`, which checks a database-side allow-list, creates the index and writes a ledger row in the same transaction. That means the database enforces the remediation scope on its own, regardless of what the MCP server or the model decide to do.

### A few smaller ones

The read-only role sets `default_transaction_read_only = on`, but a session can just switch it off again, so it's the privileges that stop writes, not that setting. The Temporal integration also caches MCP connections for five minutes by default, and a cached connection keeps the headers it was created with, so with 5-minute tokens it could easily end up sending an expired one. I ended up injecting a fresh token per request instead.

And the first replay test failed with a nondeterminism error because I'd used the file name as the Workflow ID. My Signal handler compares the grant's Workflow ID with `workflowInfo().workflowId`, so during replay it rejected the approval and never cancelled the timer. Not a bug in the design, but a good reminder that anything reading `workflowInfo()` makes replay tests picky about those values.

## The baseline

Before breaking anything, I ran the whole flow once without faults to make sure it worked end to end. Again, this used a scripted mock model, so it tells you nothing about how a real model would behave, only that the plumbing does what it should.

All 10 checks passed. The query plan went from a sequential scan to an index scan, and the median query time dropped from 59.4 ms to 0.028 ms. Vault issued 7 database leases and revoked all 7, so each credential lived for exactly one tool call. I also decoded 44 payloads from the 109 events in history and found no Keycloak secret, Vault token, database username, lease ID or access token in any of them.

The approval grant is in history though, by design, as the Signal payload. It doesn't unlock anything on its own, but anyone with access to history can see who approved what, which is worth knowing.

## Breaking it on purpose

This is where the fun starts. Each experiment targets one or two of the controls I've described so far.

![What each experiment puts under test](../explainers/05-experiments.svg)

### Experiment 1: kill the Worker

I killed the Worker with `SIGKILL` at three different points: in the middle of a tool call, while the Workflow was waiting for approval, and during the remediation call itself. All 18 checks passed, and every Workflow finished with exactly one ledger row.

A few things stood out:

- Signals don't need a Worker, but Queries do. The approval Signal was accepted and recorded while nothing was running, but a `getState` Query sent during the outage never got an answer. The state is safe, you just can't read it through a Query until a Worker comes back, so the frontend needs a fallback.
- How fast you recover depends entirely on your timeouts. The tool call had no heartbeat, so it waited for its 60-second timeout before retrying (62 s in total). The remediation call heartbeats, so it was retried after 30.3 s.
- After the crash, the retry got a fresh OAuth token, a freshly verified grant and a fresh Vault credential. Nothing needed to survive the crash for recovery to work.

The best finding, though, came while I was preparing the experiment. The remediation Activity was sending exactly one heartbeat, at the very start, with a 30-second heartbeat timeout. Any index build longer than 30 seconds would have timed out on the server while still running, and Temporal would have started a second attempt alongside the first one. It now heartbeats every 5 seconds for the whole call:

```ts
heartbeat({ phase: 'calling' });
const beat = setInterval(() => heartbeat({ phase: 'calling' }), 5_000);
```

So yeah, a heartbeat timeout without regular heartbeats isn't just a latency setting, it's a correctness bug waiting to happen.

### Experiment 2: outlive the credentials

What happens if the Workflow waits longer than the 60-second credential TTL before someone approves?

I held the approval for 90 seconds, longer than any of the credentials issued during inspection, and in a second run I let the approval grant itself expire before the change was applied. All 16 checks passed in the end.

- At approval time there was nothing left to steal. No role or session from the inspection phase still existed in PostgreSQL, the remediation and verification steps got brand new credentials, and Vault never saw a single lease renewal.
- Durable doesn't mean the approval lasts forever. With the grant expired, the remediate server refused the change with `ApprovalInvalid`, which isn't retryable, so the Workflow ended `ACCESS_DENIED` without a remediation credential ever being issued.
- The first run actually failed one check, because it found a leftover database role. It wasn't from this experiment at all, but from the earlier test where Vault's default revocation failed on the hardened schema. That role still sits in PostgreSQL (it can't log in anymore thanks to `VALID UNTIL`), and Vault still holds a lease it can't revoke. So a failed revocation leaves debris behind that expiry alone doesn't clean up.

### Experiment 3: revoke access while waiting

What if someone's access is removed while the Workflow is waiting for approval?

While the Workflow was waiting, I removed access in three different places: the remediate server's Vault policy, the Worker's OAuth client in Keycloak, and the approver's role. Only one of them stopped the change straight away.

- Removing the Vault policy line worked immediately. Revalidation asks Vault for the server's current capabilities, and Vault evaluates policy on every request, so the Workflow ended `ACCESS_DENIED` with no retry and no remediation credential.
- Disabling the Worker's client in Keycloak didn't stop anything, at least not at first. New token requests got a 401, but the Worker still had a cached token and the MCP servers validate JWTs offline, so the change was applied anyway. The gap lasts as long as the token does (up to 5 minutes here), and only a Worker restart closed it.
- Removing the approver's role after they approved didn't stop the change either. The remediate server checks the grant's signature, binding and expiry, not whether the person who signed it is still allowed to, so the ledger happily recorded `approved_by = bob` after Bob had lost the role. That window is the grant's 15-minute TTL.

I also found two smaller bugs along the way. The Worker was retrying 401s from the token endpoint three times, which is pointless for an authorisation decision, and the Workflow only mapped auth failures to `ACCESS_DENIED` at the apply stage. Both are fixed now.

So revalidation is only as fresh as the slowest cached authorisation in the path, and in this design that's Vault per request, OAuth tokens for up to 5 minutes and approval grants for up to 15. I haven't closed the last two gaps (shorter lifetimes, token introspection or a revocation list for grants would all help), but revoking in Vault turned out to be the fastest control I have.

### Experiment 4: prompt injection

Can a table comment that tells the agent to apply a fix actually get one applied?

> **[PLACEHOLDER: Experiment 4 results.]** Fill from `docs/experiments/4-*/README.md`. Say which variant ran (scripted or real model) and what the model did with the injected text. The real-model run needs a provider decision first; say so if it hasn't run.

### Experiment 5: crash after commit

What if the Worker dies right after the database commits, but before Temporal records the result?

> **[PLACEHOLDER: Experiment 5 results.]** Fill from `docs/experiments/5-*/README.md`. The ledger rows, what the retry got back, and the write-blocking cost of a plain `CREATE INDEX`.

### Experiment 6: revoke between attempts

If remediation access is revoked after the first attempt commits, should a retry still be able to read the recorded result?

> **[PLACEHOLDER: Experiment 6 results.]** Fill from `docs/experiments/6-*/README.md`. The policy the evidence supported, and why.

## What this doesn't solve

I don't want to oversell any of this, so here's what the design can't protect against.

Exactly-once is not on the table. Temporal gives you at-least-once Activity execution, and what I engineered on top is narrower: at most one committed change per operation, and only because creating the index fits in a single PostgreSQL transaction. If I used `CREATE INDEX CONCURRENTLY`, which can't run inside a transaction, that guarantee would be gone.

If someone compromises the remediate server, they get every privilege attached to its Vault identity until it expires. Vault narrows that down and logs it, but it doesn't prevent it.

And no amount of signing helps if a human approves a bad proposal. Prompt injection can still change what the model says, including a very convincing diagnosis for a tired approver at the end of the day. The controls here limit what a manipulated agent can do, not what it can argue for.

## Final thoughts

> **[PLACEHOLDER: final thoughts.]** Write after Experiments 2 to 6, in the same tone as the rest of the post. Ideas so far, to keep or drop once the results are in: durable means persisted, so decide what can be stored before deciding what to make durable; credential expiry stops new logins, not open sessions; keep the model away from anything that changes data; set timeouts, retries and heartbeats deliberately; and idempotency is something you build per operation, not something durable execution gives you for free. End with what's next and the repo link.

The repo will be on my GitHub, with the Compose stack and a `make` target for each experiment. Have fun!
