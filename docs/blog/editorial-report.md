# Editorial report: AI SDK and Temporal revision, 18 December

## Positioning

- Title restored to "When AI agents meet distributed systems", subtitle "Exploring durable execution with the Vercel AI SDK, Temporal and Vault", series line "Identity and Trust for AI Workloads, Part 4".
- The introduction follows your direction. The Part 3 description was checked against the published article (Vercel OIDC token, Vault JWT auth, separate preview and production roles) and links to it.
- The approval step is presented as a design choice that makes it possible to suspend the run, not as a requirement. No industry problem is claimed.

## Structure

Sections now follow your ten topics: the use case, running the AI SDK with Temporal, recovery, human approval, identity and credentials, an activity that fails after the operation succeeds, securing the tools, protecting the history, the playground and final thoughts. The eight numbered steps are gone.

Approximate balance by words: about 50% AI SDK, Temporal and execution; 37% identity, MCP security and Vault; 13% lab and reproduction. That's short of 60/30/10. The next cuts would be the OAuth paragraph and the lease-versus-policy paragraph in the identity section, both of which are already in the experiment write-ups.

## Removed

- The rhetorical lines you listed and the problem, discovery, lesson pattern.
- "The model is not the boundary" and "Durable runs outlive their credentials" framing, and the "identity that survives failures" thesis.
- Detail now left to the repository: the two smaller bugs from the revocation test (401 retry, `ACCESS_DENIED` mapping), the generic internal error after lease revocation, the role left behind after the failed revocation, the worker's own-credential attacks, and the canary test description.

## Moved

- Recovery, approval and the crash after commit each have their own section, with the commit window given more prominence.
- Signal versus update and the query without a worker moved into the approval section.
- The `SECURITY DEFINER` function is now a short paragraph in the tools section.
- Figure 01 moved to the tools section, where the network boundary matters. Figure 04 moved to the playground section.

## Added

- A conventional AI SDK example next to the repository's Temporal version, the worker's `AiSdkPlugin` registration, and an explanation of `TemporalProvider`, `TemporalMCPClient`, activity names, where the provider and MCP connections run, timeouts, retries and determinism. Verified against `@temporalio/vercel-ai-sdk` 2.0.0 source in `node_modules` and the current Temporal docs.
- New figure `blog-agent-loop` comparing the two execution paths (spec in `docs/diagrams/blog-agent-loop.yaml`).

## Technical claims corrected

| Claim before | Now | Checked against |
|---|---|---|
| MCP calls become a `callTool` activity | The activities are `inspect-listTools` and `inspect-callTool`, prefixed with the server name | `mcp.ts`, `activities.ts` in the integration |
| Every retry gets a new OAuth token | The worker caches its token until 30 s before expiry; a new process or a rejected token gets a new one | `packages/security/src/oauth.ts`, `services/worker/src/mcp.ts` |
| MCP connections per call | The integration reuses each MCP connection until it's idle for 5 minutes; the token is added per HTTP request | Integration source and docs, `worker.ts` |
| The run carries no credential | No database credential or OAuth token is in the history; the signed grant is, and is treated as authorisation material | `dbops.ts`, experiment 1 and 7 evidence |
| Conventional agents lose the run on restart | Only unless the application implements its own persistence | Your instruction |
| Heartbeats implied protection | Heartbeats detect a lost worker; they don't stop a request already sent. The kill tests held the request before it left the worker, so the overlap wasn't observed | Experiment 1 README |
| Vault on "most workflow tasks" | Vault is called for every payload encode or decode; tasks with no payloads don't need it | `packages/security/src/codec.ts` |
| Docs link | Updated to `docs.temporal.io/develop/typescript/integrations/ai-sdk` | Temporal docs redirect |

Unchanged and still verified: the recovery timings (62.0 s, 30.3 s), 11 activities not rerun, the 36 payloads checked by base64-decoding without decrypting, the `qwen2:7b` results, the reconciliation and `patched` change.

## HashiCorp technical writing review

I ran the `hashicorp-technical-writing` review for voice and style only, since this is a blog post and not a Validated Pattern. HVP skeleton checks (author line, Prerequisites, Validated architecture) don't apply and were ignored. Changes made:

- Section headings changed from gerunds to nouns, such as "Human approval" and "Identity and credentials". The subtitle keeps your wording.
- Acronyms spelled out on first use: Model Context Protocol (MCP), JSON Web Token (JWT), OpenID Connect (OIDC). "DBA" is now "database administrator".
- "Above", "below" and "described later" replaced with the section they refer to.
- Semicolons removed, and the longest sentences (50 to 63 words) split into one idea each.
- Paragraphs of six to eight sentences split at a natural point. The lint's three-sentence limit is an HVP rule; paragraphs of four or five sentences were left, as in your published articles.
- Editorial adjectives removed, such as "in an instructive way".
- Modal verbs: none outside the PABLO comments.

## New opening (18 December, 09:06)

- Your new opening replaces the introduction and "The use case": "Why durable execution for AI agents?", "Where Temporal fits", "Identity and security in a durable workflow" and "The demo". Your text is used as written.
- Three new figures, redrawn with the explain-diagram skill as numbered sequence diagrams with brand icons: how an agent works with the AI SDK, what Temporal adds when a worker stops, and where Vault fits. Specs are in `docs/diagrams/blog/`, with refs to the code and experiment write-ups; figure 1 describes the generic AI SDK loop, so it is marked as documentation rather than code.
- The stack figure and the playground screenshot now sit in "The demo".
- The two paragraphs that described the workflow (the `orders` table, validation and digest, 59.4 ms to 0.028 ms) and the inspect and remediate servers moved to the start of "Running the Vercel AI SDK on Temporal", because later sections rely on them.
- Checked: the Temporal announcement was published on 30 October 2026, which fits "a couple of months ago", and the AI SDK agents link resolves.
- The article is now about 5,280 words with 17 figures and screenshots.

