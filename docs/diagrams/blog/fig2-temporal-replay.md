### Recovering an agent after a worker stops

The Temporal service keeps the event history. A new worker rebuilds the workflow's state by replaying it, reuses the results that were recorded, and retries the activity whose completion was never recorded.

![Recovering an agent after a worker stops](fig2-temporal-replay.svg)

<details><summary>Mermaid version</summary>

```mermaid
sequenceDiagram
    autonumber
    participant w1 as Worker A
    participant temporal as Temporal service
    participant w2 as Worker B
    participant ext as Model and tools
    Note over w1,ext: Before the failure
    w1->>ext: activity 1, model call
    w1->>temporal: result 1 recorded
    w1->>ext: activity 2, tool call
    w1->>temporal: result 2 recorded
    w1->>ext: activity 3 starts
    w1-xw1: worker stops
    Note over w1,ext: Recovery
    temporal->>w2: event history
    w2->>w2: results 1 and 2 reused
    temporal->>temporal: activity 3 timed out
    w2->>ext: activity 3 retried
    w2->>temporal: result 3 recorded
```

</details>


**Before the failure**

1. **Worker A → Model and tools** `activity 1, model call` ([`packages/workflows/src/dbops.ts:180#TemporalProvider`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:180))
2. **Worker A → Temporal service** `result 1 recorded` ([`docs/experiments/1-kill-worker/README.md:90#history`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:90))
3. **Worker A → Model and tools** `activity 2, tool call` ([`packages/workflows/src/dbops.ts:178#TemporalMCPClient`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:178))
4. **Worker A → Temporal service** `result 2 recorded` ([`docs/experiments/1-kill-worker/README.md:90#history`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:90))
5. **Worker A → Model and tools** `activity 3 starts` ([`packages/workflows/src/dbops.ts:178#TemporalMCPClient`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/packages/workflows/src/dbops.ts:178))
6. **Worker A** `worker stops`: Activity 3 never reports a result, so nothing is recorded for it. ([`docs/experiments/1-kill-worker/README.md:27`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:27))

**Recovery**

7. **Temporal service → Worker B** `event history`: The new worker runs the workflow code again from the beginning of its history. ([`docs/experiments/1-kill-worker/README.md:27#replays`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:27))
8. **Worker B** `results 1 and 2 reused`: Recorded results are read from the history. The model and the tool are not called again. ([`docs/experiments/1-kill-worker/README.md:27`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:27))
9. **Temporal service** `activity 3 timed out`: Temporal schedules another attempt once the timeout expires. ([`docs/experiments/1-kill-worker/README.md:30#attempt`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:30))
10. **Worker B → Model and tools** `activity 3 retried` ([`docs/experiments/1-kill-worker/README.md:30#attempt`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:30))
11. **Worker B → Temporal service** `result 3 recorded` ([`docs/experiments/1-kill-worker/README.md:90#history`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/experiments/1-kill-worker/README.md:90))

<sub>.. · docs/blog/draft.md "Running the Vercel AI SDK on Temporal"</sub>
