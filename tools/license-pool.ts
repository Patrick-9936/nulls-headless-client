#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// license-pool.js — offline private pool of genuine Nulls APK licence blocks
// (APK Signing Block entry 0x544e3713).
//
// The block is minted server-side per full APK download and every opaque byte
// is authenticated (one flipped byte => LoginFailed error=8), so blocks cannot
// be generated offline. This tool only manages genuine blocks that were
// already harvested locally (e.g. extracted from a local APK) and rotates them
// through leases so a fleet does not share a single sidecar forever.
//
// Storage (default <root>/.runtime/license-pool, override --pool / env):
//   licenses/<sha256>.bin   exact genuine block bytes, mode 0600
//   meta.json               { schema: 1, entries: { <sha>: { ... } } }
//
// Offline only: no HTTP, no sockets, no fetch.
//
// Usage:
//   node tools/license-pool.js add --file client-license.bin --source local --json
//   node tools/license-pool.js add --apk base.apk --version 70.877 --json
//   node tools/license-pool.js list [--status available] [--json]
//   node tools/license-pool.js lease [--to account-1] [--ttl 86400] [--out .runtime/lease.bin] [--json]
//   node tools/license-pool.js release --sha <sha|prefix> [--json]
//   node tools/license-pool.js revoke --sha <sha|prefix> --reason "old version" [--json]
//   node tools/license-pool.js burn --sha <sha|prefix> --reason "LoginFailed error=8" [--json]
//   node tools/license-pool.js status [--json]
//   node tools/license-pool.js verify [--json]

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../utils/LicenseMint');

const ROOT = path.resolve(__dirname, '..');
const SCHEMA = 1;
const META_FILE = 'meta.json';
const LICENSES_DIR = 'licenses';
const LOCK_FILE = '.lock';
const LOCK_TIMEOUT_MS = 10000;
const LOCK_STALE_MS = 30000;
const DEFAULT_TTL_SEC = 86400;
const MAX_TTL_SEC = 366 * 86400;
const HISTORY_LIMIT = 25;
const STATUSES = ['available', 'leased', 'burned', 'revoked'];

const HELP = `Usage: node tools/license-pool.js <command> [options]

Commands:
  add      --file FILE | --apk APK [--source LABEL] [--version VER]
           add a genuine block file, or extract 0x544e3713 from a local APK
  list     [--status STATUS] [--json]
  lease    [--to NAME] [--ttl SEC] [--out FILE] [--json]
           atomically lease the least-recently-leased available block
  release  --sha SHA [--json]          return a leased block to available
  revoke   --sha SHA [--reason TEXT]   mark a block revoked (kept on disk)
  burn     --sha SHA [--reason TEXT]   mark a block rejected by the server
  status   [--json]                    counts by status
  verify   [--json]                    check files, sha256 and layout

Options:
  --pool DIR      pool directory (default <root>/.runtime/license-pool or $NULLS_LICENSE_POOL)
  --root DIR      project root for the default pool path (default repository root)
  --ttl SEC       lease TTL in seconds (default ${DEFAULT_TTL_SEC})
  --to NAME       lease owner label (default anonymous)
  --out FILE      with lease: also write the leased block to FILE (mode 0600)
  --reason TEXT   stored with burn/revoke
  --status NAME   with list: available|leased|burned|revoked
  --json          print one JSON object
  -h, --help      show this help

Exit codes: 0 ok, 1 not found / pool empty / verification failed, 2 bad arguments.`;

const nowIso = (ms) => new Date(ms).toISOString();

