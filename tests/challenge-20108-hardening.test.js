const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Messaging = require('../Messaging/Messaging');

const rootBase = path.resolve(__dirname, '..');
const baseConfig = require('../config.json');

function parse10321(payload) {
  const strings = [];
  let offset = 0;
  for (let i = 0; i < 9; i++) {
    const len = payload.readInt32BE(offset);
    offset += 4;
    strings.push(payload.subarray(offset, offset + len).toString('utf8'));
    offset += len;
  }
  return { strings, tail: payload[offset] };
}

function makeMessaging(root, configOverrides = {}) {
  const chunks = [];
  const socket = {
    destroyed: false,
    write: (b) => {
      chunks.push(Buffer.from(b));
    },
  };
  const m = new Messaging(socket, null, {
    config: { ...baseConfig, ...configOverrides },
    account: {},
    root,
    accountPath: path.join(root, 'account.json'),
  });
  m.crypto = { encrypt: (_id, b) => b };
  return { m, chunks };
}

function challenge204(m, code) {
  return m.on20108(
    Buffer.from(
      JSON.stringify({
        action: 'executeCode',
        scope: 1,
        code,
      }),
    ),
  );
}

function openFdTargets() {
  const targets = [];
  let names = [];
  try {
    names = fs.readdirSync('/proc/self/fd');
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      targets.push(fs.readlinkSync(path.join('/proc/self/fd', name)));
    } catch {}
  }
  return targets;
}

function writeSparseStub(filePath, size) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, 'w');
  try {
    fs.writeSync(fd, Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 0, 4, 0);
    fs.ftruncateSync(fd, size);
  } finally {
    fs.closeSync(fd);
  }
}

