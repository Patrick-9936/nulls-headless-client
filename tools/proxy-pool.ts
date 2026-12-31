#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// Harvest + validate free proxies for the Nulls fleet.
//
//   node tools/proxy-pool.js once [options]   one cycle, writes .runtime/proxies.json
//   node tools/proxy-pool.js run [options]    foreground loop every --interval seconds
//   node tools/proxy-pool.js start [options]  detached background loop (pid + log file)
//   node tools/proxy-pool.js stop|status|refresh
//   node tools/proxy-pool.js merge --input FILE --input FILE [--output FILE]
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const Pool = require('../lib/ProxyPool');

const ROOT_DEFAULT = path.resolve(__dirname, '..');
const HELP = [
  'proxy-pool — self-healing proxy pool (harvest, TCP check, game ClientHello/ServerHello check)',
  '',
  '  node tools/proxy-pool.js once   [options]',
  '  node tools/proxy-pool.js run    [options]     foreground loop, rescan every --interval',
  '  node tools/proxy-pool.js start  [options]     detached background loop',
  '  node tools/proxy-pool.js stop | status | refresh',
  '  node tools/proxy-pool.js merge --input FILE [--input FILE ...] [--output FILE] [--max-age SEC]',
  '',
  'Options:',
  '  --root DIR              deployment root (config.json + client-license.bin); default repo root',
  '  --output FILE           pool file, default .runtime/proxies.json (relative to root)',
  '  --previous-file FILE    existing pool to recheck first (default: --output)',
  '  --interval SEC          seconds between cycles in run/start (default 900)',
  '  --concurrency N         parallel TCP checks (default 150, max 300)',
  '  --game-concurrency N    parallel game hello checks (default 60, max 200)',
  '  --tcp-timeout MS        TCP connect timeout (default 2500)',
  '  --game-timeout MS       full ClientHello->ServerHello timeout (default 7000)',
  '  --candidates N          max unique candidates per cycle (default 4000)',
  '  --limit N               max valid proxies kept (default 1000)',
  '  --download-concurrency N parallel list downloads (default 12)',
  '  --per-source N          max entries kept from one source list (default 1500)',
  '  --source-timeout MS     per-source download timeout (default 15000)',
  '  --budget-ms MS          validation budget per cycle (default 360000)',
  '  --shard I/T             validate only shard I of T (e.g. 0/2), for splitting boxes',
  '  --fresh                 do not recheck previous pool first (default: recheck)',
  '  --sources FILE          JSON array [{name, protocol, url}] instead of builtin 57 sources',
  '  --max-age SEC           merge: drop entries older than SEC (default 3600)',
  '  --input FILE            merge: input pool file (repeatable)',
  '  --json                  one JSON line on stdout (once/merge/status)',
  '  --quiet                 suppress per-cycle log lines (once/run)',
  '  -h, --help',
  '',
  'Env: NULLS_PROXY_POOL (client pool path), NULLS_PROXY_RETRIES, NULLS_PROXY_BAD_MS.',
].join('\n');

function parseArgs(argv) {
  const options = { input: [], json: false, fresh: false, quiet: false, help: false };
  const numbers = new Set([
    'interval',
    'concurrency',
    'game-concurrency',
    'tcp-timeout',
    'game-timeout',
    'candidates',
    'limit',
    'download-concurrency',
    'per-source',
    'source-timeout',
    'budget-ms',
    'max-age',
  ]);
  const keys = {
    root: 'root',
    output: 'output',
    'previous-file': 'previousFile',
    interval: 'interval',
    concurrency: 'concurrency',
    'game-concurrency': 'gameConcurrency',
    'tcp-timeout': 'tcpTimeout',
    'game-timeout': 'gameTimeout',
    candidates: 'candidates',
    limit: 'limit',
    'download-concurrency': 'downloadConcurrency',
    'per-source': 'perSource',
    'source-timeout': 'sourceTimeout',
    'budget-ms': 'budgetMs',
    'max-age': 'maxAge',
    sources: 'sourcesFile',
    shard: 'shard',
  };
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--')) throw new Error(`Unexpected argument: ${item}`);
    const [raw, ...inline] = item.slice(2).split('=');
    const inlineValue = inline.length ? inline.join('=') : undefined;
    const value = () => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) throw new Error(`--${raw} needs a value`);
      return next;
    };
    const bool = () => (inlineValue === undefined ? true : !['false', '0', 'no', 'off'].includes(inlineValue.toLowerCase()));
    if (raw === 'json') options.json = bool();
    else if (raw === 'fresh') options.fresh = bool();
    else if (raw === 'quiet') options.quiet = bool();
    else if (raw === 'help' || raw === 'h') options.help = true;
    else if (raw === 'input') options.input.push(value());
    else if (numbers.has(raw)) {
      const parsed = Number(value());
      if (!Number.isFinite(parsed)) throw new Error(`--${raw}: number expected`);
      options[keys[raw]] = parsed;
    } else if (keys[raw]) options[keys[raw]] = value();
    else throw new Error(`Unknown flag --${raw}`);
  }
  return options;
}

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

