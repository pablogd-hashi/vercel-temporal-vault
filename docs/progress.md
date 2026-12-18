# Progress

Resume point for any new session. Update at the end of every work block. Newest first.

## Current state (2026-12-18)

- **Use case changed to a customer refund agent** ([ADR 0011](adr/0011-refund-use-case.md)), approved by Pablo on 2026-12-18. The agent reads an order and support ticket, proposes a refund within policy (delivered, at most the remaining amount, at most £500) and waits for approval; `ops.issue_refund` writes the refund and the ledger row in one transaction. Security model, Vault roles, Keycloak clients and infrastructure names (`dbops` prefix) are unchanged.
- **All evidence rerun.** Spikes 10/10, Experiments 0 to 7 pass, `task test` 75/75, replay 21/21. Index-version evidence archived in `docs/archive/experiments-index-scenario/`.
  - Experiment 1: first run failed one check because `verifyRefund` also calls `get_order`; check scoped to the killed Activity and rerun.
  - Experiment 5: the expired-grant failure and the `patched()` replay failure were reproduced with the refund workflow (run 1 in `evidence/run-1/`).
  - Local model (`qwen2:7b`): baseline 1 of 3 runs completed inside the script (one timed out at 180 s, one proposed £0); injection runs never proposed the injected order, but one proposed £1.00 (valid but wrong).
- **Not done:** the playground screenshot in the article still shows the index version. The running `task lab` (started outside this session) has the old lab-admin; it needs a restart before a new screenshot.

## State (2026-12-17)

- **Phase 0: research and design.** Done, pending Pablo's review.
  - `docs/research.md`, `docs/architecture.md` (Figure 1), `docs/threat-model.md`, `docs/adr/0001-0008`, `docs/implementation-plan.md`.
- **Phase 1: infrastructure.** Done.
  - `task up` (Compose: Temporal dev server, Keycloak 26.8.3, Vault 2.2.2 dev, PostgreSQL 18.7), `task bootstrap` (Terraform + root rotation), `task spikes` (9 checks, all pass).
  - Results: `docs/experiments/phase-1-spikes/README.md`. Key findings: sessions survive `VALID UNTIL` and default revocation; default revocation fails on the hardened schema; remediation role moved to an allow-listed `SECURITY DEFINER` function.
  - Host ports are in the 2xxxx range (other local stacks use 8200, 55432).
- **Phase 2: secure MCP server.** Done.
  - `services/mcp-server` runs as two containers, `mcp-inspect` (port 23001) and `mcp-remediate` (port 23002), loopback-only on the host.
  - `task test`: 37 tests pass (MCP auth, tool surface, approval binding, idempotency, Vault issuance and revocation, leakage canary over tool results and server logs).
  - SDK note: the MCP SDK rejects schema-invalid tool arguments itself with a plain-text `Invalid params` error, before our handler runs.
- **Phase 3: durable agent.** Done. Workflow, Worker, scripted mock model and Experiment 0 baseline pass (10/10 checks); history replay test passes. See `docs/experiments/0-baseline/`.
- **Phase 4: failure experiments.** Done for the deterministic model: Experiments 0 to 6 pass. Real-model variants of Experiments 0 and 4 run with a local model (`qwen2:7b` through Ollama).
- **Phase 5: frontend.** Done locally. `apps/web` (Next.js 16): Keycloak login (code + PKCE), runs list, run view with tool measurements separated from model output, approval signing with separation of duties, read-only experiments page, dark and light themes. Verified in a browser: alice started a run, bob approved it, it completed. Vercel deployment waits on a decision (`docs/deployment.md`).
- **Phase 7: interactive playground (Priority 1).** Done locally, not yet reviewed by Pablo. `task lab` runs the frontend in lab mode with `services/lab-admin` on 127.0.0.1 (ADR 0010). Run page: overview (Workflow state apart from Worker pollers), timeline from Temporal history plus MCP, Worker, Vault audit and PostgreSQL logs, security controls with real lab actions, guided Scenario 3 with an evidence-based outcome, approval while no Worker runs (proposal read from Event History). Scenario 3 ran end to end twice, 6 of 6 checks held. `task test` 94/94 (23 new). Demo guide `docs/demo-guide.md`.
  - Not done: Worker image rebuild (Docker hung loading image metadata, probably a macOS Keychain prompt), so `oauth.token.*` events are not yet in the timeline; Priority 2 (credential lifecycle view, step lists and outcome checks for Scenarios 2 and 4 to 8).
