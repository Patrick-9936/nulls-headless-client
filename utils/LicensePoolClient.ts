// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// LicensePoolClient — private pool of genuine 0x544e3713 licence blocks.
//
// Sources:
//   github  https://api.github.com/repos/<repo>/contents/<dir>/... (private repo, token)
//   url     generic HTTP endpoint: JSON {licenses:[{sha256,url?}]} or direct block bytes
//   local   directory or file:// pool: [licenses/]index.json + <sha>.bin (or license-pool meta.json)
//
// Per-account state is kept under <root>/.runtime:
//   license-leases/<account-key>.json   active lease (sha256, generation, timestamps)
//   licenses/<sha256>.bin               cached exact block bytes (0600)
//   license-pool-burned.json            blocks rejected by the server (LoginFailed 8/11)
//
// Deterministic lease: the same account key + generation always picks the same
// sorted pool entry, so a re-login reuses the cached block. Rotation (--license-rotate,
// rotation TTL, or a burned block) increments the generation and excludes the old sha.
// No token is ever written to disk, returned in results, or put into error text.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const M = require('./LicenseMint');

const ROOT = M.ROOT;
const SCHEMA = 1;
const DEFAULT_REPO = 'Patrick-9936/nb-fresh';
const DEFAULT_DIR = 'licenses';
const DEFAULT_REF = 'main';
const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 8000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 60000;
const LOCK_TIMEOUT_MS = 4000;
const LOCK_STALE_MS = 15000;
const SHA_RE = /^[0-9a-f]{64}$/;
const BOOLEAN_WORDS = new Set(['1', 'true', 'yes', 'on', '0', 'false', 'no', 'off']);
const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on']);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const first = (...values) => {
  for (const value of values) if (value !== undefined && value !== null && value !== '') return value;
  return undefined;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class PoolError extends Error {
  reason: any;
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

function scrub(text, token) {
  let out = String(text === undefined || text === null ? '' : text);
  if (typeof token === 'string' && token.length >= 4) out = out.split(token).join('[redacted]');
  return out;
}

function safeUrl(raw) {
  try {
    const u = new URL(String(raw));
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return '<invalid-url>';
  }
}

function parseBooleanWord(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = String(raw).trim().toLowerCase();
  if (TRUE_WORDS.has(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return null;
}

function parseNumberLoose(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

// Resolves source/token/timeout options from flags, env and config.json.
// Token order: explicit option > LICENSE_POOL_TOKEN > config.licensePoolToken > GITHUB_TOKEN > GH_TOKEN.
function resolveConfig(options: Record<string, any> = {}, config: Record<string, any> = {}, env = process.env) {
  config = config || {};
  options = options || {};
  env = env || {};
  const poolCfg = config && typeof config.licensePool === 'object' && config.licensePool ? config.licensePool : {};
  const rawPoolEnv = env.NULLS_LICENSE_POOL;
  const poolEnvPath = rawPoolEnv !== undefined && rawPoolEnv !== '' && parseBooleanWord(rawPoolEnv) === null ? String(rawPoolEnv).trim() : null;
  const token = first(
    options.licensePoolToken,
    options.token,
    env.LICENSE_POOL_TOKEN,
    poolCfg.token,
    config.licensePoolToken,
    env.GITHUB_TOKEN,
    env.GH_TOKEN,
  );
  const repo = String(
    first(options.licensePoolRepo, options.repo, env.LICENSE_POOL_REPO, poolCfg.repo, config.licensePoolRepo, DEFAULT_REPO),
  );
  const dir = String(
    first(options.licensePoolDir, options.dir, env.LICENSE_POOL_DIR, poolCfg.dir, config.licensePoolDir, DEFAULT_DIR),
  ).replace(/^\/+|\/+$/g, '');
  const ref = String(first(options.licensePoolRef, options.ref, env.LICENSE_POOL_REF, poolCfg.ref, config.licensePoolRef, DEFAULT_REF));
  const url = first(options.licensePoolUrl, options.url, env.LICENSE_POOL_URL, poolCfg.url, config.licensePoolUrl) || null;
  const rawLocalPath = first(
    options.licensePoolPath,
    options.path,
    options.localPath,
    env.LICENSE_POOL_PATH,
    poolCfg.path,
    config.licensePoolPath,
    poolEnvPath,
  );
  const apiBase = String(
    first(options.licensePoolApiBase, env.LICENSE_POOL_API_BASE, poolCfg.apiBase, config.licensePoolApiBase, DEFAULT_API_BASE),
  ).replace(/\/+$/, '');
  const rawTimeout = parseNumberLoose(
    first(options.licensePoolTimeout, env.LICENSE_POOL_TIMEOUT_MS, poolCfg.timeoutMs, config.licensePoolTimeoutMs),
  );
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(MIN_TIMEOUT_MS, rawTimeout !== undefined ? Math.floor(rawTimeout) : DEFAULT_TIMEOUT_MS),
  );
  const rawRotation = first(options.licensePoolRotation, env.LICENSE_POOL_ROTATION, poolCfg.rotation, config.licensePoolRotation);
  let rotateAlways = false;
  let rotationSec = 0;
  if (rawRotation === true) rotateAlways = true;
  else if (rawRotation !== undefined && rawRotation !== false && rawRotation !== '') {
    const n = parseNumberLoose(rawRotation);
    if (n !== undefined && n > 0) rotationSec = Math.floor(n);
  }
  const rotate = options.licenseRotate === true || options.rotate === true || rotateAlways;
  const requestedFormat = String(first(options.licensePoolFormat, env.LICENSE_POOL_FORMAT, poolCfg.format, config.licensePoolFormat, 'raw')).toLowerCase();
  const format = requestedFormat === 'base64' ? 'base64' : 'raw';
  let localPath = rawLocalPath ? String(rawLocalPath) : null;
  if (localPath && localPath.startsWith('file://')) localPath = fileURLToPath(localPath);
  const source = localPath ? 'local' : url ? (String(url).startsWith('file://') ? 'local' : 'url') : 'github';
  if (source === 'local' && url && !localPath) localPath = fileURLToPath(String(url));
  return {
    source,
    token: token ? String(token) : null,
    repo,
    dir: dir || DEFAULT_DIR,
    ref,
    url: url ? String(url) : null,
    localPath,
    apiBase,
    timeoutMs,
    rotationSec,
    rotate,
    format,
  };
}

// Log-safe description; never includes the token or URL query strings.
function describeConfig(cfg) {
  return {
    source: cfg.source,
    repo: cfg.source === 'github' ? cfg.repo : null,
    dir: cfg.source === 'github' ? cfg.dir : null,
    ref: cfg.source === 'github' ? cfg.ref : null,
    apiBase: cfg.source === 'github' ? cfg.apiBase : null,
    url: cfg.source === 'url' ? safeUrl(cfg.url) : null,
    localPath: cfg.source === 'local' ? cfg.localPath : null,
    format: cfg.source === 'github' ? cfg.format : null,
    tokenSet: Boolean(cfg.token),
    timeoutMs: cfg.timeoutMs,
    rotationSec: cfg.rotationSec,
    rotate: cfg.rotate,
  };
}

function sourceLabel(cfg) {
  if (cfg.source === 'local') return `local:${cfg.localPath}`;
  if (cfg.source === 'url') return `url:${safeUrl(cfg.url)}`;
  return `github:${cfg.repo}/${cfg.dir}@${cfg.ref}`;
}

// ---- file helpers -------------------------------------------------------------

function pathsFor(root) {
  const runtimeDir = path.join(path.resolve(root), '.runtime');
  return {
    runtimeDir,
    leasesDir: path.join(runtimeDir, 'license-leases'),
    licensesDir: path.join(runtimeDir, 'licenses'),
    burnedFile: path.join(runtimeDir, 'license-pool-burned.json'),
    burnedLock: path.join(runtimeDir, 'license-pool-burned.lock'),
  };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writePrivateJson(file, value) {
  ensureDir(path.dirname(file));
  M.atomicWrite(file, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
}

async function withFileLock(lockFile, fn, { timeoutMs = LOCK_TIMEOUT_MS, staleMs = LOCK_STALE_MS } = {}) {
  ensureDir(path.dirname(lockFile));
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o600);
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(lockFile).mtimeMs > staleMs;
      } catch (statError) {
        if (statError.code === 'ENOENT') continue;
        throw statError;
      }
      if (stale) {
        try {
          fs.unlinkSync(lockFile);
        } catch (unlinkError) {
          if (unlinkError.code !== 'ENOENT') throw unlinkError;
        }
        continue;
      }
      if (Date.now() - started > timeoutMs) throw new PoolError('locked', 'licence lease is busy (lock timeout)');
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      fs.unlinkSync(lockFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

// ---- blocked/burned list ------------------------------------------------------

function readBurned(root) {
  const { burnedFile } = pathsFor(root);
  const data = readJsonFile(burnedFile);
  if (!data || typeof data !== 'object' || !data.burned || typeof data.burned !== 'object') return {};
  return data.burned;
}

async function burnBlock({ root = ROOT, sha256: sha, reason = null, errorCode = null, accountKey = null } = {}) {
  const value = String(sha || '').toLowerCase();
  if (!SHA_RE.test(value)) throw new Error('sha256 must be a 64-character hex digest');
  const paths = pathsFor(root);
  ensureDir(paths.runtimeDir);
  return withFileLock(paths.burnedLock, async () => {
    const burned = readBurned(root);
    if (burned[value]) return { ok: true, already: true, sha256: value, entry: burned[value] };
    const entry = { at: new Date().toISOString(), reason, errorCode: errorCode === null ? null : Number(errorCode), accountKey };
    burned[value] = entry;
    writePrivateJson(paths.burnedFile, { schema: SCHEMA, updatedAt: new Date().toISOString(), burned });
    return { ok: true, already: false, sha256: value, entry };
  });
}

// ---- pool listing / block fetch ----------------------------------------------

function normalizeListPayload(payload) {
  let raw = [];
  if (Array.isArray(payload)) raw = payload;
  else if (payload && typeof payload === 'object') {
    const list = payload.licenses !== undefined ? payload.licenses : payload.entries;
    if (Array.isArray(list)) raw = list;
    else if (list && typeof list === 'object') {
      raw = Object.entries(list).map(([sha, meta]) => ({ sha256: sha, ...(meta && typeof meta === 'object' ? meta : {}) }));
    } else if (typeof payload.sha256 === 'string' || typeof payload.sha === 'string') raw = [payload];
  }
  const seen = new Map();
  for (const item of raw) {
    let meta: Record<string, any> = {};
    let sha = null;
    if (typeof item === 'string') sha = item;
    else if (item && typeof item === 'object') {
      meta = item;
      sha = first(item.sha256, item.sha, item.name, item.file) || null;
      if (typeof sha === 'string') sha = sha.replace(/\.bin$/i, '');
    }
    if (typeof sha !== 'string') continue;
    sha = sha.trim().toLowerCase();
    if (!SHA_RE.test(sha)) continue;
    const status = typeof meta.status === 'string' ? meta.status.toLowerCase() : '';
    if (['burned', 'revoked', 'disabled', 'dead'].includes(status) || meta.enabled === false) continue;
    const sizeNum = Number(meta.size);
    const size = Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : null;
    if (size !== null && size < 60) continue;
    if (!seen.has(sha)) {
      seen.set(sha, { sha256: sha, size, url: typeof meta.url === 'string' ? meta.url : null });
    } else if (!seen.get(sha).url && typeof meta.url === 'string') seen.get(sha).url = meta.url;
  }
  return [...seen.values()].sort((a, b) => a.sha256.localeCompare(b.sha256));
}

function validateBlock(buf, expectedSha = null, where = 'pool') {
  if (!Buffer.isBuffer(buf) || buf.length < M.MIN_LAYOUT_LEN) {
    throw new PoolError('invalid-block', `${where} block is too short (${Buffer.isBuffer(buf) ? buf.length : 0} B)`);
  }
  const digest = sha256(buf);
  if (expectedSha && digest !== expectedSha) {
    throw new PoolError('sha-mismatch', `${where} block sha256 mismatch (got ${digest.slice(0, 12)}…)`);
  }
  let layout;
  try {
    layout = M.parseLayout(buf);
  } catch (error) {
    throw new PoolError('invalid-layout', `${where} block rejected: ${error.message}`);
  }
  return { buffer: buf, layout, sha256: digest };
}

function timeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs).unref?.();
  return controller.signal;
}

async function httpGet(fetchImpl, url, { headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, label = 'request' }: Record<string, any> = {}) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== 'function') throw new PoolError('no-fetch', 'fetch is not available in this Node runtime');
  let res;
  try {
    res = await fn(url, {
      method: 'GET',
      headers: { 'User-Agent': 'nulls-headless-client', ...headers },
      redirect: 'follow',
      signal: timeoutSignal(timeoutMs),
    });
  } catch (error) {
    const cause = error?.cause?.code || error?.cause?.name || error?.code || error?.name || 'network';
    const reason = error?.name === 'TimeoutError' || error?.name === 'AbortError' || cause === 'TimeoutError' ? 'timeout' : 'network';
    throw new PoolError(reason, `${label} request failed (${scrub(cause, headers.Authorization)})`);
  }
  let body;
  try {
    body = Buffer.from(await res.arrayBuffer());
  } catch {
    throw new PoolError('network', `${label} response read failed`);
  }
  return { status: res.status, ok: res.ok, headers: res.headers, body };
}

function githubHeaders(token, accept) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function githubRepoPath(repo) {
  const parts = String(repo).split('/').filter(Boolean);
  if (parts.length !== 2) throw new PoolError('bad-config', 'LICENSE_POOL_REPO must be owner/name');
  return parts.map(encodeURIComponent).join('/');
}

function encodePath(value) {
  return String(value)
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

function githubStatusError(res, token, label = 'GitHub API') {
  const remaining = res.headers.get('x-ratelimit-remaining');
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  const resetText = Number.isFinite(reset) && reset > 0 ? `, resets ${new Date(reset * 1000).toISOString()}` : '';
  if (res.status === 401) return new PoolError('auth', `${label} authorization failed (401): bad or expired token`);
  if (res.status === 403 || res.status === 429) {
    if (res.status === 429 || remaining === '0') {
      return new PoolError('rate-limit', `${label} rate limit exceeded (${reset ? `resets in ${Math.max(0, Math.ceil(reset - Date.now() / 1000))}s` : 'try later'}${resetText}); authenticated limit is 5000 req/h`);
    }
    return new PoolError('forbidden', `${label} forbidden (403): token has no access to the pool repo`);
  }
  if (res.status === 404) return new PoolError('not-found', `${label} path not found (404); check repo/dir/ref and token access`);
  return new PoolError('http', `${label} returned HTTP ${res.status}`);
}

function decodeBase64Field(text) {
  const clean = String(text || '').replace(/\s+/g, '');
  if (!clean) throw new PoolError('bad-response', 'empty base64 content');
  return Buffer.from(clean, 'base64');
}

function decodeGithubJson(res, token) {
  let obj;
  try {
    obj = JSON.parse(res.body.toString('utf8'));
  } catch {
    throw new PoolError('bad-response', 'GitHub API returned non-JSON content');
  }
  if (obj && typeof obj.content === 'string') {
    if (obj.encoding && obj.encoding !== 'base64') return res.body;
    return decodeBase64Field(obj.content);
  }
  return null;
}

// ---- local source -------------------------------------------------------------

function localInfo(cfg) {
  let p = cfg.localPath;
  const root = cfg.root ? path.resolve(cfg.root) : null;
  if (!path.isAbsolute(p)) p = path.resolve(root || process.cwd(), p);
  if (fs.existsSync(p) && fs.statSync(p).isFile()) {
    p = fs.existsSync(path.join(p, 'index.json')) ? p : path.dirname(p);
  }
  return { dir: p, licensesDir: path.join(p, 'licenses') };
}

function listLocal(cfg) {
  const { dir, licensesDir } = localInfo(cfg);
  if (!fs.existsSync(dir)) throw new PoolError('not-found', `local pool directory not found: ${dir}`);
  const indexFiles = [path.join(licensesDir, 'index.json'), path.join(dir, 'index.json')];
  for (const indexFile of indexFiles) {
    if (!fs.existsSync(indexFile)) continue;
    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    } catch {
      throw new PoolError('bad-index', `local pool index is not valid JSON: ${indexFile}`);
    }
    return { entries: normalizeListPayload(payload), label: `local:${dir}` };
  }
  // tools/license-pool.js layout: meta.json with entries{sha:{status,size}}
  const metaFile = path.join(dir, 'meta.json');
  if (fs.existsSync(metaFile)) {
    const meta = readJsonFile(metaFile);
    if (meta && typeof meta === 'object' && meta.entries && typeof meta.entries === 'object') {
      const list = Object.entries(meta.entries).map(([sha, entry]) => ({ sha256: sha, ...(entry || {}) }));
      return { entries: normalizeListPayload(list), label: `local:${dir}` };
    }
  }
  const scanDir = fs.existsSync(licensesDir) && fs.statSync(licensesDir).isDirectory() ? licensesDir : dir;
  const entries = [];
  for (const name of fs.readdirSync(scanDir)) {
    if (!/\.bin$/i.test(name)) continue;
    const fp = path.join(scanDir, name);
    let stat;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size < M.MIN_LAYOUT_LEN || stat.size > 65536) continue;
    let sha = /^[0-9a-f]{64}\.bin$/i.test(name) ? name.slice(0, -4).toLowerCase() : null;
    if (!sha) {
      try {
        const buf = fs.readFileSync(fp);
        M.parseLayout(buf);
        sha = sha256(buf);
      } catch {
        continue;
      }
    }
    entries.push({ sha256: sha, size: stat.size, url: null });
  }
  const uniq = new Map();
  for (const e of entries) if (!uniq.has(e.sha256)) uniq.set(e.sha256, e);
  const sorted = [...uniq.values()].sort((a, b) => a.sha256.localeCompare(b.sha256));
  if (!sorted.length) throw new PoolError('empty', `no valid licence blocks in local pool: ${scanDir}`);
  return { entries: sorted, label: `local:${dir}` };
}

