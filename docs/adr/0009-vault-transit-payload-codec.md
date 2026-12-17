# ADR 0009: Encrypt Temporal payloads with Vault Transit

Date: 2026-12-17. Status: Accepted. Pablo approved Phase 6 and the narrow Vault access it needs (2026-12-17).

## Context

Temporal stores Workflow inputs, results, Activity results, Signals and Query results in Event History. In this lab that includes the user's request, the model's prompts and output, schema details and query plans. No credential is in history by construction (Experiments 0 to 6 check this), but the rest is plaintext to anyone who can read the Temporal database or its UI.

A Temporal payload codec encrypts payloads in the client and Worker before they reach the server. The question is where the key lives and who may use it.

## Decision

- **Key in Vault Transit.** A `transit` mount with one key, `dal-payloads` (`aes256-gcm96`, not exportable, no plaintext backup, deletion not allowed). Terraform creates it. The key never leaves Vault; callers send plaintext and get ciphertext back (`vault:v<n>:…`).
- **Codec** `VaultTransitCodec` (`packages/security/src/codec.ts`). It batch-encrypts every payload, including its metadata, and marks it `binary/encrypted`. Unencrypted payloads pass through on decode, so histories from before Phase 6 still replay.
- **Failure messages too.** `DefaultFailureConverter({ encodeCommonAttributes: true })` moves failure messages and stack traces into a payload, so the codec encrypts them.
- **Separate identities.** The Worker and Web each get a new Keycloak client (`dbops-worker-codec`, `web-codec`) that may request only the `vault` audience, and a Vault JWT role (`codec-worker`, `codec-web`) bound to that client. Both roles get the `payload-codec` policy: `update` on `transit/encrypt/dal-payloads` and `transit/decrypt/dal-payloads`, nothing else. The Worker's MCP-facing client (`dbops-worker`) still cannot get a Vault audience.
- **Experiments** act in Web's role towards Temporal and use Web's codec identity. They store evidence histories decrypted, so the evidence stays readable after the dev-mode Vault and its key are gone.
- `PAYLOAD_CODEC=vault-transit` is the default. `PAYLOAD_CODEC=none` turns it off. Worker, Web and experiments must agree.

## Consequences

- **The Worker gains Vault access.** Before Phase 6 it had none. A compromised Worker could now decrypt any history encrypted with this key. It already sees every payload in plaintext while it runs, so this adds little, but it is a change. It still cannot read database credentials, other keys, key material or policies (Experiment 7 B).
- **Search attributes stay plaintext.** The server must read them to index them. `DbOpsStage` is visible; keep search attributes free of sensitive data.
- **Server-generated failures stay plaintext.** Timeout failures such as `activity StartToClose timeout` are written by the server, not the SDK (Experiment 7 A).
- **Vault becomes a dependency of every Workflow and Activity task.** If the codec cannot reach Vault or is refused, nothing progresses. In Experiment 7 the Worker process exited when it could not encode an Activity failure, so the Worker needs a supervisor that restarts it.
- **Key loss is history loss.** Vault in dev mode keeps the key in memory. Restarting Vault creates a new key with the same name, and every history encrypted with the old key becomes unreadable. A real deployment needs persistent Vault storage, backups and a key-retention policy. This was reasoned, not tested.
- **The Temporal UI shows ciphertext.** A codec server would let the UI decrypt for authorised operators. Not built.
- **Latency.** Every Workflow and Activity task makes at least one call to Vault. Not measured.

## Alternatives

- **Local key in the Worker's environment** (AES with a key from `.env`). Simple and fast, but the key sits in two processes and rotation is manual.
- **Transit data keys with local encryption** (envelope encryption: fetch a data key from Vault, cache it, encrypt locally). Fewer Vault calls and less coupling to Vault availability, but the plaintext data key sits in process memory. A good next step if latency or availability matters.
- **No codec.** Acceptable for this lab's data, which holds no credentials. Rejected because Phase 6 was asked for, and because the request and model output can carry sensitive text in real use.
