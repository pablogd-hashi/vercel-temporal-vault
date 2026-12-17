### Who holds which credential

Each credential lives in one or two places. The Worker never holds a Vault token or a database password, and Temporal stores only the approval grant, which unlocks nothing on its own.

![Who holds which credential](02-who-holds-what.svg)

| | User session | Grant signing key | Approval grant | MCP access token | Vault login JWT | DB creds read-only | DB creds remediate |
|---|---|---|---|---|---|---|---|
| **Keycloak** | issues it |  |  | issues it | issues it |  |  |
| **Web** | holds it | holds it | issues it (Ed25519) |  |  |  |  |
| **Temporal history** |  |  | persists it (Signal) |  |  |  |  |
| **Worker** |  |  | holds it (passes on) | holds it (memory) |  |  |  |
| **mcp-inspect** |  |  |  | verifies it | holds it | holds it (one call) |  |
| **mcp-remediate** |  |  | verifies it | verifies it | holds it |  | holds it (one call) |
| **Vault** |  |  |  |  | verifies it | issues it (60 s) | issues it (60 s) |

- **Keycloak**  ([`docs/architecture.md:18`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:18))
- **Web**  ([`docs/architecture.md:13`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:13))
- **Temporal history**  ([`docs/architecture.md:120`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:120))
- **Worker**  ([`docs/architecture.md:15`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:15))
- **mcp-inspect**  ([`docs/architecture.md:16`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:16))
- **mcp-remediate**  ([`docs/architecture.md:17`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:17))
- **Vault**  ([`docs/architecture.md:19`](vscode://file/Users/piojo/Developer/vercel-temporal-vault/docs/architecture.md:19))

<sub>.. · docs/architecture.md "Identities" and "Data that is persisted"</sub>
