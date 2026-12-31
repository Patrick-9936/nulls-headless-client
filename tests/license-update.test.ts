// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
// Лицензия: извлечение из APK Signing Block, мета-кэш, staleness и автообновление.
// Сеть только локальная (node:http на 127.0.0.1), живой сервер не используется.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const L = require('../utils/LicenseUpdater');
const CLI = require('../lib/CLI');

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-license-'));
const clean = (dir) => fs.rmSync(dir, { recursive: true, force: true });

function makeLicence(seed, size = 128) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = (seed + i * 7) & 0xff;
  // bytes 0..7 are the "head"; +56 declares the trailing JSON tail length.
  buf.write('LIC', 0, 'latin1');
  buf[3] = seed & 0xff;
  buf.writeUInt16LE(Math.min(32, size - 58), 56);
  return buf;
}

function buildSigningBlock(entries) {
  const pairs = entries.map(({ id, value }) => {
    const len = 4 + value.length;
    const buf = Buffer.alloc(8 + len);
    buf.writeUInt32LE(len >>> 0, 0);
    buf.writeUInt32LE(Math.floor(len / 0x100000000), 4);
    buf.writeUInt32LE(id >>> 0, 8);
    value.copy(buf, 12);
    return buf;
  });
  const pairsBuf = Buffer.concat(pairs);
  const size = pairsBuf.length + 8 + 16; // pairs + footer size(8) + magic(16)
  const head = Buffer.alloc(8);
  head.writeUInt32LE(size >>> 0, 0);
  head.writeUInt32LE(Math.floor(size / 0x100000000), 4);
  const foot = Buffer.alloc(8 + 16);
  foot.writeUInt32LE(size >>> 0, 0);
  foot.writeUInt32LE(Math.floor(size / 0x100000000), 4);
  foot.write('APK Sig Block 42', 8, 'latin1');
  return Buffer.concat([head, pairsBuf, foot]);
}

function makeApk(licence, prefixLen = 256, extraEntries = []) {
  const signing = buildSigningBlock([
    { id: 0x12345678, value: Buffer.from('padding-pair') },
    ...extraEntries,
    { id: L.LICENCE_ID, value: licence },
    { id: 0x99999999, value: Buffer.from('tail-pair') },
  ]);
  const cd = Buffer.from('PK\x01\x02' + 'central-directory-bytes');
  const cdOff = prefixLen + signing.length;
  const eocd = Buffer.alloc(22);
  eocd.write('PK\x05\x06', 0, 'latin1');
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([Buffer.alloc(prefixLen, 0x41), signing, cd, eocd]);
}

