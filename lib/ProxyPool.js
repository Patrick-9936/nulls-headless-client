'use strict';
// Harvest + parallel validation + scoring for the proxy pool.
// Stage 1: direct TCP connect to proxy. Stage 2: the real game handshake
// (ModernClientHelloMessage -> ServerHello 20100) through the proxy.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const os = require('node:os');
const Sources = require('./ProxySources');
const { parseProxy, connectSocket } = require('../utils/ProxyConnect');

const POOL_REL = path.join('.runtime', 'proxies.json');
const VERIFICATION = 'TCP connect + ClientHello/ServerHello (20100) through proxy; no account login performed';
const MAX_CANDIDATES = 20000;
const MAX_VALID = 5000;
const BUDGET_MS = 6 * 60 * 1000;

// --- game handshake ---------------------------------------------------------
const configCache = new Map();
function loadGameConfig(root) {
  const resolved = path.resolve(root);
  const configPath = path.join(resolved, 'config.json');
  const stat = fs.statSync(configPath);
  const key = `${configPath}:${stat.mtimeMs}:${stat.size}`;
  const cached = configCache.get(key);
  if (cached) return cached;
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  require('../utils/NullsLicense').apply(config, resolved);
  const frame = buildHelloFrame(config);
  const value = { config, helloFrame: frame };
  configCache.clear();
  configCache.set(key, value);
  return value;
}

function buildHelloFrame(config) {
  const Hello = require('../Messaging/Messages/Client/ModernClientHelloMessage');
  const message = new Hello(config);
  message.encode();
  const body = Buffer.from(message.ByteStream.getBytes());
  const head = Buffer.alloc(7);
  head.writeUInt16BE(config.packetIds.clientHello);
  head.writeUIntBE(body.length, 2, 3);
  return Buffer.concat([head, body]);
}

function checkTcp(host, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok, reason = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const ms = Math.max(0, Math.round(Number(process.hrtime.bigint() - started) / 1e6));
      socket.destroy();
      resolve({ ok, ms: ok ? ms : null, reason });
    };
    const timer = setTimeout(() => finish(false, 'tcp timeout'), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', (error) => finish(false, error.code || error.message || 'tcp error'));
  });
}

// url=null performs a direct (no proxy) health check.
function checkHello(url, { config, helloFrame, timeoutMs = 7000 } = {}) {
  return new Promise((resolve) => {
    let proxy = null;
    if (url) {
      try {
        proxy = parseProxy(url);
      } catch (error) {
        return resolve({ ok: false, latencyMs: null, tunnelMs: null, reason: 'invalid proxy' });
      }
    }
    const socket = new net.Socket();
    let done = false;
    let buffer = Buffer.alloc(0);
    let tunnelMs = null;
    const started = process.hrtime.bigint();
    const elapsed = () => Math.max(0, Math.round(Number(process.hrtime.bigint() - started) / 1e6));
    const finish = (ok, extra = {}) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const latencyMs = ok ? elapsed() : null;
      socket.destroy();
      resolve({ ok, latencyMs, tunnelMs, reason: null, ...extra });
    };
    const timer = setTimeout(() => finish(false, { reason: 'timeout' }), timeoutMs);
    socket.on('error', (error) => finish(false, { reason: (error && error.message) || 'socket error' }));
    socket.on('close', () => finish(false, { reason: 'closed' }));
    // The data listener must be attached only after the proxy tunnel is ready:
    // while ProxyConnect negotiates SOCKS5/HTTP CONNECT the same socket receives
    // proxy handshake bytes that are not game packets.
    connectSocket(socket, { host: config.host, port: config.port, proxy }, () => {
      tunnelMs = elapsed();
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > 65536) return finish(false, { reason: 'oversized response' });
        if (buffer.length < 7) return;
        const length = buffer.readUIntBE(2, 3);
        if (length > 65536) return finish(false, { reason: 'invalid packet length' });
        if (buffer.length < length + 7) return;
        const type = buffer.readUInt16BE(0);
        // 20100 ServerHello: >=28 bytes, first int32 == 24 (same check as proxy-watch).
        const ok = type === config.packetIds.serverHello && length >= 28 && buffer.readUInt32BE(7) === 24;
        finish(ok, { reason: ok ? null : `unexpected packet ${type}` });
      });
      socket.write(helloFrame);
    });
  });
}

