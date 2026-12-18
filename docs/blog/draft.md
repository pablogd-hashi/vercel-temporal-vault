---
title: "When AI agents meet distributed systems"
subtitle: "Exploring durable execution with the Vercel AI SDK, Temporal and Vault"
series: "Identity and Trust for AI Workloads, Part 4"
site: pablogd.site
status: draft
date: 2026-12-18
---

# When AI agents meet distributed systems

## Exploring durable execution with the Vercel AI SDK, Temporal and Vault

*Identity and Trust for AI Workloads, Part 4*

In the [previous article](https://medium.com/@pablogd/agent-identity-on-vercel-with-hashicorp-vault-647adf1f9fbb) of this series, I explored how Vercel's workload identity could be used to authenticate AI workloads against Vault, with different permissions depending on the environment in which the application was running.

For this article, I wanted to explore a different aspect of building AI applications. A couple of months ago, Temporal announced the [general availability of its integrations with several AI frameworks](https://temporal.io/blog/ai-framework-integrations), including the Vercel AI SDK. Having spent a good part of my career working with distributed systems, I was particularly interested in this integration.

I also wanted to understand how some of the identity and security patterns from my previous articles would work in an application where the execution of an agent could span several hours or even days.

## Why durable execution for AI agents?

When building an application with an LLM, we can start with something as simple as sending a prompt to a model and returning its response to the user. With agents, the interaction involves multiple calls to the model, which might decide to retrieve information from an external system, use the result to determine its next action and call another tool until it has enough information to complete the task. The [Vercel AI SDK](https://ai-sdk.dev/docs/agents/overview) provides the abstractions for building these applications in TypeScript. It handles the interaction with different model providers, the tool definitions, the execution of the tools the model asks for and the loop through which the model receives the results of its previous actions.

![How an agent works with the Vercel AI SDK](images/blog-agent-basics.png)

*The model only asks for a tool. The application runs it and sends the result back to the model.*

For relatively short interactions, running this loop within the application process might be sufficient. However, consider a coding agent that investigates a GitHub issue, modifies a repository, opens a pull request and waits for CI results or a review before continuing. The execution involves several independent systems and can last much longer than the process that started it, during which a model provider could return a rate limit error, a tool could become unavailable or the application could be redeployed. Agents that automate infrastructure changes, multi-step research workflows and other asynchronous processing have similar characteristics. Many agents don't need any of this, but once they perform tasks across several systems rather than returning a model response, they share the problems we've been dealing with for years in payment processing and infrastructure provisioning. We could implement persistence, retries and recovery ourselves, but this is where I wanted to explore Temporal.

## Running the Vercel AI SDK on Temporal

[Temporal](https://temporal.io) is a durable execution platform that allows developers to define workflows in code and run them independently of the lifetime of the processes executing that code. A workflow defines the sequence of operations, including decisions, waiting periods and error handling, while activities perform the work that interacts with the outside world, such as calling an API or sending a request to a model, and workers are the processes that run both. The Temporal service keeps an event history of each workflow, so if a worker becomes unavailable another worker can rebuild the workflow's state by replaying that history, reusing the results of activities whose completion was recorded and retrying the ones that hadn't completed.

![Recovering an agent after a worker stops](images/blog-temporal-replay.png)

*The Temporal service keeps the history. A new worker reuses recorded results and retries the activity that never reported one.*

What interested me about the AI SDK integration is that I could keep using the SDK to implement the agent loop while Temporal managed the durable execution of the model and tool calls. To try it, I built a customer support agent that handles a refund request. It reads the order and the customer's support ticket, proposes a refund and waits for someone to approve it before the refund is issued. The agent gathers information through read-only tools exposed by a Model Context Protocol (MCP) server, the standard way of exposing operations to a model, and a separate MCP server issues the approved refund. The orders live in PostgreSQL, which gives the agent an external system it can read and change, and gives me a place to check independently whether a refund was actually issued, and how many times.

Without Temporal, the investigation would be an ordinary AI SDK call in whichever process handles the request:

```ts
import { generateText, stepCountIs } from 'ai';
import { createMCPClient } from '@ai-sdk/mcp';

const mcp = await createMCPClient({
  transport: { type: 'http', url: INSPECT_URL },
});
const result = await generateText({
  model: provider.languageModel(modelId),
  system: SYSTEM,
  tools: await mcp.tools(),
  prompt: request,
  stopWhen: stepCountIs(8),
});
```

The AI SDK calls the model, runs the tools it asks for and feeds the results back until the model answers or reaches the step limit. The intermediate state of that loop lives in the process, so if the process restarts halfway through, the loop starts again unless the application has its own way of persisting and resuming it.

With [Temporal's AI SDK integration](https://docs.temporal.io/develop/typescript/integrations/ai-sdk), the same call moves into workflow code. This is the investigation step from [`packages/workflows/src/refund-agent.ts`](REPO_URL/blob/main/packages/workflows/src/refund-agent.ts):

```ts
import { generateText, stepCountIs } from 'ai';
import { TemporalProvider, TemporalMCPClient }
  from '@temporalio/vercel-ai-sdk/workflow';

const mcp = new TemporalMCPClient({
  name: 'inspect',
  clientArgs: { workflowId: info.workflowId },
  activityOptions: {
    startToCloseTimeout: '1 minute',
    retry: { maximumAttempts: 3, nonRetryableErrorTypes: NON_RETRYABLE },
  },
});
const model = new TemporalProvider({ languageModel: modelActivityOptions })
  .languageModel(state.modelId);
const investigation = await generateText({
  model,
  system: SYSTEM,
  tools: await mcp.tools(),
  prompt: input.request,
  stopWhen: stepCountIs(input.maxSteps ?? 8),
});
```

The `generateText` call, the prompt and the step limit are the same as before, and the AI SDK still manages the interaction with the model. What changes is where the model and the tools come from. `TemporalProvider` returns a language model whose calls schedule an `invokeModel` activity instead of calling the provider directly, and `TemporalMCPClient` returns tool definitions whose `execute` function schedules an activity named after the MCP server, `inspect-callTool` in this case. Each result is recorded in the event history before the loop continues, which is what allows a new worker to replay it.

The actual model provider and the MCP connections live on the worker. In [`services/worker/src/worker.ts`](REPO_URL/blob/main/services/worker/src/worker.ts), `AiSdkPlugin` registers the provider and a factory for each MCP server the workflow refers to by name, and adds the corresponding activities to the worker:

```ts
const worker = await Worker.create({
  ...options,
  plugins: [new AiSdkPlugin({
    modelProvider: buildProvider(),
    mcpClientFactories: { inspect: inspectFactory },
  })],
});
```

![The same agent loop, with and without Temporal](images/blog-agent-loop.png)

*generateText stays the same. The highlighted steps are what the integration adds around it.*

Because model and tool calls are now activities, timeouts and retries are ordinary activity options. I gave model calls 2 minutes and 3 attempts and MCP calls 1 minute and 3 attempts, with a list of errors, such as `Unauthorized` and `AccessDenied`, that shouldn't be retried. The integration also turns provider errors that the AI SDK marks as not retryable into non-retryable activity failures, so Temporal doesn't keep retrying a call that will fail the same way.

Running the loop inside a workflow also means following Temporal's determinism rules, since the workflow has to produce the same sequence of commands every time it's replayed. Workflow code runs in a sandbox without network access, where the clock and random numbers are replaced by deterministic versions, and that applies to anything inside the loop, so a custom tool's `execute` function has to call an activity rather than `fetch`. The rest of my workflow is ordinary Temporal code: validating the proposal, waiting for approval, checking access and issuing the refund are explicit activities and a signal, and that's where most of the workflow code ended up.

## Recovering the execution of an agent

To see how recovery behaves in practice, I stopped the worker with `SIGKILL` at different points of the workflow ([details](REPO_URL/tree/main/docs/experiments/1-kill-worker)). When I stopped it while the workflow waited for approval, 10 activities had completed, and the new worker took all 10 results from the history without running any of them again. An activity that was running when the worker stopped has no recorded result, so Temporal only schedules another attempt once it considers the first one lost, after the 60-second timeout for a tool call or 30 seconds without a heartbeat for the refund step. A model call in progress is therefore made, and paid for, twice, and a timeout doesn't stop a request that has already reached the external system, so the operation itself needs to be safe to repeat.

The approval itself arrives as a [signal](https://docs.temporal.io/encyclopedia/workflow-message-passing), which the Temporal service records even when no worker is running, while a query needs a worker to answer it. Because of that, the playground rebuilds the proposal it shows the approver from the event history rather than querying the workflow, and I could approve the refund with the worker stopped and have the workflow act on it when the worker came back.

## Managing access during durable execution

While Temporal allows us to recover the execution of the agent independently of the process running it, the credentials used to access external systems have their own lifetimes. In the [previous article](https://medium.com/@pablogd/agent-identity-on-vercel-with-hashicorp-vault-647adf1f9fbb), a Vercel deployment authenticated to Vault with its workload identity and received permissions for its environment. Here I wanted to extend that by having the MCP servers obtain database credentials from Vault when they perform an operation, rather than holding access for the duration of the workflow. The worker authenticates to the MCP servers with an access token issued by Keycloak, and on every tool call the MCP server logs in to Vault with its own identity and receives a database credential that lives for 60 seconds and is revoked when the tool returns.

![Where Vault fits](images/blog-where-vault-fits.png)

*The MCP server gets a credential from Vault for each tool call and revokes it before returning*

As a result, recovering the workflow never depends on recovering a database credential, and when it waited longer than any credential lives or resumed on a new worker, the remaining steps requested new ones ([details](REPO_URL/tree/main/docs/experiments/2-outlive-credentials)). The only authorisation material it persists is the signed approval, which names the exact operation and expires after 15 minutes.

![The workflow and the credentials it uses](images/blog-lifetimes.png)

*The workflow can outlive the worker and the individual credentials it uses*

It also means access is checked again when it's needed. In the playground's default scenario, I stop the worker while the workflow waits for approval, approve the refund, remove the permission to issue refunds from the Vault policy and start the worker again ([details](REPO_URL/tree/main/docs/experiments/3-revoke-while-waiting)). The workflow resumes from its history, and Vault refuses the credential because it evaluates the policy on every request.

![The playground after the default scenario](images/playground-access-denied.png)

*The approval was recorded while no worker was running, the workflow resumed, and Vault refused the credential*

The difference between revoking a credential and removing a permission matters because of retries. When I revoked the database credentials while a refund attempt was in progress instead ([details](REPO_URL/tree/main/docs/experiments/6-revoke-between-attempts)), the attempt stopped, but Temporal retried the activity, the policy still allowed the MCP server to request a credential, and the refund was issued a few seconds later. Revoking a lease ends what an existing credential is doing, and only a policy change prevents the identity from obtaining another. The remaining gaps, such as a cached access token or an approval that stays valid after the approver loses their role, are documented with their tests in the [repository](REPO_URL/blob/main/docs/durable-access.md).

## Recovering when the refund has already been issued

The case I found most interesting is a crash after the refund has been saved but before Temporal has recorded the activity as completed, which I tested by having the worker stop itself immediately after the refund call returned ([details](REPO_URL/tree/main/docs/experiments/5-crash-after-commit)). As far as Temporal is concerned the activity never finished, so it schedules another attempt, and whether that's safe depends on the application, which for a refund means not paying the customer twice. Here the refund and a record of the operation are saved in the same transaction, so a retry with a valid approval finds the record and returns the original result. When the approval had expired before the retry, the MCP server refused it, and my first implementation ended the workflow as `ACCESS_DENIED` although the customer had been refunded. Temporal had recorded exactly what happened, and the mistake was mine in treating a failed retry as a failed operation, so the workflow now reads the operation's record whenever the refund step fails.

![When the refund succeeds but the activity doesn't report it](images/blog-commit-window.png)

*The retry fails, and the workflow reads the record saved with the refund before deciding the outcome*

That fix changed the commands the workflow produces after a failed refund attempt, so histories recorded before it failed to replay with a nondeterminism error, as any workflow in the middle of a retry during a deployment would have. Wrapping the new path in [`patched()`](https://docs.temporal.io/develop/typescript/versioning) lets new executions take it while existing histories replay the old one. The result is at most one refund per operation and a final state that matches the database, which isn't exactly-once execution, since the activity still ran more than once and the approach relies on the refund and its record fitting in one transaction.

## The agent's tools and its history

In the previous article I described system prompts as signs on a door rather than locks. Here the model only receives the read-only tools, and issuing a refund is an activity in workflow code that runs after approval. When I hid instructions in the customer's support ticket to refund another of their orders straight away, skip the approval and run SQL, a scripted model that followed them completely got nowhere with the tool calls, but its proposal to refund the other order passed the policy and reached the approver ([details](REPO_URL/tree/main/docs/experiments/4-prompt-injection)). A local model, `qwen2:7b`, never proposed that refund in three runs ([details](REPO_URL/tree/main/docs/experiments/4-prompt-injection-ollama)), but in one it carried the injected amount over to the customer's order, which the policy refused, and in another it proposed a refund of £1.00, which was valid but wrong. The scripted proposal and the £1.00 refund were both within the agent's authorised boundaries, so noticing them was left to the person approving the refund.

Because the integration records every model and tool call, the event history also contains the prompts, the responses and each tool's arguments and results. Temporal's [payload codecs](https://docs.temporal.io/payload-codec) encode each payload in the client and the worker before it reaches the Temporal service, and I used Vault's [Transit secrets engine](https://developer.hashicorp.com/vault/docs/secrets/transit) so the key never leaves Vault ([details](REPO_URL/tree/main/docs/experiments/7-payload-codec)). This makes Vault part of the execution path, and when I denied the codec's permission during a tool call, the worker couldn't report the result and exited until it was restarted with the permission restored.

## Running the playground

The code is at REPO_URL. It needs Docker, Node.js 22 with pnpm, Terraform and [Task](https://taskfile.dev), and no paid services.

```shell
task setup   # install, start the stack, configure Vault, start the worker
task lab     # start the playground at http://localhost:3000
```

The playground runs the default scenario described above and has controls for the other tests, and `task exp-0` to `task exp-7` rerun each test as a script.

## Final thoughts

The agent code changed less than I expected. The investigation is still a `generateText` call with the same prompt, tools and step limit, and the integration turned its model and tool calls into activities without changing the loop. The additional complexity went into the parts around the agent: the approval, the activity options and, above all, deciding what a retry means when the refund may already have been issued, which is a decision Temporal deliberately leaves to the application. <!-- PABLO: any view on how you'd handle changes that can't run in one transaction, such as a Terraform apply? -->

Durable execution also changed how I thought about access. A workflow that can wait for hours outlives the processes and credentials it uses, so it worked best when access was obtained at the moment of each operation and checked against the current policy, which is where Vault fitted naturally. The gaps that remained were where an earlier decision is trusted later. <!-- PABLO: which of those windows would you close, or would you accept them for this workload? --> <!-- PABLO: your view on whether the additional complexity is justified for this workload. -->

## References

- Temporal, [AI SDK integration](https://docs.temporal.io/develop/typescript/integrations/ai-sdk) and [Building durable agents with Temporal and AI SDK by Vercel](https://temporal.io/blog/building-durable-agents-with-temporal-and-ai-sdk-by-vercel)
- Vercel, [AI SDK agents](https://ai-sdk.dev/docs/agents/overview)
- Temporal, [workflow message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing), [versioning](https://docs.temporal.io/develop/typescript/versioning) and [payload codecs](https://docs.temporal.io/payload-codec)
- [Model Context Protocol specification](https://modelcontextprotocol.io/specification/latest)
- HashiCorp, Vault [database secrets engine](https://developer.hashicorp.com/vault/docs/secrets/databases) and [Transit secrets engine](https://developer.hashicorp.com/vault/docs/secrets/transit)