async function fetchLocalBlob(cfg, sha) {
  const { dir, licensesDir } = localInfo(cfg);
  const candidates = [path.join(licensesDir, `${sha}.bin`), path.join(dir, `${sha}.bin`)];
  for (const file of candidates) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new PoolError('io', `local pool read failed (${error.code})`);
    }
    return validateBlock(buf, sha, 'local');
  }
  // Arbitrary *.bin names (e.g. --license-dir with nulls-license-1.bin): match by content hash.
  for (const scanDir of [licensesDir, dir]) {
    let names;
    try {
      names = fs.readdirSync(scanDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.bin$/i.test(name)) continue;
      let buf;
      try {
        buf = fs.readFileSync(path.join(scanDir, name));
      } catch {
        continue;
      }
      if (buf.length >= 60 && sha256(buf) === sha) return validateBlock(buf, sha, 'local');
    }
  }
  throw new PoolError('not-found', `local pool block ${sha.slice(0, 12)}… not found`);
}

// ---- GitHub source ------------------------------------------------------------

function contentsBase(cfg) {
  return `${cfg.apiBase}/repos/${githubRepoPath(cfg.repo)}/contents`;
}

async function listGithub(cfg, fetchImpl) {
  if (!cfg.token) {
    throw new PoolError('missing-token', 'LICENSE_POOL_TOKEN is not set (or config licensePoolToken / GITHUB_TOKEN)');
  }
  const base = contentsBase(cfg);
  const refQuery = `ref=${encodeURIComponent(cfg.ref)}`;
  const headers = githubHeaders(cfg.token, 'application/vnd.github+json');
  const indexPath = cfg.dir ? `${encodePath(cfg.dir)}/index.json` : 'index.json';
  const indexRes = await httpGet(fetchImpl, `${base}/${indexPath}?${refQuery}`, {
    headers,
    timeoutMs: cfg.timeoutMs,
    label: 'GitHub API',
  });
  if (indexRes.ok) {
    const bytes = decodeGithubJson(indexRes, cfg.token);
    if (!bytes) throw new PoolError('bad-response', 'GitHub index response has no content');
    let payload;
    try {
      payload = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new PoolError('bad-index', 'pool index.json is not valid JSON');
    }
    return { entries: normalizeListPayload(payload), label: sourceLabel(cfg) };
  }
  if (indexRes.status !== 404) throw githubStatusError(indexRes, cfg.token);
  // No index.json: fall back to the directory listing of <dir>.
  const dirPath = cfg.dir ? encodePath(cfg.dir) : '';
  const dirRes = await httpGet(fetchImpl, `${base}/${dirPath}?${refQuery}`, {
    headers,
    timeoutMs: cfg.timeoutMs,
    label: 'GitHub API',
  });
  if (!dirRes.ok) throw githubStatusError(dirRes, cfg.token);
  let listing;
  try {
    listing = JSON.parse(dirRes.body.toString('utf8'));
  } catch {
    throw new PoolError('bad-response', 'GitHub directory listing is not JSON');
  }
  if (!Array.isArray(listing)) throw new PoolError('bad-response', 'GitHub directory listing is not an array');
  const entries = normalizeListPayload(
    listing
      .filter((item) => item && item.type === 'file' && /^[0-9a-f]{64}\.bin$/i.test(String(item.name || '')))
      .map((item) => ({ sha256: item.name, size: item.size })),
  );
  return { entries, label: sourceLabel(cfg) };
}