// --- scoring ----------------------------------------------------------------
// 70 pts speed (1000/(1000+latencyMs): 0ms=70, 500ms=46.7, 2s=23.3),
// 20 pts reliability (successes/(successes+failures)),
// 10 pts freshness (exp(-ageHours/6), 1.0 right after a successful check).
function computeScore({ latencyMs, successes = 0, failures = 0, lastSeen = Date.now() }) {
  const latency = Math.max(0, Number(latencyMs) || 0);
  const total = Math.max(0, Number(successes) || 0) + Math.max(0, Number(failures) || 0);
  const reliability = total > 0 ? Math.max(0, Number(successes) || 0) / total : 0;
  const seenMs = lastSeen instanceof Date ? lastSeen.getTime() : new Date(lastSeen).getTime();
  const ageHours = Number.isFinite(seenMs) ? Math.max(0, Date.now() - seenMs) / 3600000 : 24;
  const freshness = Math.exp(-ageHours / 6);
  const score = 70 / (1 + latency / 1000) + 20 * reliability + 10 * freshness;
  return Math.round(Math.max(0, Math.min(100, score)) * 100) / 100;
}

// --- pool files -------------------------------------------------------------
function normalizeEntry(item) {
  if (typeof item === 'string') {
    try {
      parseProxy(item);
      return { url: item };
    } catch {
      return null;
    }
  }
  if (!item || typeof item !== 'object' || typeof item.url !== 'string') return null;
  let proxy;
  try {
    proxy = parseProxy(item);
  } catch {
    return null;
  }
  const entry = { ...item };
  entry.url = item.url;
  entry.protocol ??= proxy.type;
  entry.host ??= proxy.host;
  entry.port ??= proxy.port;
  if (Number.isFinite(entry.tcpMs)) entry.tcpMs = Math.round(entry.tcpMs);
  if (Number.isFinite(entry.latencyMs)) entry.latencyMs = Math.round(entry.latencyMs);
  if (!Number.isFinite(entry.score) && Number.isFinite(entry.latencyMs)) entry.score = computeScore(entry);
  return entry;
}

function readPool(file) {
  if (!file) return { proxies: [], meta: null };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { proxies: [], meta: null };
    throw error;
  }
  const list = Array.isArray(raw) ? raw : raw && raw.proxies;
  const proxies = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const entry = normalizeEntry(item);
    if (!entry || seen.has(entry.url)) continue;
    seen.add(entry.url);
    proxies.push(entry);
  }
  return { proxies, meta: Array.isArray(raw) ? null : raw };
}

function atomicWrite(file, body, mode = 0o600) {
  const temporary = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temporary, body, { mode });
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {}
    throw error;
  }
}

function sortProxies(proxies) {
  return proxies.sort(
    (a, b) =>
      (Number(b.score) || 0) - (Number(a.score) || 0) ||
      (Number(a.latencyMs) || 1e9) - (Number(b.latencyMs) || 1e9) ||
      a.url.localeCompare(b.url),
  );
}

function writePool(file, payload) {
  const proxies = sortProxies(Array.isArray(payload.proxies) ? payload.proxies.slice() : []);
  const body = { ...payload, proxies };
  atomicWrite(file, JSON.stringify(body, null, 2) + '\n');
  const txt = file.replace(/\.json$/i, '') + (file.endsWith('.json') ? '.txt' : '.txt');
  atomicWrite(
    txt,
    proxies.map((entry) => entry.url).join('\n') + (proxies.length ? '\n' : ''),
  );
  return { file, txt, body };
}

