# Experiment 7: Payload encryption with Vault Transit

Date: 2026-12-18. Script: [`experiments/exp7-codec.ts`](../../../experiments/exp7-codec.ts) (`task worker-up && task exp-7`). Evidence: [`evidence/`](evidence/). Model: deterministic mock. Design: [ADR 0009](../../adr/0009-vault-transit-payload-codec.md). The earlier runs, including the first Worker exit, are in the [archive](../../archive/experiments-index-scenario/7-payload-codec/).

## Hypothesis

With a Vault Transit payload codec, the Temporal service stores only ciphertext. The identities that hold the codec can encrypt and decrypt with one key and nothing else. Losing codec access stops progress but loses nothing, and rotating the key does not break existing histories.

## Setup

| Case | Injection |
|---|---|
| A | The first tool Activity is held before its MCP request. The operator changes the `payload-codec` policy to deny encrypt and decrypt, releases the Activity and restores the policy after 30 s. If the Worker exits, the script restarts it, as a process supervisor would |
| B | Each codec client's credentials are used to try what an attacker holding them would try |
| C | The operator rotates the `dal-payloads` key |

## Result

All 18 checks passed ([`summary.json`](evidence/summary.json)).

- **A:** the Worker exited about 2 s after the policy changed, with `codec: vault transit encrypt failed (403)` (13 codec error lines). The script restarted it 1.6 s later. Once access returned, the held tool call was retried after its 60 s start-to-close timeout, and the Workflow reached approval and completed with one ledger row. All 34 stored payloads were Vault ciphertext. Search attribute values (the stage) and one Temporal failure message, `activity StartToClose timeout`, are stored in plaintext. The decrypted history held no credential.
- **B:** for both the Worker's and Web's codec clients, the Vault token carried only the `payload-codec` policy. Each could encrypt with its key and got `403` for database credentials, key metadata, export, rotation, other keys, data keys and listing policies. Neither could log in as another codec role or an MCP server role, nor request an MCP audience.
- **C:** after rotation, history written with version 1 still decrypted, and new payloads used version 2.

## Findings

1. **Encryption puts Vault on the execution path.** While the codec was refused, the Worker could not report results or failures and exited. Nothing was lost, but nothing progressed until access returned and the Worker was running again.
2. **Some metadata stays in plaintext**: search attributes, Activity and Workflow type names, and failure messages that Temporal itself generates.
3. **The codec identities are narrow.** Holding a codec credential gives access to one key and nothing else.
