### When the refund succeeds but the activity doesn't report it

Temporal retries the activity because it never saw a result. When the retry fails, the workflow reads the record saved with the refund and completes with the original result instead of reporting a failure.

![When the refund succeeds but the activity doesn't report it](fig5-crash-after-commit.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant temporal as Temporal service
    participant worker as Worker
    participant mcp as Refund server
    participant db as Orders database
    temporal->>worker: run refund activity
    worker->>mcp: issue the refund
    mcp->>db: refund and record committed
    worker-xworker: stops before reporting
    Note over temporal,db: Retry
    temporal->>worker: activity retried
    worker->>mcp: issue again
    mcp-xworker: approval expired
    Note over temporal,db: Reconcile
    worker->>mcp: read operation status
    mcp-->>worker: committed earlier
    worker->>temporal: workflow completed
```

</details>

1. **Temporal service → Worker** `run refund activity` ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
2. **Worker → Refund server** `issue the refund` ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
3. **Refund server → Orders database** `refund and record committed`: Both are saved in one transaction, keyed by the operation. ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
4. **Worker** `stops before reporting`: Temporal never receives the activity's result. ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))

**Retry**

5. **Temporal service → Worker** `activity retried` ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
6. **Worker → Refund server** `issue again` ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
7. **Refund server → Worker** `approval expired`: In the expired-grant run the retry was refused, although the refund existed. ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))

**Reconcile**

8. **Worker → Refund server** `read operation status`: A separate status activity reads the record before the workflow decides the outcome. ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
9. **Refund server → Worker** `committed earlier` ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))
10. **Worker → Temporal service** `workflow completed` ([`docs/experiments/5-crash-after-commit/README.md`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/5-crash-after-commit/README.md))

<sub>.. · docs/blog/draft.md "When an activity fails but the operation succeeds"</sub>