// Local mock mirror + Range-capable APK endpoint with mutable state.
function createMock() {
  const licenceA = makeLicence(0x11, 128);
  const licenceB = makeLicence(0x22, 144);
  const state = {
    licence: licenceA,
    apk: makeApk(licenceA),
    version: '70.877',
    build: 'aaa111',
    file: 'nb.apk',
  };
  const requests = [];
  let base = '';
  const set = (licence, version = state.version, build = state.build) => {
    state.licence = licence;
    state.apk = makeApk(licence);
    state.version = version;
    state.build = build;
    return state;
  };
  const handler = (req, res) => {
    const u = new URL(req.url, 'http://local');
    requests.push({ method: req.method, url: req.url, range: req.headers.range || null });
    if (u.pathname === '/hang') return; // never answers -> timeout test
    if (u.pathname === '/mirror-503') {
      res.writeHead(503, { 'content-type': 'text/plain' });
      return res.end('mirror down');
    }
    if (u.pathname === '/latest-redirect') {
      res.writeHead(302, { Location: '/latest-redir-apk.json' });
      return res.end();
    }
    if (u.pathname === '/apk-redirect') {
      res.writeHead(302, { Location: '/apk' });
      return res.end();
    }
    if (u.pathname === '/latest.json' || u.pathname === '/latest-redir-apk.json') {
      const releaseUrl =
        u.pathname === '/latest-redir-apk.json' ? base + '/apk-redirect' : base + '/apk';
      const body = JSON.stringify({
        version: state.version,
        build: state.build,
        sha256: L.sha256(state.apk),
        size: state.apk.length,
        file: state.file,
        release_url: releaseUrl,
      });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      });
      return res.end(body);
    }
    if (u.pathname === '/latest-bad-apk.json') {
      const body = JSON.stringify({
        version: '70.877',
        build: 'bad',
        sha256: '0'.repeat(64),
        size: 16,
        file: 'bad.apk',
        release_url: base + '/bad',
      });
      res.writeHead(200, { 'content-length': Buffer.byteLength(body) });
      return res.end(body);
    }
    if (u.pathname === '/apk' || u.pathname === '/bad') {
      const body = u.pathname === '/bad' ? Buffer.from('not an apk at all') : state.apk;
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-length': body.length });
        return res.end();
      }
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (!m) {
          res.writeHead(416);
          return res.end();
        }
        const start = Number(m[1]);
        const end = Number(m[2]);
        if (start > end || end >= body.length) {
          res.writeHead(416, { 'content-range': `bytes */${body.length}` });
          return res.end();
        }
        const slice = body.subarray(start, end + 1);
        res.writeHead(206, {
          'content-range': `bytes ${start}-${end}/${body.length}`,
          'content-length': slice.length,
        });
        return res.end(slice);
      }
      res.writeHead(200, { 'content-length': body.length });
      return res.end(body);
    }
    res.writeHead(404);
    res.end('not found');
  };
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base,
        state,
        requests,
        set,
        reset: () => requests.splice(0, requests.length),
        licenceA,
        licenceB,
        apkA: () => makeApk(licenceA),
        apkB: () => makeApk(licenceB),
        mirror: () => base + '/latest.json',
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/update-license.js'), ...args], {
      cwd: ROOT,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

let mock;
before(async () => {
  mock = await createMock();
});
after(async () => {
  await mock.close();
});

test('parseEocd/parseLicence/validLicence: синтетический APK и ошибки', () => {
  const apk = makeApk(mock.licenceA);
  const tail = apk.subarray(apk.length - 256);
  const eocd = L.parseEocd(tail);
  assert.ok(eocd.cdOff > 0 && eocd.cdOff < apk.length);
  // прямой разбор signing block из буфера
  const signing = makeApk(mock.licenceA, 0);
  assert.deepEqual(L.parseLicence(signing), mock.licenceA);
  assert.equal(L.validLicence(mock.licenceA), true);
  assert.equal(L.validLicence(Buffer.alloc(10)), false);
  const tooBigTail = Buffer.from(mock.licenceA);
  tooBigTail.writeUInt16LE(60000, 56);
  assert.equal(L.validLicence(tooBigTail), false);
  assert.throws(() => L.parseLicence(Buffer.from('no signing block here')), /APK Signing Block not found/);
  assert.throws(() => L.parseEocd(Buffer.from('no eocd')), /EOCD not found/);
});

test('fetchLicence читает Range-хвост APK и достаёт точные байты блока', async () => {
  mock.set(mock.licenceA);
  const apk = mock.state.apk;
  const r = await L.fetchLicence(mock.base + '/apk', apk.length, { timeoutMs: 2000 });
  assert.equal(r.size, apk.length);
  assert.deepEqual(r.licence, mock.licenceA);
  const ranges = mock.requests.filter((x) => x.range);
  assert.ok(ranges.length >= 2, 'должны быть tail + signing block range');
  assert.ok(mock.requests.every((x) => x.url === '/apk'), 'полный APK не скачивается');
});