function parseShard(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d+)\/(\d+)$/);
  if (!m) throw new Error('--shard must look like 0/2');
  const index = Number(m[1]),
    total = Number(m[2]);
  if (!Number.isInteger(total) || total < 1 || total > 16 || index < 0 || index >= total)
    throw new Error('--shard index must be 0 <= I < T and T <= 16');
  return { index, total };
}

function loadSourcesFile(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('--sources file must contain a JSON array');
  return parsed
    .filter((item) => item && item.enabled !== false && item.url)
    .map((item, index) => ({
      name: String(item.name || `custom-${index}`),
      protocol: item.protocol === 'http' ? 'http' : 'socks5',
      url: String(item.url),
    }));
}

function runtimePaths(root) {
  const dir = path.join(root, '.runtime');
  return {
    dir,
    pid: path.join(dir, 'proxy-pool.pid'),
    log: path.join(dir, 'proxy-pool.log'),
    status: path.join(dir, 'proxy-pool-status.json'),
  };
}

function ownedPid(pidFile) {
  let text;
  try {
    text = fs.readFileSync(pidFile, 'utf8').trim();
  } catch {
    return null;
  }
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    if (!cmdline.includes('proxy-pool.js')) return null;
    return pid;
  } catch {
    return null;
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeStatus(paths, patch) {
  const previous = readJson(paths.status, {});
  const next = { ...previous, ...patch, updatedAt: new Date().toISOString() };
  Pool.atomicWrite(paths.status, JSON.stringify(next, null, 2) + '\n');
  return next;
}

function buildCycleOptions(options, root, cycle) {
  const output = path.resolve(root, options.output || Pool.POOL_REL);
  const previousFile = options.previousFile ? path.resolve(root, options.previousFile) : output;
  const shard = parseShard(options.shard);
  const tcpConcurrency = Math.floor(clamp(options.concurrency, 1, 300, 150));
  const gameConcurrency = Math.floor(clamp(options.gameConcurrency, 1, 200, Math.min(60, tcpConcurrency)));
  const cycleOptions = {
    root,
    output,
    previousFile,
    intervalSeconds: clamp(options.interval, 30, 86400, 900),
    sources: options.sourcesFile ? loadSourcesFile(path.resolve(root, options.sourcesFile)) : undefined,
    maxCandidates: Math.floor(clamp(options.candidates, 1, Pool.MAX_CANDIDATES, 4000)),
    maxValid: Math.floor(clamp(options.limit, 1, Pool.MAX_VALID, 1000)),
    downloadConcurrency: Math.floor(clamp(options.downloadConcurrency, 1, 32, 12)),
    perSource: Math.floor(clamp(options.perSource, 50, 10000, 1500)),
    sourceTimeoutMs: Math.floor(clamp(options.sourceTimeout, 1000, 120000, 15000)),
    tcpConcurrency,
    gameConcurrency,
    tcpTimeoutMs: Math.floor(clamp(options.tcpTimeout, 500, 30000, 2500)),
    gameTimeoutMs: Math.floor(clamp(options.gameTimeout, 1000, 60000, 7000)),
    budgetMs: Math.floor(clamp(options.budgetMs, 5000, 3600000, Pool.BUDGET_MS)),
    shard,
    skipPrevious: !!options.fresh,
    cycle,
  };
  return { cycleOptions, output, shard };
}

function summaryFromPayload(payload, output) {
  const stats = payload.stats;
  return {
    checkedAt: payload.checkedAt,
    node: payload.node,
    output,
    cycle: stats.cycle,
    durationMs: stats.durationMs,
    sources: stats.sources,
    sourcesOk: stats.sourcesOk,
    rawEntries: stats.rawEntries,
    harvested: stats.uniqueCandidates,
    tcpChecked: stats.tcpChecked,
    tcpAlive: stats.tcpAlive,
    gameChecked: stats.gameChecked,
    gameValid: stats.gameValid,
    poolSize: stats.poolSize,
    previousPool: stats.previousPool,
    previousAlive: stats.previousAlive,
    shard: stats.shard,
    budgetExceeded: stats.budgetExceeded,
  };
}

async function executeCycle(options, root, paths, cycle, emit) {
  const { cycleOptions, output } = buildCycleOptions(options, root, cycle);
  const startedAt = Date.now();
  const log = (line) => {
    if (!options.quiet) emit(`${new Date().toISOString()} [cycle ${cycle}] ${line}`);
  };
  const result = await Pool.runCycle({ ...cycleOptions, log });
  Pool.writePool(output, result.payload);
  const summary = summaryFromPayload(result.payload, output);
  const durationMs = Date.now() - startedAt;
  const line =
    `${new Date().toISOString()} cycle=${cycle} sources=${summary.sourcesOk}/${summary.sources}` +
    ` raw=${summary.rawEntries} unique=${summary.harvested} tcp=${summary.tcpAlive}/${summary.tcpChecked}` +
    ` game=${summary.gameValid}/${summary.gameChecked} pool=${summary.poolSize} (${(durationMs / 1000).toFixed(1)}s)`;
  const status = writeStatus(paths, {
    running: true,
    busy: false,
    node: os.hostname(),
    root,
    output,
    intervalSeconds: cycleOptions.intervalSeconds,
    concurrency: cycleOptions.tcpConcurrency,
    gameConcurrency: cycleOptions.gameConcurrency,
    lastCycle: summary,
    lastError: null,
    lastSuccessAt: summary.checkedAt,
    consecutiveErrors: 0,
    history: [
      ...((readJson(paths.status, {}).history || []).slice(-19)),
      {
        at: summary.checkedAt,
        cycle,
        harvested: summary.harvested,
        tcpAlive: summary.tcpAlive,
        gameValid: summary.gameValid,
        poolSize: summary.poolSize,
        durationMs,
      },
    ],
  });
  return { summary, line, status };
}

async function runLoop(options, root, paths, foreground = true) {
  const existing = ownedPid(paths.pid);
  if (existing && existing !== process.pid) throw new Error(`proxy-pool already running (PID ${existing})`);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.pid, String(process.pid), { mode: 0o600 });
  const emit = foreground
    ? (line) => process.stdout.write(line + '\n')
    : () => {};
  if (options.json && !foreground) options.json = false;
  let stopping = false;
  let timer = null;
  let pending = false;
  let wake = null;
  const requestStop = () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    if (wake) wake();
  };
  const requestRefresh = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      if (wake) wake();
    } else pending = true;
  };
  process.once('SIGTERM', requestStop);
  process.once('SIGINT', requestStop);
  process.on('SIGUSR2', requestRefresh);
  const { cycleOptions } = buildCycleOptions(options, root, 0);
  let cycle = readJson(paths.status, {}).lastCycle?.cycle || 0;
  let errors = 0;
  let lastError = null;
  writeStatus(paths, {
    pid: process.pid,
    running: true,
    busy: false,
    node: os.hostname(),
    root,
    output: cycleOptions.output,
    intervalSeconds: cycleOptions.intervalSeconds,
    concurrency: cycleOptions.tcpConcurrency,
    gameConcurrency: cycleOptions.gameConcurrency,
    error: null,
  });
  while (!stopping) {
    cycle++;
    writeStatus(paths, { pid: process.pid, running: true, busy: true });
    try {
      const { summary, line } = await executeCycle(options, root, paths, cycle, emit);
      errors = 0;
      lastError = null;
      if (options.json) process.stdout.write(JSON.stringify({ ok: true, ...summary }) + '\n');
      else emit(line);
    } catch (error) {
      errors++;
      lastError = (error && error.message) || String(error);
      const line = `${new Date().toISOString()} [cycle ${cycle}] failed: ${lastError}`;
      if (options.json) process.stdout.write(JSON.stringify({ ok: false, error: lastError }) + '\n');
      else emit(line);
      writeStatus(paths, {
        pid: process.pid,
        running: true,
        busy: false,
        lastError,
        consecutiveErrors: errors,
        error: lastError,
      });
    }
    if (stopping) break;
    const runNow = pending;
    pending = false;
    if (runNow) continue;
    const delayMs = lastError ? Math.min(60000, cycleOptions.intervalSeconds * 1000) : cycleOptions.intervalSeconds * 1000;
    await new Promise((resolve) => {
      wake = resolve;
      timer = setTimeout(() => {
        timer = null;
        resolve();
      }, delayMs);
    });
    wake = null;
  }
  writeStatus(paths, { pid: null, running: false, busy: false });
  try {
    if (ownedPid(paths.pid) === process.pid) fs.unlinkSync(paths.pid);
  } catch {}
}

