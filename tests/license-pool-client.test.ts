// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
// Клиент приватного пула лицензий (utils/LicensePoolClient.js + CLI + tools/license-pool-fetch.js).
// Только локальные фикстуры и локальный HTTP-мок (127.0.0.1); живой сервер не используется.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const P = require('../utils/LicensePoolClient');
const M = require('../utils/LicenseMint');
const NullsLicense = require('../utils/NullsLicense');
const CLI = require('../lib/CLI');
const { parse } = require('../lib/Args');
const TOOL = path.join(ROOT, 'tools', 'license-pool-fetch.js');

const TOKEN = 'pool-secret-token-9f3c7a1b2d';
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const tempDir = (prefix = 'nulls-poolc-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const clean = (dir) => fs.rmSync(dir, { recursive: true, force: true });

function makeBlob(len1 = 195, len2 = 441, seed = 1) {
  const buf = Buffer.alloc(60 + len1 + len2);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < buf.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = (x >>> 24) & 0xff;
  }
  buf.writeUInt16LE(len1, 56);
  buf.writeUInt16LE(len2, 58 + len1);
  return buf;
}

function writeAccount(root, name, extra: Record<string, any> = {}) {
  const dir = path.join(root, 'accounts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify({ hi: 0, lo: 1234, name, deviceId: 'DEV' + name.toUpperCase(), ...extra }));
  return file;
}

function writeLocalPool(dir, blobs, indexOverride = null) {
  fs.mkdirSync(path.join(dir, 'licenses'), { recursive: true });
  const licenses: Record<string, any> = {};
  for (const buf of blobs) {
    const digest = sha(buf);
    fs.writeFileSync(path.join(dir, 'licenses', `${digest}.bin`), buf);
    licenses[digest] = { size: buf.length, len1: buf.readUInt16LE(56), len2: buf.readUInt16LE(58 + buf.readUInt16LE(56)) };
  }
  fs.writeFileSync(path.join(dir, 'licenses', 'index.json'), JSON.stringify(indexOverride || { licenses }, null, 2));
  return licenses;
}

function startServer(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, accept: req.headers.accept || '' });
        handler(req, res, requests);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        base: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function sendJson(res, status, obj, headers: Record<string, any> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
}