test('update: dry-run, atomic write, meta cache и пропуск APK-запросов', async () => {
  mock.set(mock.licenceA);
  const root = tempRoot();
  try {
    mock.reset();
    const dry = await L.update({ root, mirror: mock.mirror(), timeoutMs: 2000 });
    assert.equal(dry.ok, true);
    assert.equal(dry.status, 'available');
    assert.equal(dry.changed, true);
    assert.equal(dry.wrote, false);
    assert.equal(fs.existsSync(path.join(root, 'client-license.bin')), false);
    assert.equal(fs.existsSync(path.join(root, '.runtime', 'license-meta.json')), false);

    const written = await L.update({ root, mirror: mock.mirror(), timeoutMs: 2000, write: true });
    assert.equal(written.ok, true);
    assert.equal(written.status, 'updated');
    assert.equal(written.wrote, true);
    assert.equal(written.licence_size, mock.licenceA.length);
    assert.equal(written.licence_head, mock.licenceA.subarray(0, 8).toString('hex'));
    const onDisk = fs.readFileSync(path.join(root, 'client-license.bin'));
    assert.deepEqual(onDisk, mock.licenceA, 'байты блока сохранены без изменений');
    assert.equal(fs.statSync(path.join(root, 'client-license.bin')).mode & 0o777, 0o600);
    assert.ok(!fs.readdirSync(root).some((f) => f.includes('.tmp-')), 'нет временных файлов после rename');

    const metaPath = path.join(root, '.runtime', 'license-meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(meta.schema, 1);
    assert.equal(meta.apk.sha256, L.sha256(mock.state.apk));
    assert.equal(meta.apk.size, mock.state.apk.length);
    assert.equal(meta.apk.version, '70.877');
    assert.equal(meta.apk.build, 'aaa111');
    assert.equal(meta.licence.file, 'client-license.bin');
    assert.equal(meta.licence.size, mock.licenceA.length);
    assert.equal(meta.licence.head, mock.licenceA.subarray(0, 8).toString('hex'));
    assert.equal(meta.licence.sha256, L.sha256(mock.licenceA));
    assert.ok(!Number.isNaN(Date.parse(meta.updatedAt)));

    const local = L.inspectLocal({ root });
    assert.equal(local.valid, true);
    assert.equal(local.matchesMeta, true);
    assert.equal(L.cachedFresh({ root }), true);

    // Кэш совпадает с latest.json sha -> только один запрос latest.json, без Range.
    mock.reset();
    const cached = await L.update({ root, mirror: mock.mirror(), timeoutMs: 2000, write: true });
    assert.equal(cached.ok, true);
    assert.equal(cached.status, 'fresh');
    assert.equal(cached.changed, false);
    assert.equal(cached.wrote, false);
    assert.equal(cached.skippedNetwork, true);
    assert.equal(cached.cached, true);
    assert.equal(mock.requests.length, 1, 'должен быть только запрос latest.json');
    assert.match(mock.requests[0].url, /latest\.json$/);

    // force перечитывает signing block, но файл не меняется.
    mock.reset();
    const forced = await L.update({ root, mirror: mock.mirror(), timeoutMs: 2000, write: true, force: true });
    assert.equal(forced.ok, true);
    assert.equal(forced.changed, false);
    assert.equal(forced.wrote, false);
    assert.equal(forced.skippedNetwork, false);
    assert.ok(mock.requests.some((x) => x.range), 'force должен делать Range-запросы');
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA);
  } finally {
    clean(root);
  }
});

test('update: новая версия в зеркале, dry-run не пишет, запись обновляет meta', async () => {
  mock.set(mock.licenceA);
  const root = tempRoot();
  try {
    await L.update({ root, mirror: mock.mirror(), write: true, timeoutMs: 2000 });
    const oldMeta = fs.readFileSync(path.join(root, '.runtime', 'license-meta.json'), 'utf8');
    const oldBytes = fs.readFileSync(path.join(root, 'client-license.bin'));

    mock.set(mock.licenceB, '70.878', 'bbb222');
    mock.reset();
    const stale = await L.update({ root, mirror: mock.mirror(), timeoutMs: 2000 });
    assert.equal(stale.ok, true);
    assert.equal(stale.status, 'available');
    assert.equal(stale.stale, true);
    assert.equal(stale.changed, true);
    assert.equal(stale.wrote, false);
    assert.equal(stale.skippedNetwork, false);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), oldBytes);
    assert.equal(fs.readFileSync(path.join(root, '.runtime', 'license-meta.json'), 'utf8'), oldMeta);

    const updated = await L.update({ root, mirror: mock.mirror(), timeoutMs: 2000, write: true });
    assert.equal(updated.status, 'updated');
    assert.equal(updated.wrote, true);
    assert.equal(updated.licence_size, mock.licenceB.length);
    assert.equal(updated.licence_head, mock.licenceB.subarray(0, 8).toString('hex'));
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceB);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '.runtime', 'license-meta.json'), 'utf8'));
    assert.equal(meta.apk.version, '70.878');
    assert.equal(meta.apk.build, 'bbb222');
    assert.equal(meta.apk.sha256, L.sha256(mock.state.apk));
    assert.equal(meta.licence.sha256, L.sha256(mock.licenceB));
    assert.notEqual(meta.updatedAt, JSON.parse(oldMeta).updatedAt);
  } finally {
    clean(root);
  }
});

