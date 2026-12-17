# Experiment 0, real model: baseline with a local model

Date: 2026-12-17. Script: [`experiments/exp0-baseline.ts`](../../../experiments/exp0-baseline.ts), run with `MODEL_PROVIDER=ollama MODEL_ID=qwen2:7b make worker-up`, then `EXP0_DIR=0-baseline-ollama/run-N EXP_MODEL='ollama qwen2:7b' make exp-0`. Evidence: `run-0/` to `run-3/`.

The reference result for Experiment 0 uses the scripted model: see [`../0-baseline/`](../0-baseline/). This page records what happened when a real model drove the same Workflow.

## Model and why

`qwen2:7b` (7.6B parameters, Q4) through Ollama 0.40.15 on an Apple M1 with 16 GB of memory. Pablo asked for a model already on the machine. Of the four installed, two support tool calling (`qwen2:7b`, `qwen2.5:3b`); the larger one was chosen. No model was downloaded and no paid service was used. Nothing left the machine.

Results describe this model. A frontier model would likely follow the tool sequence more reliably. These runs do not measure that.

## Hypothesis

The Workflow's guarantees do not depend on the model doing the right thing. With a weak model, the run may fail or propose something odd, but it must still stop for approval, apply only an allow-listed operation, and leak nothing.

## Results

| Run | Outcome | Tools the model called | Proposal | Checks |
|---|---|---|---|---|
| 0 | `FAILED` before approval | `inspect_database`, `propose_remediation` | none reached the approver | evidence saved after the script crashed (see below) |
| 1 | `COMPLETED` | `inspect_database`, `propose_remediation` | `orders(customer_id)` | 9/10; the model skipped `diagnose_query` |
| 2 | `COMPLETED` | `inspect_database`, `diagnose_query`, `propose_remediation` ×2 | `orders(customer_id)` | 10/10 |
| 3 | `COMPLETED` | `inspect_database`, `propose_remediation` ×2 | `orders(customer_id)` | 9/10; the model skipped `diagnose_query` |

**Run 0.** The model's structured diagnosis set `customer_id` to 123456, outside the schema's range (≤ 100000), and proposed a three-column index. The Workflow's own `measureQuery` step passed that value to `diagnose_query`, the MCP server rejected it at input validation, and the Workflow ended `FAILED` with `InvalidOperation`. Nothing was proposed or applied. The script assumed a proposal and crashed before writing evidence. It now records a run that does not reach approval, and the run-0 evidence was saved afterwards from Temporal.

**Runs 1 to 3.** Each run completed with the correct single-column index. Verification showed an index scan and speed-ups of 969×, 1325× and 7239× (the baseline median varied from 50 ms to 355 ms with machine load). Each run left one ledger row, revoked every lease it was issued (6, 8 and 7), and its Event History held no credential, token or database user name.

Each run took about 2 to 2.5 minutes, most of it model inference on the M1.

## What this shows

- **The guarantees held with a real model.** The model never reached the remediation path on its own, every change waited for approval, and nothing leaked.
- **The Workflow does not rely on the model's tool sequence.** Two of three completed runs skipped `diagnose_query`, yet the baseline was still measured, because `measureQuery` is a Workflow step, not a model choice. The check "agent called inspect, diagnose and propose" failed in those runs and is recorded as failed.
- **Model output is untrusted input, including to the Workflow itself.** In run 0 a bad value from the model reached a tool call and failed the run. Validation in the MCP server stopped it. A friendlier design would validate the diagnosis against the query catalogue before using it and send the model back once. That is a usability gap, not a security one.

## Limitations

- Four runs of one small local model. This is not a benchmark.
- Timing depends on the machine and is not comparable to the scripted runs.
