# ADR 0010: A local lab-admin service for the interactive playground

Date: 2026-12-17. Status: Accepted. Pablo allowed "a narrowly scoped local administrative service for failure injection, if the existing scripts cannot safely be reused" (2026-12-17).

## Context

The playground lets a person stop the Worker, change Vault policies and Keycloak clients, inject a malicious table comment and reset the lab from the browser. The experiment scripts already do all of this, but they run as an operator: they hold the Vault dev root token and the Keycloak bootstrap admin password, and they call `docker compose`. The Next.js server must not hold those credentials, must not mount the Docker socket, and must not run shell commands.

## Decision

- **A separate process, `services/lab-admin`.** It imports the experiment helpers (`experiments/lib.ts`) and exposes them over HTTP. It runs on the host, listens on `127.0.0.1:28400` only, and is started by `task lab`. It is never part of a deployment.
- **A fixed list of named actions.** Fifteen actions (stop or start the Worker, arm crash-after-commit, revoke leases, remove or restore the remediation permission, deny or restore Transit, disable or enable the Worker's OAuth client, remove or restore bob's approver role, inject or restore the table comment). The caller sends a name. Nothing takes a command, a path, a policy or a SQL statement. Restored policies come from `infrastructure/terraform/main.tf`, not from runtime state.
- **Two checks before it acts.** Web calls it only when `LAB_MODE=true` and only for a user with the new `dbops-lab-operator` realm role (bob in the lab realm). lab-admin itself requires a bearer token (`LAB_ADMIN_TOKEN`, generated into `.env.local`), refuses any request with an `Origin` header (so a browser cannot call it directly), checks the `Host` header, and requires `confirm: true` for every action that changes security or infrastructure state. It runs one state-changing action at a time.
- **Read endpoints for observability.** `/state` (Worker container, OAuth client, approver role, policies, lease and session counts, table comment, fault flags), `/events` (MCP server, Worker, Vault audit and PostgreSQL logs for one Workflow, already sanitised at source; usernames and lease IDs hashed), and `/database` (ledger rows and lab indexes). Responses pass the same secret-shape check as the experiment evidence.
- **Reset** restores policies, the OAuth client, bob's role, the table comment and fault flags; revokes leftover leases; drops lab indexes and clears the ledger; and starts the Worker. It does not delete Workflows or histories.
- **Polling, not a stream.** The frontend polls Web every 2 s. Every refresh rebuilds the view from Temporal (Event History, describe, task queue pollers) and lab-admin. A dropped connection loses nothing, and no broker is added.

## Consequences

- **A second holder of operator credentials.** lab-admin can do what the experiment scripts can. It is local only and never deployed. Anyone with the token and local network access to the loopback address could use it; on a shared machine that includes other local users.
- **Lab mode is not authorisation for the workload.** Removing bob's approver role does not remove his lab-operator role, and the lab-operator role grants nothing in Temporal, Vault or the MCP servers.
- **Some correlation is by time.** Vault and PostgreSQL do not log the Workflow ID. Their events are joined to a run by lease hash where the MCP server logged one, otherwise by time (within 2 s of one of the run's MCP requests). The timeline marks those events.
- **Two small instrumentation changes.** `ClientCredentialsSource` gained an `onEvent` hook, and the Worker logs `oauth.token.obtained`, `oauth.token.reused` and `oauth.token.denied` with scope, issue and expiry times only. No token is logged.

## Alternatives

- **Run the actions inside Next.js.** Rejected: Web would hold the root token and admin password and need Docker access.
- **Mount the Docker socket into a container.** Rejected: the socket is root on the host.
- **Server-Sent Events from a log tailer.** Possible later. Polling is simpler, needs no new component, and recovers state from authoritative sources on every refresh.
