# Deployment

This lab runs locally. This page covers the local setup and what is needed to put the frontend on Vercel. No cloud resources have been created; that is one of Pablo's open decisions.

## Local (the reference setup)

```shell
task bootstrap-secrets   # .env.local, mode 600
task up                  # Temporal, Keycloak, Vault, PostgreSQL, both MCP servers
task bootstrap           # Terraform: Vault auth, policies, database secrets engine; rotate root
task worker-up           # Worker container (control network only)
task web                 # Next.js on http://127.0.0.1:3000
```

Sign in as `alice` (requester) or `bob` (requester and approver). Their passwords are in `.env.local`. To see the full flow, start a run as `alice` and approve it as `bob`, because a requester cannot approve their own run.

All host ports are bound to `127.0.0.1`. The dev server binds to loopback too.

## What Web can and cannot do

| Web holds | Purpose |
|---|---|
| Keycloak `web` client secret | Authorisation code flow with PKCE, state and nonce |
| `WEB_SESSION_SECRET` | Encrypts the session cookie (JWE). The cookie holds the username and roles only. Tokens are discarded after login |
| Approval signing key (Ed25519 private key) | Signs grants bound to one Workflow, run and operation digest (ADR 0004) |
| Temporal client connection | Start Workflows, query state, send `approve` and `reject` Signals, list runs |
| Keycloak `web-codec` client secret (Phase 6) | Gets a Vault token limited to encrypt and decrypt with the `dal-payloads` Transit key ([ADR 0009](adr/0009-vault-transit-payload-codec.md)) |

- **No access beyond that:** Web has no database or MCP access, and its only Vault access is the payload key. It cannot change what a proposal contains, because the digest is computed by the inspect MCP server. It cannot skip revalidation.
- **What a compromised Web can do:** it can approve any proposal that exists (T14).
- **Faults:** a deployed Web has no failure-injection endpoint. The playground's lab controls need `LAB_MODE=true`, which only `task lab` sets, and they reach a separate `lab-admin` process on `127.0.0.1` that holds operator credentials ([ADR 0010](adr/0010-local-lab-admin-service.md)). Never set `LAB_MODE` or `LAB_ADMIN_TOKEN` in a Vercel project. Without them the lab routes answer that lab mode is off.
- **Origin checks:** state-changing routes check the `Origin` header. Session cookies are `HttpOnly` and `SameSite=Lax`, and `Secure` when `APP_URL` is HTTPS.
- **Separation of duties:** the approve route refuses an approval from the person who requested the run.
- **Defence in depth:** before returning run state, the API refuses any response that contains a credential-shaped value.
- **When no Worker is running:**
  - Run state for a running Workflow needs a Worker, because Queries execute Workflow code. Web then falls back to the `DbOpsStage` search attribute.
  - A completed Workflow is read from its result, which Temporal serves without a Worker.

## Putting Web on Vercel

Web needs to reach the Temporal frontend (gRPC, port 7233). With the payload codec on (the default since Phase 6) it also needs Keycloak's token endpoint and Vault's Transit API, or a codec server in front of Vault. With `PAYLOAD_CODEC=none` it needs only Temporal, but then the Worker must run with `none` too. Everything else stays private. These are the options found in Phase 0 ([research](research.md) section 6):

| Option | Cost | What changes | Notes |
|---|---|---|---|
| Temporal Cloud | Paid after the $150 / 90-day credit | `TEMPORAL_ADDRESS`, namespace, API key or mTLS certificate in Vercel environment variables. The Worker connects to the same namespace | The usual production shape. The Worker and MCP servers stay wherever they run now |
| Self-hosted Temporal behind a public endpoint with mTLS | Free software, and needs a host | Expose only the Temporal frontend, with mTLS client certificates. Web holds the client certificate | Exposes Temporal's API surface to the internet. Needs care with authorisation (Temporal's authoriser and claim mapper) |
| Vercel Secure Compute | Enterprise only | Private connectivity to a VPC | Out of scope for this lab |
| Static IPs plus an allow-list | $100 a month on Pro | Allow-list Vercel's egress IPs at a firewall in front of Temporal | Still needs TLS and authentication. IP allow-listing on its own is not enough |

Whichever option is chosen:

- **Keycloak must be reachable from the browser,** and from Web's server for token exchange. That means a public Keycloak, or replacing it with a hosted OIDC provider. The `web` client's redirect URIs must include the Vercel URL.
- **The approval signing key** goes in a Vercel sensitive environment variable. A better option is a key that Web cannot read, such as Vault Transit signing, so that Web asks Vault to sign. That is a possible follow-up to Phase 6.
- **The experiments page** reads `docs/experiments` from the filesystem. On Vercel, set `LAB_ROOT` to a bundled copy or remove the page.
- **`next build` needs no secrets.** All configuration is read at request time.

**Decision needed from Pablo:** which option, if any. Until then, the lab is local only.
