#!/usr/bin/env bash
# Run the Next.js frontend on the host against the Compose stack (local lab).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env.local; set +a
export APP_URL="${APP_URL:-http://localhost:3000}"
export LAB_ROOT="$PWD"
cd apps/web && exec ./node_modules/.bin/next dev --hostname 127.0.0.1 --port 3000
