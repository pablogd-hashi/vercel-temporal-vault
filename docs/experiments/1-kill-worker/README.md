# Experiment 1: Kill the Worker

Date: 2026-12-18. Script: [`experiments/exp1-kill-worker.ts`](../../../experiments/exp1-kill-worker.ts) (`task worker-up && task exp-1`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

Killing the Worker process does not lose Workflow progress. A new Worker resumes from Event History, Activities that completed are not run again, and an Activity in flight at the kill is retried, as soon as its timeouts allow.

## Setup

- The Worker runs as the Compose service `worker`. It is killed with `SIGKILL` and restarted after 10 seconds.
- Each case runs one Workflow from a clean database.
- While a file named `pause-activity-<ActivityType>` exists in the fault folder, the Worker holds that Activity before it sends its first MCP request, so the kill lands at a known point. Faults are enabled only for the local Compose Worker.

| Case | Kill point | Activity timeouts |
|---|---|---|
| A | During the first `inspect-callTool` Activity (the `get_order` call), held before its MCP request | Start-to-close 60 s, no heartbeat, 3 attempts |
| B | While the Workflow waits for approval. The approve Signal is sent while no Worker runs | Not applicable |
| C | During `issueRefund`, held before its MCP request. The Activity heartbeats every 5 s | Heartbeat 30 s, start-to-close 5 min, 5 attempts |

## Result

All 18 checks passed in the reference run ([`summary.json`](evidence/summary.json)).

| Case | Result | Retry | Kill to retry start |
|---|---|---|---|
| A | `COMPLETED` | `inspect-callTool` attempt 2 after `activity StartToClose timeout` | 59.3 s |
| B | `COMPLETED` | None. 10 Activities completed before the kill and none was run again; 4 more ran after the restart | Not applicable |
| C | `COMPLETED` | `issueRefund` attempt 2 after `activity Heartbeat timeout` | 30.4 s |

- **Queries need a Worker.** In case A, a `getState` Query sent while no Worker ran got no answer within 5 seconds.
- **Signals do not.** In case B, the approve Signal was accepted and recorded in Event History while no Worker ran, and the new Worker acted on it.
- **Only retried attempts reached the MCP servers**, by design of the pause fault. Experiment 5 covers a crash after the side effect.
- **Ledger:** one row per Workflow. In case C it was written by attempt 2.
- **Vault:** 18 database leases issued and 18 revoked. No credential in any history.
- **Restart:** the Worker was ready about 4.6 s after each restart.

## First run: a check that was wrong

The first run on 2026-12-18 failed one check, "no MCP request from the killed attempt reached the server". The check looked for any `get_order` request with `attempt=1`. In the refund workflow `verifyRefund` also calls `get_order`, as a different Activity (`act=13`), so the check matched the verification call, not the killed one (`act=3`). The killed attempt never reached the server. I changed the check to match the killed Activity's ID and reran the experiment; the evidence here is from the rerun.

## Limitations

- Mock model. A model call in flight at the kill is made again by the next attempt, and paid for twice.
- The kill points are controlled. A crash after the server has committed is Experiment 5.
- One run on one laptop. Retry timing depends on the timeouts and on Worker start-up time.
