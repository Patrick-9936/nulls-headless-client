'use strict';
// Client-side proxy pool rotation: sticky (hash) selection per account,
// score ordering, and a small sidecar of recently failed proxies.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Proxy = require('../utils/ProxyConnect');

const DEFAULT_BAD_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_BAD_COOLDOWN_MS = 30 * 60 * 1000;

function badFileFor(poolFile) {
  return path.join(path.dirname(poolFile), 'proxy-bad.json');
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function pruneBad(bad, now = Date.now()) {
  const out = {};
  if (!bad || typeof bad !== 'object' || Array.isArray(bad)) return out;
  for (const [url, item] of Object.entries(bad)) {
    if (item && Number(item.until) > now) out[url] = item;
  }
  return out;
}

function loadBad(poolFile, now = Date.now()) {
  if (!poolFile) return {};
  return pruneBad(readJson(badFileFor(poolFile), {}), now);
}

function markBad(poolFile, url, { error = '', cooldownMs = DEFAULT_BAD_COOLDOWN_MS, now = Date.now() } = {}) {
  if (!poolFile || !url) return null;
  const file = badFileFor(poolFile);
  const bad = pruneBad(readJson(file, {}), now);
  const previous = bad[url] || { failures: 0 };
  const failures = (Number(previous.failures) || 0) + 1;
  const base = Math.max(1000, Number(cooldownMs) || DEFAULT_BAD_COOLDOWN_MS);
  const ttl = Math.min(MAX_BAD_COOLDOWN_MS, base * Math.min(failures, 4));
  const record = {
    until: now + ttl,
    failures,
    error: String(error || '').slice(0, 200),
    at: new Date(now).toISOString(),
  };
  bad[url] = record;
  try {
    // Merge with a fresh read just before writing: two processes marking different
    // proxies bad concurrently used to overwrite each other's entry.
    const fresh = pruneBad(readJson(file, {}), now);
    for (const [key, value] of Object.entries(fresh)) {
      if (key === url) continue;
      if (!bad[key] || Number(value.until) > Number(bad[key].until)) bad[key] = value;
    }
    writeJsonAtomic(file, bad);
  } catch {}
  return record;
}

function markGood(poolFile, url) {
  if (!poolFile || !url) return false;
  const file = badFileFor(poolFile);
  let bad;
  try {
    bad = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
  if (!bad || typeof bad !== 'object' || !bad[url]) return false;
  delete bad[url];
  try {
    writeJsonAtomic(file, bad);
  } catch {}
  return true;
}

// Returns entries sorted by score desc. Accepts the pool format written by
// tools/proxy-pool.js ({proxies:[{url,score,...}]}), proxy-watch.js
// ({proxies:["socks5://..."]}) and bare arrays of either strings or objects.
function loadPoolEntries(poolFile, { now = Date.now() } = {}) {
  const raw = JSON.parse(fs.readFileSync(poolFile, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw && raw.proxies;
  if (!Array.isArray(list)) {
    const error = new Error('Proxy pool must contain a proxies array');
    error.code = 'PROXY_POOL_INVALID';
    throw error;
  }
  const bad = loadBad(poolFile, now);
  const entries = [];
  const seen = new Set();
  for (const item of list) {
    const url = typeof item === 'string' ? item : item && typeof item.url === 'string' ? item.url : null;
    if (!url || seen.has(url)) continue;
    let proxy;
    try {
      proxy = Proxy.parseProxy(typeof item === 'string' ? item : item);
    } catch {
      continue;
    }
    seen.add(url);
    entries.push({
      url,
      proxy,
      score: Number.isFinite(item && item.score) ? item.score : 0,
      latencyMs: Number.isFinite(item && item.latencyMs) ? item.latencyMs : null,
      blockedUntil: bad[url] ? Number(bad[url].until) || 0 : 0,
      failures: bad[url] ? Number(bad[url].failures) || 0 : 0,
    });
  }
  entries.sort(
    (a, b) =>
      b.score - a.score ||
      (a.latencyMs ?? 1e9) - (b.latencyMs ?? 1e9) ||
      a.url.localeCompare(b.url),
  );
  return entries;
}

function accountHash(accountKey) {
  const digest = crypto.createHash('sha256').update(String(accountKey ?? '')).digest();
  return digest.readUInt32BE(0);
}

// Sticky pick: the same accountKey on the same pool starts at the same entry
// (hash mod pool size). On retry `attempt` advances past failed entries;
// recently bad proxies (sidecar cooldown) are skipped while alternatives exist.
function chooseProxy(entries, { accountKey = '', attempt = 0, tried = null, now = Date.now() } = {}) {
  const n = Array.isArray(entries) ? entries.length : 0;
  if (!n) return null;
  const start = accountHash(accountKey) % n;
  const offset = Number.isFinite(Number(attempt)) ? Math.max(0, Math.floor(Number(attempt))) : 0;
  const passes = tried ? [true, false] : [true];
  for (const skipTried of passes) {
    for (let step = 0; step < n; step++) {
      const entry = entries[(start + offset + step) % n];
      if (skipTried && tried && tried.has(entry.url)) continue;
      if (entry.blockedUntil > now) continue;
      return entry;
    }
  }
  return null;
}

module.exports = {
  DEFAULT_BAD_COOLDOWN_MS,
  MAX_BAD_COOLDOWN_MS,
  badFileFor,
  loadBad,
  markBad,
  markGood,
  loadPoolEntries,
  accountHash,
  chooseProxy,
};