// --- harvest ----------------------------------------------------------------
function mapLimit(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await worker(items[index], index);
    }
  });
  return Promise.all(runners);
}

async function fetchSource(source, { sourceTimeoutMs = 15000, maxBytes = 2 * 1024 * 1024, perSource = 1500 } = {}) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), sourceTimeoutMs);
  try {
    const data = await Sources.download(source, controller.signal, maxBytes);
    const list = Sources.parseText(data.text, source.protocol || 'socks5', { maxEntries: perSource });
    return { list, bytes: data.bytes, truncated: data.truncated };
  } finally {
    clearTimeout(deadline);
  }
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

async function harvest(options = {}) {
  const sources = Array.isArray(options.sources) && options.sources.length ? options.sources : Sources.sources;
  const downloadConcurrency = Math.max(1, Math.min(32, Number(options.downloadConcurrency) || 12));
  const maxCandidates = Math.max(1, Math.min(MAX_CANDIDATES, Number(options.maxCandidates) || 4000));
  const shard = options.shard || null;
  const previous = Array.isArray(options.previous) ? options.previous : [];
  const cycle = Number(options.cycle) || 0;
  const sourceStats = new Array(sources.length);
  const groups = [];
  const perSource = Math.max(50, Math.min(10000, Number(options.perSource) || 1500));
  await mapLimit(sources, downloadConcurrency, async (source, index) => {
    const started = Date.now();
    try {
      const fetched = await fetchSource(source, { ...options, perSource });
      sourceStats[index] = {
        name: source.name,
        protocol: source.protocol || 'socks5',
        entries: fetched.list.length,
        bytes: fetched.bytes,
        truncated: fetched.truncated,
        ms: Date.now() - started,
        error: null,
      };
      if (fetched.list.length) groups.push({ name: source.name, protocol: source.protocol || 'socks5', list: fetched.list });
    } catch (error) {
      sourceStats[index] = {
        name: source.name,
        protocol: source.protocol || 'socks5',
        entries: 0,
        bytes: 0,
        truncated: false,
        ms: Date.now() - started,
        error: error && error.name === 'AbortError' ? 'timeout' : (error && error.message) || String(error),
      };
    }
  });
  // Keep stable order: groups were pushed as downloads completed -> sort by source order.
  const order = new Map(sources.map((source, index) => [source.name, index]));
  groups.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));

  const rawEntries = sourceStats.reduce((sum, item) => sum + (item ? item.entries : 0), 0);
  const seen = new Set();
  const origins = new Map();
  const candidates = [];
  const target = shard ? maxCandidates * shard.total : maxCandidates;
  const want = (url) => !shard || fnv1a(url) % shard.total === shard.index;
  const add = (value, origin) => {
    const url = Sources.normalize(value);
    if (!url || seen.has(url) || !want(url)) return;
    seen.add(url);
    origins.set(url, origin);
    if (candidates.length < target) candidates.push(url);
  };
  for (const item of previous) add(item, 'pool:previous');
  let offset = 0;
  const maxLen = groups.reduce((max, group) => Math.max(max, group.list.length), 0);
  while (offset < maxLen && candidates.length < target) {
    for (const group of groups) {
      if (candidates.length >= target) break;
      if (offset >= group.list.length) continue;
      add(group.list[(offset + cycle * 37) % group.list.length], group.name);
    }
    offset++;
  }
  // Once the unique set is exhausted we still need to know whether more entries existed;
  // the round-robin above stops at maxLen, so candidates now holds all unique URLs up to target.
  return {
    candidates: candidates.slice(0, maxCandidates),
    uniqueAvailable: candidates.length,
    origins,
    rawEntries,
    sourceStats: sourceStats.filter(Boolean),
    sourcesOk: sourceStats.filter((item) => item && !item.error && item.entries > 0).length,
    groups: groups.length,
  };
}

