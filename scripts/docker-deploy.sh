#!/usr/bin/env bash
# Build the checked-out agy-family server locally.
# Usage from the repository root:
#   bash scripts/docker-deploy.sh
# Optional env vars:
#   AGY_FAMILY_DIR=~/agy-family PORT=8787 BOARD_TITLE="My Family Board" PUBLIC_BASE_URL=https://...

set -euo pipefail

INSTALL_DIR="${AGY_FAMILY_DIR:-$HOME/agy-family}"
PORT="${PORT:-}"
BIND_HOST="${BIND_HOST:-127.0.0.1}"
BOARD_TITLE="${BOARD_TITLE:-Antigravity Family Board}"
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-}"
TRUST_PROXY="${TRUST_PROXY:-}"
SOURCE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [ ! -f "$SOURCE_DIR/Dockerfile" ] || [ ! -f "$SOURCE_DIR/docker-compose.yml" ]; then
  echo "Error: run bash scripts/docker-deploy.sh from a checkout of agy-family." >&2
  exit 1
fi

# Strip CR/LF from user-supplied env vars to prevent .env / YAML injection
sanitize_line() { printf '%s' "$1" | tr -d '\r\n'; }
BOARD_TITLE="$(sanitize_line "$BOARD_TITLE")"
PUBLIC_BASE_URL="$(sanitize_line "$PUBLIC_BASE_URL")"
TRUST_PROXY="$(sanitize_line "$TRUST_PROXY")"
BIND_HOST="$(sanitize_line "$BIND_HOST")"

# Never source an existing .env as executable shell code. Only read the
# published numeric port needed to probe the service after a restart.
if [ -z "$PORT" ] && [ -f "$INSTALL_DIR/.env" ]; then
  PORT="$(sed -nE 's/^PORT=([0-9]+)[[:space:]]*$/\1/p' "$INSTALL_DIR/.env" | tail -n 1)"
fi
PORT="${PORT:-8787}"

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  echo "Error: PORT must be an integer between 1 and 65535 (got: $PORT)." >&2
  exit 1
fi
if [[ "$BIND_HOST" =~ [[:space:]\"\'\`\$] ]]; then
  echo "Error: Invalid BIND_HOST value." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed. Install Docker first: https://docs.docker.com/get-docker/" >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  COMPOSE_CMD=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE_CMD=(docker-compose)
else
  echo "Error: docker compose plugin is not installed." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
cd "$INSTALL_DIR"

GENERATED_NEW_KEY=0
if [ -f .env ]; then
  echo "Found existing $INSTALL_DIR/.env — preserving your AGY_FAMILY_ADMIN_KEY and settings."
  chmod 600 .env 2>/dev/null || true
else
  GENERATED_NEW_KEY=1
  if command -v openssl >/dev/null 2>&1; then
    ADMIN_KEY="adm_$(openssl rand -hex 16)"
  else
    ADMIN_KEY="adm_$(dd if=/dev/urandom bs=16 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n')"
  fi

  (
    umask 077
    cat > .env <<EOF
AGY_FAMILY_ADMIN_KEY=${ADMIN_KEY}
BOARD_TITLE=${BOARD_TITLE}
PUBLIC_BASE_URL=${PUBLIC_BASE_URL}
TRUST_PROXY=${TRUST_PROXY}
BOARD_VIEW_KEY=
DEFAULT_DAILY_CAP_USD=10
DEFAULT_WEEKLY_CAP_USD=50
DEFAULT_CYCLE_CAP_USD=150
BIND_HOST=${BIND_HOST}
PORT=${PORT}
EOF
  )
  chmod 600 .env
fi

echo "Building agy-family from $SOURCE_DIR..."
"${COMPOSE_CMD[@]}" --project-name "$(basename "$PWD")" --env-file "$PWD/.env" \
  -f "$SOURCE_DIR/docker-compose.yml" up -d --build

HEALTHY=0
echo -n "Waiting for health check on http://127.0.0.1:${PORT}/health "
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    HEALTHY=1
    echo "OK!"
    break
  fi
  echo -n "."
  sleep 1
done
if [ "$HEALTHY" -ne 1 ]; then
  echo "Failed. Check the agy-family container logs and the port in $INSTALL_DIR/.env." >&2
  exit 1
fi

echo ""
echo "============================================================"
echo "  agy-family is live!"
echo "  Board URL:  ${PUBLIC_BASE_URL:-http://${BIND_HOST}:${PORT}}"
if [ "$GENERATED_NEW_KEY" -eq 1 ]; then
  echo "  Admin Key:  ${ADMIN_KEY} (saved in ${INSTALL_DIR}/.env)"
else
  echo "  Admin Key:  (preserved in ${INSTALL_DIR}/.env)"
fi
echo "  Config dir: ${INSTALL_DIR}"
echo "============================================================"
echo "Note: Bound to ${BIND_HOST}:${PORT} by default (put Caddy/Nginx in front, or set BIND_HOST=0.0.0.0)."
echo "Open the Board URL, click '家庭组管理 / Manage family', unlock with your Admin Key,"
echo "and generate agyfam://join?... invite codes for your family members."