function rotateLog(file, maxBytes = 1024 * 1024, keep = 2) {
  try {
    const stat = fs.statSync(file);
    if (stat.size < maxBytes) return false;
  } catch {
    return false;
  }
  try {
    fs.rmSync(`${file}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i--) {
      try {
        fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      } catch (error) {
        if (error.code !== 'ENOENT') return false;
      }
    }
    fs.renameSync(file, `${file}.1`);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) {
    process.stdout.write(HELP + '\n');
    return;
  }
  const command = argv[0].startsWith('--') ? 'help' : argv[0];
  const rest = argv.slice(1);
  let options;
  try {
    options = parseArgs(rest);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(HELP + '\n');
    return;
  }
  if (!['once', 'run', 'start', 'stop', 'status', 'refresh', 'merge'].includes(command)) {
    process.stderr.write(`Unknown command: ${command}\n${HELP}\n`);
    process.exitCode = 2;
    return;
  }
  const root = path.resolve(options.root || ROOT_DEFAULT);
  const paths = runtimePaths(root);
  fs.mkdirSync(paths.dir, { recursive: true });

  if (command === 'once') {
    const { status, summary } = await executeCycle(options, root, paths, (readJson(paths.status, {}).lastCycle?.cycle || 0) + 1, (line) => {
      if (!options.json) process.stdout.write(line + '\n');
    });
    if (options.json) process.stdout.write(JSON.stringify({ ok: true, ...summary }) + '\n');
    void status;
    return;
  }
  if (command === 'run') {
    await runLoop(options, root, paths, true);
    return;
  }
  if (command === 'start') {
    const pid = ownedPid(paths.pid);
    if (pid) throw new Error(`proxy-pool already running (PID ${pid})`);
    rotateLog(paths.log);
    const fd = fs.openSync(paths.log, 'a', 0o600);
    const child = spawn(process.execPath, ['--max-old-space-size=64', __filename, 'run', ...rest], {
      cwd: root,
      detached: true,
      stdio: ['ignore', fd, fd],
      env: process.env,
    });
    child.unref();
    fs.closeSync(fd);
    process.stdout.write(`proxy-pool started: PID ${child.pid} (log ${paths.log})\n`);
    return;
  }
  if (command === 'stop' || command === 'refresh') {
    const pid = ownedPid(paths.pid);
    if (!pid) {
      process.stdout.write('proxy-pool is not running\n');
      return;
    }
    process.kill(pid, command === 'stop' ? 'SIGTERM' : 'SIGUSR2');
    process.stdout.write(pid ? `Signal sent to PID ${pid}\n` : 'not running\n');
    return;
  }
  if (command === 'status') {
    const pid = ownedPid(paths.pid);
    const status = readJson(paths.status, {});
    const payload = { running: !!pid, pid: pid || null, ...status };
    if (options.json) process.stdout.write(JSON.stringify(payload) + '\n');
    else process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  if (command === 'merge') {
    if (!options.input.length) throw new Error('merge needs at least one --input FILE');
    const files = options.input.map((file) => path.resolve(root, file));
    const maxAgeMs = clamp(options.maxAge, 0, 7 * 24 * 3600, 3600) * 1000;
    const merged = Pool.mergePools(files, { maxAgeMs });
    const output = path.resolve(root, options.output || Pool.POOL_REL);
    const payload = {
      version: 1,
      checkedAt: merged.mergedAt,
      node: os.hostname(),
      merged: true,
      verification: Pool.VERIFICATION,
      inputs: merged.inputs,
      stats: {
        inputs: merged.inputs.length,
        inputTotal: merged.inputs.reduce((sum, item) => sum + item.total, 0),
        inputFresh: merged.inputs.reduce((sum, item) => sum + item.fresh, 0),
        poolSize: merged.proxies.length,
        maxAgeMs,
      },
      proxies: merged.proxies,
    };
    Pool.writePool(output, payload);
    const summary = {
      ok: true,
      output,
      checkedAt: payload.checkedAt,
      inputs: payload.inputs,
      poolSize: payload.stats.poolSize,
      inputTotal: payload.stats.inputTotal,
      inputFresh: payload.stats.inputFresh,
    };
    if (options.json) process.stdout.write(JSON.stringify(summary) + '\n');
    else {
      process.stdout.write(
        `${new Date().toISOString()} merged ${payload.inputs.map((item) => `${path.basename(item.file)}=${item.fresh}/${item.total}${item.node ? `@${item.node}` : ''}`).join(' + ')} -> ${payload.stats.poolSize} proxies (${output})\n`,
      );
    }
  }
}

main().catch((error) => {
  process.stderr.write(`${new Date().toISOString()} proxy-pool error: ${(error && error.message) || error}\n`);
  process.exitCode = 1;
});
