#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

# Start the Google Flow Browser MCP server on macOS and Linux.

log()  { echo "[$(date '+%Y-%m-%dT%H:%M:%S')] INFO  $*" >&2; }
warn() { echo "[$(date '+%Y-%m-%dT%H:%M:%S')] WARN  $*" >&2; }
die()  { echo "[$(date '+%Y-%m-%dT%H:%M:%S')] ERROR $*" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CONFIG_PATH="$PROJECT_DIR/config/flow.config.json"

# --- Check Node.js ---
command -v node >/dev/null 2>&1 || die "Node.js is required but was not found in PATH."
log "Using Node.js: $(command -v node) ($(node --version))"

# --- Check CDP port ---
# Print the first of the given keys set in flow.config.json. The value is only
# ever printed, never evaluated as shell code.
cfg_get() {
  CONFIG_PATH="$CONFIG_PATH" node -e '
    const cfg = JSON.parse(require("fs").readFileSync(process.env.CONFIG_PATH, "utf8"));
    const key = process.argv.slice(1).find((k) => cfg[k]);
    if (key) process.stdout.write(String(cfg[key]));
  ' "$@" 2>/dev/null || true
}

CDP_PORT=9222
if [[ -f "$CONFIG_PATH" ]]; then
  CDP_PORT="$(cfg_get cdpPort)"; CDP_PORT="${CDP_PORT:-9222}"
fi

[[ "$CDP_PORT" =~ ^[0-9]{1,5}$ ]] || die "cdpPort in $CONFIG_PATH must be a port number."

if ! curl -s "http://127.0.0.1:$CDP_PORT/json/version" >/dev/null 2>&1; then
  warn "CDP port $CDP_PORT not responding — Chrome might not be running."
  warn "Run scripts/start-browser.sh first, or the MCP server will try to launch Chrome automatically."
fi

log "Starting Google Flow Browser MCP server..."
cd "$PROJECT_DIR"
exec node src/index.js