// Мок GitHub contents API + generic URL пула.
async function startMockPool({ blobs, token = TOKEN, noIndex = false, rateLimit = false, repo = P.DEFAULT_REPO, dir = P.DEFAULT_DIR, ref = P.DEFAULT_REF } = {}) {
  const bySha = new Map(blobs.map((b) => [sha(b), b]));
  const index = { licenses: {} };
  for (const b of blobs) index.licenses[sha(b)] = { size: b.length, addedAt: '2026-12-29T00:00:00Z' };
  const prefix = `/repos/${repo}/contents/${dir}`;
  const server = await startServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    if (p === `${prefix}/index.json`) {
      if (noIndex) return sendJson(res, 404, { message: 'Not Found' });
      if (rateLimit) return sendJson(res, 403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60) });
      if (req.headers.authorization !== `Bearer ${token}`) return sendJson(res, 401, { message: `Bad credentials for ${req.headers.authorization}` });
      if (u.searchParams.get('ref') !== ref) return sendJson(res, 404, { message: 'ref not found' });
      return sendJson(res, 200, { type: 'file', encoding: 'base64', size: JSON.stringify(index).length, content: Buffer.from(JSON.stringify(index)).toString('base64') });
    }
    if (p === prefix) {
      if (req.headers.authorization !== `Bearer ${token}`) return sendJson(res, 401, { message: 'Bad credentials' });
      return sendJson(res, 200, [...bySha.keys()].map((digest) => ({ name: `${digest}.bin`, type: 'file', size: bySha.get(digest).length })));
    }
    if (p.startsWith(`${prefix}/`) && p.endsWith('.bin')) {
      if (rateLimit) return sendJson(res, 403, { message: 'rate limited' }, { 'x-ratelimit-remaining': '0' });
      if (req.headers.authorization !== `Bearer ${token}`) return sendJson(res, 401, { message: 'Bad credentials' });
      const digest = path.basename(p, '.bin');
      const blob = bySha.get(digest);
      if (!blob) return sendJson(res, 404, { message: 'Not Found' });
      const accept = String(req.headers.accept || '');
      if (accept.includes('vnd.github.raw') && !accept.includes('json')) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': blob.length });
        return res.end(blob);
      }
      return sendJson(res, 200, { type: 'file', encoding: 'base64', size: blob.length, content: blob.toString('base64') });
    }
    if (p === '/pool/list.json') {
      if (req.headers.authorization !== `Bearer ${token}`) return sendJson(res, 401, { message: 'no auth' });
      return sendJson(res, 200, { licenses: [...bySha.keys()].map((digest) => ({ sha256: digest, size: bySha.get(digest).length })) });
    }
    if (p.startsWith('/pool/') && p.endsWith('.bin')) {
      if (req.headers.authorization !== `Bearer ${token}`) return sendJson(res, 401, { message: 'no auth' });
      const digest = path.basename(p, '.bin');
      const blob = bySha.get(digest);
      if (!blob) return sendJson(res, 404, { message: 'Not Found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': blob.length });
      return res.end(blob);
    }
    if (p === '/direct') {
      const blob = blobs[0];
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': blob.length });
      return res.end(blob);
    }
    if (p === '/direct-json') {
      const blob = blobs[1] || blobs[0];
      return sendJson(res, 200, { sha256: sha(blob), base64: blob.toString('base64') });
    }
    if (p === '/rate') return sendJson(res, 403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0' });
    if (p === '/leak') {
      res.writeHead(500, { 'content-type': 'text/plain' });
      return res.end(`server saw ${req.headers.authorization} and ${TOKEN}`);
    }
    return sendJson(res, 404, { message: 'Not Found' });
  });
  return { ...server, blobs: bySha };
}

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const saved: Record<string, any> = {};
  for (const key of keys) {
    saved[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined;
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  const restore = () => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (error) {
    restore();
    throw error;
  }
}

const NO_ENV = {
  LICENSE_POOL_TOKEN: undefined,
  LICENSE_POOL_REPO: undefined,
  LICENSE_POOL_DIR: undefined,
  LICENSE_POOL_REF: undefined,
  LICENSE_POOL_URL: undefined,
  LICENSE_POOL_PATH: undefined,
  LICENSE_POOL_TIMEOUT_MS: undefined,
  LICENSE_POOL_ROTATION: undefined,
  LICENSE_POOL_FORMAT: undefined,
  LICENSE_POOL_API_BASE: undefined,
  NULLS_LICENSE_POOL: undefined,
  GITHUB_TOKEN: undefined,
  GH_TOKEN: undefined,
};

function captureLogs(fn) {
  const saved = globalThis.Debugger;
  const logs = [];
  globalThis.Debugger = {
    info: (m) => logs.push(String(m)),
    warn: (m) => logs.push(String(m)),
    error: (m) => logs.push(String(m)),
  };
  return Promise.resolve()
    .then(() => fn(logs))
    .then(
      (value) => {
        globalThis.Debugger = saved;
        return { value, logs };
      },
      (error) => {
        globalThis.Debugger = saved;
        error.logs = logs;
        throw error;
      },
    );
}

test('resolveConfig: источники, приоритет токена, ротация, describeConfig без токена', () => {
  const env = { LICENSE_POOL_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp-other' };
  const def = P.resolveConfig({}, {}, env);
  assert.equal(def.source, 'github');
  assert.equal(def.repo, 'Patrick-9936/nb-fresh');
  assert.equal(def.dir, 'licenses');
  assert.equal(def.ref, 'main');
  assert.equal(def.token, TOKEN);
  assert.equal(def.apiBase, 'https://api.github.com');
  assert.equal(def.format, 'raw');
  assert.equal(def.timeoutMs, 8000);
  assert.equal(def.rotationSec, 0);
  assert.equal(def.rotate, false);
  assert.equal(P.resolveConfig({}, { licensePoolToken: 'cfg-tok-123' }, { GITHUB_TOKEN: 'ghp-other' }).token, 'cfg-tok-123');
  assert.equal(P.resolveConfig({}, {}, { GITHUB_TOKEN: 'ghp-other' }).token, 'ghp-other');
  assert.equal(P.resolveConfig({ licensePoolToken: 'opt-tok-123' }, { licensePoolToken: 'cfg' }, { LICENSE_POOL_TOKEN: 'env' }).token, 'opt-tok-123');
  assert.equal(P.resolveConfig({ licensePoolRepo: 'o/r', licensePoolDir: 'blocks/cur', licensePoolRef: 'dev', licensePoolFormat: 'base64' }, {}, {}).repo, 'o/r');
  assert.equal(P.resolveConfig({ licensePoolDir: 'blocks/cur' }, {}, {}).dir, 'blocks/cur');
  assert.equal(P.resolveConfig({ licensePoolRef: 'dev' }, {}, {}).ref, 'dev');
  assert.equal(P.resolveConfig({ licensePoolFormat: 'base64' }, {}, {}).format, 'base64');
  assert.equal(P.resolveConfig({ licensePoolUrl: 'https://vps.example/pool.json' }, {}, {}).source, 'url');
  assert.equal(P.resolveConfig({ licensePoolUrl: 'file:///tmp/my-pool' }, {}, {}).source, 'local');
  assert.equal(P.resolveConfig({ licensePoolUrl: 'file:///tmp/my-pool' }, {}, {}).localPath, '/tmp/my-pool');
  const envPool = P.resolveConfig({}, {}, { NULLS_LICENSE_POOL: '/tmp/local-pool' });
  assert.equal(envPool.source, 'local');
  assert.equal(envPool.localPath, '/tmp/local-pool');
  assert.equal(P.resolveConfig({}, {}, { NULLS_LICENSE_POOL: '1' }).source, 'github');
  assert.equal(P.resolveConfig({ licensePoolRotation: true }, {}, {}).rotate, true);
  assert.equal(P.resolveConfig({ licensePoolRotation: '90' }, {}, {}).rotationSec, 90);
  assert.equal(P.resolveConfig({ licensePoolTimeout: 5 }, {}, {}).timeoutMs, 500);
  assert.equal(P.resolveConfig({ licensePoolTimeout: 999999 }, {}, {}).timeoutMs, 60000);
  const described = P.describeConfig(def);
  assert.equal(described.tokenSet, true);
  assert.equal(JSON.stringify(described).includes(TOKEN), false);
  assert.equal('token' in described, false);
  assert.equal(P.describeConfig({ ...def, source: 'url', url: `https://x.test/p?token=${TOKEN}` }).url, 'https://x.test/p');
});

test('GitHub API: список, base64/raw блок, детерминированная аренда, кэш и права 0600', async () => {
  const root = tempDir();
  const blobs = [makeBlob(195, 441, 11), makeBlob(195, 441, 22), makeBlob(195, 441, 33)];
  const mock = await startMockPool({ blobs });
  try {
    const acc1 = writeAccount(root, 'one.json');
    const acc2 = writeAccount(root, 'two.json');
    const cfgB64 = { ...P.resolveConfig({ licensePoolApiBase: mock.base, licensePoolFormat: 'base64' }, {}, { LICENSE_POOL_TOKEN: TOKEN }), root };
    const listing = await P.listPool(cfgB64);
    assert.equal(listing.ok, true, listing.error);
    assert.equal(listing.source, 'github');
    assert.deepEqual(listing.entries.map((e) => e.sha256), blobs.map(sha).sort());
    assert.equal(mock.requests[0].auth, `Bearer ${TOKEN}`);

    const first = await P.leaseBlock({ root, accountPath: acc1, cfg: cfgB64 });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.reused, false);
    assert.equal(first.source, 'github');
    assert.ok(blobs.some((b) => sha(b) === first.sha256));
    assert.equal(fs.readFileSync(path.join(root, '.runtime', 'licenses', `${first.sha256}.bin`)).equals(blobs.find((b) => sha(b) === first.sha256)), true);
    assert.equal(fs.statSync(path.join(root, '.runtime', 'licenses', `${first.sha256}.bin`)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(root, '.runtime', 'license-leases', `${first.accountKey}.json`)).mode & 0o777, 0o600);
    const leaseJson = JSON.parse(fs.readFileSync(first.leaseFile, 'utf8'));
    assert.equal(leaseJson.sha256, first.sha256);
    assert.equal(leaseJson.generation, 0);
    assert.equal(JSON.stringify(leaseJson).includes(TOKEN), false);
    // base64-режим: blob запрошен с Accept JSON
    const blobReqs = mock.requests.filter((r) => r.url.includes(`${first.sha256}.bin`));
    assert.equal(blobReqs.length, 1);
    assert.match(blobReqs[0].accept, /vnd\.github\+json/);

    const requestsBefore = mock.requests.length;
    const second = await P.leaseBlock({ root, accountPath: acc1, cfg: cfgB64 });
    assert.equal(second.ok, true);
    assert.equal(second.reused, true);
    assert.equal(second.sha256, first.sha256);
    assert.equal(mock.requests.length, requestsBefore, 'кэш не должен ходить в сеть');

    const other = await P.leaseBlock({ root, accountPath: acc2, cfg: cfgB64 });
    assert.equal(other.ok, true, other.error);
    assert.equal(other.reused, false);
    assert.equal(other.accountKey === first.accountKey, false);

    // Детерминизм без файла аренды: тот же аккаунт снова получает тот же sha.
    fs.rmSync(path.join(root, '.runtime', 'license-leases'), { recursive: true, force: true });
    const again = await P.leaseBlock({ root, accountPath: acc1, cfg: cfgB64 });
    assert.equal(again.ok, true, again.error);
    assert.equal(again.sha256, first.sha256);
    assert.equal(again.generation, 0);

    // raw-режим и fallback на список каталога без index.json.
    const acc3 = writeAccount(root, 'three.json');
    const cfgRaw = { ...P.resolveConfig({ licensePoolApiBase: mock.base }, {}, { LICENSE_POOL_TOKEN: TOKEN }), root };
    const rawLease = await P.leaseBlock({ root, accountPath: acc3, cfg: cfgRaw });
    assert.equal(rawLease.ok, true, rawLease.error);
    const rawBlobReq = mock.requests.filter((r) => r.url.includes(`${rawLease.sha256}.bin`)).pop();
    assert.match(rawBlobReq.accept, /vnd\.github\.raw/);

    const noIndex = await startMockPool({ blobs, noIndex: true });
    try {
      const cfgList = { ...P.resolveConfig({ licensePoolApiBase: noIndex.base }, {}, { LICENSE_POOL_TOKEN: TOKEN }), root };
      const listed = await P.listPool(cfgList);
      assert.equal(listed.ok, true, listed.error);
      assert.equal(listed.entries.length, 3);
      assert.equal(noIndex.requests.some((r) => r.url.endsWith('/contents/licenses?ref=main')), true);
    } finally {
      await noIndex.close();
    }
  } finally {
    await mock.close();
    clean(root);
  }
});

test('локальный пул: file://, lease/reuse/rotate/TTL, burn, meta.json license-pool', async () => {
  const root = tempDir();
  const poolDir = path.join(root, 'pool');
  const blobs = [makeBlob(195, 441, 101), makeBlob(195, 441, 102), makeBlob(195, 441, 103)];
  writeLocalPool(poolDir, blobs);
  fs.writeFileSync(path.join(root, 'client-license.bin'), makeBlob(195, 441, 999));
  try {
    const acc = writeAccount(root, 'local.json');
    const cfg = { ...P.resolveConfig({ licensePoolPath: poolDir }, {}, {}), root };
    assert.equal(cfg.source, 'local');
    const listing = await P.listPool(cfg);
    assert.equal(listing.ok, true, listing.error);
    assert.equal(listing.entries.length, 3);

    const l1 = await P.leaseBlock({ root, accountPath: acc, cfg, now: 1_000_000 });
    assert.equal(l1.ok, true, l1.error);
    assert.equal(l1.reused, false);
    assert.equal(l1.size, 696);
    const l2 = await P.leaseBlock({ root, accountPath: acc, cfg, now: 1_000_010 });
    assert.equal(l2.reused, true);
    assert.equal(l2.sha256, l1.sha256);

    const rotated = await P.leaseBlock({ root, accountPath: acc, cfg, rotate: true, now: 1_000_020 });
    assert.equal(rotated.ok, true, rotated.error);
    assert.equal(rotated.rotated, true);
    assert.notEqual(rotated.sha256, l1.sha256);
    assert.equal(rotated.generation, 1);
    assert.equal(rotated.previousSha, l1.sha256);

    // TTL ротации: до истечения кэш, после — следующий блок.
    const cfgTtl = { ...P.resolveConfig({ licensePoolPath: poolDir, licensePoolRotation: 60 }, {}, {}), root };
    const accTtl = writeAccount(root, 'ttl.json');
    const t0 = 2_000_000;
    const t1 = await P.leaseBlock({ root, accountPath: accTtl, cfg: cfgTtl, now: t0 });
    assert.equal(t1.ok, true, t1.error);
    const t2 = await P.leaseBlock({ root, accountPath: accTtl, cfg: cfgTtl, now: t0 + 30_000 });
    assert.equal(t2.reused, true);
    assert.equal(t2.sha256, t1.sha256);
    const t3 = await P.leaseBlock({ root, accountPath: accTtl, cfg: cfgTtl, now: t0 + 61_000 });
    assert.equal(t3.reused, false);
    assert.equal(t3.rotated, true);
    assert.notEqual(t3.sha256, t1.sha256);

    // Burn: блок мёртв локально, аренда выдаёт другой, затем pool-exhausted.
    const b1 = await P.burnBlock({ root, sha256: l1.sha256, reason: 'LoginFailed error=8', errorCode: 8, accountKey: l1.accountKey });
    assert.equal(b1.ok, true);
    assert.equal(b1.already, false);
    assert.equal(P.readBurned(root)[l1.sha256].errorCode, 8);
    assert.equal(fs.statSync(path.join(root, '.runtime', 'license-pool-burned.json')).mode & 0o777, 0o600);
    // Принудительно сажаем аккаунт на сгоревший блок, чтобы проверить переаренду.
    const leaseFile = P.leaseFileFor(root, l1.accountKey);
    const rec = JSON.parse(fs.readFileSync(leaseFile, 'utf8'));
    rec.sha256 = l1.sha256;
    fs.writeFileSync(leaseFile, JSON.stringify(rec));
    const afterBurn = await P.leaseBlock({ root, accountPath: acc, cfg });
    assert.equal(afterBurn.ok, true, afterBurn.error);
    assert.notEqual(afterBurn.sha256, l1.sha256);
    assert.equal(afterBurn.rotated, true);
    for (const b of blobs) await P.burnBlock({ root, sha256: sha(b), reason: 'test' });
    const exhausted = await P.leaseBlock({ root, accountPath: acc, cfg });
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.reason, 'pool-exhausted');

    // file:// URL и пустой/отсутствующий каталог.
    const fileCfg = { ...P.resolveConfig({ licensePoolUrl: `file://${poolDir}` }, {}, {}), root };
    assert.equal(fileCfg.source, 'local');
    assert.equal((await P.listPool(fileCfg)).entries.length, 3);
    const missing = await P.leaseBlock({ root, accountPath: acc, cfg: { ...P.resolveConfig({ licensePoolPath: path.join(root, 'nope') }, {}, {}), root } });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, 'not-found');

    // Формат tools/license-pool.js: meta.json + licenses/<sha>.bin, burned/revoked пропускаются.
    const toolPool = path.join(root, 'toolpool');
    fs.mkdirSync(path.join(toolPool, 'licenses'), { recursive: true });
    const entries: Record<string, any> = {};
    blobs.forEach((b, i) => {
      fs.writeFileSync(path.join(toolPool, 'licenses', `${sha(b)}.bin`), b);
      entries[sha(b)] = { sha: sha(b), size: b.length, status: i === 0 ? 'burned' : i === 1 ? 'revoked' : 'available' };
    });
    fs.writeFileSync(path.join(toolPool, 'meta.json'), JSON.stringify({ schema: 1, entries }));
    const toolCfg = { ...P.resolveConfig({ licensePoolPath: toolPool }, {}, {}), root };
    const toolList = await P.listPool(toolCfg);
    assert.deepEqual(toolList.entries.map((e) => e.sha256), [sha(blobs[2])]);
  } finally {
    clean(root);
  }
});