- **Phase 6: payload encryption.** Done. Vault Transit codec on by default (ADR 0009); Worker and Web each have a Transit-only Vault identity. Experiment 7 (codec outage, identity limits, key rotation) passes; finding: a codec refusal makes the Worker process exit, so it needs a supervisor.

## Open decisions for Pablo
1. ~~LLM provider for real-model runs.~~ Decided 2026-12-17: local `qwen2:7b` through Ollama. A frontier model would need a paid key.
2. Vercel to Temporal connectivity for Phase 5 (Temporal Cloud is paid after free credits).
3. Keycloak as the authorisation server (ADR 0003) is a new component; flagged for review.

## Known unverified items
See `research.md` section 9.

## Log
- 2026-12-18: Switched to the refund use case (ADR 0011); reran spikes, Experiments 0 to 7 and local-model runs; rewrote experiment write-ups, architecture, threat model and the blog draft.
- 2026-12-17: Phase 7 playground Priority 1. Finding: Approve must work without a Worker (Queries need one), so Web reads the proposal from Event History and signs the same bound grant.
- 2026-12-17: Phase 2 MCP server and security tests.
- 2026-12-17: Phase 1 infrastructure up; spikes recorded.
- 2026-12-17: Phase 0 research and design docs written. Repo initialised (no remote).
- 2026-12-17: Phase 3 committed. Experiment 0 passed with the mock model. Replay test needed the original Workflow ID (finding recorded).
- 2026-12-17: Experiment 1 passed. Found and fixed a single-heartbeat bug in applyRemediation (would allow concurrent attempts for builds over 30 s). Queries need a Worker; Signals do not.
- 2026-12-17: Experiment 2 passed (first run flagged a leftover S7 role; check made experiment-relative). Experiment 3: Vault revocation denies at once; disabling the Worker client and removing the approver role are not enforced until token (300 s) or grant (15 min) expiry. Token 4xx now non-retryable; auth failures end ACCESS_DENIED.
- 2026-12-17: Experiment 4 (deterministic) passed 15/15. Unknown tools are stopped by the AI SDK; schema-rejected MCP calls are not logged by the server; an allow-listed but wrong proposal reaches the approver.
- 2026-12-17: Experiment 5: duplicate prevented by operation ID; run 1 found the Workflow reporting ACCESS_DENIED for a committed change (grant expired before retry). Added ledger reconciliation behind patched(); replay test caught the nondeterminism.
- 2026-12-17: Experiment 6 passed 13/13 first run. Policy revocation stops retries; lease revocation stops one in-flight execution only (the retry gets a new credential).
- 2026-12-17: Phase 5 frontend working locally. Finding: a Query to a completed Workflow also needs a Worker; Web reads the Workflow result instead.
- 2026-12-17: Docker Desktop was restarted after the disk filled; lab Vault re-bootstrapped (dev mode loses state), 51/51 tests pass.
- 2026-12-17: Local model provider `MODEL_PROVIDER=ollama` added (`@ai-sdk/openai-compatible`). Real-model runs with `qwen2:7b`: Experiment 0, 3 of 4 runs completed, 1 failed safely on an out-of-range model value ([results](experiments/0-baseline-ollama/)); Experiment 4, the model followed the injection in 2 of 3 runs and the approval gate stopped it every time ([results](experiments/4-prompt-injection-ollama/)).
- 2026-12-17: Phase 6: Vault Transit payload codec, Experiment 7. Experiment 0 now checks stored history is ciphertext.
- 2026-12-17: Experiments 1 to 6 rerun with the payload codec on (`evidence-codec/` in each folder): all pass. Experiment 5's first rerun failed case B because the Mac's clock was about 50 s ahead of the Docker VM's, which extended a 20 s grant; documented in its README.