test('staleness: подменённый/отсутствующий файл и потерянная meta лечатся обновлением', async () => {
  mock.set(mock.licenceA);
  const root = tempRoot();
  try {
    await L.update({ root, mirror: mock.mirror(), write: true, timeoutMs: 2000 });
    // Подменяем файл на чужой валидный блок — meta больше не совпадает.
    fs.writeFileSync(path.join(root, 'client-license.bin'), mock.licenceB);
    let local = L.inspectLocal({ root });
    assert.equal(local.valid, true);
    assert.equal(local.matchesMeta, false);
    assert.equal(L.cachedFresh({ root }), false);
    mock.reset();
    const healed = await L.update({ root, mirror: mock.mirror(), write: true, timeoutMs: 2000 });
    assert.equal(healed.status, 'updated');
    assert.equal(healed.wrote, true);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA);
    assert.ok(mock.requests.some((x) => x.range), 'битый кэш не должен пропускать Range-запросы');

    // meta потеряна, но файл совпадает с зеркалом: Range читается, meta восстанавливается.
    fs.rmSync(path.join(root, '.runtime'), { recursive: true, force: true });
    local = L.inspectLocal({ root });
    assert.equal(local.meta, null);
    assert.equal(local.matchesMeta, false);
    const restored = await L.update({ root, mirror: mock.mirror(), write: true, timeoutMs: 2000 });
    assert.equal(restored.ok, true);
    assert.equal(restored.changed, false);
    assert.equal(restored.wrote, false);
    assert.equal(restored.skippedNetwork, false);
    assert.ok(fs.existsSync(path.join(root, '.runtime', 'license-meta.json')));

    // Файл удалён — обновление создаёт его заново.
    fs.rmSync(path.join(root, 'client-license.bin'));
    const recreated = await L.update({ root, mirror: mock.mirror(), write: true, timeoutMs: 2000 });
    assert.equal(recreated.status, 'updated');
    assert.equal(recreated.wrote, true);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA);
  } finally {
    clean(root);
  }
});

test('update: 302-редиректы зеркала и APK, bad APK и недоступное зеркало не ломают клиент', async () => {
  mock.set(mock.licenceA);
  const root = tempRoot();
  try {
    mock.reset();
    const redirected = await L.update({
      root,
      mirror: mock.base + '/latest-redirect',
      write: true,
      timeoutMs: 2000,
    });
    assert.equal(redirected.ok, true);
    assert.equal(redirected.wrote, true);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA);
    assert.ok(mock.requests.some((x) => x.url === '/apk-redirect'));
    assert.ok(mock.requests.some((x) => x.url === '/apk'));

    // Битый APK: ошибка возвращается результатом, файл не меняется.
    const beforeBytes = fs.readFileSync(path.join(root, 'client-license.bin'));
    const bad = await L.update({
      root,
      mirror: mock.base + '/latest-bad-apk.json',
      write: true,
      timeoutMs: 2000,
      force: true,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 'error');
    assert.equal(bad.reason, 'apk-fetch-failed');
    assert.match(bad.error, /EOCD|signing|range|HTTP/i);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), beforeBytes);

    // Недоступное зеркало: без исключения, cachedFresh отражает кэш.
    const offline = await L.update({
      root,
      mirror: 'http://127.0.0.1:1/latest.json',
      timeoutMs: 500,
    });
    assert.equal(offline.ok, false);
    assert.equal(offline.status, 'offline');
    assert.equal(offline.reason, 'mirror-unreachable');
    assert.equal(offline.cachedFresh, true);
    assert.equal(offline.stale, false);
    assert.ok(offline.error);

    // Таймаут запроса к зеркалу.
    mock.reset();
    const started = Date.now();
    const timedOut = await L.update({ root, mirror: mock.base + '/hang', timeoutMs: 150 });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.status, 'offline');
    assert.match(timedOut.error, /timeout/i);
    assert.ok(Date.now() - started < 3000);
  } finally {
    clean(root);
  }
});

