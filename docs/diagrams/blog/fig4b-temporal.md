### With Temporal, model and tool calls become activities

generateText and the agent loop stay in workflow code. TemporalProvider and TemporalMCPClient turn each model and tool call into an activity, which the worker runs through AiSdkPlugin, and Temporal records each result.

![With Temporal, model and tool calls become activities](fig4b-temporal.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant wf as Workflow code
    participant bridge as TemporalProvider
    participant temporal as Temporal service
    participant worker as Worker activities
    participant ext as Endpoints
    Note over wf,ext: Model call
    wf->>bridge: model call
    bridge->>temporal: + schedule invokeModel
    temporal->>worker: + activity task
    worker->>ext: provider call
    worker->>temporal: + result recorded
    temporal-->>wf: tool call requested
    Note over wf,ext: Tool call
    wf->>bridge: tool execute
    bridge->>temporal: + schedule inspect-callTool
    temporal->>worker: + activity task
    worker->>ext: MCP request
    worker->>temporal: + result recorded
    temporal-->>wf: tool result
```

</details>


**Model call**

1. **Workflow code → TemporalProvider** `model call` ([`packages/workflows/src/dbops.ts:180#TemporalProvider`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:180))
2. 🟢 **TemporalProvider → Temporal service** `schedule invokeModel` ([`packages/workflows/src/dbops.ts:180#TemporalProvider`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:180))
3. 🟢 **Temporal service → Worker activities** `activity task` ([`services/worker/src/worker.ts:23#AiSdkPlugin`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/worker/src/worker.ts:23))
4. **Worker activities → Endpoints** `provider call` ([`services/worker/src/worker.ts:23#modelProvider`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/worker/src/worker.ts:23))
5. 🟢 **Worker activities → Temporal service** `result recorded` ([`docs/experiments/1-kill-worker/README.md:90#history`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:90))
6. **Temporal service → Workflow code** `tool call requested` ([`packages/workflows/src/dbops.ts:181#generateText`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:181))

**Tool call**

7. **Workflow code → TemporalProvider** `tool execute` ([`packages/workflows/src/dbops.ts:178#TemporalMCPClient`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:178))
8. 🟢 **TemporalProvider → Temporal service** `schedule inspect-callTool` ([`packages/workflows/src/dbops.ts:178#TemporalMCPClient`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:178))
9. 🟢 **Temporal service → Worker activities** `activity task` ([`services/worker/src/worker.ts:23#mcpClientFactories`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/worker/src/worker.ts:23))
10. **Worker activities → Endpoints** `MCP request` ([`services/worker/src/worker.ts:23#mcpClientFactories`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/worker/src/worker.ts:23))
11. 🟢 **Worker activities → Temporal service** `result recorded` ([`docs/experiments/1-kill-worker/README.md:90#history`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:90))
12. **Temporal service → Workflow code** `tool result` ([`packages/workflows/src/dbops.ts:181#generateText`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:181))

<sub>.. · docs/blog/draft.md "Running the Vercel AI SDK on Temporal"</sub>