test('общий client-license.bin не арендуется из пула, пока есть приватный блок', async () => {
  const root = tempDir();
  const poolDir = path.join(root, 'pool');
  const shared = makeBlob(195, 441, 801);
  const priv = makeBlob(195, 441, 802);
  fs.writeFileSync(path.join(root, 'client-license.bin'), shared);
  writeLocalPool(poolDir, [shared, priv]);
  try {
    const cfg = { ...P.resolveConfig({ licensePoolPath: poolDir }, {}, {}), root };
    for (const name of ['a.json', 'b.json', 'c.json']) {
      const acc = writeAccount(root, name);
      const res = await P.leaseBlock({ root, accountPath: acc, cfg });
      assert.equal(res.ok, true, res.error);
      assert.equal(res.sha256, sha(priv), 'арендуется только приватный блок');
    }
    // Если приватного блока нет — pool-exhausted, а не тихая выдача общего.
    const onlyShared = path.join(root, 'only-shared');
    writeLocalPool(onlyShared, [shared]);
    const exhausted = await P.leaseBlock({ root, accountPath: writeAccount(root, 'd.json'), cfg: { ...P.resolveConfig({ licensePoolPath: onlyShared }, {}, {}), root } });
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.reason, 'pool-exhausted');
    assert.match(exhausted.error, /shared client-license\.bin/);
  } finally {
    clean(root);
  }
});

