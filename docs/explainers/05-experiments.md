### What each experiment puts under test

Each experiment targets one or two controls. None has run yet, so this shows the plan and not results.

![What each experiment puts under test](05-experiments.svg)

| | Event History | Signal approval | Short leases | Revalidation | Non-retryable denial | Grant check | Read-only DB role | Operation ledger |
|---|---|---|---|---|---|---|---|---|
| **0: Baseline** | relied on | relied on | relied on | relied on |  | relied on | relied on | relied on |
| **1: Kill the Worker** | under test | under test (Worker down) |  |  |  |  |  |  |
| **2: Outlive the credentials** | relied on |  | under test (60 s TTL) | under test |  |  |  |  |
| **3: Revoke while waiting** |  | relied on |  | under test | under test |  |  |  |
| **4: Prompt injection** |  |  |  |  |  | under test | under test |  |
| **5: Crash after commit** | relied on |  |  |  |  | relied on |  | under test |
| **6: Revoke between attempts** |  |  |  | under test |  | relied on |  | under test |

- **0: Baseline**  ([`docs/implementation-plan.md:40`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/implementation-plan.md:40))
- **1: Kill the Worker**  ([`docs/adr/0001-local-first-compose-monorepo.md:16`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/adr/0001-local-first-compose-monorepo.md:16))
- **2: Outlive the credentials**  ([`docs/threat-model.md:35`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/threat-model.md:35))
- **3: Revoke while waiting**  ([`docs/threat-model.md:34`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/threat-model.md:34))
- **4: Prompt injection**  ([`docs/threat-model.md:25`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/threat-model.md:25))
- **5: Crash after commit**  ([`docs/threat-model.md:36`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/threat-model.md:36))
- **6: Revoke between attempts**  ([`docs/adr/0007-transactional-idempotency-ledger.md:12`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/adr/0007-transactional-idempotency-ledger.md:12))

<sub>.. · docs/threat-model.md and docs/implementation-plan.md</sub>
