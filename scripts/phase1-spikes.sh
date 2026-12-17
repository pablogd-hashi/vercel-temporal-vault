#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec pnpm --filter @dal/experiments exec tsx phase1-spikes.ts
