#!/bin/sh
# ~/nb-fleet/stop.sh — мягкая остановка флота (SIGTERM supervisor + fleet-run).
BASE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
alive() { [ -f "$1" ] && kill -0 "$(cat "$1" 2>/dev/null)" 2>/dev/null; }
if [ -f "$BASE/fleet.pid" ]; then
  p=$(cat "$BASE/fleet.pid" 2>/dev/null || true)
  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then kill -TERM "$p" 2>/dev/null && echo "SIGTERM fleet-run $p"; fi
fi
if [ -f "$BASE/supervisor.pid" ]; then
  p=$(cat "$BASE/supervisor.pid" 2>/dev/null || true)
  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then kill -TERM "$p" 2>/dev/null && echo "SIGTERM supervisor $p"; fi
fi
i=0
while [ "$i" -lt 30 ]; do
  if ! alive "$BASE/fleet.pid" && ! alive "$BASE/supervisor.pid"; then break; fi
  sleep 0.5
  i=$((i + 1))
done
if alive "$BASE/fleet.pid" || alive "$BASE/supervisor.pid"; then
  echo "Не остановилось за 15 с; отправляю SIGKILL"
  if alive "$BASE/fleet.pid"; then kill -KILL "$(cat "$BASE/fleet.pid")" 2>/dev/null; fi
  if alive "$BASE/supervisor.pid"; then kill -KILL "$(cat "$BASE/supervisor.pid")" 2>/dev/null; fi
  rm -f "$BASE/fleet.pid" "$BASE/supervisor.pid"
else
  echo "Остановлено"
fi