// --- validate ---------------------------------------------------------------
function reasonsSummary(map) {
  return Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1]));
}

async function validate(candidates, options = {}) {
  const {
    config,
    helloFrame,
    tcpConcurrency = 150,
    gameConcurrency = 60,
    tcpTimeoutMs = 2500,
    gameTimeoutMs = 7000,
    budgetMs = BUDGET_MS,
    maxValid = MAX_VALID,
    onProgress = null,
  } = options;
  const started = Date.now();
  const deadline = started + Math.max(5000, budgetMs);
  const expired = () => Date.now() > deadline;

  // Stage 1: TCP connect to proxy host:port.
  const tcpAlive = [];
  const tcpReasons = {};
  let tcpChecked = 0;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, tcpConcurrency), Math.max(1, candidates.length)) }, async () => {
      while (cursor < candidates.length && !expired()) {
        const url = candidates[cursor++];
        let proxy;
        try {
          proxy = parseProxy(url);
        } catch {
          tcpChecked++;
          tcpReasons['invalid proxy'] = (tcpReasons['invalid proxy'] || 0) + 1;
          continue;
        }
        const result = await checkTcp(proxy.host, proxy.port, tcpTimeoutMs);
        tcpChecked++;
        if (result.ok) tcpAlive.push({ url, tcpMs: result.ms });
        else tcpReasons[result.reason || 'tcp failed'] = (tcpReasons[result.reason || 'tcp failed'] || 0) + 1;
        if (onProgress && tcpChecked % 100 === 0) onProgress({ stage: 'tcp', checked: tcpChecked, total: candidates.length, alive: tcpAlive.length });
      }
    }),
  );
  const tcpTruncated = cursor < candidates.length;

  // Stage 2: full ClientHello -> ServerHello through each TCP survivor.
  const gameReasons = {};
  const valid = [];
  let gameChecked = 0;
  cursor = 0;
  const gameLimit = Math.min(Math.max(1, gameConcurrency), tcpAlive.length || 1);
  await Promise.all(
    Array.from({ length: gameLimit }, async () => {
      while (cursor < tcpAlive.length && !expired() && valid.length < maxValid) {
        const item = tcpAlive[cursor++];
        const result = await checkHello(item.url, { config, helloFrame, timeoutMs: gameTimeoutMs });
        gameChecked++;
        if (result.ok) valid.push({ url: item.url, tcpMs: item.tcpMs, latencyMs: result.latencyMs, tunnelMs: result.tunnelMs });
        else gameReasons[result.reason || 'game failed'] = (gameReasons[result.reason || 'game failed'] || 0) + 1;
        if (onProgress && gameChecked % 25 === 0)
          onProgress({ stage: 'game', checked: gameChecked, total: tcpAlive.length, valid: valid.length });
      }
    }),
  );
  const gameTruncated = cursor < tcpAlive.length;
  return {
    tcpChecked,
    tcpAlive: tcpAlive.length,
    tcpTruncated,
    gameChecked,
    valid,
    gameTruncated,
    tcpReasons: reasonsSummary(tcpReasons),
    gameReasons: reasonsSummary(gameReasons),
    elapsedMs: Date.now() - started,
    budgetExceeded: expired(),
  };
}

// --- one cycle --------------------------------------------------------------
function buildEntry(result, previous, nowIso) {
  const proxy = parseProxy(result.url);
  const successes = Math.max(0, Number(previous && previous.successes) || 0) + 1;
  const failures = Math.max(0, Number(previous && previous.failures) || 0);
  const entry = {
    url: result.url,
    protocol: proxy.type,
    host: proxy.host,
    port: proxy.port,
    tcpMs: result.tcpMs,
    latencyMs: result.latencyMs,
    tunnelMs: result.tunnelMs ?? null,
    score: 0,
    successes,
    failures,
    firstSeen: (previous && previous.firstSeen) || nowIso,
    lastSeen: nowIso,
  };
  entry.score = computeScore(entry);
  return entry;
}

