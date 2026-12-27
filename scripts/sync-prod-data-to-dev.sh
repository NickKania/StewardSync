#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PROD_ENV_FILE="${PROD_ENV_FILE:-.env.production}"
DEV_ENV_FILE="${DEV_ENV_FILE:-.env.staging}"
EXPORT_DIR="${EXPORT_DIR:-tmp/convex-exports}"

usage() {
  cat <<'EOF'
Usage: scripts/sync-prod-data-to-dev.sh [--yes]

Exports Convex data from the production deployment configured by .env.production
and imports it into the development deployment configured by .env.staging.

This copies a sanitized production dataset into development. Authentication,
agent, test-mode and file-storage data are never copied. Raw and sanitized
exports are temporary and deleted on exit.

Environment overrides:
  PROD_ENV_FILE=.env.production   Source deployment env file
  DEV_ENV_FILE=.env.staging       Destination deployment env file
  EXPORT_DIR=tmp/convex-exports   Parent directory for a temporary workspace

Examples:
  scripts/sync-prod-data-to-dev.sh --yes
  DEV_ENV_FILE=.env.local scripts/sync-prod-data-to-dev.sh --yes
EOF
}

CONFIRMED=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes|-y)
      CONFIRMED=true
      ;;
    --include-file-storage)
      echo "File storage is intentionally excluded from sanitized syncs." >&2
      exit 1
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
  shift
done

if [ ! -f "$PROD_ENV_FILE" ]; then
  echo "Production env file not found: $PROD_ENV_FILE" >&2
  exit 1
fi

if [ ! -f "$DEV_ENV_FILE" ]; then
  echo "Development env file not found: $DEV_ENV_FILE" >&2
  exit 1
fi

if [ "$(realpath "$PROD_ENV_FILE")" = "$(realpath "$DEV_ENV_FILE")" ]; then
  echo "Refusing to sync because production and development use the same env file." >&2
  exit 1
fi

read_env_value() {
  # Parse without sourcing the file. As in dotenv, the last assignment wins.
  awk -v key="$2" '
    sub("^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=[[:space:]]*", "") {
      if (match($0, /^"([^"\\]|\\.)*"|^\047([^\047\\]|\\.)*\047|^`[^`]*`/)) {
        value = substr($0, 2, RLENGTH - 2)
      } else {
        sub(/#.*/, "")
        value = $0
      }
      sub(/[[:space:]]+$/, "", value)
    }
    END { print value }
  ' "$1"
}

deployment_target() {
  local target="${1%%|*}"
  while [[ "$target" == */ ]]; do target="${target%/}"; done
  case "$target" in
    prod:*|dev:*|preview:*|local:*) target="${target#*:}" ;;
    https://*.convex.cloud|http://*.convex.cloud)
      target="${target#*://}"
      target="${target%.convex.cloud}"
      ;;
  esac
  printf '%s' "$target"
}

selectors=(CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT CONVEX_URL CONVEX_SELF_HOSTED_URL PUBLIC_CONVEX_URL)
production_targets=()
for selector in "${selectors[@]}"; do
  value="$(read_env_value "$PROD_ENV_FILE" "$selector")"
  if [[ "$selector" == CONVEX_DEPLOY_KEY ]]; then production_key="$value"; fi
  production_targets+=("$(deployment_target "$value")")
done

for selector in "${selectors[@]}"; do
  value="$(read_env_value "$DEV_ENV_FILE" "$selector")"
  [[ -n "$value" ]] || continue
  if [[ "$value" == prod:* ]]; then
    echo "Refusing to sync because development selects a production deployment ($selector)." >&2
    exit 1
  fi
  if [[ "$selector" == CONVEX_DEPLOY_KEY && "$value" == "$production_key" ]]; then
    echo "Refusing to sync because production and development use the same deploy key." >&2
    exit 1
  fi
  target="$(deployment_target "$value")"
  for production_target in "${production_targets[@]}"; do
    if [[ -n "$target" && "$target" == "$production_target" ]]; then
      echo "Refusing to sync because production and development resolve to the same deployment ($selector)." >&2
      exit 1
    fi
  done
done

if command -v nvm >/dev/null 2>&1; then
  nvm use 20
elif [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.nvm/nvm.sh"
  nvm use 20
elif [ -s "/opt/homebrew/opt/nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "/opt/homebrew/opt/nvm/nvm.sh"
  nvm use 20
elif [ -s "/usr/local/opt/nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "/usr/local/opt/nvm/nvm.sh"
  nvm use 20
else
  echo "Warning: nvm was not found; continuing with Node $(node --version 2>/dev/null || echo unknown)." >&2
fi

if ! command -v bsdtar >/dev/null; then
  echo "Install bsdtar (libarchive tools) before exporting any data." >&2
  exit 1
fi
umask 077
mkdir -p "$EXPORT_DIR"
EXPORT_ROOT="$(realpath "$EXPORT_DIR")"
WORK_DIR="$(mktemp -d "$EXPORT_ROOT/sync-XXXXXXXX")"
RAW_DIR="$WORK_DIR/raw"
SANITIZED_DIR="$WORK_DIR/sanitized"
SANITIZED_ZIP="$WORK_DIR/sanitized.zip"
RAW_ZIP="$WORK_DIR/production.zip"
cleanup() {
  rm -rf -- "$WORK_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cat <<EOF
Source:      $PROD_ENV_FILE
Destination: $DEV_ENV_FILE
Mode:        sanitized, temporary export only
EOF

if [ "$CONFIRMED" != "true" ]; then
  echo ""
  echo "This will replace all data in the development Convex deployment."
  printf "Continue? [y/N]: "
  read -r confirmation
  case "$confirmation" in
    y|Y|yes|YES)
      ;;
    *)
      echo "Aborted."
      exit 1
      ;;
  esac
fi

echo ""
echo "Exporting production data to a temporary ZIP archive..."
bun x convex export --env-file "$PROD_ENV_FILE" --path "$RAW_ZIP"
mkdir -p "$RAW_DIR"
bsdtar -xf "$RAW_ZIP" -C "$RAW_DIR"
rm -f -- "$RAW_ZIP"

echo "Sanitizing export and removing credentials, identifiers, evidence and content..."
bun scripts/sanitize-convex-export.ts --input "$RAW_DIR" --output "$SANITIZED_DIR"
(
  cd "$SANITIZED_DIR"
  bsdtar -a -cf "$SANITIZED_ZIP" -- *
)

echo ""
echo "Importing sanitized data into development with --replace-all..."
bun x convex import --env-file "$DEV_ENV_FILE" --replace-all --yes "$SANITIZED_ZIP"

echo ""
echo "Development data has been overwritten with sanitized production data."
