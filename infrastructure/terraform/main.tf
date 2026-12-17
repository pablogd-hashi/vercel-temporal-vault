# Vault configuration for the durable agent lab.
# Terraform configures Vault; it never reads dynamic credentials.

resource "vault_audit" "file" {
  type = "file"
  options = {
    file_path = "/vault/logs/audit.log"
  }
}

# ---- Boundary B: workload identity (Keycloak-issued JWTs) -------------------

resource "vault_jwt_auth_backend" "keycloak" {
  path         = "jwt"
  description  = "Keycloak realm lab: MCP server workload identities"
  jwks_url     = var.keycloak_jwks_url
  bound_issuer = var.keycloak_issuer
}

locals {
  mcp_identities = {
    "mcp-inspect"   = vault_policy.mcp_inspect.name
    "mcp-remediate" = vault_policy.mcp_remediate.name
  }
}

resource "vault_jwt_auth_backend_role" "mcp" {
  for_each                = local.mcp_identities
  backend                 = vault_jwt_auth_backend.keycloak.path
  role_name               = each.key
  role_type               = "jwt"
  bound_audiences         = ["vault"]
  bound_claims            = { azp = each.key }
  user_claim              = "azp"
  token_policies          = [each.value]
  token_ttl               = 120
  token_max_ttl           = 300
  token_type              = "service"
  token_no_default_policy = true
}

# ---- Policies -----------------------------------------------------------------

resource "vault_policy" "mcp_inspect" {
  name   = "mcp-inspect"
  policy = <<-EOT
    path "database/creds/orders-readonly" { capabilities = ["read"] }
    path "sys/leases/revoke"              { capabilities = ["update"] }
    path "sys/capabilities-self"          { capabilities = ["update"] }
    path "auth/token/revoke-self"         { capabilities = ["update"] }
  EOT
}

resource "vault_policy" "mcp_remediate" {
  name   = "mcp-remediate"
  policy = <<-EOT
    path "database/creds/orders-remediate" { capabilities = ["read"] }
    # Recorded operation results are read with read-only credentials (ADR 0007, Experiment 6).
    path "database/creds/orders-readonly"  { capabilities = ["read"] }
    path "sys/leases/revoke"               { capabilities = ["update"] }
    path "sys/capabilities-self"           { capabilities = ["update"] }
    path "auth/token/revoke-self"          { capabilities = ["update"] }
  EOT
}

# ---- Boundary C: dynamic PostgreSQL credentials ---------------------------------

resource "vault_mount" "database" {
  path                      = "database"
  type                      = "database"
  default_lease_ttl_seconds = var.credential_default_ttl
  max_lease_ttl_seconds     = var.credential_max_ttl
}

locals {
  # Terminate the role's open sessions before dropping it. Vault's default revocation
  # does not terminate sessions (verified in plugin source; measured in Phase 1 spikes).
  revoke_terminate = [
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '{{name}}';",
    "DROP ROLE IF EXISTS \"{{name}}\";",
  ]
  readonly_create = [
    "CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}' IN ROLE orders_reader;",
    "ALTER ROLE \"{{name}}\" SET default_transaction_read_only = on;",
    "ALTER ROLE \"{{name}}\" SET statement_timeout = '30s';",
  ]
}

resource "vault_database_secret_backend_connection" "ordersdb" {
  backend           = vault_mount.database.path
  name              = "ordersdb"
  allowed_roles     = ["orders-readonly", "orders-remediate", "orders-readonly-default-revocation"]
  verify_connection = true

  postgresql {
    connection_url          = "postgresql://{{username}}:{{password}}@ordersdb:5432/ordersdb?sslmode=disable"
    username                = "vault_admin"
    password_wo             = var.vault_admin_bootstrap_password
    password_wo_version     = 1
    password_authentication = "scram-sha-256"
    username_template       = "{{ printf \"v-%s-%s-%s\" (.RoleName | truncate 14) (random 8) (unix_time) | truncate 63 }}"
    max_open_connections    = 4
  }
}

resource "vault_database_secret_backend_role" "readonly" {
  backend               = vault_mount.database.path
  name                  = "orders-readonly"
  db_name               = vault_database_secret_backend_connection.ordersdb.name
  default_ttl           = var.credential_default_ttl
  max_ttl               = var.credential_max_ttl
  creation_statements   = local.readonly_create
  revocation_statements = local.revoke_terminate
}

resource "vault_database_secret_backend_role" "remediate" {
  backend     = vault_mount.database.path
  name        = "orders-remediate"
  db_name     = vault_database_secret_backend_connection.ordersdb.name
  default_ttl = var.credential_default_ttl
  max_ttl     = var.credential_max_ttl
  creation_statements = [
    "CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}' IN ROLE orders_remediator;",
    "ALTER ROLE \"{{name}}\" SET statement_timeout = '120s';",
  ]
  revocation_statements = local.revoke_terminate
}

# Control role for the Phase 1 spike: same grants as orders-readonly, but Vault's
# default revocation (no session termination). Not used by any service.
resource "vault_database_secret_backend_role" "readonly_default_revocation" {
  backend             = vault_mount.database.path
  name                = "orders-readonly-default-revocation"
  db_name             = vault_database_secret_backend_connection.ordersdb.name
  default_ttl         = var.credential_default_ttl
  max_ttl             = var.credential_max_ttl
  creation_statements = local.readonly_create
}