test('CLI update-license.js: --check/--if-stale/--write/--json и коды выхода', async () => {
  mock.set(mock.licenceA, '70.877', 'aaa111');
  const root = tempRoot();
  try {
    const first = await runCli(['--root', root, '--mirror', mock.mirror(), '--write', '--json']);
    assert.equal(first.status, 0, first.stderr);
    const firstJson = JSON.parse(first.stdout.trim());
    assert.equal(firstJson.ok, true);
    assert.equal(firstJson.wrote, true);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA);

    const human = await runCli(['--root', root, '--mirror', mock.mirror(), '--if-stale', '--write']);
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /\[license\] up to date: 128 B \(sha [0-9a-f]{16}\) mirror 70\.877\/aaa111 \(cached\)/);

    mock.set(mock.licenceB, '70.878', 'bbb222');
    const checkStale = await runCli(['--root', root, '--mirror', mock.mirror(), '--check', '--json']);
    assert.equal(checkStale.status, 1, checkStale.stderr);
    const staleJson = JSON.parse(checkStale.stdout.trim());
    assert.equal(staleJson.ok, true);
    assert.equal(staleJson.stale, true);
    assert.equal(staleJson.changed, true);
    assert.equal(staleJson.wrote, false);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA, '--check не пишет');

    const auto = await runCli(['--root', root, '--mirror', mock.mirror(), '--write', '--if-stale', '--json']);
    assert.equal(auto.status, 0, auto.stderr);
    const autoJson = JSON.parse(auto.stdout.trim());
    assert.equal(autoJson.wrote, true);
    assert.equal(autoJson.licence_size, mock.licenceB.length);
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceB);

    const checkFresh = await runCli(['--root', root, '--mirror', mock.mirror(), '--check', '--json']);
    assert.equal(checkFresh.status, 0, checkFresh.stderr);
    assert.equal(JSON.parse(checkFresh.stdout.trim()).stale, false);

    // Зеркало недоступно: --check -> 2, --if-stale -> 0 (graceful).
    const offlineCheck = await runCli([
      '--root',
      root,
      '--mirror',
      mock.base + '/mirror-503',
      '--check',
      '--json',
      '--timeout',
      '500',
    ]);
    assert.equal(offlineCheck.status, 2, offlineCheck.stderr);
    const offlineJson = JSON.parse(offlineCheck.stdout.trim());
    assert.equal(offlineJson.ok, false);
    assert.equal(offlineJson.status, 'offline');

    const offlineAuto = await runCli([
      '--root',
      root,
      '--mirror',
      mock.base + '/mirror-503',
      '--write',
      '--if-stale',
      '--json',
      '--timeout',
      '500',
    ]);
    assert.equal(offlineAuto.status, 0, offlineAuto.stderr);
    assert.equal(JSON.parse(offlineAuto.stdout.trim()).status, 'offline');

    const badArg = await runCli(['--nope', '--json']);
    assert.equal(badArg.status, 2);
    assert.equal(JSON.parse(badArg.stdout.trim()).reason, 'bad-arguments');
  } finally {
    clean(root);
  }
});