function parseArgs(argv) {
  const opts = { pool: process.env.NULLS_LICENSE_POOL || null, json: false, help: false };
  const valueFlags = {
    '--pool': 'pool',
    '--root': 'root',
    '--file': 'file',
    '--apk': 'apk',
    '--source': 'source',
    '--version': 'version',
    '--sha': 'sha',
    '--to': 'to',
    '--ttl': 'ttl',
    '--out': 'out',
    '--reason': 'reason',
    '--status': 'statusFilter',
  };
  let command = null;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      opts.help = true;
      continue;
    }
    if (raw === '--json') {
      opts.json = true;
      continue;
    }
    const eq = raw.indexOf('=');
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    if (valueFlags[flag]) {
      const value = eq >= 0 ? raw.slice(eq + 1) : argv[++i];
      if (value === undefined || value === '' || (eq < 0 && value.startsWith('--')))
        throw new Error(`missing value for ${flag}`);
      opts[valueFlags[flag]] = value;
      continue;
    }
    if (flag.startsWith('-')) throw new Error(`unknown option: ${raw}`);
    if (command === null) {
      command = raw;
      continue;
    }
    throw new Error(`unexpected argument: ${raw}`);
  }
  if (opts.ttl !== undefined) {
    const n = Number(opts.ttl);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > MAX_TTL_SEC)
      throw new Error(`--ttl must be an integer between 1 and ${MAX_TTL_SEC}`);
    opts.ttl = n;
  }
  if (opts.statusFilter !== undefined && !STATUSES.includes(opts.statusFilter))
    throw new Error(`--status must be one of: ${STATUSES.join(', ')}`);
  return { command, opts };
}

function poolDirOf(opts) {
  if (opts.pool) return path.resolve(opts.pool);
  const root = opts.root ? path.resolve(opts.root) : ROOT;
  return path.join(root, '.runtime', 'license-pool');
}

function poolPaths(poolDir) {
  return {
    dir: poolDir,
    meta: path.join(poolDir, META_FILE),
    licenses: path.join(poolDir, LICENSES_DIR),
    lock: path.join(poolDir, LOCK_FILE),
  };
}

function blobPath(paths, sha) {
  return path.join(paths.licenses, `${sha}.bin`);
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function acquireLock(paths) {
  fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  const start = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(paths.lock, 'wx', 0o600);
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: nowIso(Date.now()) }));
      } finally {
        fs.closeSync(fd);
      }
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const st = fs.statSync(paths.lock);
        stale = Date.now() - st.mtimeMs > LOCK_STALE_MS;
      } catch (statError) {
        if (statError.code === 'ENOENT') continue;
        throw statError;
      }
      if (stale) {
        try {
          fs.unlinkSync(paths.lock);
        } catch (unlinkError) {
          if (unlinkError.code !== 'ENOENT') throw unlinkError;
        }
        continue;
      }
      if (Date.now() - start > LOCK_TIMEOUT_MS)
        throw new Error(`pool is locked: ${paths.lock} (stale after ${LOCK_STALE_MS} ms)`);
      sleepSync(20);
    }
  }
}

