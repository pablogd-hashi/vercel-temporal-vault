# Experiment 1: Kill the Worker

Date: 2026-12-17. Script: [`experiments/exp1-kill-worker.ts`](../../../experiments/exp1-kill-worker.ts) (`task worker-up && task exp-1`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

Killing the Worker process does not lose Workflow progress. A new Worker resumes from Event History, Activities that completed are not run again, and an Activity in flight at the kill is retried. How soon it is retried depends on the Activity's timeouts.

![A new Worker replays the history, reuses completed results and retries the Activity that was running](../../images/temporal-replay.png)

*A new Worker replays the history, reuses completed results and retries the Activity that was running.*

## Setup

- The Worker runs as the Compose service `worker`, in the `worker` profile. It joins only the control network, so it cannot reach PostgreSQL.
- The Worker is killed with `SIGKILL` (`docker compose kill -s SIGKILL worker`), so it gets no graceful shutdown. It is restarted after 10 seconds.
- Each case runs one Workflow, starting from a clean database.
- Fault injection: while a file named `pause-activity-<ActivityType>` exists in the bind-mounted fault folder, the Worker holds that Activity before it sends its first MCP request. Faults are only enabled with `LAB_FAULTS_ENABLED=true`, which is set for the local Compose Worker only. There is no fault endpoint.

## Failure injection

| Case | Kill point | Activity timeouts |
|---|---|---|
| A | During the first `inspect-callTool` Activity (the `inspect_database` tool call), held before its MCP request | Start-to-close 60 s, no heartbeat, 3 attempts |
| B | While the Workflow waits for approval. The approve Signal is sent while no Worker runs | Not applicable |
| C | During `applyRemediation`, held before its MCP request. The Activity heartbeats every 5 s | Heartbeat 30 s, start-to-close 5 min, 5 attempts |

## Expected behaviour

- A: the Activity stays `STARTED` on the server until the 60 s start-to-close timeout. Then attempt 2 runs on the new Worker.
- B: the server accepts the Signal and records it without a Worker. After restart, the Workflow replays, sees the Signal and continues. Earlier Activities are not repeated.
- C: the heartbeat timeout detects the lost Worker after about 30 s, and attempt 2 applies the change.
- In every case, the Workflow completes with exactly one ledger row.

## Observed behaviour

All 18 checks passed ([`summary.json`](evidence/summary.json)).

| Case | Result | Retry | Kill to retry start |
|---|---|---|---|
| A | `COMPLETED` | `inspect-callTool` attempt 2 after `activity StartToClose timeout` | 62.0 s |
| B | `COMPLETED` | None. 11 Activities completed before the kill and none was run again | Not applicable |
| C | `COMPLETED` | `applyRemediation` attempt 2 after `activity Heartbeat timeout` | 30.3 s |

For per-Activity attempts, see [`activities.json`](evidence/activities.json). Other observations:

- **Queries need a Worker.** In case A, a `getState` Query sent while no Worker ran got no answer within 5 seconds. Workflow state is durable, but reading it through a Query is not available during an outage. The frontend needs a fallback, such as the `DbOpsStage` search attribute or a "Worker unavailable" message.
- **Signals do not need a Worker.** In case B, the approve Signal was accepted and recorded in Event History while no Worker ran. A new Worker processed it after it started.
- **Retried attempts were the only ones to reach the MCP servers.** The MCP server logs show only `attempt=2` for the killed Activity in A and C ([`mcp-events.json`](evidence/mcp-events.json)). This was by design: the pause fault holds the killed attempt before any request leaves the Worker. Experiment 5 covers the harder case, where the side effect has happened before the crash.
- **Ledger:** C wrote one ledger row, with `attempt = 2`.
- **Vault leases:** across all three cases, 21 database leases were issued and 21 revoked ([`vault-audit.json`](evidence/vault-audit.json)).
- **Event History:** no credentials in any of the three histories.
- **Worker restart:** after a restart, the Worker was ready in 5.4 to 6.0 s in cases B and C, and in 43.6 s in case A.
  - Most of the restart time is the Workflow bundle build.
  - I did not investigate why case A was slower. These timings come from one run on one laptop.

## Finding: a single heartbeat would have caused concurrent apply attempts

While preparing this experiment, I found that `applyRemediation` sent only one heartbeat, at the start of the Activity.

- **The risk:** with a 30 s heartbeat timeout, any index build longer than 30 s would have timed out on the server while still running. A second attempt would then have run at the same time as the first.
- **The fix:** the Activity now heartbeats every 5 s for the whole MCP call.
- **The lesson:** heartbeats are what let case C detect the lost Worker in 30 s rather than after the 5-minute start-to-close timeout. But a heartbeat timeout set without regular heartbeats is a correctness bug, not just a latency setting.

## Automated assertions

The script asserts every row in the table above, plus the following:

- Each Workflow finishes with one ledger row.
- No credentials appear in Event History.
- Every lease was revoked.
- The Signal was recorded while no Worker ran.

`tests/workflow-replay.test.ts` replays all three histories against the current Workflow code.

## Logs and execution history

- Histories: [`history-A.json`](evidence/history-A.json), [`history-B.json`](evidence/history-B.json), [`history-C.json`](evidence/history-C.json).
- Workflow IDs are in [`summary.json`](evidence/summary.json), so you can open them in the Temporal UI at `http://localhost:28233`.
- MCP server tool events filtered by Workflow ID, with the correlation header: [`mcp-events.json`](evidence/mcp-events.json).

## Security implications

- **Authorisation still applies after a crash.** The retried `applyRemediation` attempt went through the same checks as a first attempt:
  - a fresh OAuth token;
  - approval grant verification on the remediate server;
  - a fresh Vault credential.
  
  Recovery did not need any credential to survive the crash. The killed Worker held only an OAuth access token in memory, and that token expires.
- **Retries happen only within the approval window.** The approval grant is the only authorising artefact persisted in history, and its expiry still applies to retries. Experiment 2 tests a retry after the grant expires.

## Known limitations

- Mock model. A real model's `invokeModel` Activity has the same timeouts. A completed model call is recorded in history and is not repeated, but a call in flight at the kill is made again by the next attempt, and is paid for twice.
- The kill points are controlled. A kill inside the MCP request, after the server received it but before it replied, is Experiment 5.
- One run. Retry timing depends on Temporal's timer resolution and on Worker start-up time.
