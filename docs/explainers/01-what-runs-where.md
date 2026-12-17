### What runs where, and what each part may hold

Columns are what a component may hold. Durable state sits with Temporal, which holds no secrets. Database credentials exist only inside the two MCP servers, for one connection at a time.

![What runs where, and what each part may hold](01-what-runs-where.svg)

<details><summary>Mermaid version</summary>

```mermaid
flowchart LR
    subgraph public["User-facing"]
    direction TB
        user["Approver<br/><small>browser</small>"]
        web["Web<br/><small>Next.js on Vercel</small>"]
    end
    subgraph durable["Durable state only"]
    direction TB
        temporal["Temporal Service<br/><small>Event History</small>"]
    end
    subgraph reason["MCP tokens only"]
    direction TB
        worker["Worker<br/><small>AI SDK agent loop</small>"]
        llm["LLM provider<br/><small>mock by default</small>"]
    end
    subgraph tools["Just-in-time DB creds"]
    direction TB
        mcpi["mcp-inspect<br/><small>read-only tools</small>"]
        mcpr["mcp-remediate<br/><small>apply_remediation</small>"]
    end
    subgraph trust["Identity and secrets"]
    direction TB
        kc["Keycloak<br/><small>OAuth 2.1 / OIDC</small>"]
        vault["Vault<br/><small>JWT auth + DB secrets</small>"]
    end
    subgraph data["Protected resource"]
    direction TB
        pg["ordersdb<br/><small>PostgreSQL + ledger</small>"]
    end
    user -->|OIDC + PKCE| web
    web -->|start + approve Signal| temporal
    worker -->|polls task queue| temporal
    worker -->|invokeModel| llm
    worker -->|client_credentials + resource| kc
    worker -->|Bearer aud=mcp-inspect| mcpi
    worker -->|Bearer + approval grant| mcpr
    mcpi -->|orders-readonly| vault
    mcpr -->|orders-remediate| vault
    vault -.->|creates v- roles| pg
    mcpi -.->|SELECT + EXPLAIN| pg
    mcpr -.->|ledger + CREATE INDEX| pg
```

</details>

- **Approver** `browser` ([`docs/architecture.md:46`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:46))
- **Web** `Next.js on Vercel` ([`docs/architecture.md:13`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:13))
- **Temporal Service** `Event History` ([`docs/architecture.md:14`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:14))
- **Worker** `AI SDK agent loop` ([`docs/architecture.md:15`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:15))
- **LLM provider** `mock by default` ([`docs/adr/0008-configurable-model-provider-mock-default.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/adr/0008-configurable-model-provider-mock-default.md))
- **mcp-inspect** `read-only tools` ([`docs/architecture.md:16`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:16))
- **mcp-remediate** `apply_remediation` ([`docs/architecture.md:17`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:17))
- **Keycloak** `OAuth 2.1 / OIDC` ([`docs/architecture.md:18`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:18))
- **Vault** `JWT auth + DB secrets` ([`docs/architecture.md:19`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:19))
- **ordersdb** `PostgreSQL + ledger` ([`docs/architecture.md:20`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:20))
1. **Approver → Web** `OIDC + PKCE` ([`docs/architecture.md:46`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:46))
2. **Web → Temporal Service** `start + approve Signal` ([`docs/architecture.md:28`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:28))
3. **Worker → Temporal Service** `polls task queue` ([`docs/architecture.md:22`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:22))
4. **Worker → LLM provider** `invokeModel` ([`docs/architecture.md:104`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:104))
5. **Worker → Keycloak** `client_credentials + resource` ([`docs/architecture.md:62`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:62))
6. **Worker → mcp-inspect** `Bearer aud=mcp-inspect` ([`docs/architecture.md:61`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:61))
7. **Worker → mcp-remediate** `Bearer + approval grant` ([`docs/architecture.md:34`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:34))
8. **mcp-inspect → Vault** `orders-readonly` ([`docs/architecture.md:69`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:69))
9. **mcp-remediate → Vault** `orders-remediate` ([`docs/architecture.md:69`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:69))
- **Vault → ordersdb** `creates v- roles` ([`docs/architecture.md:51`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:51))
10. **mcp-inspect → ordersdb** `SELECT + EXPLAIN` ([`docs/architecture.md:77`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:77))
11. **mcp-remediate → ordersdb** `ledger + CREATE INDEX` ([`docs/architecture.md:78`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:78))

<sub>.. · docs/architecture.md "Components" and "Security boundaries"</sub>