async function runCycle(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const output = path.resolve(root, options.output || POOL_REL);
  const previousFile = options.previousFile ? path.resolve(root, options.previousFile) : output;
  const cycle = Number(options.cycle) || 0;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const startedAt = Date.now();

  const { config, helloFrame } = loadGameConfig(root);
  // Direct health check. Some cloud boxes cannot reach the game server directly
  // (IP filtering / egress block) while proxies still can, so a failed direct
  // check is advisory: the cycle continues through proxies. If direct failed and
  // no candidate even passes TCP, keep the old pool instead of wiping it.
  const direct = process.env.NULLS_NO_DIRECT === '1'
    ? { ok: false, reason: 'skipped (NULLS_NO_DIRECT=1)' }
    : await checkHello(null, { config, helloFrame, timeoutMs: Math.max(5000, Number(options.directTimeoutMs) || 8000) });
  if (direct.ok) log(`direct hello ${direct.latencyMs}ms ok`);
  else log(`direct hello failed (${direct.reason}); continuing via proxies`);

  const previousPool = options.skipPrevious ? { proxies: [] } : readPool(previousFile);
  const previousMeta = new Map(previousPool.proxies.map((entry) => [entry.url, entry]));
  const previousUrls = previousPool.proxies.map((entry) => entry.url);

  const sources = Array.isArray(options.sources) && options.sources.length ? options.sources : Sources.sources;
  const harvested = await harvest({
    sources,
    previous: previousUrls,
    maxCandidates: options.maxCandidates,
    downloadConcurrency: options.downloadConcurrency,
    sourceTimeoutMs: options.sourceTimeoutMs,
    maxBytes: options.maxBytes,
    perSource: options.perSource,
    cycle,
    shard: options.shard || null,
  });
  log(
    `harvest sources=${harvested.sourcesOk}/${harvested.sourceStats.length} raw=${harvested.rawEntries} unique=${harvested.candidates.length}`,
  );
  if (!harvested.candidates.length) throw new Error('no proxy candidates harvested');

  const validation = await validate(harvested.candidates, {
    config,
    helloFrame,
    tcpConcurrency: options.tcpConcurrency,
    gameConcurrency: options.gameConcurrency,
    tcpTimeoutMs: options.tcpTimeoutMs,
    gameTimeoutMs: options.gameTimeoutMs,
    budgetMs: options.budgetMs,
    maxValid: options.maxValid,
    onProgress: options.onProgress,
  });
  log(
    `validate tcp=${validation.tcpAlive}/${validation.tcpChecked} game=${validation.valid.length}/${validation.gameChecked}` +
      (validation.budgetExceeded ? ' (budget exceeded)' : ''),
  );
  if (!direct.ok && validation.tcpAlive === 0 && previousUrls.length) {
    throw new Error('no TCP-alive candidates and direct check failed; keeping previous pool');
  }
  // A transient harvest/validation failure (all handshakes failed or budget expired
  // before any valid proxy) must not wipe a working pool and strand running bots.
  if (previousUrls.length && validation.valid.length === 0) {
    throw new Error(
      `no valid proxies this cycle (tcp ${validation.tcpAlive}/${validation.tcpChecked}, ` +
        `game 0/${validation.gameChecked}${validation.budgetExceeded ? ', budget exceeded' : ''}); keeping previous pool`,
    );
  }

  const endedAt = new Date();
  const nowIso = endedAt.toISOString();
  const entries = validation.valid.map((result) => buildEntry(result, previousMeta.get(result.url), nowIso));
  sortProxies(entries);
  const previousAlive = entries.filter((entry) => previousMeta.has(entry.url)).length;

  const payload = {
    version: 1,
    checkedAt: nowIso,
    node: os.hostname(),
    verification: VERIFICATION,
    target: {
      host: config.host,
      port: config.port,
      appBinaryVersion: config.appBinaryVersion,
      binary: `${config.major}.${config.minor}.${config.build}`,
    },
    stats: {
      cycle,
      durationMs: endedAt.getTime() - startedAt,
      sources: harvested.sourceStats.length,
      sourcesOk: harvested.sourcesOk,
      rawEntries: harvested.rawEntries,
      uniqueCandidates: harvested.candidates.length,
      previousPool: previousUrls.length,
      previousAlive,
      shard: options.shard ? `${options.shard.index}/${options.shard.total}` : null,
      tcpChecked: validation.tcpChecked,
      tcpAlive: validation.tcpAlive,
      tcpTruncated: validation.tcpTruncated,
      gameChecked: validation.gameChecked,
      gameValid: validation.valid.length,
      gameTruncated: validation.gameTruncated,
      poolSize: entries.length,
      directMs: direct.ok ? direct.latencyMs : null,
      directOk: direct.ok,
      directReason: direct.reason || null,
      validationMs: validation.elapsedMs,
      budgetExceeded: validation.budgetExceeded,
      tcpReasons: validation.tcpReasons,
      gameReasons: validation.gameReasons,
      sourceStats: harvested.sourceStats.map((item) => ({
        name: item.name,
        protocol: item.protocol,
        entries: item.entries,
        bytes: item.bytes,
        truncated: item.truncated,
        ms: item.ms,
        error: item.error,
      })),
    },
    proxies: entries,
  };
  return {
    payload,
    output,
    directMs: direct.latencyMs,
    harvested: harvested.candidates.length,
    tcpAlive: validation.tcpAlive,
    gameValid: validation.valid.length,
  };
}

