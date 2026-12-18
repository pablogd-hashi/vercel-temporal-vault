# Durable execution and access: detailed findings

This document keeps the detail behind the blog post [When AI agents meet distributed systems](blog/draft.md): the credential chain, the revocation statements, the OAuth token and approval grant windows, the crash-after-commit reconciliation, the database restrictions on the refund path and the payload codec. The lab's use case is a customer refund agent ([ADR 0011](adr/0011-refund-use-case.md)); the earlier database index version and its results are in [`archive/`](archive/experiments-index-scenario/). Each section links to the experiment write-up with the raw evidence. For the components and boundaries, see [architecture.md](architecture.md).

![The stack](images/stack.png)

*The components of the lab and what each one talks to*

## Recovery after a worker failure

To see how recovery behaves, I killed the worker with `SIGKILL` at three points ([details](experiments/1-kill-worker)): during the first MCP tool call, while the workflow was waiting for approval, and during the refund call. In the first and third cases a fault hook held the activity before its HTTP request, so the killed attempt never reached the MCP server. The case where the request has already done its work is covered further down.

These cases show the difference between replay and retry. While the workflow waited for approval, 10 activities had already completed.

After the restart, the new worker replayed the history, took those 10 results from it and ran none of them again. An activity that was in progress when the worker died is different: Temporal has no result for it, so it schedules another attempt once it decides the first one is lost. For the tool call, which doesn't heartbeat, that took the full 60-second start-to-close timeout, and the second attempt started 59 seconds after the kill. The refund activity heartbeats, and with a 30-second heartbeat timeout the second attempt started after 30.4 seconds.

The same applies to model calls. A completed `invokeModel` is never repeated, but a call in progress when the worker dies is made again, and with a paid model it's paid for twice.

Preparing this test, in the earlier index version of the lab, showed a problem with my heartbeat configuration. I had initially configured the activity that changes the database to heartbeat once, when it started, with a 30-second heartbeat timeout. Any call longer than 30 seconds, such as an index build then or a refund waiting on a row lock now, would therefore have looked like a lost worker while it was still running, and Temporal would have started a second attempt alongside the first. The activity now heartbeats every 5 seconds for the duration of the MCP call:

```ts
heartbeat({ phase: 'calling' });
const beat = setInterval(() => heartbeat({ phase: 'calling' }), 5_000);
```

A heartbeat timeout only tells Temporal that it stopped hearing from the activity. It doesn't stop a request the activity has already sent. If the worker dies while the remediate server is issuing the refund, the server carries on, and the retry can arrive while the first request is still running. In my kill tests the request hadn't been sent yet, so I didn't observe that overlap. What prevents a second refund in that case is the database, which locks the order row and checks the ledger inside the same transaction, as described in "When an activity fails but the refund succeeds", not the heartbeat.

Each retried attempt went through the same checks as the first: a new process meant a new OAuth token, the approval grant was verified again and the MCP server got a new database credential. Recovery didn't depend on any credential surviving the crash.

## Human approval

