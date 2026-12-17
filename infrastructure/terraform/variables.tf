variable "keycloak_issuer" {
  description = "Issuer of Keycloak tokens (frontend hostname)."
  type        = string
  default     = "http://localhost:28180/realms/lab"
}

variable "keycloak_jwks_url" {
  description = "JWKS URL reachable from the Vault container."
  type        = string
  default     = "http://keycloak:8080/realms/lab/protocol/openid-connect/certs"
}

variable "vault_admin_bootstrap_password" {
  description = "Initial password of the vault_admin PostgreSQL role. Write-only: not stored in state; rotated by Vault after bootstrap."
  type        = string
  sensitive   = true
  ephemeral   = true
}

variable "credential_default_ttl" {
  description = "Default TTL in seconds for dynamic database credentials (Experiment 2 target: 60)."
  type        = number
  default     = 60
}

variable "credential_max_ttl" {
  description = "Maximum TTL in seconds for dynamic database credentials."
  type        = number
  default     = 300
}