test('20108 hard timeouts and connection closes do not leak file descriptors', async () => {
  const oldDebugger = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error() {} };
  const root = path.join(rootBase, '.runtime', `test-20108-fd-${process.pid}`);
  const libgPath = path.join(root, 'libg-stub.so');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  writeSparseStub(libgPath, 0x4000);
  try {
    const { m, chunks } = makeMessaging(root, { libgPath, libgBssPath: null, challengeHardKillMs: 5000 });
    assert.equal(chunks.length, 0);
    await challenge204(m, 'return 1');
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], '1');
    const baselineTargets = openFdTargets();
    assert.ok(baselineTargets, '/proc/self/fd is readable');
    const baseline = baselineTargets.length;
    assert.equal(
      baselineTargets.filter((t) => t.includes('libg-stub.so')).length,
      0,
      'no fd stays open to libg.so while idle',
    );

    for (let i = 0; i < 25; i++) {
      chunks.length = 0;
      // Warm the worker (builds the libg reader), then force a hard timeout on that same worker.
      m.config.challengeHardKillMs = 5000;
      await challenge204(m, 'return 1');
      assert.equal(parse10321(chunks[1]).strings[0], '1');
      chunks.length = 0;
      m.config.challengeHardKillMs = 80;
      await challenge204(m, 'while (true) {}');
      assert.equal(chunks.length, 0, 'hard-timeout challenge produces no 10321 reply');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterTimeouts = openFdTargets();
    assert.ok(afterTimeouts, '/proc/self/fd is readable');
    assert.equal(
      afterTimeouts.filter((t) => t.includes('libg-stub.so')).length,
      0,
      'hard terminate() left no libg.so fd open',
    );
    assert.ok(
      afterTimeouts.length <= baseline + 2,
      `fd count grew after 25 hard timeouts: ${baseline} -> ${afterTimeouts.length}`,
    );

    // Client still works after repeated hard kills.
    chunks.length = 0;
    m.config.challengeHardKillMs = 5000;
    await challenge204(m, 'return 20 + 22');
    assert.equal(parse10321(chunks[1]).strings[0], '42');

    // Ordinary connection close cycles also keep the shared worker fd-neutral.
    for (let i = 0; i < 10; i++) {
      const conn = makeMessaging(root, { libgPath, libgBssPath: null, challengeHardKillMs: 5000 });
      await challenge204(conn.m, 'return 3');
      assert.equal(parse10321(conn.chunks[1]).strings[0], '3');
      conn.m.close('test');
    }
    m.close('test');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterClose = openFdTargets();
    assert.ok(afterClose, '/proc/self/fd is readable');
    assert.equal(
      afterClose.filter((t) => t.includes('libg-stub.so')).length,
      0,
      'connection close cycles left no libg.so fd open',
    );
    assert.ok(
      afterClose.length <= baseline + 2,
      `fd count grew after connection closes: ${baseline} -> ${afterClose.length}`,
    );
  } finally {
    global.Debugger = oldDebugger;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 bss overlay is skipped with a loud warning when libg sha256 does not match metadata', async (t) => {
  const libgPath = path.join(rootBase, 'data', 'libg.so');
  const realBssPath = path.join(rootBase, 'data', 'libg-bss.bin.gz');
  const realMetaPath = path.join(rootBase, 'data', 'libg-bss.json');
  if (!fs.existsSync(libgPath) || !fs.existsSync(realBssPath) || !fs.existsSync(realMetaPath)) {
    t.skip('data/libg.so, libg-bss.bin.gz or libg-bss.json not present');
    return;
  }
  const oldDebugger = global.Debugger;
  const warnings = [];
  global.Debugger = {
    info() {},
    warn: (msg) => warnings.push(String(msg)),
    error: (msg) => assert.fail(msg),
  };
  const root = path.join(rootBase, '.runtime', `test-20108-bss-${process.pid}`);
  const bssDir = path.join(root, 'bss');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(bssDir, { recursive: true });
  const badBssPath = path.join(bssDir, 'libg-bss.bin.gz');
  fs.copyFileSync(realBssPath, badBssPath);
  const badMeta = JSON.parse(fs.readFileSync(realMetaPath, 'utf8'));
  badMeta.libgSha256 = '0'.repeat(64);
  fs.writeFileSync(path.join(bssDir, 'libg-bss.json'), JSON.stringify(badMeta));
  const BSS_RVA = 0x1521364; // deterministic .bss value 15 in the v70.877 dump
  try {
    const { m, chunks } = makeMessaging(root, { libgPath, libgBssPath: badBssPath });
    await challenge204(m, `return this.api.libg.base.add(${BSS_RVA}).readU32()`);
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], '0', 'mismatched overlay is not applied');
    assert.ok(
      warnings.some((w) => /bss-overlay.*disabled.*libg-sha256-mismatch/.test(w)),
      `explicit overlay warning expected, got: ${warnings.join(' | ')}`,
    );
    const log = fs.readFileSync(path.join(root, '.runtime', 'challenge-log.jsonl'), 'utf8');
    assert.match(log, /"event":"workerWarning".*bss-overlay/);
    m.close('test');

    // Control: the matching real libg + overlay still returns the captured .bss value.
    const goodRoot = path.join(rootBase, '.runtime', `test-20108-bss-ok-${process.pid}`);
    fs.rmSync(goodRoot, { recursive: true, force: true });
    try {
      const good = makeMessaging(goodRoot, { libgPath, libgBssPath: realBssPath });
      await challenge204(good.m, `return this.api.libg.base.add(${BSS_RVA}).readU32()`);
      assert.equal(parse10321(good.chunks[1]).strings[0], '15');
      good.m.close('test');
    } finally {
      fs.rmSync(goodRoot, { recursive: true, force: true });
    }
  } finally {
    global.Debugger = oldDebugger;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 NativeFunction supports branches/literals/adrp and reports unsupported opcodes', async () => {
  const oldDebugger = global.Debugger;
  const warnings = [];
  global.Debugger = {
    info() {},
    warn: (msg) => warnings.push(String(msg)),
    error: (msg) => assert.fail(msg),
  };
  const root = path.join(rootBase, '.runtime', `test-20108-arm64-${process.pid}`);
  const libgPath = path.join(root, 'libg-branches.so');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  writeSparseStub(libgPath, 0x4000);
  const fd = fs.openSync(libgPath, 'r+');
  try {
    // 0x2000: bl 0x2020 ; add w0,w0,#1 ; ret ; helper at 0x2020: mov w0,#10 ; ret
    const progs = [
      [0x2000, [0x94000008, 0x11000400, 0xd65f03c0]],
      [0x2020, [0x52800140, 0xd65f03c0]],
      // 0x2100: cmp w0,#0 ; b.eq +8 ; mov w0,#5 ; ret
      [0x2100, [0x7100001f, 0x54000040, 0x528000a0, 0xd65f03c0]],
      // 0x2200: ldr x0, +8 ; ret ; literal 0x1234 at 0x2208
      [0x2200, [0x58000040, 0xd65f03c0, 0x00001234, 0x00000000]],
      // 0x2300: adrp x1, 0x3000 ; ldr w0,[x1,#8] ; ret ; data 42 at 0x3008
      [0x2300, [0xb0000001, 0xb9400820, 0xd65f03c0]],
      [0x3008, [42]],
      // 0x2400: MRS (unsupported) -> diagnostic + deterministic 0
      [0x2400, [0xd53b4200, 0xd65f03c0]],
    ];
    for (const [off, words] of progs) {
      const buf = Buffer.alloc(words.length * 4);
      words.forEach((w, i) => buf.writeUInt32LE(w >>> 0, i * 4));
      fs.writeSync(fd, buf, 0, buf.length, off);
    }
  } finally {
    fs.closeSync(fd);
  }
  try {
    const { m, chunks } = makeMessaging(root, { libgPath, libgBssPath: null });
    const code = [
      'const g = this.api.libg;',
      'const call = (off, ret, types, args) => new NativeFunction(g.base.add(off), ret, types)(...(args || []));',
      'return {',
      '  bl: call(0x2000, "int", []),',
      '  condZero: call(0x2100, "int", ["int"], [0]),',
      '  condNonZero: call(0x2100, "int", ["int"], [7]),',
      '  literal: call(0x2200, "uint64", []),',
      '  adrp: call(0x2300, "int", []),',
      '  unsupported: call(0x2400, "int", []),',
      '  leakDiag: typeof __reportNativeDiag,',
      '};',
    ].join('\n');
    await challenge204(m, code);
    assert.equal(chunks.length, 2);
    const out = JSON.parse(parse10321(chunks[1]).strings[0]);
    assert.deepEqual(out, {
      bl: 11,
      condZero: 0,
      condNonZero: 5,
      literal: 0x1234,
      adrp: 42,
      unsupported: 0,
      leakDiag: 'undefined',
    });
    assert.ok(
      warnings.some((w) => /\[native\] unsupported-instruction at libg\+0x2400 opcode 0xd53b4200/.test(w)),
      `unsupported opcode diagnostic expected, got: ${warnings.join(' | ')}`,
    );
    m.close('test');
  } finally {
    global.Debugger = oldDebugger;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
