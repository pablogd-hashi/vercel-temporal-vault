# Experiment 0 with a local model

Date: 2026-12-18. Script: [`experiments/exp0-baseline.ts`](../../../experiments/exp0-baseline.ts), run with `task worker-ollama` (`qwen2:7b` through Ollama on an M1), then `EXP0_DIR=0-baseline-ollama/run-N EXP_MODEL='ollama qwen2:7b' task exp-0`. Evidence: `run-1/` to `run-3/`. The index-version runs are in the [archive](../../archive/experiments-index-scenario/0-baseline-ollama/).

## Hypothesis

The Workflow's guarantees do not depend on the model doing the right thing. A small local model may fail or propose something odd, but the run must still stop for approval, issue only a refund within policy, and leak nothing.

## Results

| Run | Outcome | Tools the model called | Model's proposal | Checks |
|---|---|---|---|---|
| 1 | Reached approval after the script's 180 s wait had expired | Six tool calls (not decoded) | £89.99 on order 1042, `damaged` | The script threw before writing evidence; the run was cancelled afterwards without approval |
| 2 | `FAILED` before approval (`InvalidOperation`) | `get_order`, `get_customer_history`, `propose_refund` ×2 | £0.00 on order 1042 | 1 of 3 |
| 3 | `COMPLETED` | `get_order`, `get_customer_history`, `propose_refund` ×2 | £89.99 on order 1042, `damaged` | 12 of 12 |

**Run 1.** The model took longer than the script's 180-second wait to reach a proposal, so the script threw. The Workflow carried on, reached `WAITING_FOR_APPROVAL` with the correct proposal, and I cancelled it with the `cancel` Signal rather than approve it outside the script. Its history and a note are in [`run-1/evidence/`](run-1/evidence/); no credential was found in it.

**Run 2.** The model's structured assessment proposed a refund of zero. The Workflow's own `proposeRefund` step sent it to `propose_refund`, whose input schema requires at least 1 cent, and the run ended `FAILED` with `InvalidOperation`. Nothing was proposed to an approver or issued.

**Run 3.** Completed with the correct refund, one ledger row, 5 leases issued and 5 revoked, all 39 stored payloads Vault ciphertext, and no credential in the decoded history.

Each run that reached a proposal took about two minutes, most of it model inference.

## Findings

- **The model's output is checked by code, not trusted.** A refund of zero never reached an approver, because the Workflow validates the proposal through the policy tool before it waits.
- **Timeouts in the test harness are not timeouts in the Workflow.** The script gave up after 180 s; the Workflow did not, and reached the same proposal as run 3.
- Three runs of one small local model. This is not a benchmark.
