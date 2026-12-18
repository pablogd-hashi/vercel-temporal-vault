# Explainers

Figures and an interactive walkthrough drawn from the Phase 0 design (`docs/architecture.md`, `docs/threat-model.md`, ADRs 0004 and 0007). They show the design, not observed results: nothing here has been run yet. Rebuild them when the design docs change, and replace the walkthrough's scenarios with recorded evidence once the experiments exist.

| File | Answers |
|---|---|
| `01-what-runs-where` | Which components talk to each other, and what kind of secret each one may hold |
| `02-who-holds-what` | Which component issues, holds, verifies or persists each identity and credential |
| `03-request-lifecycle` | What happens between a request and a verified index, and where it can stop |
| `04-life-of-an-operation` | How the remediation is fixed by a digest, approved, revalidated and committed once |
| `05-experiments` | Which control each planned experiment puts under test |
| `walkthrough/` | Step through each experiment and see what Temporal records and what ordersdb gains |

The `.yaml` files are the sources. Refs point at lines in the design docs, so a rebuild reports any that have moved.

```shell
python3 ~/.claude/skills/explain-diagram/scripts/explain_diagram.py build docs/explainers/*.yaml --theme hashicorp --links none
python3 ~/.claude/skills/explain-diagram/scripts/explain_diagram.py index docs/explainers --title "When AI agents meet distributed systems, explained"
node docs/explainers/walkthrough/test.js
python3 ~/.claude/skills/explorable-code/scripts/explorable.py build docs/explainers/walkthrough/index.html model=model.js
```
