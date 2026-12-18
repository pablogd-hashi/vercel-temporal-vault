# Editorial report: blog draft, third pass

Date: 2026-12-17. Applies to `docs/blog/draft.md`. The implementation was not changed.

## Structure

- **New sections.** The numbered experiments no longer set the order. After the setup sections, the article has four sections:
  1. Recovering execution after a failure (experiments 1 and 5, plus the replay failures).
  2. Managing credentials across a long-running workflow (the phase 1 PostgreSQL checks, then experiments 2, 3 and 6).
  3. Securing MCP tools against a manipulated agent (the `SECURITY DEFINER` function, then experiment 4 with both the scripted and the `qwen2:7b` runs).
  4. Protecting the history with Vault Transit (experiment 7).
- **Experiment links.** Each test links to its README as `REPO_URL/tree/main/docs/experiments/<name>`. Replace `REPO_URL` when the repository is public.
- **Removed sections.** "Durable state, short-lived access", "Findings from the infrastructure checks", "The baseline" and "What the design doesn't cover" are gone as separate sections. Their content is now in the four sections above or in the conclusion. The baseline numbers are in "The lab". The ownership and read-only role findings are in the MCP section.
- **Conclusion.** "Final thoughts" is now "What I would reconsider". It covers the five topics you listed.
- **Length.** The prose is about 3,800 words, excluding code and link URLs. That is down from about 4,350, roughly 13% shorter rather than the 20% you asked for. The corrections below added some text back. The front matter is set to `status: draft`.
- **Checks.** No em or en dashes, and no bold in the prose. "Experiment" survives only in link URLs and one figure alt text. Temporal terms are lowercase in prose (workflow, activity, worker, signal), and API names are unchanged.

## Needs your input

The draft has three `<!-- PABLO: ... -->` comments, all in "What I would reconsider". I didn't write opinions the project doesn't support.

1. Which revocation fix you'd choose (shorter lifetimes, introspection or a grant revocation list), or whether you'd accept the windows for this workload.
2. How you'd handle changes that can't run in a transaction, such as `CREATE INDEX CONCURRENTLY` or a Terraform apply.
3. Whether the complexity is justified. This paragraph is empty apart from the comment.

## Technical corrections, checked against the code and evidence

| Claim | What I checked | What the article says now |
|---|---|---|
| "Everything the agent sees is persisted" | AI SDK plugin activities; the canary scan in `docs/experiments/0-baseline` | History holds activity inputs and results (model messages and responses, tool arguments and results), the workflow input and signal payloads |
| Recorded completion vs a completed external operation | Exp 5 README | It describes the crash after the PostgreSQL commit and before Temporal records completion, and why Temporal retries |
| A compromised worker can't misuse a grant | `packages/security/src/approval.ts`, `services/mcp-server/src/tools.ts` | The worker can't forge a grant, but it holds and forwards valid ones. A grant is a bearer credential bound to one operation, and the ledger prevents a second commit. `get_operation_status` accepts expired grants for reads |
| The grant as sensitive material | Same, plus the exp 0 README | It is called authorisation material and a bearer credential, stored in history and encrypted by the codec |
| Compromised MCP server access lasts until its token expires | `services/mcp-server/src/credentials.ts` | The server holds a Keycloak client secret, so it can log in to Vault again until that secret or its Vault role changes |
| Policy change vs lease revocation | Exp 6 README | It has its own subsection and its own place in the conclusion |
| "Continuous" authorisation | Exp 3 README | That wording is gone. The 300 s token and 15 min grant windows are stated as open |
| "Nothing ran twice" (Transit) | Exp 7 README, case A | The read-only `inspect-callTool` ran twice (attempt 1 timed out, attempt 2 completed). Nothing was lost, and the database change was committed once |
| Vault on the path of "every Temporal task" | `packages/security/src/codec.ts` | Vault is needed for anything that encodes or decodes a payload: activity inputs and results, signals, most workflow tasks, and the app reading state. An empty payload list skips Vault, and the Vault token is cached until it nears expiry |
| "All 36 payloads were ciphertext" | Exp 7 README | The check base64-decoded the stored payload data without decrypting it, and found no plaintext names. The article now says so |
| `SECURITY DEFINER` properties | `infrastructure/postgres/init/01-roles-schema.sh` | Verified: `SET search_path = pg_catalog, pg_temp`, `REVOKE ALL ... FROM PUBLIC`, `EXECUTE` only for `orders_remediator`, identifiers quoted with `%I`, owned by `orders_owner`. New caveat: the function doesn't verify the grant. It records the approver and digest it is given |

## Still to verify

