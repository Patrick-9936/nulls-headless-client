export {};
// Явные источники лицензии: --license-file/--license-apk/--license-installed/--license-dir,
// запрет автообновления/перезаписи пользовательского файла, локальная папка с произвольными *.bin.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CLI = require('../lib/CLI');
const P = require('../utils/LicensePoolClient');
const M = require('../utils/LicenseMint');

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-lsrc-'));
const clean = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeBlob(len1 = 195, len2 = 441, seed = 7) {
  const buf = Buffer.alloc(60 + len1 + len2);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < buf.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = (x >>> 24) & 0xff;
  }
  buf.writeUInt16LE(len1, 56);
  buf.writeUInt16LE(len2, 58 + len1);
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
  const size = pairsBuf.length + 8 + 16;
  const head = Buffer.alloc(8);
  head.writeUInt32LE(size >>> 0, 0);
  head.writeUInt32LE(Math.floor(size / 0x100000000), 4);
  const foot = Buffer.alloc(24);
  foot.writeUInt32LE(size >>> 0, 0);
  foot.writeUInt32LE(Math.floor(size / 0x100000000), 4);
  foot.write('APK Sig Block 42', 8, 'latin1');
  return Buffer.concat([head, pairsBuf, foot]);
}

function makeApk(licence) {
  const signing = buildSigningBlock([
    { id: 0x12345678, value: Buffer.from('padding-pair') },
    { id: M.LICENCE_ID, value: licence },
  ]);
  const prefix = Buffer.alloc(256, 0x41);
  const cdOff = prefix.length + signing.length;
  const cd = Buffer.from('PK\x01\x02centraldir');
  const eocd = Buffer.alloc(22);
  eocd.write('PK\x05\x06', 0, 'latin1');
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([prefix, signing, cd, eocd]);
}

test('licenseAutoEnabled по умолчанию выключен; включается только явно', () => {
  const saved = process.env.NULLS_AUTO_UPDATE_LICENSE;
  try {
    delete process.env.NULLS_AUTO_UPDATE_LICENSE;
    assert.equal(CLI.licenseAutoEnabled({}, {}), false);
    assert.equal(CLI.licenseAutoEnabled({}, { autoUpdateLicense: true }), true);
    assert.equal(CLI.licenseAutoEnabled({ autoUpdate: true }, { autoUpdateLicense: false }), true);
    assert.equal(CLI.licenseAutoEnabled({ noAutoLicense: true }, { autoUpdateLicense: true }), false);
    process.env.NULLS_AUTO_UPDATE_LICENSE = '1';
    assert.equal(CLI.licenseAutoEnabled({}, {}), true);
  } finally {
    if (saved === undefined) delete process.env.NULLS_AUTO_UPDATE_LICENSE;
    else process.env.NULLS_AUTO_UPDATE_LICENSE = saved;
  }
});

test('resolveExplicitLicense: --license-file читает файл без копирования/перезаписи', () => {
  const dir = tempRoot();
  try {
    const blob = makeBlob(195, 1040, 11);
    const file = path.join(dir, 'my-licence.bin');
    fs.writeFileSync(file, blob);
    const res = CLI.resolveExplicitLicense({ licenseFile: file }, {}, ROOT);
    assert.equal(res.kind, 'file');
    assert.equal(res.path, file);
    assert.equal(res.size, blob.length);
    assert.equal(res.sha256, sha(blob));
    assert.equal(res.len1, 195);
    assert.equal(res.len2, 1040);
  } finally {
    clean(dir);
  }
});

test('resolveExplicitLicense: файл с мусором даёт LICENSE_INVALID', () => {
  const dir = tempRoot();
  try {
    const bad = path.join(dir, 'bad.bin');
    fs.writeFileSync(bad, Buffer.alloc(100, 1));
    assert.throws(
      () => CLI.resolveExplicitLicense({ licenseFile: bad }, {}, ROOT),
      (e) => e.code === 'LICENSE_INVALID' || /Лицензия|license/i.test(e.message),
    );
  } finally {
    clean(dir);
  }
});

test('resolveExplicitLicense: путь-папка возвращает kind=dir', () => {
  const dir = tempRoot();
  try {
    const res = CLI.resolveExplicitLicense({ licenseFile: dir }, {}, ROOT);
    assert.equal(res.kind, 'dir');
    assert.equal(res.path, dir);
  } finally {
    clean(dir);
  }
});

test('resolveExplicitLicense: --license-apk вырезает 0x544e3713 в .runtime без чтения целого APK', () => {
  const dir = tempRoot();
  try {
    const blob = makeBlob(195, 441, 13);
    const apk = path.join(dir, 'fake.apk');
    fs.writeFileSync(apk, makeApk(blob));
    const res = CLI.resolveExplicitLicense({ licenseApk: apk }, {}, dir);
    assert.equal(res.kind, 'apk');
    assert.equal(res.size, blob.length);
    assert.equal(res.sha256, sha(blob));
    assert.ok(res.path.includes(`${path.sep}.runtime${path.sep}licenses${path.sep}`));
    assert.deepEqual(fs.readFileSync(res.path), blob);
  } finally {
    clean(dir);
  }
});

test('LicensePoolClient: --license-dir с произвольными именами *.bin лизит валидный блок', async () => {
  const dir = tempRoot();
  try {
    const a = makeBlob(195, 441, 21);
    const b = makeBlob(195, 1040, 22);
    const poolDir = path.join(dir, 'licences');
    fs.mkdirSync(poolDir);
    fs.writeFileSync(path.join(poolDir, 'nulls-license-1.bin'), a);
    fs.writeFileSync(path.join(poolDir, 'other name.bin'), b);
    const account = path.join(dir, 'acc.json');
    fs.writeFileSync(account, JSON.stringify({ hi: 0, lo: 42, name: 'x' }));
    const cfg = { source: 'local', localPath: poolDir, timeoutMs: 5000 };
    const lease = await P.leaseBlock({ root: dir, accountPath: account, cfg });
    assert.equal(lease.ok, true, lease.error);
    assert.ok([sha(a), sha(b)].includes(lease.sha256));
    assert.deepEqual(fs.readFileSync(path.join(dir, lease.rel)), lease.sha256 === sha(a) ? a : b);
  } finally {
    clean(dir);
  }
});