test('CLI helpers: autoUpdateLicense/env/--no-auto-license и распознавание LoginFailed 8/11', () => {
  const saved = process.env.NULLS_AUTO_UPDATE_LICENSE;
  try {
    delete process.env.NULLS_AUTO_UPDATE_LICENSE;
    assert.equal(CLI.licenseAutoEnabled({}, {}), false);
    assert.equal(CLI.licenseAutoEnabled({}, { autoUpdateLicense: false }), false);
    assert.equal(CLI.licenseAutoEnabled({ noAutoLicense: true }, { autoUpdateLicense: true }), false);
    assert.equal(CLI.licenseAutoEnabled({ autoUpdate: true }, { autoUpdateLicense: false }), true);
    process.env.NULLS_AUTO_UPDATE_LICENSE = '0';
    assert.equal(CLI.licenseAutoEnabled({}, { autoUpdateLicense: true }), false);
    assert.equal(CLI.licenseAutoEnabled({ noAutoLicense: false }, { autoUpdateLicense: true }), false);
    process.env.NULLS_AUTO_UPDATE_LICENSE = '1';
    assert.equal(CLI.licenseAutoEnabled({}, { autoUpdateLicense: false }), true);
    assert.equal(CLI.licenseAutoEnabled({ noAutoLicense: true }, { autoUpdateLicense: false }), false);
  } finally {
    if (saved === undefined) delete process.env.NULLS_AUTO_UPDATE_LICENSE;
    else process.env.NULLS_AUTO_UPDATE_LICENSE = saved;
  }
  assert.equal(CLI.licenseUpdateTimeout({}, {}), 12000);
  assert.equal(CLI.licenseUpdateTimeout({ licenseTimeout: 2500 }, {}), 2500);
  assert.equal(CLI.licenseUpdateTimeout({}, { licenseUpdateTimeoutMs: 4000 }), 4000);
  assert.equal(CLI.licenseUpdateTimeout({ licenseTimeout: 999999 }, {}), 120000);
  assert.ok(CLI.isLicenseRejection({ details: { reason: 'login-failed', serverCode: 8 } }));
  assert.ok(CLI.isLicenseRejection({ details: { reason: 'login-failed', serverCode: 11 } }));
  assert.equal(CLI.isLicenseRejection({ details: { reason: 'login-failed', serverCode: 3 } }), false);
  assert.equal(CLI.isLicenseRejection({ details: { reason: 'login-failed', serverCode: 7 } }), false);
  assert.equal(CLI.isLicenseRejection(new Error('boom')), false);
});

test('connectWithRecovery: LoginFailed 8 обновляет лицензию из зеркала и повторяет вход один раз', async () => {
  mock.set(mock.licenceA, '70.877', 'aaa111');
  const root = tempRoot();
  const oldLicence = makeLicence(0x33, 96);
  fs.writeFileSync(path.join(root, 'client-license.bin'), oldLicence);
  const accountPath = path.join(root, 'account.json');
  const savedEnv = process.env.NULLS_LICENSE_MIRROR;
  const savedDebugger = globalThis.Debugger;
  const logs = [];
  process.env.NULLS_LICENSE_MIRROR = mock.mirror();
  globalThis.Debugger = {
    info: (message) => logs.push(String(message)),
    warn: (message) => logs.push(String(message)),
    error: (message) => logs.push(String(message)),
  };
  try {
    let made = 0;
    const reject = Object.assign(new Error('Сервер отклонил вход: 8'), {
      details: { serverCode: 8, reason: 'login-failed' },
    });
    const first = {
      closed: false,
      close() {
        this.closed = true;
      },
      lock: { release() {} },
      async connect() {
        throw reject;
      },
    };
    const second = {
      closed: false,
      close() {
        this.closed = true;
      },
      async connect() {
        return this;
      },
    };
    const result = await CLI.connectWithRecovery(first, {
      command: 'login',
      options: { root, licenseTimeout: 1000 },
      config: { clientLicensePath: 'client-license.bin' },
      accountPath,
      autoLicense: true,
      makeClient: () => {
        made++;
        return second;
      },
    });
    assert.equal(result, second);
    assert.equal(first.closed, true);
    assert.equal(made, 1, 'вход повторён ровно один раз');
    assert.deepEqual(fs.readFileSync(path.join(root, 'client-license.bin')), mock.licenceA);
    assert.ok(
      logs.some((line) => /^\[license\] updated 128 B \(sha [0-9a-f]{16}\) from mirror 70\.877\/aaa111$/.test(line)),
      `ожидался лог обновления, получено: ${logs.join(' | ')}`,
    );
  } finally {
    if (savedEnv === undefined) delete process.env.NULLS_LICENSE_MIRROR;
    else process.env.NULLS_LICENSE_MIRROR = savedEnv;
    globalThis.Debugger = savedDebugger;
    clean(root);
  }
});

