# Phase 1 verification spikes

Date: 2026-12-17, rerun 2026-12-18. Script: [`experiments/phase1-spikes.ts`](../../../experiments/phase1-spikes.ts) (`task spikes`). Evidence: [`evidence/`](evidence/).

Stack: Vault 2.2.2 (dev mode), Keycloak 26.8.3 (`--features=resource-indicators`), PostgreSQL 18.7, Docker Compose on macOS (Docker 24.0.5).

These spikes check infrastructure assumptions before any application code is built on them. They are not the numbered experiments.

## Runs

| Evidence file | Outcome | Note |
|---|---|---|
| `spikes-2026-12-17T08-57-27-198Z.json` | S5 failed | **Test defect, not a system defect.** The spike read the ledger with the remediation identity, which has no `SELECT` on it, so the transaction aborted and the later checks could not run. The spike was rewritten to read the ledger as the superuser. |
| `spikes-2026-12-17T08-58-11-365Z.json` | All pass | S7b added (default revocation where it can complete). |
| `spikes-2026-12-17T08-58-35-351Z.json` | All pass | Adds connection-liveness and `pg_stat_activity` checks to S7 to S8. Reference run for the index version. |
| `spikes-2026-12-18T10-17-39-975Z.json` | All pass | After the switch to the refund use case ([ADR 0011](../../adr/0011-refund-use-case.md)). S4, S5 and S9 now test the refund function. **Reference run.** |

## Results (reference run)

S1 to S3 and S6 to S8 do not depend on the use case and gave the same results on 2026-12-17 and 2026-12-18. S4, S5 and S9 are from the refund run.

| ID | Question | Observed |
|---|---|---|
| S1 | Can the Worker's MCP access token log in to Vault? | No. Vault rejects it: `invalid audience (aud) claim`. |
| S2 | Can the `mcp-inspect` identity use the `mcp-remediate` Vault role? | No. `claim "azp" does not match any associated bound claim values`. |
| S3 | Can `mcp-inspect` read remediation credentials? | No. HTTP 403. |
| S4 | What can read-only credentials do? | `SELECT` works. `INSERT` into `orders.refunds` fails (read-only transaction), and `CREATE INDEX`, `TEMP` tables and the refund function fail with 42501. The session **can** switch `default_transaction_read_only` off; privileges, not that setting, are what stop writes. |
| S5 | What can refund (remediation) credentials do? | A direct `INSERT` into `orders.refunds` and `DROP TABLE` fail (42501). `ops.issue_refund` writes the refund and the ledger row together. A refund above the refundable amount is refused. A retry returns `duplicate: true`. The same operation ID with a different digest is refused. A rolled-back call leaves neither a refund nor a ledger row. The ledger records the dynamic user as `db_user`. |
| S6 | Does PostgreSQL `VALID UNTIL` end an open session? | **No.** The open session kept working after expiry. A new login failed (28P01). |
| S7 | Vault's **default** revocation against our hardened schema | **Revocation failed** (HTTP 400): the default SQL revokes privileges in schema `public`, and `vault_admin` has no `USAGE` there because the lab removes `PUBLIC` access. The role was **not** dropped, the open session kept full access, and **a new login with the old password still succeeded**. |
| S7b | Vault's default revocation when it can complete | Revocation succeeded and the role was dropped **while its session was open**. The session **stayed connected** (`SELECT 1` worked) but lost its table privileges (42501). Its backend no longer appeared under the user name in `pg_stat_activity`, because the role no longer exists. |
| S8 | Lab's custom revocation (`pg_terminate_backend`, then `DROP ROLE`) | The open session was terminated. The role was dropped. A new login failed. Revocation took 7 to 8 ms with `sync=true`. |
| S9 | Does `ops.issue_refund` enforce the policy by itself? | Yes. With refund credentials, a refund above the refundable amount, a refund above the £500 limit (refused as above the refundable amount, because that order costs less), a refund on an order that is not delivered (`shipped`) and a zero refund were all refused. Nothing was written. (In the index version, S9 checked that the slow query had no index.) |

## What this changes

1. **Expiry is a login control, not a session control.** Neither `VALID UNTIL` (S6) nor Vault's default revocation (S7b) disconnects an open session. Short TTLs only stop *new* connections. The MCP servers therefore open one connection per tool call and close it, and the revocation statements terminate sessions first (S8).
2. **Order matters in revocation statements.** After `DROP ROLE`, a surviving backend no longer shows its user name in `pg_stat_activity` (S7b). A statement that terminates by `usename` must run *before* the drop.
3. **Default revocation can fail silently from the client's point of view.** In S7, Vault returned an error to the caller that requested revocation, and the credential stayed valid until `VALID UNTIL`. Vault will retry; the lease can become irrevocable. Any schema hardening must be tested against the revocation statements actually in use.
4. **Owner membership was too much privilege.** The first design granted the remediation identity membership of `orders_owner` so it could run `CREATE INDEX`. That also allows `DROP TABLE`. The remediation identity then got `EXECUTE` on one `SECURITY DEFINER` function, `ops.apply_create_index`, which checked a database-side allow-list. In the refund version it is `ops.issue_refund`, which enforces the refund policy and writes the refund and the ledger row in the caller's transaction (S5, S9). The database layer enforces the scope independently of the MCP server and of the model.
5. **Keycloak with `resource-indicators`** (probed manually, see below) accepts `resource` for the client credentials grant, but only when the requested scope maps to that audience; otherwise it returns `invalid_target`. Without `resource`, a request for both scopes yields a token with **two audiences**. MCP servers will additionally reject multi-audience tokens.

## Keycloak probe (manual, 2026-12-17)

Run with `curl` against the token endpoint as `dbops-worker`:

| Request | Result |
|---|---|
| `scope=mcp:inspect` | `aud = http://mcp-inspect:3001/mcp`, `scope = mcp:inspect`, `azp = dbops-worker` |
| `resource=<inspect URL>` only | `invalid_target` |
| `resource=<inspect URL>&scope=mcp:inspect` | `aud = http://mcp-inspect:3001/mcp` |
| `resource=<unknown URL>` | `invalid_target` |
| `resource=<inspect URL>&scope=mcp:remediate` | `invalid_target` |
| `scope=mcp:inspect mcp:remediate` | `aud = [inspect URL, remediate URL]` |
| `mcp-inspect` client asks for `mcp:remediate` | `invalid_scope` |
| `mcp-inspect` client, `scope=vault` | `aud = vault`, `azp = mcp-inspect` |

This probe was manual. Phase 2 turns it into an automated test.

## Limitations

- One machine, one run per variant. Timing figures are indicative only.
- The S7/S7b control role is read using the Vault root token, because no service identity is allowed to use it. Revocations in S7 to S8 also use the root token; the services revoke their own leases.
- The S6 role is created directly in PostgreSQL to separate PostgreSQL behaviour from Vault behaviour.