function withLock(paths, fn) {
  acquireLock(paths);
  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(paths.lock);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function emptyMeta() {
  return { schema: SCHEMA, updatedAt: null, entries: {} };
}

function loadMeta(paths) {
  let text;
  try {
    text = fs.readFileSync(paths.meta, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyMeta();
    throw error;
  }
  let meta;
  try {
    meta = JSON.parse(text);
  } catch {
    throw new Error(`pool metadata is corrupt: ${paths.meta}`);
  }
  if (!meta || typeof meta !== 'object' || meta.schema !== SCHEMA || !meta.entries || typeof meta.entries !== 'object')
    throw new Error(`unsupported pool metadata in ${paths.meta}`);
  return meta;
}

function saveMeta(paths, meta) {
  meta.updatedAt = nowIso(Date.now());
  L.atomicWrite(paths.meta, Buffer.from(JSON.stringify(meta, null, 2) + '\n'));
}

function pushHistory(entry, event) {
  if (!Array.isArray(entry.history)) entry.history = [];
  entry.history.push(event);
  if (entry.history.length > HISTORY_LIMIT) entry.history.splice(0, entry.history.length - HISTORY_LIMIT);
}

function clearLease(entry) {
  delete entry.leaseId;
  delete entry.leasedTo;
  delete entry.leasedAt;
  delete entry.leaseExpiresAt;
}

// Expired leases return to available; a dead client must not lock a block forever.
function reapExpired(meta, nowMs) {
  let reaped = 0;
  for (const entry of Object.values(meta.entries)) {
    if (entry.status !== 'leased' || !entry.leaseExpiresAt) continue;
    const expires = Date.parse(entry.leaseExpiresAt);
    if (!Number.isFinite(expires) || expires > nowMs) continue;
    entry.status = 'available';
    clearLease(entry);
    pushHistory(entry, { at: nowIso(nowMs), action: 'lease-expired' });
    reaped++;
  }
  return reaped;
}

function resolveSha(meta, wanted) {
  const value = String(wanted || '').toLowerCase().replace(/\.bin$/, '');
  if (!/^[0-9a-f]{8,64}$/.test(value)) throw new Error('--sha must be a sha256 hex prefix of at least 8 characters');
  if (meta.entries[value]) return meta.entries[value];
  const matches = Object.keys(meta.entries).filter((sha) => sha.startsWith(value));
  if (matches.length === 1) return meta.entries[matches[0]];
  if (matches.length > 1) throw new Error(`--sha prefix ${value} is ambiguous (${matches.length} matches)`);
  throw new Error(`no pool entry for sha ${value}`);
}

function sortedEntries(meta) {
  return Object.values(meta.entries).sort((a, b) => {
    const t = String(a.addedAt || '').localeCompare(String(b.addedAt || ''));
    return t !== 0 ? t : a.sha.localeCompare(b.sha);
  });
}

// Lease order: never-leased first, then least recently leased (rotation).
function pickLeaseEntry(meta) {
  const available = Object.values(meta.entries).filter((entry) => entry.status === 'available');
  if (!available.length) return null;
  available.sort((a, b) => {
    const la = a.lastLeasedAt || '';
    const lb = b.lastLeasedAt || '';
    if (la !== lb) return la.localeCompare(lb);
    const aa = String(a.addedAt || '');
    const ab = String(b.addedAt || '');
    if (aa !== ab) return aa.localeCompare(ab);
    return a.sha.localeCompare(b.sha);
  });
  return available[0];
}

function readBlob(paths, sha) {
  const file = blobPath(paths, sha);
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`pool blob is missing: ${file}`);
    throw error;
  }
  const digest = L.sha256(buf);
  if (digest !== sha) throw new Error(`pool blob is corrupt: ${file} sha256 ${digest} != ${sha}`);
  return buf;
}

function makeEntry(buf, extra) {
  const layout = L.parseLayout(buf);
  const sha = L.sha256(buf);
  return {
    sha,
    size: buf.length,
    len1: layout.len1,
    len2: layout.len2,
    head: L.headHex(buf),
    status: 'available',
    addedAt: nowIso(Date.now()),
    source: extra.source || null,
    version: extra.version || null,
    apkSize: extra.apkSize || null,
    history: [{ at: nowIso(Date.now()), action: 'added', source: extra.source || null }],
  };
}

function cmdAdd(paths, opts) {
  if (!!opts.file === !!opts.apk) throw new Error('add requires exactly one of --file or --apk');
  let buf;
  let source = opts.source || null;
  let apkSize = null;
  if (opts.file) {
    const file = path.resolve(opts.file);
    buf = fs.readFileSync(file);
    if (!source) source = `file:${path.basename(file)}`;
  } else {
    const apk = path.resolve(opts.apk);
    const found = L.locateLicenceInApk(apk);
    try {
      buf = found.value;
      apkSize = found.size;
    } finally {
      fs.closeSync(found.fd);
    }
    if (!source) source = `apk:${path.basename(apk)}`;
  }
  L.parseLayout(buf);
  const sha = L.sha256(buf);
  return withLock(paths, () => {
    const meta = loadMeta(paths);
    reapExpired(meta, Date.now());
    const existing = meta.entries[sha];
    if (existing) {
      saveMeta(paths, meta);
      return { ok: true, added: false, duplicate: true, entry: existing, pool: paths.dir };
    }
    const entry = makeEntry(buf, { source, version: opts.version || null, apkSize });
    fs.mkdirSync(paths.licenses, { recursive: true, mode: 0o700 });
    L.atomicWrite(blobPath(paths, sha), buf);
    meta.entries[sha] = entry;
    try {
      saveMeta(paths, meta);
    } catch (error) {
      try {
        fs.unlinkSync(blobPath(paths, sha));
      } catch (unlinkError) {
        if (unlinkError.code !== 'ENOENT') throw unlinkError;
      }
      throw error;
    }
    return { ok: true, added: true, duplicate: false, entry, pool: paths.dir };
  });
}