test('URL-пул: JSON-список, direct raw/base64, 401/rate-limit/offline, токен не утекает', async () => {
  const root = tempDir();
  const blobs = [makeBlob(195, 441, 201), makeBlob(195, 441, 202)];
  const mock = await startMockPool({ blobs });
  try {
    const acc = writeAccount(root, 'url.json');
    const cfgUrl = { ...P.resolveConfig({ licensePoolUrl: `${mock.base}/pool/list.json` }, {}, { LICENSE_POOL_TOKEN: TOKEN }), root };
    const lease = await P.leaseBlock({ root, accountPath: acc, cfg: cfgUrl });
    assert.equal(lease.ok, true, lease.error);
    assert.equal(lease.source, 'url');
    assert.ok(blobs.some((b) => sha(b) === lease.sha256));
    const listReq = mock.requests.find((r) => r.url === '/pool/list.json');
    assert.equal(listReq.auth, `Bearer ${TOKEN}`);
    const blobReq = mock.requests.find((r) => r.url === `/pool/${lease.sha256}.bin`);
    assert.equal(blobReq.auth, `Bearer ${TOKEN}`);

    // direct raw: список и блок — один и тот же ответ, повторного запроса нет.
    const accDirect = writeAccount(root, 'direct.json');
    const cfgDirect = { ...P.resolveConfig({ licensePoolUrl: `${mock.base}/direct` }, {}, {}), root };
    const direct = await P.leaseBlock({ root, accountPath: accDirect, cfg: cfgDirect });
    assert.equal(direct.ok, true, direct.error);
    assert.equal(direct.sha256, sha(blobs[0]));
    assert.equal(fs.readFileSync(direct.file).equals(blobs[0]), true);
    assert.equal(mock.requests.filter((r) => r.url === '/direct').length, 1);

    // direct JSON base64
    const accJson = writeAccount(root, 'directjson.json');
    const cfgJson = { ...P.resolveConfig({ licensePoolUrl: `${mock.base}/direct-json` }, {}, {}), root };
    const directJson = await P.leaseBlock({ root, accountPath: accJson, cfg: cfgJson });
    assert.equal(directJson.ok, true, directJson.error);
    assert.equal(directJson.sha256, sha(blobs[1]));
    assert.equal(fs.readFileSync(directJson.file).equals(blobs[1]), true);

    await mock.close();

    // Нет токена для GitHub — быстрый отказ без сети (свежий аккаунт без кэша).
    const accNoTok = writeAccount(root, 'notok.json');
    const noTokCfg = { ...P.resolveConfig({ licensePoolApiBase: mock.base }, {}, {}), root };
    const noTok = await P.leaseBlock({ root, accountPath: accNoTok, cfg: noTokCfg });
    assert.equal(noTok.ok, false);
    assert.equal(noTok.reason, 'missing-token');
    assert.match(noTok.error, /LICENSE_POOL_TOKEN/);

    // Offline URL: таймаут/соединение за < 3 c, без исключения.
    const accOffline = writeAccount(root, 'offline.json');
    const t0 = Date.now();
    const offlineCfg = { ...P.resolveConfig({ licensePoolUrl: 'http://127.0.0.1:1/pool.json', licensePoolTimeout: 500 }, {}, { LICENSE_POOL_TOKEN: TOKEN }), root };
    const offline = await P.leaseBlock({ root, accountPath: accOffline, cfg: offlineCfg });
    assert.equal(offline.ok, false);
    assert.ok(['network', 'timeout'].includes(offline.reason), offline.reason);
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(JSON.stringify(offline).includes(TOKEN), false);
  } finally {
    await mock.close().catch(() => {});
    clean(root);
  }
});

