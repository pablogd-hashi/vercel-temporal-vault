### How an agent works with the Vercel AI SDK

The AI SDK runs the loop inside the application process: it calls the model, runs the tool the model asks for, and sends the result back until the model answers.

![How an agent works with the Vercel AI SDK](fig1-agent-loop.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant user as User
    participant app as Application
    participant model as Model
    participant tools as Tools
    user->>app: request
    Note over user,tools: Repeat until the task is complete
    app->>model: messages and tool definitions
    model-->>app: requests a tool call
    app->>tools: application runs the tool
    tools-->>app: result
    app->>model: result to the model
    Note over user,tools: Answer
    model-->>app: final text
    app-->>user: answer
```

</details>

1. **User → Application** `request`: The application calls generateText with the prompt and the tools. ([`docs/blog/draft.md#generateText`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/blog/draft.md:125))

**Repeat until the task is complete**

2. **Application → Model** `messages and tool definitions`: Every call sends the conversation so far.
3. **Model → Application** `requests a tool call`: The model names a tool and its arguments. It calls nothing itself.
4. **Application → Tools** `application runs the tool`: The SDK runs the tool in the application process, here as an MCP request.
5. **Tools → Application** `result`: The result is added to the messages for the next model call.
6. **Application → Model** `result to the model`: The next model call includes the result, and the loop repeats.

**Answer**

7. **Model → Application** `final text`: The loop stops when the model answers or a stop condition is reached.
8. **Application → User** `answer`

<sub>.. · docs/blog/draft.md "Why durable execution for AI agents?" · from a brief, not verified against code</sub>
