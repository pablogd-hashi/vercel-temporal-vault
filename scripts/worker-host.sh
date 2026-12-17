#!/usr/bin/env bash
# Run the Worker on the host against the Compose stack (development convenience).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env.local; set +a
export TEMPORAL_ADDRESS="127.0.0.1:${TEMPORAL_HOST_PORT:-27233}"
export OAUTH_TOKEN_URL="http://localhost:${KEYCLOAK_HOST_PORT:-28180}/realms/lab/protocol/openid-connect/token"
export WORKER_CLIENT_SECRET="$KC_WORKER_SECRET"
export MCP_INSPECT_URL="http://127.0.0.1:${MCP_INSPECT_HOST_PORT:-23001}/mcp"
export MCP_REMEDIATE_URL="http://127.0.0.1:${MCP_REMEDIATE_HOST_PORT:-23002}/mcp"
export LAB_FAULT_DIR="${LAB_FAULT_DIR:-$PWD/experiments/out/faults}"
cd services/worker && exec ../../node_modules/.bin/tsx src/worker.ts
