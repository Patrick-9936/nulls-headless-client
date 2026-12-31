// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
// Офлайн-пул подлинных лицензионных блоков (tools/license-pool.js):
// добавление файла/APK, список, атомарная аренда с ротацией и TTL, release,
// burn/revoke, status/verify. Только локальные файлы, сеть не используется.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'tools', 'license-pool.js');
const REAL_BLOB = fs.readFileSync(path.join(ROOT, 'client-license.bin'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const tempDir = (prefix = 'nulls-pool-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const clean = (dir) => fs.rmSync(dir, { recursive: true, force: true });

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

function makeApk(entries, prefixLen = 4096) {
  const signing = buildSigningBlock(entries);
  const cd = Buffer.from('PK\x01\x02' + 'central-directory-bytes');
  const cdOff = prefixLen + signing.length;
  const eocd = Buffer.alloc(22);
  eocd.write('PK\x05\x06', 0, 'latin1');
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([Buffer.alloc(prefixLen, 0x41), signing, cd, eocd]);
}

function run(args, opts: Record<string, any> = {}) {
  const res = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, NULLS_LICENSE_POOL: '' },
    ...opts,
  });
  let json = null;
  if (args.includes('--json')) {
    try {
      json = JSON.parse(res.stdout.trim().split('\n').pop());
    } catch {
      json = null;
    }
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

test('add --file: сохраняет байты 0600, пишет мету, дубликат идемпотентен', () => {
  const dir = tempDir();
  const pool = path.join(dir, 'pool');
  try {
    const first = run(['add', '--pool', pool, '--file', path.join(ROOT, 'client-license.bin'), '--source', 'local', '--json']);
    assert.equal(first.status, 0);
    assert.equal(first.json.ok, true);
    assert.equal(first.json.added, true);
    assert.equal(first.json.duplicate, false);
    const entry = first.json.entry;
    assert.equal(entry.sha, sha(REAL_BLOB));
    assert.equal(entry.size, 696);
    assert.equal(entry.len1, 195);
    assert.equal(entry.len2, 441);
    assert.equal(entry.status, 'available');
    assert.equal(entry.source, 'local');
    const stored = path.join(pool, 'licenses', `${entry.sha}.bin`);
    assert.deepEqual(fs.readFileSync(stored), REAL_BLOB);
    assert.equal(fs.statSync(stored).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(pool, 'meta.json')).mode & 0o777, 0o600);

    const again = run(['add', '--pool', pool, '--file', path.join(ROOT, 'client-license.bin'), '--json']);
    assert.equal(again.status, 0);
    assert.equal(again.json.added, false);
    assert.equal(again.json.duplicate, true);
    assert.equal(again.json.entry.sha, entry.sha);

    const listed = run(['list', '--pool', pool, '--json']);
    assert.equal(listed.json.count, 1);
    assert.equal(listed.json.entries[0].sha, entry.sha);
  } finally {
    clean(dir);
  }
});

test('add отклоняет битую раскладку и отсутствующий файл', () => {
  const dir = tempDir();
  const pool = path.join(dir, 'pool');
  try {
    const bad = path.join(dir, 'bad.bin');
    fs.writeFileSync(bad, Buffer.alloc(80, 0x41)); // len1 = 0x4141, хвост не сходится
    const res = run(['add', '--pool', pool, '--file', bad, '--json']);
    assert.equal(res.status, 1);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /unsupported license layout|points past/);
    assert.equal(fs.existsSync(path.join(pool, 'meta.json')), false);

    const short = path.join(dir, 'short.bin');
    fs.writeFileSync(short, Buffer.alloc(59));
    const res2 = run(['add', '--pool', pool, '--file', short, '--json']);
    assert.equal(res2.status, 1);
    assert.equal(res2.json.ok, false);

    const missing = run(['add', '--pool', pool, '--file', path.join(dir, 'nope.bin'), '--json']);
    assert.equal(missing.status, 1);
    assert.equal(missing.json.ok, false);
  } finally {
    clean(dir);
  }
});

test('add --apk извлекает 0x544e3713 из локального APK, не читая его целиком', () => {
  const dir = tempDir();
  const pool = path.join(dir, 'pool');
  try {
    const blob = makeBlob(195, 441, 7);
    const apk = path.join(dir, 'base.apk');
    fs.writeFileSync(
      apk,
      makeApk([
        { id: 0x7109871a, value: Buffer.from('v2-signature-pair') },
        { id: 0x544e3713, value: blob },
        { id: 0x42726577, value: Buffer.alloc(32) },
      ]),
    );
    const res = run(['add', '--pool', pool, '--apk', apk, '--version', '70.877', '--json']);
    assert.equal(res.status, 0);
    assert.equal(res.json.added, true);
    assert.equal(res.json.entry.sha, sha(blob));
    assert.equal(res.json.entry.size, blob.length);
    assert.equal(res.json.entry.len1, 195);
    assert.equal(res.json.entry.len2, 441);
    assert.equal(res.json.entry.version, '70.877');
    assert.equal(res.json.entry.apkSize, fs.statSync(apk).size);
    assert.match(res.json.entry.source, /^apk:base\.apk$/);
    assert.deepEqual(fs.readFileSync(path.join(pool, 'licenses', `${sha(blob)}.bin`)), blob);

    const noPair = path.join(dir, 'nopair.apk');
    fs.writeFileSync(noPair, makeApk([{ id: 0x7109871a, value: Buffer.from('only-v2') }]));
    const bad = run(['add', '--pool', pool, '--apk', noPair, '--json']);
    assert.equal(bad.status, 1);
    assert.match(bad.json.error, /0x544e3713 not found/);
  } finally {
    clean(dir);
  }
});