- **"Most workflow tasks" need the codec.** This follows from the codec code, not from a measurement. A task whose activation carries no payloads, such as a timer firing, shouldn't call Vault. The Web app's behaviour during a Vault outage wasn't tested (exp 7 limitations).
- **The read-only role.** "A session can switch `default_transaction_read_only` off" comes from the phase 1 spike notes. Worth a re-run if you want to quote the command.
- **The MCP spec link.** It points to the 2025-06-18 authorisation page, and the URL resolves. The client credentials flow is an extension, so check whether you'd rather link the extension itself.
- **Leftover role from the revocation failure.** The article says it is still in PostgreSQL. That was true at exp 2. I haven't checked whether a later reset removed it.

## Diagrams and screenshots

**New figures.** I built four new figures with hvd-diagram. The specs are in `docs/diagrams/blog-*.yaml`, and the PNGs are in `docs/blog/images/`. They are already placed in the draft:

| Figure | Section | Source |
|---|---|---|
| `blog-lifetimes` (workflow vs credential lifetimes) | Managing credentials | Experiments 2 and 3: 60 s database credentials, 300 s token, 15 min grant |
| `blog-commit-window` (commit-to-record window) | Recovering execution | Experiment 5, case B |
| `blog-lease-vs-policy` (lease revocation vs policy change) | Revoking a lease | Experiment 6, cases A and B |
| `blog-codec-dependency` (Transit dependency) | Vault Transit | `codec.ts` and experiment 7, case A |

**How the figures were built.** The hvd-diagram plugin has no Temporal, Keycloak or MCP logos and no coloured tiles. I built from a patched copy, and the patch is in `docs/diagrams/blog-hvd-core.patch`. The plugin itself was not changed. The logos are Simple Icons (CC0). Only light variants were built, because Medium needs one PNG.

**Not done:**
- Figures 01 and 02 still don't show the Transit codec identities. The new codec figure covers that link.
- Screenshots: three from the playground (Pablo's own, from the 17 December run: waiting for approval in "The lab", approving with the worker down in the recovery section, access denied in the revocation section) and one of the Temporal UI for the same run, taken on 18 December from the local stack, in the Transit section. The run ID in the Temporal UI matches the playground screenshots. No new runs were started.
- Vault audit log excerpts are not included. They exist in four evidence folders but need redacting first.
- The Vault audit evidence (`vault-audit.json` in four experiment folders) needs redaction before it can be shown.

## Restructure, 18 December

Pablo's direction: the core is the integration between Temporal and the Vercel AI SDK, with Vault in support, and Keycloak should be questioned.

- New thesis in the introduction: a durable run outlives the credentials, tokens and approvals it depends on. The opening example is the approver whose role was removed after approving (experiment 3, case C).
- New section "Running the AI SDK inside a Temporal workflow" with the real `generateText` call from `packages/workflows/src/dbops.ts` (`TemporalProvider`, `TemporalMCPClient`). Kill-worker recovery, the heartbeat bug, signal vs query and what the history holds moved into it.
- "The stack" is folded into "The lab": the diagram plus one paragraph. Product descriptions were cut.
- Sections now follow the gaps rather than products: credentials, the approval and revocation, a retry meeting a committed change (with the replay incompatibility), the model not being the boundary, and encrypting the history.
- Keycloak is named once ("an OAuth provider (Keycloak in the lab)"); elsewhere the prose says OAuth provider or OAuth client. The facts are unchanged. Figures 02, the stack and the lifetimes figure still show Keycloak. Whether the lab needs Keycloak is a code question handled in the lab thread.
- Figure 04 (experiments by product) is no longer referenced, because it framed the tests by product. The files remain in `docs/blog/images/`. Say if you want it back.
- Prose is about 3,900 words, down from 4,230 before this pass.

## How-to reframe, 18 December

- New title: "How to give AI agents an identity that survives failures and timeouts", subtitle "Vault, the Vercel AI SDK and Temporal", with the series name kept in the subtitle.
- The thesis is that identity stays with the workloads (worker, MCP servers) and out of the run: the run carries no credential, and every step proves its identity again and gets a new short-lived credential. The credentials don't survive failures; the identity does, which is why there is nothing to recover. The draft says this plainly so the title is not read as "credentials that persist".
- Body is eight steps: run the agent loop in a workflow, keep credentials out of the workflow, issue a credential per tool call, make revocation end the session, sign the approval, reconcile after a retry, keep the model away from the change path, encrypt the history. Each step pairs what to do with what happened when I broke it. All findings from the previous draft are kept.
- New "Try it yourself" section: prerequisites from the README, `task setup`, `task lab`, the default playground scenario and `task exp-0` to `task exp-7`. Figure 04 is back there.
- All 13 figures and screenshots are referenced, including 01 and 04. `docs/blog/draft-preview.html` is a local preview with the images embedded; it is not for publishing.
- Prose is about 4,150 words. The step structure and the try-it section added length.
