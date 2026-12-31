export {};
// Уникальная лицензия: раскладка блока, детерминированный минтинг, CLI,
// per-account пути и APK-вариант. Только локальные операции, живой сервер не используется.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const M = require('../utils/LicenseMint');
const NullsLicense = require('../utils/NullsLicense');
const CLI = require('../lib/CLI');
const TOOL = path.join(ROOT, 'tools', 'mint-license.js');
const BASE_BLOB = fs.readFileSync(path.join(ROOT, 'client-license.bin'));

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-mint-'));
const clean = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeBlob(len1, len2, seed = 1) {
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

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, NULLS_MINT_LICENSE: '', NULLS_AUTO_UPDATE_LICENSE: '0' },
  });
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
  const foot = Buffer.alloc(8 + 16);
  foot.writeUInt32LE(size >>> 0, 0);
  foot.writeUInt32LE(Math.floor(size / 0x100000000), 4);
  foot.write('APK Sig Block 42', 8, 'latin1');
  return Buffer.concat([head, pairsBuf, foot]);
}

function makeApk(licence, prefixLen = 256) {
  const signing = buildSigningBlock([
    { id: 0x12345678, value: Buffer.from('padding-pair') },
    { id: M.LICENCE_ID, value: licence },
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

test('parseLayout: реальный 696-байтный блок 70.877 и синтетические 622/741', () => {
  const layout = M.parseLayout(BASE_BLOB);
  assert.equal(layout.total, 696);
  assert.equal(layout.len1, 195);
  assert.equal(layout.len2, 441);
  assert.equal(layout.len1Offset, 56);
  assert.equal(layout.len2Offset, 253);
  assert.equal(layout.payload2Offset, 255);
  assert.equal(layout.opaqueTotal, 692);
  assert.deepEqual(layout.opaque, [
    { start: 0, end: 56 },
    { start: 58, end: 253 },
    { start: 255, end: 696 },
  ]);
  // Длины из старых блоков: 622 (220+342), 741 (240+441), 698 (195+443).
  for (const [len1, len2] of [
    [220, 342],
    [240, 441],
    [195, 443],
  ]) {
    const syn = M.parseLayout(makeBlob(len1, len2));
    assert.equal(syn.total, 60 + len1 + len2);
    assert.equal(syn.len1, len1);
    assert.equal(syn.len2, len2);
  }
  assert.deepEqual(M.parseLayout(BASE_BLOB), M.parseLayout(BASE_BLOB));
  assert.throws(() => M.parseLayout(Buffer.alloc(10)), /too short/);
});

test('parseLayout отвергает мусор и несовпадающую длину', () => {
  assert.throws(() => M.parseLayout(Buffer.alloc(10)), /too short/);
  const broken = Buffer.from(BASE_BLOB);
  broken.writeUInt16LE(196, 56);
  assert.throws(() => M.parseLayout(broken), /unsupported license layout/);
  const trailing = Buffer.concat([BASE_BLOB, Buffer.from([0])]);
  assert.throws(() => M.parseLayout(trailing), /unsupported license layout/);
  assert.equal(M.isSupported(BASE_BLOB), true);
  assert.equal(M.isSupported(Buffer.from('short')), false);
});

test('mint: детерминизм, уникальность и неприкосновенность полей длины', () => {
  const seedA = Buffer.from('0011223344556677', 'hex');
  const seedB = Buffer.from('8899aabbccddeeff', 'hex');
  const a1 = M.mint(BASE_BLOB, { seed: seedA, bytes: 3 });
  const a2 = M.mint(BASE_BLOB, { seed: seedA, bytes: 3 });
  const b = M.mint(BASE_BLOB, { seed: seedB, bytes: 3 });
  assert.ok(a1.buffer.equals(a2.buffer), 'одинаковый seed даёт одинаковый блок');
  assert.equal(a1.buffer.equals(b.buffer), false, 'разные seed дают разные блоки');
  assert.equal(a1.buffer.equals(BASE_BLOB), false);
  assert.equal(a1.buffer.length, BASE_BLOB.length);
  assert.equal(a1.buffer.readUInt16LE(56), BASE_BLOB.readUInt16LE(56));
  assert.equal(a1.buffer.readUInt16LE(253), BASE_BLOB.readUInt16LE(253));
  const diff = [];
  for (let i = 0; i < BASE_BLOB.length; i++) if (a1.buffer[i] !== BASE_BLOB[i]) diff.push(i);
  assert.equal(diff.length, 3, 'flip ровно 3 байта');
  for (const pos of diff) {
    assert.ok(pos !== 56 && pos !== 57 && pos !== 253 && pos !== 254, `поле длины не тронуто (${pos})`);
    const inOpaque = a1.layout.opaque.some((r) => pos >= r.start && pos < r.end);
    assert.ok(inOpaque, `позиция ${pos} в opaque-диапазоне`);
  }
  assert.equal(M.parseLayout(a1.buffer).len1, 195);
  // 692 различных байта можно флипнуть все, но не 693.
  const all = M.mint(BASE_BLOB, { seed: seedA, bytes: 692 });
  assert.equal(all.flips.length, 692);
  assert.equal(new Set(all.flips.map((f) => f.position)).size, 692);
  assert.throws(() => M.mint(BASE_BLOB, { seed: seedA, bytes: 693 }), />= 1|<= 692/);
  assert.throws(() => M.mint(BASE_BLOB, { seed: seedA, bytes: 0 }), />= 1/);
  assert.throws(() => M.mint(Buffer.from('nope'), { seed: seedA }), /too short/);
});

test('mint: детерминированный seed из base и indexed seed для count > 1', () => {
  const s1 = M.deterministicSeed(BASE_BLOB);
  const s2 = M.deterministicSeed(BASE_BLOB);
  assert.ok(s1.equals(s2));
  assert.equal(s1.length, 32);
  const m1 = M.mint(BASE_BLOB, { seed: s1, bytes: 1 }).buffer;
  const m2 = M.mint(BASE_BLOB, { seed: s1, bytes: 1 }).buffer;
  assert.ok(m1.equals(m2));
  const idx0 = M.deriveIndexedSeed(s1, 0, 3);
  const idx1 = M.deriveIndexedSeed(s1, 1, 3);
  assert.equal(idx0.equals(idx1), false);
  assert.equal(M.deriveIndexedSeed(s1, 0, 1), s1, 'count=1 использует seed как есть');
});

test('CLI: roundtrip mint-license.js --in/--out/--seed/--bytes/--verify/--json', () => {
  const dir = tempRoot();
  try {
    const basePath = path.join(dir, 'client-license.bin');
    const outPath = path.join(dir, 'minted.bin');
    fs.writeFileSync(basePath, BASE_BLOB);
    const res = runTool([
      '--in',
      basePath,
      '--out',
      outPath,
      '--seed',
      '00112233',
      '--bytes',
      '2',
      '--verify',
      '--json',
    ]);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const report = JSON.parse(res.stdout.trim());
    assert.equal(report.ok, true);
    assert.equal(report.mode, 'blob');
    assert.equal(report.verified, true);
    assert.equal(report.wrote, true);
    assert.equal(report.bytes, 2);
    assert.equal(report.base.head, 'be722f11fecf82a9');
    assert.equal(report.layout.len1, 195);
    assert.equal(report.layout.len2, 441);
    const minted = fs.readFileSync(outPath);
    assert.equal(minted.length, 696);
    assert.equal(sha(minted), report.minted.sha256);
    assert.notEqual(report.minted.sha256, report.base.sha256);
    assert.ok(fs.readFileSync(basePath).equals(BASE_BLOB), 'исходный блок не тронут');
    // Повторный запуск с тем же seed даёт побайтно тот же результат.
    const out2 = path.join(dir, 'minted2.bin');
    const res2 = runTool(['--in', basePath, '--out', out2, '--seed', '00112233', '--bytes', '2', '--json']);
    assert.equal(res2.status, 0, res2.stderr);
    assert.ok(fs.readFileSync(out2).equals(minted));
    // Без seed блоки разные.
    const out3 = path.join(dir, 'minted3.bin');
    runTool(['--in', basePath, '--out', out3, '--json']);
    assert.equal(fs.readFileSync(out3).equals(minted), false);
    // --verify проверяет и через NullsLicense.apply/createHelloExtra.
    const cfg = NullsLicense.apply({ clientLicensePath: outPath, apkSize: 1360688785 }, ROOT);
    const extra = cfg.createHelloExtra();
    assert.ok(extra.subarray(0, 696).equals(minted));
    assert.equal(cfg.loginClientSeed, (1360688785 ^ 4330295) | 0);
  } finally {
    clean(dir);
  }
});

test('CLI: --dry-run, --count, --deterministic, default .runtime output', () => {
  const dir = tempRoot();
  try {
    const basePath = path.join(dir, 'base.bin');
    fs.writeFileSync(basePath, BASE_BLOB);
    const dryOut = path.join(dir, 'dry.bin');
    const dry = runTool(['--in', basePath, '--out', dryOut, '--dry-run', '--verify', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    const dryReport = JSON.parse(dry.stdout.trim());
    assert.equal(dryReport.wrote, false);
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.verified, true);
    assert.equal(fs.existsSync(dryOut), false, 'dry-run ничего не пишет');

    const countOut = path.join(dir, 'multi.bin');
    const multi = runTool([
      '--in',
      basePath,
      '--out',
      countOut,
      '--count',
      '4',
      '--seed',
      'abcdef',
      '--bytes',
      '1',
      '--verify',
      '--json',
    ]);
    assert.equal(multi.status, 0, multi.stderr);
    const multiReport = JSON.parse(multi.stdout.trim());
    assert.equal(multiReport.count, 4);
    assert.equal(multiReport.items.length, 4);
    const shas = new Set();
    const files = new Set();
    for (const item of multiReport.items) {
      assert.equal(item.verified, true);
      assert.ok(fs.existsSync(item.out));
      assert.ok(item.out.endsWith(`-${item.index}.bin`));
      shas.add(item.minted.sha256);
      files.add(item.out);
      assert.equal(M.parseLayout(fs.readFileSync(item.out)).len2, 441);
    }
    assert.equal(shas.size, 4, 'все 4 блока уникальны');
    assert.equal(files.size, 4);

    // --deterministic без --seed повторяем; default выход в <root>/.runtime/.
    const root = path.join(dir, 'proj');
    fs.mkdirSync(root);
    fs.copyFileSync(basePath, path.join(root, 'client-license.bin'));
    const det1 = runTool(['--root', root, '--deterministic', '--verify', '--json']);
    assert.equal(det1.status, 0, det1.stderr);
    const r1 = JSON.parse(det1.stdout.trim());
    assert.equal(r1.ok, true);
    assert.ok(r1.out.startsWith(path.join(root, '.runtime') + path.sep));
    assert.ok(fs.existsSync(r1.out));
    const det2 = runTool(['--root', root, '--deterministic', '--json']);
    const r2 = JSON.parse(det2.stdout.trim());
    assert.equal(r1.minted.sha256, r2.minted.sha256);
    assert.equal(r1.out, r2.out);
  } finally {
    clean(dir);
  }
});

test('CLI: ошибки аргументов и неподдерживаемого layout', () => {
  const dir = tempRoot();
  try {
    const bad = runTool(['--nope']);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /unknown option/);
    const badJson = runTool(['--bytes', '0', '--json']);
    assert.equal(badJson.status, 2);
    assert.equal(JSON.parse(badJson.stdout.trim()).ok, false);
    const badSeed = runTool(['--seed', 'xyz', '--json']);
    assert.equal(badSeed.status, 2);
    const shortPath = path.join(dir, 'short.bin');
    fs.writeFileSync(shortPath, Buffer.alloc(20));
    const fail = runTool(['--in', shortPath, '--json']);
    assert.equal(fail.status, 1);
    const report = JSON.parse(fail.stdout.trim());
    assert.equal(report.ok, false);
    assert.match(report.error, /too short/);
    const legacy = path.join(dir, 'legacy.bin');
    // 58+ байт, но не наша раскладка (len2 не сходится).
    const raw = Buffer.alloc(100, 7);
    raw.writeUInt16LE(10, 56);
    fs.writeFileSync(legacy, raw);
    const fail2 = runTool(['--in', legacy, '--json']);
    assert.equal(fail2.status, 1);
    assert.match(JSON.parse(fail2.stdout.trim()).error, /unsupported license layout/);
  } finally {
    clean(dir);
  }
});

test('per-account: уникальные детерминированные пути, reuse и пересчёт при смене base', () => {
  const root = tempRoot();
  try {
    fs.writeFileSync(path.join(root, 'client-license.bin'), BASE_BLOB);
    fs.mkdirSync(path.join(root, 'accounts'));
    const acc1 = path.join(root, 'accounts', 'bot1.json');
    const acc2 = path.join(root, 'accounts', 'bot2.json');
    fs.writeFileSync(acc1, JSON.stringify({ hi: 0, lo: 281374410, name: 'TestBot', deviceId: 'KWX34ZT9IG' }));
    fs.writeFileSync(acc2, JSON.stringify({ hi: 0, lo: 281374411, name: 'BotTwo', deviceId: 'ABCDEFGHIJ' }));

    const r1 = M.mintForAccount({ root, basePath: 'client-license.bin', accountPath: acc1 });
    const r2 = M.mintForAccount({ root, basePath: 'client-license.bin', accountPath: acc2 });
    assert.equal(r1.accountKey === r2.accountKey, false);
    assert.equal(r1.rel, `.runtime/licenses/${r1.accountKey}.bin`);
    assert.equal(r1.minted.sha256 === r2.minted.sha256, false, 'у ботов разные блоки');
    assert.equal(r1.wrote, true);
    assert.equal(r1.reused, false);
    const bytes1 = fs.readFileSync(r1.file);
    assert.equal(M.parseLayout(bytes1).len1, 195);
    assert.equal(fs.statSync(r1.file).mode & 0o777, 0o600);

    const again = M.mintForAccount({ root, basePath: 'client-license.bin', accountPath: acc1 });
    assert.equal(again.reused, true);
    assert.equal(again.wrote, false);
    assert.equal(again.seed, r1.seed);
    assert.equal(again.minted.sha256, r1.minted.sha256);
    assert.ok(fs.readFileSync(r1.file).equals(bytes1));

    // Смена base (например, после автообновления) пересчитывает блок.
    const newBase = makeBlob(195, 441, 77);
    fs.writeFileSync(path.join(root, 'client-license.bin'), newBase);
    const changed = M.mintForAccount({ root, basePath: 'client-license.bin', accountPath: acc1 });
    assert.equal(changed.reused, false);
    assert.equal(changed.wrote, true);
    assert.notEqual(changed.seed, r1.seed);
    assert.notEqual(changed.minted.sha256, r1.minted.sha256);

    // Смена deviceId/идентичности меняет ключ и путь.
    fs.writeFileSync(acc1, JSON.stringify({ hi: 0, lo: 281374410, name: 'TestBot', deviceId: 'DIFFERENT1' }));
    const moved = M.mintForAccount({ root, basePath: 'client-license.bin', accountPath: acc1 });
    assert.notEqual(moved.accountKey, r1.accountKey);

    // dryRun не пишет файл.
    const freshAcc = path.join(root, 'accounts', 'bot3.json');
    fs.writeFileSync(freshAcc, JSON.stringify({ hi: 0, lo: 3, name: 'Three', deviceId: 'THREETHREE' }));
    const dry = M.mintForAccount({ root, basePath: 'client-license.bin', accountPath: freshAcc, dryRun: true });
    assert.equal(dry.wrote, false);
    assert.equal(fs.existsSync(dry.file), false);

    // Неподдерживаемый base — исключение, вызывающий код откатывается на общий блок.
    fs.writeFileSync(path.join(root, 'legacy.bin'), Buffer.from('not-a-license-blob'));
    assert.throws(
      () => M.mintForAccount({ root, basePath: 'legacy.bin', accountPath: acc2 }),
      /too short|unsupported/,
    );
  } finally {
    clean(root);
  }
});

test('CLI: --per-account пишет .runtime/licenses и переиспользует файл', () => {
  const root = tempRoot();
  try {
    fs.writeFileSync(path.join(root, 'client-license.bin'), BASE_BLOB);
    fs.mkdirSync(path.join(root, 'accounts'));
    const acc = path.join(root, 'accounts', 'bot-x.json');
    fs.writeFileSync(acc, JSON.stringify({ hi: 0, lo: 77, name: 'X', deviceId: 'XXXXXXXXXX' }));
    const first = runTool(['--root', root, '--per-account', acc, '--verify', '--json']);
    assert.equal(first.status, 0, first.stderr);
    const rep = JSON.parse(first.stdout.trim());
    assert.equal(rep.ok, true);
    assert.equal(rep.mode, 'per-account');
    assert.equal(rep.verified, true);
    assert.equal(rep.wrote, true);
    assert.equal(rep.reused, false);
    assert.ok(rep.rel.startsWith('.runtime/licenses/'));
    const saved = fs.readFileSync(path.join(root, rep.rel));
    assert.equal(saved.length, 696);
    assert.ok(NullsLicense.validateLicenseBuffer(saved, rep.file));
    const second = runTool(['--root', root, '--per-account', acc, '--verify', '--json']);
    const rep2 = JSON.parse(second.stdout.trim());
    assert.equal(rep2.reused, true);
    assert.equal(rep2.wrote, false);
    assert.equal(rep2.minted.sha256, rep.minted.sha256);
    const dryOut = path.join(root, 'accounts', 'bot-y.json');
    fs.writeFileSync(dryOut, JSON.stringify({ hi: 0, lo: 88, deviceId: 'YYYYYYYYYY' }));
    const dry = runTool(['--root', root, '--per-account', dryOut, '--dry-run', '--verify', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    const dryRep = JSON.parse(dry.stdout.trim());
    assert.equal(dryRep.wrote, false);
    assert.equal(dryRep.verified, true);
    assert.equal(fs.existsSync(dryRep.file), false);
    const badCombo = runTool(['--per-account', acc, '--out', path.join(root, 'x.bin')]);
    assert.equal(badCombo.status, 2);
  } finally {
    clean(root);
  }
});

test('CLI helpers: флаги/конфиг/env, prepareMintedLicense и session config', () => {
  const savedEnv = process.env.NULLS_MINT_LICENSE;
  const savedDebugger = globalThis.Debugger;
  const root = tempRoot();
  const logs = [];
  try {
    delete process.env.NULLS_MINT_LICENSE;
    const { parse } = require('../lib/Args');
    const parsedFlags = parse(['login', '--mint-license', '--mint-license-bytes', '2']).options;
    assert.equal(parsedFlags.mintLicense, true);
    assert.equal(parsedFlags.mintLicenseBytes, '2');
    assert.equal(parse(['login', '--no-mint-license']).options.noMintLicense, true);
    assert.equal(CLI.licenseMintEnabled({}, {}), false, 'по умолчанию выключено');
    assert.equal(CLI.licenseMintEnabled({}, require('../config.json')), false, 'config.json не включает минтинг');
    assert.equal(CLI.licenseMintEnabled({}, { mintLicense: true }), true);
    assert.equal(CLI.licenseMintEnabled({}, { uniqueLicense: true }), true);
    assert.equal(CLI.licenseMintEnabled({ noMintLicense: true }, { mintLicense: true }), false);
    assert.equal(CLI.licenseMintEnabled({ mintLicense: true }, { mintLicense: false }), true);
    assert.equal(CLI.licenseMintEnabled({ mintLicense: false }, { mintLicense: true }), false);
    process.env.NULLS_MINT_LICENSE = '0';
    assert.equal(CLI.licenseMintEnabled({}, { mintLicense: true }), false);
    process.env.NULLS_MINT_LICENSE = '1';
    assert.equal(CLI.licenseMintEnabled({}, { mintLicense: false }), true);
    assert.equal(CLI.licenseMintEnabled({ noMintLicense: true }, {}), false);
    delete process.env.NULLS_MINT_LICENSE;
    assert.equal(CLI.licenseMintBytes({}, {}), 1);
    assert.equal(CLI.licenseMintBytes({ mintLicenseBytes: '3' }, {}), 3);
    assert.equal(CLI.licenseMintBytes({}, { mintLicenseBytes: 2 }), 2);
    assert.equal(CLI.licenseMintBytes({ mintLicenseBytes: 'bad' }, {}), 1);

    fs.writeFileSync(path.join(root, 'client-license.bin'), BASE_BLOB);
    fs.mkdirSync(path.join(root, 'accounts'));
    const accountPath = path.join(root, 'accounts', 'bot.json');
    fs.writeFileSync(accountPath, JSON.stringify({ hi: 0, lo: 123, name: 'Bot', deviceId: 'BOTDEVICE1' }));
    globalThis.Debugger = {
      info: (m) => logs.push(String(m)),
      warn: (m) => logs.push(String(m)),
      error: (m) => logs.push(String(m)),
    };
    const cfg = { clientLicensePath: 'client-license.bin', mintLicense: true };
    const minted = CLI.prepareMintedLicense({ root }, cfg, accountPath);
    assert.ok(minted);
    assert.ok(minted.rel.startsWith('.runtime/licenses/'));
    assert.ok(logs.some((l) => /^\[license\] minted per-account 696 B \(sha [0-9a-f]{16}\) account [0-9a-f]+/.test(l)));
    // Сессионный config получает относительный путь к уникальному блоку, base не меняется.
    const sessionConfig = { ...cfg, clientLicensePath: minted.rel };
    assert.equal(cfg.clientLicensePath, 'client-license.bin');
    const applied = NullsLicense.apply({ ...sessionConfig, apkSize: 1360688785 }, root);
    const extra = applied.createHelloExtra();
    assert.ok(extra.subarray(0, 696).equals(fs.readFileSync(minted.file)));
    const json = JSON.parse(extra.subarray(696, -1).toString());
    assert.deepEqual(json.features[0], 'challenge');
    assert.equal(extra.at(-1), 0);
    const reused = CLI.prepareMintedLicense({ root }, cfg, accountPath);
    assert.equal(reused.reused, true);
    assert.ok(logs.some((l) => /^\[license\] reused per-account 696 B/.test(l)));
    // Ошибка минтинга не валит вход: возвращается null и пишется предупреждение.
    fs.writeFileSync(path.join(root, 'legacy.bin'), Buffer.from('broken'));
    logs.length = 0;
    const skipped = CLI.prepareMintedLicense({ root }, { clientLicensePath: 'legacy.bin' }, accountPath);
    assert.equal(skipped, null);
    assert.ok(logs.some((l) => /^\[license\] mint skipped: /.test(l)));
  } finally {
    if (savedEnv === undefined) delete process.env.NULLS_MINT_LICENSE;
    else process.env.NULLS_MINT_LICENSE = savedEnv;
    globalThis.Debugger = savedDebugger;
    clean(root);
  }
});

test('APK: mintApk и CLI --apk меняют только opaque-байты licence внутри signing block', () => {
  const dir = tempRoot();
  try {
    const licence = makeBlob(64, 100, 9);
    const apk = makeApk(licence);
    const apkPath = path.join(dir, 'test.apk');
    fs.writeFileSync(apkPath, apk);
    const seed = Buffer.from('a1b2c3d4', 'hex');
    const res = M.mintApk({ apkPath, bytes: 4, seed, sha256: true });
    assert.equal(res.ok, true);
    assert.equal(res.written, true);
    assert.equal(res.changedBytes, 4);
    assert.equal(res.bytes, 4);
    assert.equal(res.licence.size, licence.length);
    assert.equal(res.licence.len1, 64);
    assert.equal(res.licence.len2, 100);
    assert.equal(res.apkSha256.length, 64);
    assert.equal(res.apkSha256, sha(fs.readFileSync(apkPath)));
    assert.notEqual(res.licence.after.sha256, res.licence.before.sha256);
    assert.equal(fs.statSync(apkPath).size, apk.length, 'размер APK не изменился');

    const found = M.locateLicenceInApk(apkPath);
    let minted;
    try {
      minted = found.value;
    } finally {
      fs.closeSync(found.fd);
    }
    assert.equal(minted.length, licence.length);
    const diff = [];
    for (let i = 0; i < licence.length; i++) if (licence[i] !== minted[i]) diff.push(i);
    assert.equal(diff.length, 4);
    const layout = M.parseLayout(minted);
    for (const pos of diff) assert.ok(layout.opaque.some((r) => pos >= r.start && pos < r.end));
    assert.equal(minted.readUInt16LE(56), 64);
    assert.equal(minted.readUInt16LE(58 + 64), 100);
    // Соседние пары signing block не тронуты, магия на месте.
    const original = makeApk(licence);
    assert.equal(minted.equals(licence), false);
    assert.ok(original.includes(Buffer.from('padding-pair')));
    assert.ok(fs.readFileSync(apkPath).includes(Buffer.from('tail-pair')));

    // Повторный вызов с тем же seed на исходном APK даёт тот же результат (детерминизм).
    const apkPath2 = path.join(dir, 'test2.apk');
    fs.writeFileSync(apkPath2, apk);
    const res2 = M.mintApk({ apkPath: apkPath2, bytes: 4, seed });
    assert.equal(res2.licence.after.sha256, res.licence.after.sha256);

    // CLI --apk --dry-run ничего не пишет; --apk с seed пишет.
    const dryPath = path.join(dir, 'cli-dry.apk');
    fs.writeFileSync(dryPath, apk);
    const dry = runTool(['--apk', dryPath, '--seed', 'a1b2c3d4', '--bytes', '4', '--dry-run', '--verify', '--json']);
    assert.equal(dry.status, 0, dry.stderr + dry.stdout);
    const dryRep = JSON.parse(dry.stdout.trim());
    assert.equal(dryRep.mode, 'apk');
    assert.equal(dryRep.written, false);
    assert.equal(dryRep.verified, true);
    assert.ok(fs.readFileSync(dryPath).equals(apk));
    const write = runTool(['--apk', dryPath, '--seed', 'a1b2c3d4', '--bytes', '4', '--verify', '--json']);
    assert.equal(write.status, 0, write.stderr + write.stdout);
    const writeRep = JSON.parse(write.stdout.trim());
    assert.equal(writeRep.written, true);
    assert.equal(writeRep.verified, true);
    assert.equal(writeRep.licence.after.sha256, res.licence.after.sha256);
    // Без licence-пары — понятная ошибка.
    const notApk = path.join(dir, 'not.apk');
    fs.writeFileSync(notApk, Buffer.from('not an apk'));
    const bad = runTool(['--apk', notApk, '--json']);
    assert.equal(bad.status, 1);
    assert.match(JSON.parse(bad.stdout.trim()).error, /EOCD|signing block/);
  } finally {
    clean(dir);
  }
});