test('lease: атомарная выдача, ротация по кругу, --out, release и TTL', async () => {
  const dir = tempDir();
  const pool = path.join(dir, 'pool');
  try {
    const a = makeBlob(195, 441, 11);
    const b = makeBlob(195, 443, 22);
    for (const blob of [a, b]) {
      const f = path.join(dir, `${sha(blob).slice(0, 8)}.bin`);
      fs.writeFileSync(f, blob);
      assert.equal(run(['add', '--pool', pool, '--file', f, '--json']).status, 0);
    }
    const out = path.join(dir, 'leased.bin');
    const l1 = run(['lease', '--pool', pool, '--to', 'acc-1', '--ttl', '60', '--out', out, '--json']);
    assert.equal(l1.status, 0);
    assert.equal(l1.json.ok, true);
    assert.equal(l1.json.leasedTo, 'acc-1');
    assert.equal(l1.json.leaseId.length, 16);
    assert.equal(fs.readFileSync(out).length, 696);
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
    assert.equal(sha(fs.readFileSync(out)), l1.json.sha);

    const l2 = run(['lease', '--pool', pool, '--to', 'acc-2', '--json']);
    assert.equal(l2.status, 0);
    assert.notEqual(l2.json.sha, l1.json.sha);
    const empty = run(['lease', '--pool', pool, '--json']);
    assert.equal(empty.status, 1);
    assert.equal(empty.json.ok, false);
    assert.equal(empty.json.reason, 'pool-empty');
    assert.equal(empty.json.counts.leased, 2);

    // release возвращает блок в пул и ставит его в конец очереди аренды
    const rel = run(['release', '--pool', pool, '--sha', l1.json.sha.slice(0, 8), '--json']);
    assert.equal(rel.status, 0);
    assert.equal(rel.json.released, true);
    const relAgain = run(['release', '--pool', pool, '--sha', l1.json.sha, '--json']);
    assert.equal(relAgain.status, 0);
    assert.equal(relAgain.json.released, false);
    const l3 = run(['lease', '--pool', pool, '--to', 'acc-3', '--json']);
    assert.equal(l3.status, 0);
    assert.equal(l3.json.sha, l1.json.sha);

    // истёкший TTL: lease-expired -> available, история пополняется
    const metaPath = path.join(pool, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.entries[l2.json.sha].leaseExpiresAt = '2020-01-01T00:00:00.000Z';
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const st = run(['status', '--pool', pool, '--json']);
    assert.equal(st.json.counts.available, 1);
    assert.equal(st.json.counts.leased, 1);
    const expired = run(['list', '--pool', pool, '--status', 'available', '--json']);
    assert.equal(expired.json.count, 1);
    assert.equal(expired.json.entries[0].sha, l2.json.sha);
    assert.ok(expired.json.entries[0].history.some((h) => h.action === 'lease-expired'));

    // параллельные lease двух процессов на два свободных блока дают разные sha
    run(['release', '--pool', pool, '--sha', l3.json.sha, '--json']);
    const exec = (args) =>
      new Promise((resolve) => {
        execFile(process.execPath, [TOOL, ...args], { cwd: ROOT, timeout: 20000 }, (error, stdout) =>
          resolve({ code: error ? error.code || 1 : 0, json: JSON.parse(stdout.trim().split('\n').pop()) }),
        );
      });
    const [p1, p2] = await Promise.all([
      exec(['lease', '--pool', pool, '--to', 'p1', '--json']),
      exec(['lease', '--pool', pool, '--to', 'p2', '--json']),
    ]);
    assert.equal(p1.code, 0);
    assert.equal(p2.code, 0);
    assert.notEqual(p1.json.sha, p2.json.sha);
  } finally {
    clean(dir);
  }
});

test('burn/revoke: блок не выдаётся, lease снимается, дубликат не воскрешает', () => {
  const dir = tempDir();
  const pool = path.join(dir, 'pool');
  try {
    const a = makeBlob(195, 441, 31);
    const b = makeBlob(195, 441, 32);
    const fa = path.join(dir, 'a.bin');
    const fb = path.join(dir, 'b.bin');
    fs.writeFileSync(fa, a);
    fs.writeFileSync(fb, b);
    assert.equal(run(['add', '--pool', pool, '--file', fa, '--json']).status, 0);
    assert.equal(run(['add', '--pool', pool, '--file', fb, '--json']).status, 0);

    const l1 = run(['lease', '--pool', pool, '--to', 'acc', '--json']);
    assert.equal(l1.status, 0);
    const burnedRaw = l1.json.sha;
    const burn = run(['burn', '--pool', pool, '--sha', burnedRaw.slice(0, 10), '--reason', 'LoginFailed error=8', '--json']);
    assert.equal(burn.status, 0);
    assert.equal(burn.json.changed, true);
    assert.equal(burn.json.entry.status, 'burned');
    assert.equal(burn.json.entry.burnReason, 'LoginFailed error=8');
    assert.equal(burn.json.entry.leasedTo, undefined);

    const rel = run(['release', '--pool', pool, '--sha', burnedRaw, '--json']);
    assert.equal(rel.status, 1);
    assert.equal(rel.json.reason, 'not-leased');

    // повторное добавление того же байтового блока не возвращает его в пул
    const dup = run(['add', '--pool', pool, '--file', path.join(dir, 'a.bin'), '--json']);
    assert.equal(dup.status, 0);
    assert.equal(dup.json.duplicate, true);
    assert.equal(dup.json.entry.status, 'burned');

    // второй блок выдаётся, затем отзывается
    const l2 = run(['lease', '--pool', pool, '--json']);
    assert.equal(l2.status, 0);
    assert.notEqual(l2.json.sha, burnedRaw);
    const rev = run(['revoke', '--pool', pool, '--sha', l2.json.sha, '--reason', 'old version', '--json']);
    assert.equal(rev.status, 0);
    assert.equal(rev.json.entry.status, 'revoked');
    assert.equal(rev.json.entry.revokeReason, 'old version');
    const again = run(['revoke', '--pool', pool, '--sha', l2.json.sha, '--json']);
    assert.equal(again.status, 0);
    assert.equal(again.json.changed, false);

    const none = run(['lease', '--pool', pool, '--json']);
    assert.equal(none.status, 1);
    assert.equal(none.json.counts.burned, 1);
    assert.equal(none.json.counts.revoked, 1);
    const st = run(['status', '--pool', pool, '--json']);
    assert.deepEqual(st.json.counts, { total: 2, available: 0, leased: 0, burned: 1, revoked: 1 });
    const notFound = run(['burn', '--pool', pool, '--sha', 'deadbeefdeadbeef', '--json']);
    assert.equal(notFound.status, 1);
    const ambig = run(['burn', '--pool', pool, '--sha', 'ab', '--json']);
    assert.equal(ambig.status, 2);
  } finally {
    clean(dir);
  }
});

test('status/verify: считает статусы и находит пропавший/лишний/битый blob', () => {
  const dir = tempDir();
  const pool = path.join(dir, 'pool');
  try {
    const a = makeBlob(195, 441, 41);
    const b = makeBlob(220, 342, 42);
    const fa = path.join(dir, 'a.bin');
    const fb = path.join(dir, 'b.bin');
    fs.writeFileSync(fa, a);
    fs.writeFileSync(fb, b);
    run(['add', '--pool', pool, '--file', fa, '--json']);
    run(['add', '--pool', pool, '--file', fb, '--json']);
    run(['lease', '--pool', pool, '--to', 'one', '--json']);

    const ok = run(['verify', '--pool', pool, '--json']);
    assert.equal(ok.status, 0);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.checked, 2);
    assert.deepEqual(ok.json.problems, []);

    const st = run(['status', '--pool', pool, '--json']);
    assert.equal(st.json.counts.total, 2);
    assert.equal(st.json.counts.leased, 1);
    assert.equal(st.json.counts.available, 1);
    assert.equal(st.json.leased.length, 1);

    // битый blob (sha не совпадает), пропавший blob и лишний файл
    fs.writeFileSync(path.join(pool, 'licenses', `${sha(a)}.bin`), Buffer.from('tampered'));
    fs.unlinkSync(path.join(pool, 'licenses', `${sha(b)}.bin`));
    fs.writeFileSync(path.join(pool, 'licenses', 'orphan.bin'), makeBlob(195, 441, 99));
    const bad = run(['verify', '--pool', pool, '--json']);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.ok, false);
    const kinds = bad.json.problems.map((p) => p.problem).sort();
    assert.deepEqual(kinds, ['missing-blob', 'orphan-blob', 'sha256-mismatch']);
  } finally {
    clean(dir);
  }
});

test('аргументы: --help, неизвестная команда, обязательные флаги', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /license-pool/);
  const unknown = run(['frobnicate', '--json']);
  assert.equal(unknown.status, 2);
  assert.equal(unknown.json.reason, 'bad-arguments');
  const noFile = run(['add', '--json']);
  assert.equal(noFile.status, 2);
  const badTtl = run(['lease', '--ttl', '0', '--json']);
  assert.equal(badTtl.status, 2);
  const noSha = run(['burn', '--json']);
  assert.equal(noSha.status, 2);
  const badStatus = run(['list', '--status', 'weird', '--json']);
  assert.equal(badStatus.status, 2);
});
