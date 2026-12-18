### Where Vault fits

The MCP server authenticates to Vault on every tool call and receives a short-lived database credential, which it revokes before the tool returns.

![Where Vault fits](fig3-where-vault-fits.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant worker as Worker
    participant mcp as MCP server
    participant vault as Vault
    participant pg as PostgreSQL
    worker->>mcp: tool call
    Note over worker,pg: Per tool call
    mcp->>vault: authenticate
    vault-->>mcp: 60 s credential
    mcp->>pg: query
    mcp->>vault: revoke lease
    mcp-->>worker: tool result
```

</details>

1. **Worker → MCP server** `tool call`: The worker's own OAuth token goes with the request. Authentication details come later. ([`services/worker/src/mcp.ts:42#Bearer`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/worker/src/mcp.ts:42))

**Per tool call**

2. **MCP server → Vault** `authenticate`: The MCP server logs in with its workload identity. ([`services/mcp-server/src/credentials.ts:22#login`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/mcp-server/src/credentials.ts:22))
3. **Vault → MCP server** `60 s credential`: A new PostgreSQL user, created for this call. ([`services/mcp-server/src/credentials.ts:30#lease`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/mcp-server/src/credentials.ts:30))
4. **MCP server → PostgreSQL** `query` ([`services/mcp-server/src/credentials.ts:36#connect`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/mcp-server/src/credentials.ts:36))
5. **MCP server → Vault** `revoke lease`: The credential is removed before the tool returns. ([`services/mcp-server/src/credentials.ts:41#revokeLease`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/mcp-server/src/credentials.ts:41))
6. **MCP server → Worker** `tool result` ([`services/mcp-server/src/credentials.ts:38#return`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/services/mcp-server/src/credentials.ts:38))

<sub>.. · docs/blog/draft.md "Identity and security in a durable workflow"</sub>