test('URL/GitHub ошибки: 401, rate-limit 403, сервер эхом токена — токен не попадает в результат', async () => {
  const root = tempDir();
  const blobs = [makeBlob(195, 441, 301)];
  const mock = await startMockPool({ blobs, rateLimit: true });
  try {
    const acc = writeAccount(root, 'err.json');
    const badTok = 'wrong-token-abcdef123456';
    const cfg = { ...P.resolveConfig({ licensePoolApiBase: mock.base }, {}, { LICENSE_POOL_TOKEN: badTok }), root };
    const res = await P.leaseBlock({ root, accountPath: acc, cfg });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'rate-limit');
    assert.match(res.error, /5000/);
    assert.equal(JSON.stringify(res).includes(badTok), false);
    const badPlain = await P.listPool({ ...cfg, token: badTok });
    assert.equal(badPlain.ok, false);
    assert.equal(badPlain.reason, 'rate-limit');
    assert.equal(JSON.stringify(badPlain).includes(badTok), false);
  } finally {
    await mock.close();
  }
  const mock2 = await startMockPool({ blobs });
  try {
    const acc = path.join(root, 'accounts', 'one.json');
    const badTok = 'wrong-token-abcdef123456';
    const cfg = { ...P.resolveConfig({ licensePoolApiBase: mock2.base }, {}, { LICENSE_POOL_TOKEN: badTok }), root };
    const res = await P.leaseBlock({ root, accountPath: acc, cfg });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'auth');
    const leakCfg = { ...P.resolveConfig({ licensePoolUrl: `${mock2.base}/leak?token=${TOKEN}` }, {}, { LICENSE_POOL_TOKEN: TOKEN }), root };
    const leak = await P.leaseBlock({ root, accountPath: acc, cfg: leakCfg });
    assert.equal(leak.ok, false);
    assert.equal(JSON.stringify(leak).includes(TOKEN), false);
    assert.equal(JSON.stringify(leak).includes('Bearer'), false);
    assert.equal(JSON.stringify(P.describeConfig(leakCfg)).includes(TOKEN), false);
    assert.equal(P.sourceLabel(leakCfg).includes(TOKEN), false);
  } finally {
    await mock2.close();
    clean(root);
  }
});

