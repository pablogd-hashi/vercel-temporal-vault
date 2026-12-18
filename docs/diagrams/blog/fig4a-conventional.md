### Without Temporal, the application process runs everything

The agent loop, the provider call and the MCP connection all live in the application process.

![Without Temporal, the application process runs everything](fig4a-conventional.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant app as Application process
    participant model as Model endpoint
    participant mcp as MCP endpoint
    app->>model: provider call
    model-->>app: tool call requested
    app->>mcp: MCP request
    mcp-->>app: tool result
```

</details>

1. **Application process → Model endpoint** `provider call`
2. **Model endpoint → Application process** `tool call requested`
3. **Application process → MCP endpoint** `MCP request`
4. **MCP endpoint → Application process** `tool result`

<sub>.. · docs/blog/draft.md "Running the Vercel AI SDK on Temporal" · from a brief, not verified against code</sub>
