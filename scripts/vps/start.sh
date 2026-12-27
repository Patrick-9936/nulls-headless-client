#!/bin/sh
# ~/nb-fleet/start.sh [доп. флаги fleet-run.js...]
# Запуск флота в фоне под супервизором. Пример:
#   HEAP_MB=96 ./start.sh --region mix --proxy-pool "$PWD/proxies.json" \
#     --connect-concurrency 6 --stagger-ms 500 --status-interval-ms 5000
BASE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$BASE" || exit 1
alive() { [ -f "$1" ] && kill -0 "$(cat "$1" 2>/dev/null)" 2>/dev/null; }
if alive "$BASE/supervisor.pid"; then echo "Уже запущено: supervisor $(cat "$BASE/supervisor.pid")"; exit 0; fi
if alive "$BASE/fleet.pid"; then echo "Уже запущено: fleet-run $(cat "$BASE/fleet.pid")"; exit 0; fi
rm -f "$BASE/supervisor.pid" "$BASE/fleet.pid"
mkdir -p "$BASE/accounts" "$BASE/logs"
# console.log — только аварийный stderr/stdout; при старте обрезаем, если разросся.
if [ -f "$BASE/logs/console.log" ] && [ "$(wc -c < "$BASE/logs/console.log")" -gt 262144 ]; then
  : > "$BASE/logs/console.log"
fi
HEAP_MB=${HEAP_MB:-96}
export HEAP_MB
nohup setsid "$BASE/supervise.sh" "$@" >/dev/null 2>&1 &
echo "Запуск fleet-run через supervise.sh (HEAP_MB=$HEAP_MB)..."
i=0
while [ "$i" -lt 20 ]; do
  if [ -f "$BASE/status.json" ] && alive "$BASE/fleet.pid"; then break; fi
  sleep 0.5
  i=$((i + 1))
done
"$BASE/status.sh"
