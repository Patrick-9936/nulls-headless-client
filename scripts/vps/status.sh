#!/bin/sh
# ~/nb-fleet/status.sh [--bots] — краткая сводка status.json; --bots печатает всех ботов.
BASE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
node -e '
const fs = require("fs");
const base = process.argv[1];
const showBots = process.argv.includes("--bots");
let s = {};
try { s = JSON.parse(fs.readFileSync(base + "/status.json", "utf8")); } catch {}
let pid = 0;
try { pid = Number(fs.readFileSync(base + "/fleet.pid", "utf8").trim()); } catch {}
let alive = false;
try { if (pid > 0) { process.kill(pid, 0); alive = true; } } catch {}
let supervisorPid = 0;
try { supervisorPid = Number(fs.readFileSync(base + "/supervisor.pid", "utf8").trim()); } catch {}
let supervisorAlive = false;
try { if (supervisorPid > 0) { process.kill(supervisorPid, 0); supervisorAlive = true; } } catch {}
const mb = (v) => (Number.isFinite(v) ? +(v / 1048576).toFixed(1) : null);
const out = {
  alive,
  supervisorAlive,
  pid,
  updatedAt: s.updatedAt || null,
  ageSec: s.updatedAt ? Math.round((Date.now() - Date.parse(s.updatedAt)) / 1000) : null,
  uptimeSec: s.uptimeSec ?? null,
  rssMb: mb(s.rssBytes),
  heapUsedMb: mb(s.heapUsedBytes),
  rssPerBotKb: s.rssPerBotBytes ? Math.round(s.rssPerBotBytes / 1024) : null,
  heapLimitMb: s.heapLimitMb ?? null,
  counts: s.counts || null,
  regions: s.regions || null,
  actions: s.actions || null,
};
console.log(JSON.stringify(out, null, 1));
const bots = Array.isArray(s.bots) ? s.bots : [];
if (showBots || (bots.length > 0 && bots.length <= 25)) {
  for (const b of bots) {
    console.log(`${String(b.index).padStart(5)} ${String(b.status).padEnd(10)} ${String(b.region || "-").padEnd(3)} ${b.name || ""}${b.error ? " | " + b.error : ""}`);
  }
} else if (bots.length > 25) {
  console.log(`(${bots.length} ботов; для списка: status.sh --bots)`);
}
' "$BASE" "$@"
