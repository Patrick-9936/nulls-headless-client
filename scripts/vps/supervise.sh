#!/bin/sh
# ~/nb-fleet/supervise.sh — супервизор менеджера флота: перезапускает fleet-run после падения.
# Запускается из start.sh (nohup setsid), останавливается stop.sh (SIGTERM -> SIGTERM fleet-run).
BASE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$BASE" || exit 1
echo $$ > "$BASE/supervisor.pid"
HEAP_MB=${HEAP_MB:-96}
NODE_BIN=${NODE_BIN:-node}
CHILD=""
STOP=0
cleanup() {
  STOP=1
  if [ -n "$CHILD" ] && kill -0 "$CHILD" 2>/dev/null; then kill -TERM "$CHILD" 2>/dev/null; fi
  if [ -f "$BASE/fleet.pid" ]; then
    p=$(cat "$BASE/fleet.pid" 2>/dev/null || true)
    if [ -n "$p" ] && [ "$p" != "$CHILD" ] && kill -0 "$p" 2>/dev/null; then kill -TERM "$p" 2>/dev/null; fi
  fi
}
trap 'cleanup' TERM INT
mkdir -p "$BASE/logs" "$BASE/accounts"
while [ "$STOP" = 0 ]; do
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) supervisor: запуск fleet-run (heap ${HEAP_MB}MB)" >> "$BASE/logs/fleet.log"
  "$NODE_BIN" --max-old-space-size="$HEAP_MB" "$BASE/client/tools/fleet-run.js" \
    --accounts-dir "$BASE/accounts" \
    --logs-dir "$BASE/logs" \
    --status-file "$BASE/status.json" \
    --pid-file "$BASE/fleet.pid" \
    --manager-log "$BASE/logs/fleet.log" \
    "$@" >> "$BASE/logs/console.log" 2>&1 &
  CHILD=$!
  wait "$CHILD"
  code=$?
  CHILD=""
  if [ "$STOP" = 1 ]; then break; fi
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) supervisor: fleet-run завершился с кодом $code, перезапуск через 5 с" >> "$BASE/logs/fleet.log"
  sleep 5 &
  wait $!
done
rm -f "$BASE/supervisor.pid"
exit 0
