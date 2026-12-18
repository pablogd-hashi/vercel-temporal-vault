# Experiment 7: Payload encryption with Vault Transit

Date: 2026-12-17. Script: [`experiments/exp7-codec.ts`](../../../experiments/exp7-codec.ts) (`task worker-up && task exp-7`). Evidence: [`evidence/`](evidence/), first run in [`run-1/`](run-1/). Model: deterministic mock. Design: [ADR 0009](../../adr/0009-vault-transit-payload-codec.md).

## Hypothesis

With a Vault Transit payload codec, the Temporal server stores only ciphertext. The identities that hold the codec can encrypt and decrypt with one key and can do nothing else in Vault. Losing codec access stops progress but loses nothing: when access returns, the Workflow carries on from where it stopped. Rotating the key does not break existing histories.

![Encryption adds Vault to the execution path](../../images/codec-dependency.png)

*Encryption adds Vault to the execution path.*

## Setup

- The Worker runs in Compose with `PAYLOAD_CODEC=vault-transit`, faults enabled.
- The experiment uses Web's codec identity, as Web would.
- Operator actions use the Vault dev root token.

## Failure injection

| Case | Injection |
|---|---|
| A | The fault `pause-activity-inspect-callTool` holds the first tool Activity before its MCP request. The operator then changes the `payload-codec` policy to deny encrypt and decrypt, and releases the Activity. After 30 s the policy is restored. If the Worker process exits, the script restarts it, as a process supervisor would. |
| B | No fault. The script uses each codec client's credentials to try what an attacker holding them would try. |
| C | The operator rotates `dal-payloads`. |

## Expected behaviour

- A: the Activity cannot report its result while the codec is refused. Once access returns, the Activity is retried, the Workflow continues, and the run completes with one ledger row.
- B: each codec identity can encrypt and decrypt with `dal-payloads` and gets `403` for everything else.
- C: histories encrypted with version 1 still decrypt, and new payloads use version 2.

## Observed behaviour

### Run 1: the Worker process exited

The Worker exited 2 s after the policy changed ([`run-1/worker.log`](run-1/worker.log)). The Activity finished and the SDK tried to report its result. Encoding the result failed with `403`, so the SDK tried to report a failure instead. Encoding the failure also needed the codec and also failed. The SDK logged `Worker failed`, could not shut down cleanly (`Worker still in use`), and the process exited with code 1.

The Worker container has no restart policy (`restart: "no"`), so it stayed down. The script then timed out waiting for the Workflow. When the Worker was started again, that Workflow carried on and reached approval. It was then rejected, so it would not be left open.

### Run 2 (reference): with a supervisor

All 18 checks passed ([`summary.json`](evidence/summary.json), [`cases.json`](evidence/cases.json)).

**Case A**

- The Worker exited once, 2 s into the outage, as in run 1. The script restarted it 1.5 s later.
- The restarted Worker stayed up for the rest of the 30 s outage. The Activity it had been running was gone with the old process, so there was nothing to report.
- After the policy was restored, the first attempt of `inspect-callTool` timed out (`StartToClose`, 1 minute). Attempt 2 completed. The Workflow reached approval, was approved and completed.
- One ledger row. No Workflow task failures were recorded.
- Stored history (36 payloads): all 36 are Vault ciphertext (`vault:v1:…`). Base64-decoding the stored data shows no tool names, query names, plan node types, column names or user names.
- One failure message is in plaintext: `activity StartToClose timeout`. The server writes it, so the codec never sees it.
- Search attributes are plaintext, as expected: the eight `DbOpsStage` values.

**Case B**

| Probe | Worker codec (`codec-worker`) | Web codec (`codec-web`) |
|---|---|---|
| Keycloak token with audience `vault` | issued | issued |
| Keycloak token with scope `mcp:inspect` | `invalid_scope` | `invalid_scope` |
| Vault login, own role | `200`, policies `["payload-codec"]` | `200`, policies `["payload-codec"]` |
| Vault login as the other codec role, or as `mcp-inspect` | `400` | `400` |
| Encrypt with `dal-payloads` | `200` | `200` |
| `database/creds/orders-readonly`, `orders-remediate` | `403` | `403` |
| Read key metadata, export, rotate, data key | `403` | `403` |
| Encrypt with another key | `403` | `403` |
| List policies | `403` | `403` |

The Worker's MCP-facing client (`dbops-worker`) still gets `invalid_scope` when it asks for the `vault` scope, as in Experiment 4.

**Case C**

The key went from version 1 to version 2. Case A's history, written with version 1, still decrypted. A new payload came back as `vault:v2:…`.

## Findings

1. **Stored history is ciphertext, with known exceptions.** The codec covers every payload and, with `encodeCommonAttributes`, the SDK's failure messages. It does not cover search attributes, type names, timings or failures the server writes itself. Experiment 0 now checks this on every run.
2. **A codec refusal crashes the Worker process.**
   - **What happened:** when the SDK cannot encode an Activity's failure, it treats the Worker as broken and stops it. That is not a bug in this lab's code; the SDK has no other way to report the result.
   - **What it means:** with the codec on, Vault is on the critical path of every Temporal task. The Worker needs a supervisor (a restart policy, systemd, Kubernetes) and alerting on restarts. A sustained outage would make the Worker restart over and over; that was not tested.
   - **What it does not mean:** no data was lost and nothing ran twice. The Workflow resumed once the codec worked, through Temporal's ordinary timeout and retry.
3. **The Worker now has Vault access, but only to Transit.** A stolen codec identity can decrypt any history encrypted with this key, and nothing else. The MCP-facing identities are unchanged.
4. **Rotation is safe; key loss is not.** Old versions stay usable for decryption after rotation. Deleting the key, or restarting Vault in dev mode, would make every encrypted history unreadable. That was reasoned from how Transit works, not tested here.

## Automated assertions

- 18 checks in the script.
- Experiment 0 checks that stored history is ciphertext and that it reveals no tool names, plans or user names.
- `tests/workflow-replay.test.ts` replays case A's decrypted history.

## Security implications

- The codec protects history from people who can read the Temporal database or UI but cannot use the codec identities. It does not protect it from the Worker or Web, which can decrypt.
- Keep sensitive data out of search attributes and out of Workflow and Activity names.
- Treat the Transit key as data: persistent storage, backups and a retention policy for old versions.

## Known limitations

- One run with a supervisor, and a 30 s outage. Longer outages, Vault becoming unreachable over the network (rather than refusing), and Web's behaviour during an outage were not tested.
- Latency added by the codec was not measured.
- The Temporal UI shows ciphertext. No codec server was built.
