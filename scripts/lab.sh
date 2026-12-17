#!/usr/bin/env bash
# Run the playground in local lab mode: the lab-admin service (127.0.0.1 only) and the Next.js frontend
# with LAB_MODE=true. Never use this for a shared or public deployment: lab mode exposes failure
# injection to users with the dbops-lab-operator role.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env.local; set +a
if [[ -z "${LAB_ADMIN_TOKEN:-}" ]]; then echo "LAB_ADMIN_TOKEN missing: run task bootstrap-secrets" >&2; exit 1; fi
mkdir -p experiments/out/faults
(cd services/lab-admin && exec ../../node_modules/.bin/tsx src/server.ts) &
ADMIN=$!
trap 'kill $ADMIN 2>/dev/null || true' EXIT INT TERM
export LAB_MODE=true APP_URL="${APP_URL:-http://localhost:3000}" LAB_ROOT="$PWD"
cd apps/web && ./node_modules/.bin/next dev --hostname 127.0.0.1 --port 3000
