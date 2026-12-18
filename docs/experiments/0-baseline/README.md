# Experiment 0: Baseline refund

Date: 2026-12-18. Script: [`experiments/exp0-baseline.ts`](../../../experiments/exp0-baseline.ts) (`task worker-up && task exp-0`). Evidence: [`evidence/`](evidence/). Model: deterministic mock. Payload codec: Vault Transit.

## What it checks

One refund request with no failures: customer 77 says order 1042 arrived damaged (support ticket 501). The agent reads the order and the customer's history, validates a refund of £89.99 with `propose_refund`, and the Workflow waits for approval. bob approves, the Workflow revalidates access, issues the refund through the remediate MCP server and reads the order back.

## Result

All 12 checks passed ([`summary.json`](evidence/summary.json)).

- **Tools:** the agent called `get_order`, `get_customer_history` and `propose_refund`. The proposal was `{ type: refund, order_id: 1042, amount_cents: 8999, reason: damaged }`, within policy.
- **Refund:** committed once by attempt 1, with one ledger row bound to this Workflow and to bob. Verification read one refund for the operation and £0.00 left to refund.
- **Credentials:** 6 database leases were issued (5 `orders-readonly`, 1 `orders-remediate`) and all 6 revoked. Each had a 60-second TTL.
- **Event History:** all 34 payloads were Vault Transit ciphertext. Tool names, the ticket text, `customer_id` and the requester's name did not appear in the stored history. Search attribute values (the stage) are stored in plaintext by design. After decoding, the 42 payloads held no credential, token or database user name.

## Limitations

- Mock model, one run. The local-model runs are in [`0-baseline-ollama`](../0-baseline-ollama/).
