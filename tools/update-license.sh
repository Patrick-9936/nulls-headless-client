#!/usr/bin/env sh
# update-license.sh — cron-friendly wrapper around tools/update-license.js.
# Fetches the latest licence block from bs-apk-mirror only when the cached
# metadata is stale, writes client-license.bin atomically, logs to
# .runtime/update-license.log (override with NULLS_UPDATE_LOG).
#
# Termux cron example (crond, every day at 04:00):
#   0 4 * * * /path/to/client/tools/update-license.sh
# crontab (Linux/macOS):
#   0 4 * * * cd /path/to/client && sh tools/update-license.sh
#
# Exit code: 0 = fresh/updated/skipped offline, non-zero = real failure.
# Extra arguments are passed to update-license.js (e.g. --json, --timeout 10000).

set -u

DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
NODE_BIN=${NODE:-node}
LOG_FILE=${NULLS_UPDATE_LOG:-"$DIR/.runtime/update-license.log"}
LOG_DIR=$(dirname -- "$LOG_FILE")
mkdir -p "$LOG_DIR" 2>/dev/null || true

# Keep the log bounded (~500 lines) without relying on truncate -s.
if [ -f "$LOG_FILE" ]; then
  tail -n 500 "$LOG_FILE" > "$LOG_FILE.tmp.$$" 2>/dev/null &&
    mv "$LOG_FILE.tmp.$$" "$LOG_FILE" 2>/dev/null ||
    rm -f "$LOG_FILE.tmp.$$" 2>/dev/null
fi

cd "$DIR" || exit 1
STAMP=$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo '?')
OUT=$("$NODE_BIN" tools/update-license.js --write --if-stale "$@" 2>&1)
CODE=$?
{
  printf '%s\n' "[$STAMP] update-license.sh (exit $CODE)"
  if [ -n "$OUT" ]; then printf '%s\n' "$OUT"; fi
} >> "$LOG_FILE" 2>/dev/null || true
if [ -n "$OUT" ]; then printf '%s\n' "$OUT"; fi
exit "$CODE"