test('CLI: флаги/конфиг/env licensePool, preparePoolLease, fallback и NullsLicense.apply на 696 B', async () => {
  const parsed = parse([
    'login',
    '--license-pool',
    '--license-rotate',
    '--license-pool-repo',
    'o/r',
    '--license-pool-dir',
    'pool',
    '--license-pool-ref',
    'dev',
    '--license-pool-url',
    'https://pool.example/list.json',
    '--license-pool-path',
    '/tmp/pool',
    '--license-pool-timeout',
    '2000',
    '--license-pool-rotation',
    '60',
    '--no-license-pool',
  ]).options;
  assert.equal(parsed.licensePool, true);
  assert.equal(parsed.licenseRotate, true);
  assert.equal(parsed.noLicensePool, true);
  assert.equal(parsed.licensePoolRepo, 'o/r');
  assert.equal(parsed.licensePoolDir, 'pool');
  assert.equal(parsed.licensePoolRef, 'dev');
  assert.equal(parsed.licensePoolUrl, 'https://pool.example/list.json');
  assert.equal(parsed.licensePoolPath, '/tmp/pool');
  assert.equal(parsed.licensePoolTimeout, '2000');
  assert.equal(parsed.licensePoolRotation, '60');

  await withEnv({ ...NO_ENV }, async () => {
    assert.equal(CLI.licensePoolEnabled({}, {}), false, 'по умолчанию выключено');
    assert.equal(CLI.licensePoolEnabled({ licensePool: true }, {}), true);
    assert.equal(CLI.licensePoolEnabled({}, { licensePool: true }), true);
    assert.equal(CLI.licensePoolEnabled({}, { licensePool: { repo: 'o/r' } }), true);
    assert.equal(CLI.licensePoolEnabled({}, { licensePool: { enabled: false } }), false);
    assert.equal(CLI.licensePoolEnabled({ noLicensePool: true }, { licensePool: true }), false);
    process.env.NULLS_LICENSE_POOL = '1';
    assert.equal(CLI.licensePoolEnabled({}, { licensePool: false }), true);
    process.env.NULLS_LICENSE_POOL = '0';
    assert.equal(CLI.licensePoolEnabled({}, { licensePool: true }), false);
    process.env.NULLS_LICENSE_POOL = '/tmp/pool';
    assert.equal(CLI.licensePoolEnabled({}, {}), true);
    delete process.env.NULLS_LICENSE_POOL;
  });

  const root = tempDir();
  const shared = makeBlob(195, 441, 500);
  fs.writeFileSync(path.join(root, 'client-license.bin'), shared);
  const poolDir = path.join(root, 'pool');
  const blobs = [makeBlob(195, 441, 501), makeBlob(195, 441, 502)];
  writeLocalPool(poolDir, blobs);
  const accountPath = writeAccount(root, 'bot.json');
  try {
    await withEnv({ ...NO_ENV }, async () => {
      const state: Record<string, any> = {};
      const leased = await captureLogs(async (logs) => {
        const lease = await CLI.preparePoolLease({ root, licensePoolPath: poolDir }, {}, accountPath, state);
        assert.ok(lease);
        assert.equal(state.lease.sha256, lease.sha256);
        assert.ok(logs.some((l) => /^\[license\] leased [0-9a-f]{64} from pool \(local, 696 B/.test(l)));
        assert.equal(logs.join('\n').includes(TOKEN), false);
        const applied = NullsLicense.apply({ clientLicensePath: state.lease.rel, apkSize: 1360688785 }, root);
        const extra = applied.createHelloExtra();
        assert.ok(extra.subarray(0, 696).equals(fs.readFileSync(lease.file)));
        const hello = JSON.parse(extra.subarray(696, -1).toString());
        assert.equal(hello.features[0], 'challenge');
        assert.equal(extra.at(-1), 0);
        return lease;
      });
      assert.equal(leased.logs.length, 1);

      const state2: Record<string, any> = {};
      const fallbackAccount = writeAccount(root, 'fallback.json');
      const fallback = await captureLogs(async () => {
        const res = await CLI.preparePoolLease({ root }, {}, fallbackAccount, state2);
        assert.equal(res, null);
        assert.equal(state2.lease, null);
        const applied = NullsLicense.apply({ clientLicensePath: 'client-license.bin', apkSize: 1360688785 }, root);
        assert.ok(applied.createHelloExtra().subarray(0, 696).equals(shared));
        return state2;
      });
      assert.ok(fallback.logs.some((l) => l.startsWith('[license] pool unavailable: LICENSE_POOL_TOKEN is not set')));
      assert.ok(fallback.logs.some((l) => l.includes('using local client-license.bin')));
      assert.equal(fallback.value.lease, null);

      const state3: Record<string, any> = {};
      const offlineAccount = writeAccount(root, 'offline-cli.json');
      const t0 = Date.now();
      const offline = await captureLogs(async () =>
        CLI.preparePoolLease({ root, licensePoolUrl: 'http://127.0.0.1:1/x', licensePoolTimeout: 500 }, {}, offlineAccount, state3),
      );
      assert.equal(offline.value, null);
      assert.ok(Date.now() - t0 < 3000);
      assert.ok(offline.logs.some((l) => l.startsWith('[license] pool unavailable:')));
    });
  } finally {
    clean(root);
  }
});

test('connectWithRecovery: LoginFailed 8 на арендованном блоке — burn + next lease, ровно один ретрай', async () => {
  const root = tempDir();
  const poolDir = path.join(root, 'pool');
  const blobs = [makeBlob(195, 441, 601), makeBlob(195, 441, 602)];
  writeLocalPool(poolDir, blobs);
  fs.writeFileSync(path.join(root, 'client-license.bin'), makeBlob(195, 441, 600));
  const accountPath = writeAccount(root, 'rec.json');
  try {
    await withEnv({ ...NO_ENV }, async () => {
      const cfg = { ...P.resolveConfig({ licensePoolPath: poolDir }, {}, {}), root };
      const firstLease = await P.leaseBlock({ root, accountPath, cfg });
      assert.equal(firstLease.ok, true, firstLease.error);
      const state = { enabled: true, lease: firstLease, cfg };
      const reject8 = Object.assign(new Error('Сервер отклонил вход: 8'), {
        details: { serverCode: 8, reason: 'login-failed' },
      });
      const first = {
        closed: false,
        close() {
          this.closed = true;
        },
        lock: { release() {} },
        async connect() {
          throw reject8;
        },
      };
      const second = {
        closed: false,
        close() {},
        lock: { release() {} },
        async connect() {
          return this;
        },
      };
      let made = 0;
      const captured = [];
      const savedDebugger = globalThis.Debugger;
      globalThis.Debugger = { info: (m) => captured.push(String(m)), warn: (m) => captured.push(String(m)), error: (m) => captured.push(String(m)) };
      let result;
      try {
        result = await CLI.connectWithRecovery(first, {
          command: 'login',
          options: { root },
          config: {},
          accountPath,
          autoLicense: false,
          poolState: state,
          makeClient: () => {
            made++;
            return second;
          },
        });
      } finally {
        globalThis.Debugger = savedDebugger;
      }
      assert.equal(result, second);
      assert.equal(first.closed, true);
      assert.equal(made, 1);
      assert.notEqual(state.lease.sha256, firstLease.sha256);
      assert.ok(P.readBurned(root)[firstLease.sha256]);
      assert.ok(captured.includes(`[license] block ${firstLease.sha256} burned (error=8), leasing next`));
      assert.ok(captured.some((l) => l.startsWith(`[license] leased ${state.lease.sha256} from pool`)));
      assert.equal(captured.join('\n').includes(TOKEN), false);

      // Второй отказ: новый блок тоже сгорает, пул пуст, ретраев больше нет.
      const firstLease2 = state.lease;
      const reject11 = Object.assign(new Error('Сервер отклонил вход: 11'), {
        details: { serverCode: 11, reason: 'login-failed' },
      });
      const always = {
        close() {},
        lock: { release() {} },
        async connect() {
          throw reject11;
        },
      };
      let made2 = 0;
      const captured2 = [];
      globalThis.Debugger = { info: (m) => captured2.push(String(m)), warn: (m) => captured2.push(String(m)), error: (m) => captured2.push(String(m)) };
      try {
        await assert.rejects(
          () =>
            CLI.connectWithRecovery(always, {
              command: 'login',
              options: { root },
              config: {},
              accountPath,
              autoLicense: false,
              poolState: state,
              makeClient: () => {
                made2++;
                return always;
              },
            }),
          (error) => error === reject11,
        );
      } finally {
        globalThis.Debugger = savedDebugger;
      }
      assert.equal(made2, 0, 'без замены блок не ретраится');
      assert.ok(P.readBurned(root)[firstLease2.sha256]);
      assert.ok(captured2.some((l) => l.includes(`[license] block ${firstLease2.sha256} burned (error=11), leasing next`)));
      assert.ok(captured2.some((l) => l.startsWith('[license] pool has no replacement block: all 2 pool block(s) are burned')));
    });
  } finally {
    clean(root);
  }
});

test('tools/license-pool-fetch.js: list/lease/burn локального пула, --json без токена', () => {
  const root = tempDir();
  const poolDir = path.join(root, 'pool');
  const blobs = [makeBlob(195, 441, 701), makeBlob(195, 441, 702)];
  writeLocalPool(poolDir, blobs);
  writeAccount(root, 'tool.json');
  try {
    const env = { ...process.env };
    for (const key of Object.keys(NO_ENV)) delete env[key];
    env.LICENSE_POOL_TOKEN = TOKEN;
    const run = (args) =>
      spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 20000, env });

    const help = run(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /license-pool-fetch/);

    const list = run(['list', '--path', poolDir, '--root', root, '--json']);
    assert.equal(list.status, 0, list.stderr);
    const listJson = JSON.parse(list.stdout.trim());
    assert.equal(listJson.ok, true);
    assert.equal(listJson.count, 2);
    assert.equal(list.stdout.includes(TOKEN), false);
    assert.equal(list.stderr.includes(TOKEN), false);

    const lease1 = run(['lease', '--path', poolDir, '--root', root, '--account', 'accounts/tool.json', '--json']);
    assert.equal(lease1.status, 0, lease1.stderr);
    const leaseJson = JSON.parse(lease1.stdout.trim());
    assert.equal(leaseJson.ok, true);
    assert.equal(leaseJson.reused, false);
    assert.ok(leaseJson.rel.startsWith('.runtime/licenses/'));
    assert.equal(lease1.stdout.includes(TOKEN), false);
    assert.equal(lease1.stderr.includes(TOKEN), false);

    const lease2 = run(['lease', '--path', poolDir, '--root', root, '--account', 'accounts/tool.json', '--json']);
    assert.equal(lease2.status, 0, lease2.stderr);
    assert.equal(JSON.parse(lease2.stdout.trim()).reused, true);

    const burn = run(['burn', '--sha', leaseJson.sha256, '--root', root, '--reason', 'manual', '--json']);
    assert.equal(burn.status, 0, burn.stderr);
    assert.equal(JSON.parse(burn.stdout.trim()).ok, true);
    assert.ok(P.readBurned(root)[leaseJson.sha256]);

    const bad = run(['lease', '--json']);
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(bad.stdout.trim()).reason, 'bad-arguments');
  } finally {
    clean(root);
  }
});
