#!/usr/bin/env bash
# Generate local bootstrap secrets into .env.local (git-ignored). Idempotent: keeps an existing file.
set -euo pipefail
cd "$(dirname "$0")/.."
rnd() { openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c 32; }
if [[ -f .env.local ]]; then
  # Add secrets introduced after the file was generated; never change existing ones.
  for v in WEB_SESSION_SECRET KC_WORKER_CODEC_SECRET KC_WEB_CODEC_SECRET LAB_ADMIN_TOKEN; do grep -q "^$v=" .env.local || { echo "$v=$(rnd)" >> .env.local; echo "added $v"; }; done
  echo ".env.local exists; delete it (task reset) to regenerate"; exit 0
fi
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
openssl genpkey -algorithm ed25519 -out "$tmp/priv.pem" 2>/dev/null
openssl pkey -in "$tmp/priv.pem" -pubout -out "$tmp/pub.pem"
umask 077
grep -Ev "^(KC_|VAULT_DEV|POSTGRES_SUPER|VAULT_ADMIN|APPROVAL_|WEB_SESSION|LAB_ADMIN_TOKEN)" .env.example > .env.local
{
  for v in KC_ADMIN_PASSWORD KC_WORKER_SECRET KC_MCP_INSPECT_SECRET KC_MCP_REMEDIATE_SECRET KC_WEB_SECRET \
           KC_WORKER_CODEC_SECRET KC_WEB_CODEC_SECRET KC_ALICE_PASSWORD KC_BOB_PASSWORD VAULT_DEV_ROOT_TOKEN POSTGRES_SUPERUSER_PASSWORD VAULT_ADMIN_BOOTSTRAP_PASSWORD WEB_SESSION_SECRET LAB_ADMIN_TOKEN; do
    echo "$v=$(rnd)"
  done
  echo "APPROVAL_SIGNING_PRIVATE_KEY_B64=$(base64 < "$tmp/priv.pem" | tr -d '\n')"
  echo "APPROVAL_SIGNING_PUBLIC_KEY_B64=$(base64 < "$tmp/pub.pem" | tr -d '\n')"
} >> .env.local
echo "wrote .env.local (mode 600)"