function cmdList(paths, opts) {
  return withLock(paths, () => {
    const meta = loadMeta(paths);
    const nowMs = Date.now();
    if (reapExpired(meta, nowMs)) saveMeta(paths, meta);
    let entries = sortedEntries(meta);
    if (opts.statusFilter) entries = entries.filter((entry) => entry.status === opts.statusFilter);
    return { ok: true, pool: paths.dir, status: opts.statusFilter || null, count: entries.length, entries };
  });
}

function cmdLease(paths, opts) {
  const ttl = opts.ttl !== undefined ? opts.ttl : DEFAULT_TTL_SEC;
  return withLock(paths, () => {
    const nowMs = Date.now();
    const meta = loadMeta(paths);
    const reaped = reapExpired(meta, nowMs);
    const entry = pickLeaseEntry(meta);
    if (!entry) {
      saveMeta(paths, meta);
      const counts = countStatuses(meta);
      return {
        ok: false,
        reason: 'pool-empty',
        pool: paths.dir,
        counts,
        error: `no available licence block in ${paths.dir}`,
      };
    }
    const blob = readBlob(paths, entry.sha);
    const leaseId = crypto.randomBytes(8).toString('hex');
    entry.status = 'leased';
    entry.leaseId = leaseId;
    entry.leasedTo = opts.to || 'anonymous';
    entry.leasedAt = nowIso(nowMs);
    entry.leaseExpiresAt = nowIso(nowMs + ttl * 1000);
    entry.lastLeasedAt = entry.leasedAt;
    entry.leaseCount = (entry.leaseCount || 0) + 1;
    pushHistory(entry, { at: entry.leasedAt, action: 'leased', to: entry.leasedTo, leaseId, expiresAt: entry.leaseExpiresAt });
    saveMeta(paths, meta);
    let outPath = null;
    if (opts.out) {
      outPath = path.resolve(opts.out);
      L.atomicWrite(outPath, blob);
    }
    return {
      ok: true,
      pool: paths.dir,
      reaped,
      sha: entry.sha,
      size: entry.size,
      len1: entry.len1,
      len2: entry.len2,
      path: blobPath(paths, entry.sha),
      out: outPath,
      leasedTo: entry.leasedTo,
      leaseId,
      leasedAt: entry.leasedAt,
      leaseExpiresAt: entry.leaseExpiresAt,
      entry,
    };
  });
}

function cmdRelease(paths, opts) {
  if (!opts.sha) throw new Error('release requires --sha');
  return withLock(paths, () => {
    const meta = loadMeta(paths);
    const nowMs = Date.now();
    reapExpired(meta, nowMs);
    const entry = resolveSha(meta, opts.sha);
    if (entry.status === 'available') {
      saveMeta(paths, meta);
      return { ok: true, released: false, alreadyAvailable: true, entry };
    }
    if (entry.status !== 'leased') {
      saveMeta(paths, meta);
      return { ok: false, reason: 'not-leased', error: `block ${entry.sha.slice(0, 12)} is ${entry.status}, not leased`, entry };
    }
    entry.status = 'available';
    clearLease(entry);
    pushHistory(entry, { at: nowIso(nowMs), action: 'released' });
    saveMeta(paths, meta);
    return { ok: true, released: true, entry };
  });
}

function cmdMark(paths, opts, targetStatus) {
  if (!opts.sha) throw new Error(`${targetStatus === 'burned' ? 'burn' : 'revoke'} requires --sha`);
  const reason = opts.reason || null;
  return withLock(paths, () => {
    const meta = loadMeta(paths);
    const nowMs = Date.now();
    reapExpired(meta, nowMs);
    const entry = resolveSha(meta, opts.sha);
    if (entry.status === targetStatus) {
      saveMeta(paths, meta);
      return { ok: true, changed: false, entry };
    }
    entry.status = targetStatus;
    clearLease(entry);
    if (targetStatus === 'burned') {
      entry.burnedAt = nowIso(nowMs);
      entry.burnReason = reason;
    } else {
      entry.revokedAt = nowIso(nowMs);
      entry.revokeReason = reason;
    }
    pushHistory(entry, { at: nowIso(nowMs), action: targetStatus === 'burned' ? 'burned' : 'revoked', reason });
    saveMeta(paths, meta);
    return { ok: true, changed: true, entry };
  });
}

