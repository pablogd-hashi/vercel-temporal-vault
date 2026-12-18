# Experiment 2: Outlive the credentials

Date: 2026-12-17. Script: [`experiments/exp2-outlive-credentials.ts`](../../../experiments/exp2-outlive-credentials.ts) (`task worker-up && task exp-2`). Evidence: [`evidence/`](evidence/). Model: deterministic mock.

## Hypothesis

The Workflow can wait for approval for longer than any database credential lives, because it holds no credential while it waits. After approval it gets new credentials, and it does not renew old ones. Durable execution does not extend authorisation either: if the approval grant expires before the change is applied, the change is denied.

![The Workflow outlives every credential it uses](../../images/lifetimes.png)

*The Workflow outlives every credential it uses.*

## Setup

- Vault database role TTL is 60 s, with a maximum of 300 s.
- The MCP servers take a credential for each tool call and revoke it when the call ends (ADR 0005).
- The Worker runs in Compose, and every run starts from a clean database.
- The approval grant is signed as Web would sign it. Its default TTL is 15 minutes; case B uses 5 seconds.

## Failure injection

| Case | Injection |
|---|---|
| A | Approval is withheld for 90 s after the Workflow reaches `WAITING_FOR_APPROVAL`. That is longer than the 60 s TTL of every credential issued during inspection |
| B | The approval grant has a 5 s TTL. The fault file `pause-activity-revalidateAccess` holds `revalidateAccess` for 15 s, so the grant expires after approval but before revalidation |

## Expected behaviour

- A: at approval time, no database role or session from the inspection phase still exists. Revalidation, the change and verification each get a new credential. No lease is renewed. The Workflow completes.
- B: the remediate server rejects the expired grant with `ApprovalInvalid`, a non-retryable error. The Workflow ends `ACCESS_DENIED`. No remediation credential is issued and nothing is applied.

## Observed behaviour

The reference run passed all 16 checks ([`summary.json`](evidence/summary.json)).

**Case A**

- **Credentials:** inspection issued 5 `orders-readonly` credentials. Approval came 91 s after the last of them was issued.
- **Approval time:** no role or session from inspection still existed in PostgreSQL.
- **After approval:** new credentials were issued, one `orders-remediate` (to apply) and one `orders-readonly` (to verify). Their lease hashes were all new.
- **Vault:** no lease renewal was requested.
- **Leases reported to the Workflow:** every one had a 60 s TTL and was marked revoked ([`final-state-A.json`](evidence/final-state-A.json)).
- **Result:** the Workflow completed with one ledger row.

**Case B**

- **Revalidation:** `revalidateAccess` failed once with `ApprovalInvalid: approval expired` and was not retried.
- **Outcome:** the Workflow ended `ACCESS_DENIED`.
- **Nothing applied:** `applyRemediation` was never scheduled, no `orders-remediate` credential was issued, and there was no ledger row ([`history-B.json`](evidence/history-B.json)).

Across both cases, Vault issued 12 database leases and the MCP servers revoked all 12 ([`vault-audit.json`](evidence/vault-audit.json)).

### First run: one check failed

The first run failed one check: "no Vault-generated database role or session existed at approval time". It found one role and no sessions. The evidence of that run was overwritten by the reference run; the console output is quoted here:

```
FAIL A: no Vault-generated database role or session existed at approval time: {"roles":1,"sessions":0}
```

I investigated with an operator query and the root token:

- **The role was not from this experiment.** Its name embeds a Unix time of 08:57:47 UTC, before the experiment started at 09:24 UTC.
- **Vault still holds its lease.** It is under `orders-readonly-default-revocation`, the control role from Phase 1 spike S7.
- **Where it came from:** S7 shows that Vault's default revocation fails on the hardened schema (`permission denied for schema public`). The role is left in PostgreSQL and the lease stays in Vault, where revocation keeps failing.
- **Its state now:** `VALID UNTIL` has passed, so the role cannot log in, but it remains in the catalogue.

The check was correct to flag a leftover role, but it should only count roles created during the experiment. I changed it to compare against the roles that existed at the start. The summary records the role as `preExistingVaultRoles` (hashed).

The first run also showed that the Vault audit log does not include the lease TTL. Only `lease_id` is in `response.secret`. So the first version of the TTL check passed vacuously. The reference run checks the TTL from the lease metadata the MCP servers return instead.

## Automated assertions

All 16 checks are in the script. `tests/workflow-replay.test.ts` replays both histories.

## Security implications

- **A long-running Workflow does not mean long-lived credentials.** During the wait for approval, the only authorising artefact in the system is the approval grant, and only after it is signed. No database credential, Vault token or session exists. This is a property of the design, not of Temporal: the MCP servers take a credential per call. A design that cached credentials in the Worker would need lease renewal, and would hold credentials across the approval wait.
- **Approval is time-bound even inside a durable Workflow.** The Workflow continued after the grant expired, as Temporal guarantees, but the remediate server refused the operation. Retrying would not help, because `ApprovalInvalid` is non-retryable.
- **A failed revocation leaves debris that expiry alone does not clean up.** The S7 role can no longer log in because of `VALID UNTIL`, but it remains in `pg_roles`, and Vault keeps an unrevocable lease. Revocation statements must work on the hardened schema (ADR 0005 uses custom revocation for this reason). Leftover `v-` roles should be monitored.

## Known limitations

- Mock model.
- A real approval could wait for hours. The 90 s wait here only shows that the design does not depend on credential lifetime. It does not test a long wait.
- The test of an expired grant relies on clock agreement between the Web signer (here, the script) and the remediate server. Clock skew is not tested.