// --- merge ------------------------------------------------------------------
function mergePools(files, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const maxAgeMs = options.maxAgeMs === undefined ? 60 * 60 * 1000 : Math.max(0, Number(options.maxAgeMs) || 0);
  const merged = new Map();
  const inputs = [];
  for (const file of files) {
    const resolved = path.resolve(file);
    const pool = readPool(resolved);
    const checkedAtMs = pool.meta && pool.meta.checkedAt ? Date.parse(pool.meta.checkedAt) : NaN;
    let fresh = 0;
    for (const entry of pool.proxies) {
      const seenMs = entry.lastSeen ? Date.parse(entry.lastSeen) : checkedAtMs;
      if (maxAgeMs > 0) {
        if (!Number.isFinite(seenMs)) continue;
        if (now - seenMs > maxAgeMs) continue;
      }
      fresh++;
      const candidate = normalizeEntry(entry);
      if (!candidate) continue;
      candidate.lastSeen = Number.isFinite(seenMs) ? new Date(seenMs).toISOString() : entry.lastSeen || new Date(now).toISOString();
      candidate.score = computeScore(candidate);
      const existing = merged.get(candidate.url);
      if (
        !existing ||
        candidate.score > existing.score ||
        (candidate.score === existing.score && Date.parse(candidate.lastSeen) > Date.parse(existing.lastSeen))
      )
        merged.set(candidate.url, candidate);
    }
    inputs.push({
      file: resolved,
      node: pool.meta ? pool.meta.node || null : null,
      checkedAt: pool.meta ? pool.meta.checkedAt || null : null,
      total: pool.proxies.length,
      fresh,
    });
  }
  const proxies = sortProxies([...merged.values()]);
  return { proxies, inputs, mergedAt: new Date(now).toISOString() };
}

module.exports = {
  POOL_REL,
  VERIFICATION,
  MAX_CANDIDATES,
  MAX_VALID,
  BUDGET_MS,
  loadGameConfig,
  buildHelloFrame,
  checkTcp,
  checkHello,
  computeScore,
  normalizeEntry,
  readPool,
  writePool,
  atomicWrite,
  sortProxies,
  harvest,
  validate,
  runCycle,
  mergePools,
};