function countStatuses(meta) {
  const counts = { total: 0, available: 0, leased: 0, burned: 0, revoked: 0 };
  for (const entry of Object.values(meta.entries)) {
    counts.total++;
    if (Object.prototype.hasOwnProperty.call(counts, entry.status)) counts[entry.status]++;
  }
  return counts;
}

function cmdStatus(paths) {
  return withLock(paths, () => {
    const meta = loadMeta(paths);
    const nowMs = Date.now();
    if (reapExpired(meta, nowMs)) saveMeta(paths, meta);
    const counts = countStatuses(meta);
    const leased = Object.values(meta.entries)
      .filter((entry) => entry.status === 'leased')
      .map((entry) => ({
        sha: entry.sha,
        leasedTo: entry.leasedTo,
        leaseId: entry.leaseId,
        leasedAt: entry.leasedAt,
        leaseExpiresAt: entry.leaseExpiresAt,
      }));
    return { ok: true, pool: paths.dir, counts, leased };
  });
}

function cmdVerify(paths) {
  return withLock(paths, () => {
    const meta = loadMeta(paths);
    const nowMs = Date.now();
    if (reapExpired(meta, nowMs)) saveMeta(paths, meta);
    const entries = sortedEntries(meta);
    const problems = [];
    const files = new Set();
    try {
      for (const name of fs.readdirSync(paths.licenses)) if (name.endsWith('.bin')) files.add(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const entry of entries) {
      const file = blobPath(paths, entry.sha);
      let buf;
      try {
        buf = fs.readFileSync(file);
      } catch (error) {
        problems.push({ sha: entry.sha, problem: error.code === 'ENOENT' ? 'missing-blob' : `read-failed:${error.code}` });
        files.delete(`${entry.sha}.bin`);
        continue;
      }
      files.delete(`${entry.sha}.bin`);
      if (L.sha256(buf) !== entry.sha) {
        problems.push({ sha: entry.sha, problem: 'sha256-mismatch' });
        continue;
      }
      if (buf.length !== entry.size) {
        problems.push({ sha: entry.sha, problem: `size-mismatch:${buf.length}!=${entry.size}` });
        continue;
      }
      try {
        const layout = L.parseLayout(buf);
        if (layout.len1 !== entry.len1 || layout.len2 !== entry.len2)
          problems.push({ sha: entry.sha, problem: `layout-mismatch:${layout.len1}+${layout.len2}` });
      } catch (error) {
        problems.push({ sha: entry.sha, problem: `invalid-layout:${error.message}` });
      }
    }
    for (const name of [...files].sort()) problems.push({ sha: name.replace(/\.bin$/, ''), problem: 'orphan-blob' });
    return { ok: problems.length === 0, pool: paths.dir, checked: entries.length, problems };
  });
}

function printHuman(command, result) {
  if (command === 'add') {
    if (result.added)
      console.log(
        `[license-pool] added ${result.entry.sha.slice(0, 12)} ${result.entry.size} B (len1=${result.entry.len1} len2=${result.entry.len2}) -> ${result.pool}`,
      );
    else console.log(`[license-pool] duplicate ${result.entry.sha.slice(0, 12)} (${result.entry.status}), unchanged`);
    return;
  }
  if (command === 'list') {
    if (!result.entries.length) {
      console.log(`[license-pool] no entries in ${result.pool}`);
      return;
    }
    for (const entry of result.entries) {
      const lease = entry.status === 'leased' ? ` -> ${entry.leasedTo} until ${entry.leaseExpiresAt}` : '';
      console.log(
        `[license-pool] ${entry.sha} ${entry.status.padEnd(9)} ${entry.size} B (${entry.len1}+${entry.len2}) ` +
          `added ${entry.addedAt}${lease}${entry.source ? ' src ' + entry.source : ''}`,
      );
    }
    return;
  }
  if (command === 'lease') {
    if (!result.ok) {
      console.error(`[license-pool] ${result.error}`);
      return;
    }
    console.log(
      `[license-pool] leased ${result.sha} (${result.size} B) to ${result.leasedTo} id=${result.leaseId} until ${result.leaseExpiresAt}`,
    );
    console.log(`[license-pool] block: ${result.path}${result.out ? ' -> ' + result.out : ''}`);
    return;
  }
  if (command === 'release') {
    if (!result.ok) {
      console.error(`[license-pool] ${result.error}`);
      return;
    }
    console.log(
      result.released
        ? `[license-pool] released ${result.entry.sha.slice(0, 12)} back to available`
        : `[license-pool] ${result.entry.sha.slice(0, 12)} is already available`,
    );
    return;
  }
  if (command === 'burn' || command === 'revoke') {
    const state = command === 'burn' ? 'burned' : 'revoked';
    console.log(
      `[license-pool] ${result.entry.sha.slice(0, 12)} ${result.changed ? 'marked ' + state : 'already ' + state}` +
        `${result.entry.burnReason || result.entry.revokeReason ? ' (' + (result.entry.burnReason || result.entry.revokeReason) + ')' : ''}`,
    );
    return;
  }
  if (command === 'status') {
    const c = result.counts;
    console.log(
      `[license-pool] ${result.pool}: total=${c.total} available=${c.available} leased=${c.leased} burned=${c.burned} revoked=${c.revoked}`,
    );
    return;
  }
  if (command === 'verify') {
    if (result.ok) {
      console.log(`[license-pool] verify ok: ${result.checked} entr${result.checked === 1 ? 'y' : 'ies'} in ${result.pool}`);
      return;
    }
    for (const item of result.problems) console.error(`[license-pool] problem ${item.sha.slice(0, 12)}: ${item.problem}`);
  }
}

function main(argv = process.argv.slice(2), { print = console.log, error = console.error } = {}) {
  let command;
  let opts;
  let paths;
  try {
    ({ command, opts } = parseArgs(argv));
    if (opts.help || command === null) {
      print(HELP);
      return 0;
    }
    if (!['add', 'list', 'lease', 'release', 'revoke', 'burn', 'status', 'verify'].includes(command))
      throw new Error(`unknown command: ${command}`);
    if (command === 'add' && !!opts.file === !!opts.apk)
      throw new Error('add requires exactly one of --file or --apk');
    if (['release', 'revoke', 'burn'].includes(command) && !opts.sha) throw new Error(`${command} requires --sha`);
    if (opts.sha && !/^[0-9a-f]{8,64}$/.test(String(opts.sha).toLowerCase().replace(/\.bin$/, '')))
      throw new Error('--sha must be a sha256 hex prefix of at least 8 characters');
    paths = poolPaths(poolDirOf(opts));
  } catch (err) {
    if (argv.includes('--json'))
      print(JSON.stringify({ ok: false, tool: 'license-pool', status: 'error', reason: 'bad-arguments', error: err.message }));
    else error(`[license-pool] failed: ${err.message}`);
    process.exitCode = 2;
    return 2;
  }
  let result;
  try {
    if (command === 'add') result = cmdAdd(paths, opts);
    else if (command === 'list') result = cmdList(paths, opts);
    else if (command === 'lease') result = cmdLease(paths, opts);
    else if (command === 'release') result = cmdRelease(paths, opts);
    else if (command === 'burn') result = cmdMark(paths, opts, 'burned');
    else if (command === 'revoke') result = cmdMark(paths, opts, 'revoked');
    else if (command === 'status') result = cmdStatus(paths);
    else result = cmdVerify(paths);
  } catch (err) {
    if (opts.json)
      print(JSON.stringify({ ok: false, tool: 'license-pool', command, status: 'error', error: err.message }));
    else error(`[license-pool] ${command} failed: ${err.message}`);
    process.exitCode = 1;
    return 1;
  }
  const ok = result.ok !== false;
  if (opts.json) print(JSON.stringify({ tool: 'license-pool', command, ...result }));
  else printHuman(command, result);
  if (!ok) process.exitCode = 1;
  return ok ? 0 : 1;
}

module.exports = {
  HELP,
  parseArgs,
  poolDirOf,
  poolPaths,
  loadMeta,
  saveMeta,
  reapExpired,
  resolveSha,
  countStatuses,
  cmdAdd,
  cmdList,
  cmdLease,
  cmdRelease,
  cmdMark,
  cmdStatus,
  cmdVerify,
  main,
};

if (require.main === module) process.exitCode = main();