## Shorter version (18 December, 09:30)

- Length: about 3,040 words, down from 5,280. Your opening is about 1,000 of those and is unchanged.
- The database stays in the background: "an agent that reads a slow query's plan and proposes an index". Removed from the main text: the `orders` table, `EXPLAIN ANALYZE`, the SHA-256 digest, `SECURITY DEFINER` and `search_path`, `VALID UNTIL`, `pg_stat_activity` and the revocation HCL, the ledger function, `TMPRL1100`, the replay file-name bug and `CREATE INDEX CONCURRENTLY`. Each is still in the linked experiment write-ups.
- The crash-after-commit section now says the change and its record are saved in one transaction, so a retry finds the record.
- Code kept: the conventional `generateText` call, the Temporal version and the `AiSdkPlugin` registration. Cut: the `fetch` wrapper, the heartbeat snippet, the signal handler and the revocation statements.
- Figures cut, still in `docs/blog/images/`: the approval grant claims, what runs where, lease vs policy, the codec dependency and the experiments table. 12 images remain.
- Your headings and questions in the opening are kept as written, although the writing lint flags question headings and gerunds.

## Needs your input

- Final thoughts: non-transactional remediations, which revocation option you'd choose, and whether the complexity is justified. Each is a `<!-- PABLO -->` comment.
- REPO_URL is still a placeholder.

## Files

- `docs/blog/draft.md`: the article.
- `docs/blog/draft-preview.html`: local preview with all 14 images embedded, not for publishing.
- Earlier editorial notes are in `docs/blog/editorial-report-earlier.md`.

---

# Final editorial revision (18 December 2026)

## What changed

- **Structure.** The introduction, the reference to the Temporal announcement and the coding agent example are unchanged. "Where Temporal fits", "Identity and security in a durable workflow" and "The demo" are folded into the integration section. Temporal is now introduced at the start of that section. MCP is explained in one clause where it first appears, Keycloak only appears in the credentials section, and the seven-component list has gone.
- **Integration section.** It follows the requested order: the AI SDK loop (in "Why durable execution"), then workflows, activities, workers and history, then TemporalProvider and TemporalMCPClient, then AiSdkPlugin, then generateText being unchanged, then activity options, then determinism. Both code examples and the worker snippet are still there.
- **Database.** The use case is now one sentence: investigate, propose, wait for approval. Benchmarks, indexes, query plans and schemas have been removed from the article.
- **Findings.** There are three main sections (recovery, managing access, crash after commit) and one short section on tools and history (prompt injection and the codec).
- **Moved to the repository.** The full findings, revocation statements, OAuth token and grant windows, lease versus policy, the full lifetimes figure and the stack figure are now in `docs/durable-access.md`, which is linked from the README. Who-holds-what is now in `docs/architecture.md` section 3, and the encrypted Temporal UI screenshot is in section 10.
- **Corrected claims:**
  - Determinism: the TypeScript sandbox replaces the clock and random numbers with deterministic versions rather than forbidding them.
  - Provider errors: the claim now matches `activities.js` in `@temporalio/vercel-ai-sdk` 2.0.0.

## Figures

| Figure | Change |
|---|---|
| Agent loop | Shows that the application runs the tool and returns the result, and that the model calls nothing |
| Temporal recovery | The Temporal service keeps the history; Worker B replays it; reused results are separate from the retried activity |
| Comparison | Redesigned as two stacked sequences in the same style as the others. Temporal-introduced steps are highlighted. Shows AiSdkPlugin, where results are recorded, and generic endpoints |
| Where Vault fits | Moved to the credentials section |
| Lifetimes | Simplified to workflow, worker and 60 s credentials; says "can outlive" |
| Crash after commit | Redesigned as a sequence: commit, stop, retry refused, status read, workflow completed |
| Removed from the article | Stack, who-holds-what, two playground screenshots, encrypted UI screenshot |

## Length

Narrative prose is about 2,190 words, excluding code, captions, references and link text. That is still over the 1,200 to 1,500 target. The breakdown is:

| Section | Words |
|---|---|
| Introduction and "Why durable execution" (left as Pablo wrote it) | 390 |
| Integration section (protected) | 630 |
| The three demonstrations | 800 |
| Tools and history | 185 |
| Playground and final thoughts | 185 |

Getting to 1,500 would mean dropping one of the elements the brief asks to keep, such as signals versus queries, revoke versus policy, or `patched()`.

## Refund use case (2026-12-18)

- The article now uses a customer refund agent (ADR 0011). Every number in it comes from the rerun on 2026-12-18: 10 activities reused after the kill (was 11), the crash-after-commit and `patched()` findings reproduced with the refund workflow, and the local-model injection results, which changed: `qwen2:7b` never proposed the injected order, but proposed the injected amount once (refused by policy) and a £1.00 refund once (valid but wrong).
- Prose is about 2,350 words, above the 1,200 to 1,500 target, as before.
- Still to do: the playground screenshot shows the index version and needs retaking after `task lab` is restarted.