test('connectWithRecovery: ошибка зеркала логируется, вход не зацикливается; account-not-found сохранён', async () => {
  const savedEnv = process.env.NULLS_LICENSE_MIRROR;
  const savedDebugger = globalThis.Debugger;
  const logs = [];
  globalThis.Debugger = {
    info: (message) => logs.push(String(message)),
    warn: (message) => logs.push(String(message)),
    error: (message) => logs.push(String(message)),
  };
  const root = tempRoot();
  try {
    fs.writeFileSync(path.join(root, 'client-license.bin'), makeLicence(0x44, 96));
    process.env.NULLS_LICENSE_MIRROR = 'http://127.0.0.1:1/latest.json';
    const reject = Object.assign(new Error('Сервер отклонил вход: 11'), {
      details: { serverCode: 11, reason: 'login-failed' },
    });
    let made = 0;
    const client = {
      close() {},
      lock: { release() {} },
      async connect() {
        throw reject;
      },
    };
    await assert.rejects(
      () =>
        CLI.connectWithRecovery(client, {
          command: 'login',
          options: { root, licenseTimeout: 1000 },
          config: {},
          accountPath: path.join(root, 'account.json'),
          autoLicense: true,
          makeClient: () => {
            made++;
            return client;
          },
        }),
      (error) => error === reject,
    );
    assert.equal(made, 0, 'при неудачном обновлении ретрая нет');
    assert.ok(logs.some((line) => line.startsWith('[license] update failed: ')));

    // Зеркало доступно, но сервер снова отвергает: только один ретрай.
    process.env.NULLS_LICENSE_MIRROR = mock.mirror();
    mock.set(mock.licenceA);
    fs.writeFileSync(path.join(root, 'client-license.bin'), mock.licenceA);
    let retries = 0;
    const alwaysReject = {
      close() {},
      lock: { release() {} },
      async connect() {
        throw reject;
      },
    };
    await assert.rejects(
      () =>
        CLI.connectWithRecovery(alwaysReject, {
          command: 'login',
          options: { root, licenseTimeout: 1000 },
          config: {},
          accountPath: path.join(root, 'account.json'),
          autoLicense: true,
          makeClient: () => {
            retries++;
            return alwaysReject;
          },
        }),
      (error) => error === reject,
    );
    assert.equal(retries, 1, 'new Client создаётся только для одного ретрая');

    // LoginFailed 3: пересоздание аккаунта по-прежнему работает.
    const accountPath = path.join(root, 'account.json');
    fs.writeFileSync(accountPath, JSON.stringify({ hi: 0, lo: 5, name: 'Keep', passToken: 'tok', club: '#X' }));
    const gone = Object.assign(new Error('Аккаунт не найден'), {
      details: { reason: 'account-not-found', serverCode: 3 },
    });
    const removed = {
      close() {},
      lock: { release() {} },
      async connect() {
        throw gone;
      },
    };
    const fresh = {
      async connect() {
        return this;
      },
      close() {},
    };
    let n = 0;
    const got = await CLI.connectWithRecovery(removed, {
      command: 'login',
      options: { root },
      config: {},
      accountPath,
      autoLicense: false,
      makeClient: () => {
        n++;
        return fresh;
      },
    });
    assert.equal(got, fresh);
    assert.equal(n, 1);
    const saved = JSON.parse(fs.readFileSync(accountPath, 'utf8'));
    assert.equal(saved.hi, 0);
    assert.equal(saved.lo, 0);
    assert.equal(saved.name, 'Keep');
    assert.equal(saved.passToken, null);
  } finally {
    if (savedEnv === undefined) delete process.env.NULLS_LICENSE_MIRROR;
    else process.env.NULLS_LICENSE_MIRROR = savedEnv;
    globalThis.Debugger = savedDebugger;
    clean(root);
  }
});
