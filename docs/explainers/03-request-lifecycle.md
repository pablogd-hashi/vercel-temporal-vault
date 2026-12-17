### One request, from submission to verified index

The model only investigates and proposes. Approval arrives as a Signal, and the remediate server checks everything again with fresh credentials before it touches the database.

![One request, from submission to verified index](03-request-lifecycle.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant web as Web
    participant temporal as Temporal
    participant worker as Worker
    participant llm as LLM
    box internal network
    participant mcpi as mcp-inspect
    participant mcpr as mcp-remediate
    participant vault as Vault
    participant pg as ordersdb
    end
    Note over web,pg: Investigate
    web->>temporal: start dbOpsAgentWorkflow
    worker->>llm: invokeModel
    worker->>mcpi: diagnose_query
    mcpi->>vault: creds/orders-readonly
    mcpi->>pg: EXPLAIN ANALYZE
    worker->>mcpi: propose_remediation
    Note over web,pg: Approve
    temporal->>temporal: WAITING_FOR_APPROVAL
    web->>temporal: approve(grant)
    Note over web,pg: Apply
    worker->>mcpr: revalidateAccess
    mcpr-xworker: AccessDenied
    mcpr->>vault: creds/orders-remediate
    mcpr->>pg: ledger row + CREATE INDEX
    worker->>mcpi: verify_remediation
    worker->>temporal: COMPLETED + report
```

</details>


**Investigate**

1. **Web → Temporal** `start dbOpsAgentWorkflow`: The user's sub goes in as requestedBy. No token is passed. ([`docs/architecture.md:28`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:28))
2. **Worker → LLM** `invokeModel`: Each model call is an Activity, so replay reuses its recorded result. ([`docs/architecture.md:29`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:29))
3. **Worker → mcp-inspect** `diagnose_query`: Only catalogue queries. There is no generic SQL tool. ([`docs/architecture.md:87`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:87))
4. **mcp-inspect → Vault** `creds/orders-readonly`: A fresh lease for one connection, revoked when it closes. ([`docs/architecture.md:76`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:76))
5. **mcp-inspect → ordersdb** `EXPLAIN ANALYZE` ([`docs/architecture.md:87`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:87))
6. **Worker → mcp-inspect** `propose_remediation`: Called by Workflow code, not the model. Returns the canonical operation and its digest. ([`docs/architecture.md:30`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:30))

**Approve**

7. **Temporal** `WAITING_FOR_APPROVAL`: Blocks on condition(). No Worker has to run while it waits. ([`docs/architecture.md:31`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:31))
8. **Web → Temporal** `approve(grant)`: Web signs a grant bound to this run, operation and digest. ([`docs/architecture.md:32`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:32))

**Apply**

9. **Worker → mcp-remediate** `revalidateAccess`: Checks the grant, token scope and a fresh Vault login before anything changes. ([`docs/architecture.md:33`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:33))
9. **mcp-remediate → Worker** `AccessDenied`: Non-retryable. The Workflow ends in ACCESS_DENIED. ([`docs/architecture.md:107`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:107))
11. **mcp-remediate → Vault** `creds/orders-remediate`: Issued only after every check has passed again. ([`docs/architecture.md:34`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:34))
12. **mcp-remediate → ordersdb** `ledger row + CREATE INDEX`: One transaction, keyed by operationId. Lease revoked afterwards. ([`docs/architecture.md:34`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:34))
13. **Worker → mcp-inspect** `verify_remediation`: Same catalogue query, fresh read-only credentials, compared with the baseline. ([`docs/architecture.md:35`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:35))
14. **Worker → Temporal** `COMPLETED + report` ([`docs/architecture.md:36`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:36))

<sub>.. · docs/architecture.md "Request lifecycle", steps 1-9</sub>
