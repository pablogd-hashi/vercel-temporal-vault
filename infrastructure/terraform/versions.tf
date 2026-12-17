terraform {
  required_version = ">= 1.11.0"
  required_providers {
    vault = {
      source  = "hashicorp/vault"
      version = "5.14.0"
    }
  }
}

# Address and token come from VAULT_ADDR / VAULT_TOKEN set by scripts/bootstrap.sh.
# The token is the dev-mode root token and is used only during bootstrap (ADR 0006).
provider "vault" {}
