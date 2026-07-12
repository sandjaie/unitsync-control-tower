#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

command -v npm >/dev/null || { echo "npm is required." >&2; exit 1; }
command -v aws >/dev/null || { echo "AWS CLI is required." >&2; exit 1; }

if [[ ! -d node_modules || ! -d web/node_modules ]]; then
  npm install
  npm --prefix web install
fi

if ! aws sts get-caller-identity --profile unitsync-staging-admin >/dev/null 2>&1; then
  aws sso login --profile unitsync-staging-admin
fi

exec npm run web:dev
