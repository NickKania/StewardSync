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

# Keep credentials inside Bun. Convex --env-file uses dotenv.parse (last assignment wins).
bun -e '
import { readFileSync } from "node:fs";
import { parse } from "dotenv";

function refuse(reason) {
  console.error("Refusing to sync because " + reason + ".");
  process.exit(1);
}

function target(value) {
  const name = value?.trim().split("|", 1)[0].replace(/\/+$/, "");
  if (!name) return "";
  if (/^https?:\/\//i.test(name)) {
    try {
      const url = new URL(name);
      const cloud = url.hostname.match(/^([^.]+)\.convex\.cloud$/i);
      if (cloud && !url.port && (url.pathname === "/" || url.pathname === "")) {
        return cloud[1].toLowerCase();
      }
      return url.origin + url.pathname.replace(/\/+$/, "");
    } catch {
      // Fall through to raw string normalization.
    }
  }
  return name.replace(/^(prod|dev|preview|local):/, "").toLowerCase();
}

function deployment(path, role) {
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch {
    refuse("the " + role + " env file could not be read");
  }
  const env = parse(contents);
  const keyNames = ["CONVEX_DEPLOY_KEY", "CONVEX_DEPLOYMENT_TOKEN"];
  const selectors = [...keyNames, "CONVEX_DEPLOYMENT", "CONVEX_URL", "CONVEX_SELF_HOSTED_URL"];
  const targets = new Set(selectors.map(key => target(env[key])).filter(Boolean));
  // A self-hosted admin key is a credential, never a deployment identifier.
  if (!targets.size) {
    if (env.CONVEX_SELF_HOSTED_ADMIN_KEY) {
      refuse("the " + role + " env file has a self-hosted admin key but no deployment selector");
    }
    refuse("the " + role + " env file has no identifiable deployment");
  }
  if (env.PUBLIC_CONVEX_URL) targets.add(target(env.PUBLIC_CONVEX_URL));

  if (role === "development") {
    // Give duplicate keys distinct names for a second full dotenv pass. This
    // preserves multiline quoting while exposing shadowed production values.
    const assignments = new Map();
    const prefix = "SYNC_" + crypto.randomUUID() + "_";
    const numbered = contents.replace(/\bCONVEX_DEPLOY(?:_KEY|MENT_TOKEN|MENT)\b(?=\s*(?:=|:\s))/g, key => {
      const id = prefix + assignments.size;
      assignments.set(id, key);
      return id;
    });
    for (const [id, value] of Object.entries(parse(numbered))) {
      const key = assignments.get(id);
      if (!key || !value) continue;
      if (value.trim().startsWith("prod:")) {
        refuse("development selects a production deployment");
      }
      // Convex defaults legacy unprefixed keys to production. Project and
      // preview-project credentials do not identify a single destination.
      if (keyNames.includes(key) && !/^(dev|local|preview):[\w-]+\|[^\s|]+$/.test(value)) {
        refuse("development has a deploy key without a verifiable non-production target");
      }
      targets.add(target(value));
    }
    if (selectors.some(key => env[key]?.trim().startsWith("prod:"))) {
      refuse("development selects a production deployment");
    }
  }
  return { keys: keyNames.map(key => env[key]).filter(Boolean), targets };
}

const production = deployment(process.argv[1], "production");
const development = deployment(process.argv[2], "development");
if (production.keys.some(key => development.keys.includes(key))) {
  refuse("production and development use the same deploy key");
}
for (const name of development.targets) {
  if (name && production.targets.has(name)) {
    refuse("production and development resolve to the same deployment");
  }
}
' -- "$PROD_ENV_FILE" "$DEV_ENV_FILE"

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