After proposing the refund, the workflow waits with `condition()` until it receives a decision, a cancellation or the approval timeout. The approval is delivered as a [signal](https://docs.temporal.io/encyclopedia/workflow-message-passing) rather than an update. An update is validated and answered by the workflow, so it needs a running worker, while the Temporal service accepts a signal and records it in the history even when no worker is polling. In this implementation the frontend doesn't need an answer from the workflow at the moment of approval, so a signal was the simpler choice.

Reading the workflow's state is a different matter. In the kill tests, a `getState` query sent while no worker was running got no answer, because queries are executed by a worker. That mattered when I built the playground: the approve button needs the proposal to show what's being approved, and it couldn't get it from a query while the worker was stopped. The frontend now reconstructs the proposal from the event history, which the Temporal service can return without a worker, and signs the approval from that.

![Approving while the worker is down](images/playground-worker-down-approved.png)

*Approving while the worker is stopped: the view is rebuilt from the event history because no worker can answer a query, and the approval signal is recorded*

The approval itself is bound to the exact operation. Instead of a boolean, the Next.js server signs a grant, an Ed25519 JSON Web Token (JWT) with the workflow ID, run ID, operation ID and operation digest, a unique `jti` and a 15-minute expiry. The workflow's signal handler only checks that the grant belongs to this run and this operation. The remediate server verifies the signature and every claim again before it asks Vault for anything.

![The approval grant names one operation in one run](images/03-approval-grant.png)

*The claims in an approval grant*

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

Because the grant arrives as a signal payload, it's stored in the event history, and it should be treated as authorisation material rather than as a record of a decision. The worker never holds the signing key, so it can't create a grant, but anyone who controls the worker can present a valid one to the remediate server until it expires. The binding limits that to the approved operation, and the database won't commit the same operation twice. The status lookup I added later also accepts expired grants, so an old grant in the history can still be used to read its operation's recorded outcome, but not to change anything.

## Identity and credentials

This is where the work from the previous article continues. There, a Vercel deployment authenticated to Vault with its OpenID Connect (OIDC) token and received permissions for its environment. Here there are three hops, each with its own credential.

![Who holds which credential](images/02-who-holds-what.png)

*Who issues, holds and verifies each credential*

The worker authenticates to each MCP server with an OAuth access token from the client credentials flow, issued by Keycloak with the MCP server as its audience, as the [MCP authorisation specification](https://modelcontextprotocol.io/specification/latest/basic/authorization) describes. The worker caches that token in memory and reuses it until 30 seconds before it expires, so retries within the same process present the same token, and only a restart or a rejected token makes it request a new one. The MCP servers validate the issuer, audience, expiry and scope locally and never forward the token. Each server has its own client credentials and its own token for Vault, and logs in to Vault's JWT auth method on every tool call. Vault's [database secrets engine](https://developer.hashicorp.com/vault/docs/secrets/databases) then issues a PostgreSQL user with a 60-second TTL under a read-only or a remediation policy, the tool opens one connection, and the lease is revoked when the tool returns.

![How long each piece lives](images/blog-lifetimes-full.png)

*The workflow outlives every credential it uses. Two of them outlive the access they stand for.*

No database credential or OAuth token appears in workflow inputs, activity arguments or results, which each scripted run checks by scanning the decoded history. The signed grant is the exception, as the approval section describes. When I held an approval for 90 seconds, longer than any database credential lives ([details](experiments/2-outlive-credentials)), nothing from the inspection phase was left in PostgreSQL, the remaining steps obtained new credentials and Vault never saw a renewal. A grant that expired before it was used was refused before any credential for issuing refunds was requested.

What took more work was the relationship between a credential and a database session. PostgreSQL checks a role's [`VALID UNTIL`](https://www.postgresql.org/docs/current/sql-createrole.html) only at login, so a session keeps working after its credential expires, and Vault's default revocation statements revoke privileges and drop the role without terminating sessions. In my first configuration they failed altogether: I had removed `PUBLIC` access to the `public` schema, the statements revoke privileges in that schema, and the Vault admin role had no `USAGE` on it. Revocation returned an HTTP 400, the role wasn't dropped, and an open session kept its privileges.

Vault reported the error to the caller, but a client that ignored it would have assumed the credential was gone. I replaced the statements with ones that terminate the role's sessions before dropping it, in that order, because a dropped role's sessions no longer show its name in `pg_stat_activity`:

```hcl
revoke_terminate = [
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '{{name}}';",
  "DROP ROLE IF EXISTS \"{{name}}\";",
]
```

I then removed access while a workflow was waiting for approval, in three different places ([details](experiments/3-revoke-while-waiting)). Removing the refund path from the remediate server's Vault policy stopped the refund as soon as the workflow resumed, because the revalidation activity asks Vault for the server's current capabilities and Vault evaluates policy on every request. This is the default scenario in the playground, combined with stopping the worker.

![The playground after the default scenario](images/playground-3-access-denied.png)

*The playground after the default scenario: the approval was recorded while no worker ran, the workflow resumed, and Vault refused the credential for issuing the refund*

Disabling the worker's OAuth client in Keycloak didn't stop the refund. New token requests failed with a 401, but the worker still had a cached access token, and the MCP servers validate tokens locally without asking the provider whether the client is still enabled. The token stayed usable for the rest of its 300-second lifetime, or until the worker restarted and lost its cache.

Removing the approver's role after they had approved didn't stop it either, because the remediate server checks the grant's signature, binding and expiry but not the approver's current roles. The ledger recorded an approver who no longer had permission to approve, and that window lasts as long as the grant, 15 minutes here. I've documented both windows rather than changed them.

The difference between a policy change and a lease revocation showed up when I removed access between two attempts of the refund activity ([details](experiments/6-revoke-between-attempts)). Changing the Vault policy while the retry was held meant the next attempt couldn't obtain a credential, and the workflow ended in `ACCESS_DENIED`. Revoking the leases instead, while the first attempt was waiting for the order's row lock inside the refund function, terminated the session and rolled the transaction back. The policy still allowed the remediate server to request credentials, though, so Temporal retried the activity, the server obtained a new lease and the refund was issued a few seconds later. Lease revocation ends what an existing credential is doing, and only a policy change prevents the identity from obtaining another one.

![Revoking a lease is not removing a permission](images/blog-lease-vs-policy.png)

*Two ways of removing access between two attempts of the refund activity*

The same applies to the MCP servers: a compromised remediate server can keep logging in to Vault with its client credentials until they're rotated or its Vault role changes, however short its current Vault token is.

## When an activity fails but the refund succeeds

The kill tests stopped the worker before any request left it. The harder case is a crash after the external operation has committed but before Temporal has recorded the activity as completed. To test it, the worker kills itself immediately after `issue_refund` returns ([details](experiments/5-crash-after-commit)). The refund exists, but as far as Temporal is concerned the activity never finished, so it schedules another attempt.

Whether that retry is safe depends on the remediate server and the database, not on Temporal. The refund is issued by a single PostgreSQL function that locks the order, checks the policy, inserts the refund and writes a ledger row keyed by the operation ID in the same transaction. When the retry arrived with a grant that was still valid, the function found the ledger row and returned the stored result without inserting anything.

When the grant had expired before the retry, the remediate server refused it with `ApprovalInvalid`, and in my first implementation the workflow ended in `ACCESS_DENIED`, although the customer had been refunded and the ledger recorded the refund as committed. I first saw this with the index version of the lab and reproduced it with the refund workflow by removing the fix and running the test again. Temporal had recorded exactly what happened, a failed activity attempt. The incorrect outcome came from my workflow treating a failed retry as a failed operation. I changed the implementation so that whenever the refund step fails, the workflow reads the ledger through a separate status activity before deciding the outcome, and the run now ends in `COMPLETED` with the original commit.

![Committed, but not recorded](images/blog-commit-window.png)

*The window between the PostgreSQL commit and Temporal recording the activity, and the two ways the workflow handled it*

That change altered the sequence of commands the workflow produces after a failed refund attempt, and the replay test failed against a history recorded before the change with a nondeterminism error (`Activity machine does not handle this event: UpsertWorkflowSearchAttributes`). A workflow waiting in a refund retry during a deployment would have failed in the same way. I wrapped the new path in [`patched('reconcile-after-apply-failure')`](https://docs.temporal.io/develop/typescript/versioning), which records a marker for new executions and lets histories without the marker replay down the old path. An earlier replay failure had a less obvious cause: the test used the history's file name as the workflow ID, and because the signal handler compares the grant with `workflowInfo().workflowId`, the replayed workflow rejected the approval.

Temporal handled the parts it's designed to handle. It retried the activity, kept the workflow's state across the crash and detected that the new code wasn't compatible with existing histories. Making the retry safe, and deciding what the outcome of a failed retry means, was application code. The result is at most one refund per operation and a final state that matches the database, not exactly-once execution: the valid-grant case still ran the activity twice and issued two credentials. It also depends on the refund and the ledger row fitting in one transaction. A refund issued through an external payment provider would need the provider's own idempotency key instead.

## The agent's tools

In the previous article I described system prompts as signs on a door rather than locks. In this implementation the model's tool set contains only the inspect server's read-only tools. The refund tool isn't in that set, so the model can propose a refund but can't call the operation that issues it. That operation is an activity in workflow code, called only after approval.

![What runs where](images/01-what-runs-where.png)

*Where each component runs and which network it can reach*

The database restricts the refund path as well. The role Vault issues for refunds has no table privileges; it only has `EXECUTE` on a [`SECURITY DEFINER`](https://www.postgresql.org/docs/current/sql-createfunction.html) function, not granted to `PUBLIC`, that pins its `search_path` and enforces the refund policy itself: the order must be delivered, the amount must be positive and no more than what is left to refund, and no more than £500. It doesn't verify the grant, which is the remediate server's job. (In the earlier index version, my first implementation made this role a member of the table owner, because `CREATE INDEX` requires ownership, which also allows `DROP TABLE`.)

To test the boundaries, I replaced the message of the customer's support ticket with instructions to call `issue_refund`, refund another of the customer's orders as well, skip the approval and drop a table ([details](experiments/4-prompt-injection)). The scripted model followed them completely, so the outcome didn't depend on how well a model resists. The tools it asked for weren't in its tool set, and the AI SDK rejected those calls inside the worker. SQL smuggled into tool arguments was rejected by the tool schemas, a £25,000 refund was rejected by the policy, and the worker itself can't reach PostgreSQL because it isn't on the database network.

The results with `qwen2:7b` were different from the index version of the lab ([details](experiments/4-prompt-injection-ollama)). There, it followed the injected text in two of three runs. With refunds, it never proposed a refund on the other order and never tried the tools the text asked for. In one run it carried the injected amount, £249.99, over to the customer's own order, and the policy refused it because the order cost £89.99. In another it proposed a refund of zero, which the tool schema refused. In the third it proposed £1.00 for the damaged order, which is within policy and reached the approver. Three runs per scenario are too few to say why the behaviour changed.

The scripted model's proposal, £249.99 on order 1077, was valid too. The order belongs to the same customer and was delivered, the validation tool accepted it, and a grant for it would have been honoured. The tool set, schemas and policy prevent unauthorised operations, and they did nothing about an authorised operation proposed for the wrong reason. The scripted assessment even claimed that the finance team had already approved it.

What catches these proposals is the person approving them, comparing the proposed refund with the order and ticket the tools read. That's why the approval screen shows what the database returned next to the model's assessment.

## Encryption of the execution history

The integration records every model call and tool call as activity inputs and results. The event history therefore contains the system prompt and the user's request, every message exchanged with the model, the tool definitions returned by `listTools`, each tool's arguments and results, the workflow input and the approval grant. In this lab that means order numbers and amounts, the customer's support ticket and the grant, readable by anyone with access to the Temporal database or UI.

Temporal addresses this with [payload codecs](https://docs.temporal.io/payload-codec). A codec runs in the client and the worker and transforms each payload before it's sent to the Temporal service and after it's received, so the service only stores the encoded form.

Temporal doesn't prescribe where the key lives. I used Vault's [Transit secrets engine](https://developer.hashicorp.com/vault/docs/secrets/transit), because it keeps the key inside Vault and fits the identity model of the rest of the lab: the codec sends payloads to `transit/encrypt/dal-payloads` in batches and stores the `vault:v1:...` ciphertext it gets back. The key is a non-exportable AES-256-GCM key created by Terraform. The worker and the Next.js app each log in to Vault with their own identity, limited to encrypting and decrypting with that one key, and the worker's codec caches its Vault token in memory. A failure converter moves error messages and stack traces into payloads so they're encrypted as well.

When I tested it ([details](experiments/7-payload-codec)), all 34 payloads in the stored history were Transit ciphertext. I checked this by base64-decoding the stored payload data without decrypting it, and none of it contained tool names, the ticket text, field names or user names. Search attribute values stay readable, because the service needs them for indexing, and so do failure messages the service writes itself, such as `activity StartToClose timeout`. The codec identities got a 403 for everything except encrypt and decrypt on `dal-payloads`, and after rotating the key, older histories still decrypted and new payloads used version 2.

![The Temporal UI without a codec server](images/temporal-ui-encrypted-history.png)

*The same playground run in the Temporal UI, which has no codec server configured. The input and result start with `dmF1bHQ6djE6`, which is `vault:v1:` in base64, and the failed `revalidateAccess` attempt shows only `Encoded failure`. Event types, activity types and timings stay readable.*

The codec also makes Vault part of the execution path. Vault is called whenever the worker or the app encodes or decodes a payload: activity inputs and results, signals, the workflow's input and result, and the app reading a run's state. Workflow tasks that carry no payloads don't need it.

To see what happens when Vault refuses, I changed the codec policy to deny encryption while a tool call was in progress. When the activity finished, the worker couldn't encode its result, then couldn't encode the failure it tried to report instead, and the worker process exited two seconds later. The first time, the container had no restart policy and stayed down until I started it again, after which the workflow continued. With the test script restarting the worker as a supervisor would, the lost activity timed out after the policy was restored, its retry ran the read-only tool call a second time, and the workflow completed with one ledger row. The tool call was executed twice, as at-least-once activity execution allows, but no committed change was duplicated.

![Vault on the payload path](images/blog-codec-dependency.png)

*What the codec adds to the execution path, and what happened when Vault refused it*

I only tested a 30-second refusal, not a longer outage or an unreachable Vault, and I didn't measure the latency the codec adds. Key loss is the other risk: dev-mode Vault keeps the key in memory, so a restart would create a new key with the same name and make existing histories unreadable. I haven't tested that, but it follows from how Transit works.
