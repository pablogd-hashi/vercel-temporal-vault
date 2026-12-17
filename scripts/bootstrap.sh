#!/usr/bin/env bash
# Configure Vault with Terraform, then rotate the database root credential so the
# bootstrap password is no longer valid. Uses the dev root token only here.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env.local; set +a
export VAULT_ADDR="http://127.0.0.1:${VAULT_HOST_PORT:-28200}"
export VAULT_TOKEN="$VAULT_DEV_ROOT_TOKEN"
export TF_VAR_vault_admin_bootstrap_password="$VAULT_ADMIN_BOOTSTRAP_PASSWORD"
export TF_VAR_keycloak_issuer="http://localhost:${KEYCLOAK_HOST_PORT:-28180}/realms/lab"
export TF_IN_AUTOMATION=1

terraform -chdir=infrastructure/terraform init -input=false >/dev/null
terraform -chdir=infrastructure/terraform apply -input=false -auto-approve

# Rotate vault_admin's password: afterwards only Vault knows it (ADR 0006).
# Vault dev mode loses this configuration on restart, so a fresh Vault needs a fresh ordersdb
# volume (task reset) or a manual password reset of vault_admin.
curl -fsS -X POST -H "X-Vault-Token: $VAULT_TOKEN" "$VAULT_ADDR/v1/database/rotate-root/ordersdb" >/dev/null
echo "bootstrap complete: database root credential rotated"

# Check that Terraform state holds no bootstrap password.
if grep -q "$VAULT_ADMIN_BOOTSTRAP_PASSWORD" infrastructure/terraform/terraform.tfstate; then
  echo "ERROR: bootstrap password found in Terraform state" >&2; exit 1
fi
echo "state check: bootstrap password not present in terraform.tfstate"