async function fetchGithubBlob(cfg, sha, fetchImpl, cache) {
  if (!cfg.token) {
    throw new PoolError('missing-token', 'LICENSE_POOL_TOKEN is not set (or config licensePoolToken / GITHUB_TOKEN)');
  }
  const base = contentsBase(cfg);
  const refQuery = `ref=${encodeURIComponent(cfg.ref)}`;
  const dirPart = cfg.dir ? `${encodePath(cfg.dir)}/` : '';
  const url = `${base}/${dirPart}${sha}.bin?${refQuery}`;
  const modes = cfg.format === 'base64' ? ['base64'] : ['raw', 'base64'];
  let lastError = null;
  for (const mode of modes) {
    const accept = mode === 'raw' ? 'application/vnd.github.raw' : 'application/vnd.github+json';
    const res = await httpGet(fetchImpl, url, {
      headers: githubHeaders(cfg.token, accept),
      timeoutMs: cfg.timeoutMs,
      label: 'GitHub API',
    });
    if (!res.ok) {
      if (mode === 'raw' && [406, 415, 422].includes(res.status)) {
        lastError = githubStatusError(res, cfg.token);
        continue;
      }
      throw githubStatusError(res, cfg.token);
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    let bytes = res.body;
    if (mode === 'base64') {
      bytes = decodeGithubJson(res, cfg.token);
      if (!bytes) throw new PoolError('bad-response', 'GitHub contents API returned no base64 content');
    } else if (contentType.includes('json')) {
      const decoded = decodeGithubJson(res, cfg.token);
      if (decoded) bytes = decoded;
    }
    if (cache) cache.blocks = null;
    return validateBlock(bytes, sha, 'github');
  }
  throw lastError || new PoolError('bad-response', 'GitHub contents API fetch failed');
}

// ---- generic HTTP source ------------------------------------------------------

function urlHeaders(cfg) {
  const headers: Record<string, any> = {};
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  return headers;
}

function blobUrlFor(base, sha) {
  const u = new URL(base);
  u.hash = '';
  u.search = '';
  if (u.pathname.endsWith('/')) u.pathname += `${sha}.bin`;
  else if (/\.json$/i.test(u.pathname)) u.pathname = u.pathname.replace(/[^/]+$/, `${sha}.bin`);
  else u.pathname = `${u.pathname.replace(/\/+$/, '')}/${sha}.bin`;
  return u.toString();
}

function decodeGenericBody(res, cfg) {
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  let obj = null;
  if (contentType.includes('json') || res.body[0] === 0x7b || res.body[0] === 0x5b) {
    try {
      obj = JSON.parse(res.body.toString('utf8'));
    } catch {
      obj = null;
    }
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    if (typeof obj.content === 'string') return decodeBase64Field(obj.content);
    if (typeof obj.base64 === 'string') return decodeBase64Field(obj.base64);
  }
  return res.body;
}

async function listUrl(cfg, fetchImpl, cache) {
  const res = await httpGet(fetchImpl, cfg.url, {
    headers: urlHeaders(cfg),
    timeoutMs: cfg.timeoutMs,
    label: 'pool URL',
  });
  if (!res.ok) throw githubStatusError(res, cfg.token, 'pool URL');
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  let json = null;
  if (contentType.includes('json') || res.body[0] === 0x7b || res.body[0] === 0x5b) {
    try {
      json = JSON.parse(res.body.toString('utf8'));
    } catch {
      json = null;
    }
  }
  if (json && typeof json === 'object' && (json.licenses !== undefined || json.entries !== undefined || Array.isArray(json))) {
    return { entries: normalizeListPayload(json), label: sourceLabel(cfg) };
  }
  // A single block returned directly (raw bytes, or {sha256, base64|content}).
  const single = decodeGenericBody(res, cfg);
  const checked = validateBlock(single, null, 'url');
  if (json && typeof json === 'object' && (json.sha256 || json.sha) && String(first(json.sha256, json.sha)).toLowerCase() !== checked.sha256) {
    throw new PoolError('sha-mismatch', 'url block sha256 does not match its JSON metadata');
  }
  if (cache) cache.direct = { sha256: checked.sha256, result: checked };
  return { entries: [{ sha256: checked.sha256, size: checked.buffer.length, url: null, direct: true }], label: sourceLabel(cfg) };
}

async function fetchUrlBlob(cfg, sha, fetchImpl, cache, entry) {
  if (cache && cache.direct && cache.direct.sha256 === sha) return cache.direct.result;
  const urls = [];
  if (entry && entry.url) urls.push(new URL(entry.url, cfg.url).toString());
  const derived = blobUrlFor(cfg.url, sha);
  if (!urls.includes(derived)) urls.push(derived);
  const trimmed = cfg.url.replace(/[?#].*$/, '').replace(/\/+$/, '');
  const alt = `${trimmed}/${sha}.bin`;
  if (!urls.includes(alt)) urls.push(alt);
  let lastError = null;
  for (const url of urls) {
    const res = await httpGet(fetchImpl, url, {
      headers: urlHeaders(cfg),
      timeoutMs: cfg.timeoutMs,
      label: 'pool URL',
    });
    if (!res.ok) {
      lastError = githubStatusError(res, cfg.token, 'pool URL');
      if (res.status === 404) continue;
      throw lastError;
    }
    const bytes = decodeGenericBody(res, cfg);
    return validateBlock(bytes, sha, 'url');
  }
  throw lastError || new PoolError('not-found', `pool block ${sha.slice(0, 12)}… not found`);
}

// ---- public listing/fetch -----------------------------------------------------

async function listPool(cfg, { fetchImpl = null, cache = null } = {}) {
  try {
    if (cfg.source === 'local') {
      const { entries, label } = listLocal(cfg);
      return { ok: true, source: 'local', label, entries };
    }
    if (cfg.source === 'url') {
      const { entries, label } = await listUrl(cfg, fetchImpl, cache);
      return { ok: true, source: 'url', label, entries };
    }
    const { entries, label } = await listGithub(cfg, fetchImpl);
    return { ok: true, source: 'github', label, entries };
  } catch (error) {
    const reason = error instanceof PoolError ? error.reason : 'error';
    const message = scrub(error?.message || String(error), cfg.token);
    return { ok: false, source: cfg.source, reason, error: message, entries: [] };
  }
}

async function fetchBlob(cfg, sha, { fetchImpl = null, cache = null, entry = null } = {}) {
  const cleanSha = String(sha || '').toLowerCase();
  if (!SHA_RE.test(cleanSha)) throw new PoolError('bad-sha', 'sha256 must be a 64-character hex digest');
  try {
    if (cfg.source === 'local') return await fetchLocalBlob(cfg, cleanSha);
    if (cfg.source === 'url') return await fetchUrlBlob(cfg, cleanSha, fetchImpl, cache, entry);
    return await fetchGithubBlob(cfg, cleanSha, fetchImpl, cache);
  } catch (error) {
    if (error instanceof PoolError) {
      error.message = scrub(error.message, cfg.token);
      throw error;
    }
    throw new PoolError('error', scrub(error?.message || String(error), cfg.token));
  }
}

// ---- deterministic lease + burn ----------------------------------------------

function pickIndex(accountKey, generation, count) {
  const digest = crypto
    .createHash('sha256')
    .update(`nulls-license-pool-pick-v1|${accountKey}|${generation}`)
    .digest();
  return digest.readUInt32BE(0) % count;
}

function readAccountFile(accountPath) {
  try {
    return JSON.parse(fs.readFileSync(accountPath, 'utf8'));
  } catch {
    return {};
  }
}

// sha256 of the public/shared client-license.bin, if present. Pool leases never
// pick that block while any other genuine block is alive: the shared block is
// exactly what the private pool is meant to move away from.
function sharedShaFor(root) {
  try {
    const buf = fs.readFileSync(path.join(path.resolve(root), 'client-license.bin'));
    return sha256(buf);
  } catch {
    return null;
  }
}

function leaseFileFor(root, accountKey) {
  return path.join(pathsFor(root).leasesDir, `${accountKey}.json`);
}

function readLease(root, accountKey) {
  return readJsonFile(leaseFileFor(root, accountKey));
}

function readCachedBlock(dirs, sha) {
  const file = path.join(dirs.licensesDir, `${sha}.bin`);
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  try {
    return validateBlock(buf, sha, 'cached');
  } catch {
    return null;
  }
}

function writeCachedBlock(dirs, sha, buf) {
  ensureDir(dirs.licensesDir);
  M.atomicWrite(path.join(dirs.licensesDir, `${sha}.bin`), buf);
}

function rotationSecOf(cfg, record) {
  if (cfg.rotationSec > 0) return cfg.rotationSec;
  if (record && Number(record.rotationSec) > 0) return Number(record.rotationSec);
  return 0;
}

function leaseExpired(record, rotationSec, nowMs) {
  if (!(rotationSec > 0)) return false;
  const leasedAt = Date.parse(record.leasedAt || '');
  if (!Number.isFinite(leasedAt)) return true;
  return nowMs - leasedAt >= rotationSec * 1000;
}

async function leaseBlock({
  root = ROOT,
  accountPath,
  account = null,
  cfg = null,
  config = {},
  options = {},
  env = process.env,
  rotate = false,
  now = Date.now(),
  fetch: fetchImpl = null,
} = {}) {
  if (!accountPath) throw new Error('accountPath is required');
  const resolvedRoot = path.resolve(root);
  const resolvedAccount = path.resolve(accountPath);
  const accountObj = account || readAccountFile(resolvedAccount);
  const accountKey = M.accountKeyFor(resolvedRoot, resolvedAccount, accountObj);
  let pool;
  try {
    pool = { ...(cfg || resolveConfig({ ...options, ...(rotate ? { licenseRotate: true } : {}) }, config, env)), root: resolvedRoot };
  } catch (error) {
    return { ok: false, reason: 'bad-config', error: error.message, accountKey };
  }
  const dirs = pathsFor(resolvedRoot);
  const leaseFile = path.join(dirs.leasesDir, `${accountKey}.json`);
  const lockFile = path.join(dirs.leasesDir, `${accountKey}.lock`);
  const forceRotate = rotate === true || options.licenseRotate === true || options.rotate === true || pool.rotate === true;
  const nowMs = typeof now === 'function' ? now() : Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const cache: Record<string, any> = {};
  const relAccount = path.relative(resolvedRoot, resolvedAccount).split(path.sep).join('/');
  const sharedSha = sharedShaFor(resolvedRoot);
  const isShared = (value) => Boolean(sharedSha && value === sharedSha);
  try {
    ensureDir(dirs.leasesDir);
    ensureDir(dirs.licensesDir);
    return await withFileLock(lockFile, async () => {
      const burned = readBurned(resolvedRoot);
      const existing = readLease(resolvedRoot, accountKey);
      const existingValid = existing && existing.schema === SCHEMA && existing.accountKey === accountKey && SHA_RE.test(String(existing.sha256 || ''));
      let generation = existingValid && Number.isInteger(existing.generation) ? existing.generation : 0;
      const previousSha = existingValid ? existing.sha256 : null;
      const rotationSec = rotationSecOf(pool, existingValid ? existing : null);
      const expired = existingValid && leaseExpired(existing, rotationSec, nowMs);

      if (existingValid && !forceRotate && !burned[previousSha] && !expired && !isShared(previousSha)) {
        let cached = readCachedBlock(dirs, previousSha);
        if (!cached) {
          try {
            cached = await fetchBlob(pool, previousSha, { fetchImpl, cache });
            writeCachedBlock(dirs, previousSha, cached.buffer);
          } catch {
            cached = null;
          }
        }
        if (cached) {
          return {
            ok: true,
            reused: true,
            rotated: false,
            previousSha,
            sha256: previousSha,
            size: cached.buffer.length,
            len1: cached.layout.len1,
            len2: cached.layout.len2,
            source: existing.source || pool.source,
            sourceLabel: existing.sourceLabel || sourceLabel(pool),
            accountKey,
            account: relAccount,
            rel: `.runtime/licenses/${previousSha}.bin`,
            file: path.join(dirs.licensesDir, `${previousSha}.bin`),
            leaseFile,
            generation,
            leasedAt: existing.leasedAt || new Date(nowMs).toISOString(),
            expiresAt: existing.expiresAt || null,
          };
        }
      }

      const listing = await listPool(pool, { fetchImpl, cache });
      if (!listing.ok) {
        return {
          ok: false,
          reason: listing.reason || 'unreachable',
          error: listing.error || 'licence pool is unavailable',
          source: pool.source,
          accountKey,
        };
      }
      const all = Array.isArray(listing.entries) ? listing.entries : [];
      const alive = all.filter((entry) => !burned[entry.sha256] && !isShared(entry.sha256));
      if (!all.length) {
        return {
          ok: false,
          reason: 'pool-empty',
          error: 'licence pool has no blocks',
          source: pool.source,
          accountKey,
          counts: { total: 0, alive: 0, burned: 0 },
        };
      }
      if (!alive.length) {
        const burnedCount = all.filter((entry) => burned[entry.sha256]).length;
        const sharedOnly = burnedCount < all.length;
        return {
          ok: false,
          reason: 'pool-exhausted',
          error: sharedOnly
            ? 'no private pool block left (only the shared client-license.bin block remains)'
            : `all ${all.length} pool block(s) are burned locally`,
          source: pool.source,
          accountKey,
          counts: { total: all.length, alive: 0, burned: burnedCount, shared: sharedOnly ? all.length - burnedCount : 0 },
        };
      }

      const replacing = Boolean(existingValid) || forceRotate;
      if (replacing) generation += 1;
      let candidates = alive.slice().sort((a, b) => a.sha256.localeCompare(b.sha256));
      if (replacing && previousSha && candidates.length > 1) {
        candidates = candidates.filter((entry) => entry.sha256 !== previousSha);
      }
      const start = pickIndex(accountKey, generation, candidates.length);
      let lastError = null;
      for (let i = 0; i < candidates.length; i++) {
        const entry = candidates[(start + i) % candidates.length];
        try {
          const fetched = entry.direct && cache.direct && cache.direct.sha256 === entry.sha256
            ? cache.direct.result
            : await fetchBlob(pool, entry.sha256, { fetchImpl, cache, entry });
          writeCachedBlock(dirs, entry.sha256, fetched.buffer);
          const leasedAt = new Date(nowMs).toISOString();
          const expiresAt = rotationSec > 0 ? new Date(nowMs + rotationSec * 1000).toISOString() : null;
          const record = {
            schema: SCHEMA,
            accountKey,
            account: relAccount,
            source: pool.source,
            sourceLabel: sourceLabel(pool),
            sha256: entry.sha256,
            size: fetched.buffer.length,
            len1: fetched.layout.len1,
            len2: fetched.layout.len2,
            leasedAt,
            expiresAt,
            generation,
            rotationSec,
          };
          writePrivateJson(leaseFile, record);
          return {
            ok: true,
            reused: false,
            rotated: replacing,
            previousSha,
            sha256: entry.sha256,
            size: fetched.buffer.length,
            len1: fetched.layout.len1,
            len2: fetched.layout.len2,
            source: pool.source,
            sourceLabel: sourceLabel(pool),
            accountKey,
            account: relAccount,
            rel: `.runtime/licenses/${entry.sha256}.bin`,
            file: path.join(dirs.licensesDir, `${entry.sha256}.bin`),
            leaseFile,
            generation,
            leasedAt,
            expiresAt,
            counts: { total: all.length, alive: alive.length, burned: all.length - alive.length },
          };
        } catch (error) {
          lastError = error;
        }
      }
      return {
        ok: false,
        reason: lastError?.reason || 'fetch-failed',
        error: scrub(lastError?.message || 'could not fetch any pool block', pool.token),
        source: pool.source,
        accountKey,
      };
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof PoolError ? error.reason : 'error',
      error: scrub(error?.message || String(error), pool.token),
      source: pool.source,
      accountKey,
    };
  }
}

module.exports = {
  SCHEMA,
  DEFAULT_REPO,
  DEFAULT_DIR,
  DEFAULT_REF,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_API_BASE,
  PoolError,
  resolveConfig,
  describeConfig,
  sourceLabel,
  safeUrl,
  scrub,
  pathsFor,
  leaseFileFor,
  readLease,
  readBurned,
  burnBlock,
  normalizeListPayload,
  validateBlock,
  listPool,
  fetchBlob,
  pickIndex,
  leaseBlock,
};
