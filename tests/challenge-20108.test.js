const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Messaging = require('../Messaging/Messaging');

const rootBase = path.resolve(__dirname, '..');
const baseConfig = require('../config.json');

// data/libg.so is a local-only research artifact (not committed, absent in CI), so tests
// build a sparse synthetic image with just the bytes the emulated paths read: the ELF
// magic at +0 (libg.base.readU32()) and `mov w0, #0x2774 ; ret` at +0xbc050c (NativeFunction).
const LIBG_STUB_OFFSET = 0xbc050c;
const LIBG_STUB_SIZE = 0x1570000;
const libgStubDir = path.join(rootBase, '.runtime', `test-libg-${process.pid}`);
let libgStubPath = null;
function ensureLibgStub() {
  if (libgStubPath) return libgStubPath;
  fs.mkdirSync(libgStubDir, { recursive: true });
  libgStubPath = path.join(libgStubDir, 'libg.so');
  const fd = fs.openSync(libgStubPath, 'w');
  try {
    fs.writeSync(fd, Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 0, 4, 0);
    const insn = Buffer.alloc(8);
    insn.writeUInt32LE(0x5284ee80, 0); // mov w0, #0x2774 (10100)
    insn.writeUInt32LE(0xd65f03c0, 4); // ret
    fs.writeSync(fd, insn, 0, 8, LIBG_STUB_OFFSET);
    fs.ftruncateSync(fd, LIBG_STUB_SIZE);
  } finally {
    fs.closeSync(fd);
  }
  return libgStubPath;
}
test.after(() => fs.rmSync(libgStubDir, { recursive: true, force: true }));

function makeMessaging(root, configOverrides = {}) {
  const chunks = [];
  const socket = {
    destroyed: false,
    write: (b) => {
      chunks.push(Buffer.from(b));
    },
  };
  const m = new Messaging(socket, null, {
    config: { ...baseConfig, libgPath: ensureLibgStub(), ...configOverrides },
    account: {},
    root,
    accountPath: path.join(root, 'account.json'),
  });
  m.crypto = { encrypt: (_id, b) => b };
  return { m, chunks };
}

function parse10321(payload) {
  const strings = [];
  let offset = 0;
  for (let i = 0; i < 9; i++) {
    const len = payload.readInt32BE(offset);
    offset += 4;
    strings.push(payload.subarray(offset, offset + len).toString('utf8'));
    offset += len;
  }
  const tail = payload[offset];
  return { strings, tail, consumed: offset + 1 };
}

function readLog(root) {
  return fs.readFileSync(path.join(root, '.runtime', 'challenge-log.jsonl'), 'utf8');
}

test('20108 executeCode with odd scope runs code and replies via 10321 v9', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: 'return 1+2' })));
    assert.equal(chunks.length, 2, 'header + payload');
    const header = chunks[0];
    const payload = chunks[1];
    assert.equal(header.readUInt16BE(0), 10321);
    assert.equal(header.readUIntBE(2, 3), payload.length);
    assert.equal(header.readUInt16BE(5), 9);
    const decoded = parse10321(payload);
    assert.equal(decoded.consumed, payload.length);
    assert.equal(decoded.tail, 0);
    assert.deepEqual(decoded.strings, ['3', '', '', '', '', '', '', '', '']);
    // explicit byte check: len=1,"3", 8 * int32BE 0, trailing 0x00
    assert.equal(
      payload.toString('hex'),
      `${Buffer.from([0, 0, 0, 1]).toString('hex')}${Buffer.from('3').toString('hex')}${'00000000'.repeat(8)}00`,
    );
    const log = readLog(root);
    assert.match(log, /"event":"recv20108"/);
    assert.match(log, /"event":"send10321"/);
    assert.doesNotMatch(log, /"event":"suspiciousCode"/, 'trivial arithmetic is not flagged');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 ignores even scope and malformed JSON; throwing code produces no reply', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error() {} };
  const root = path.join(rootBase, '.runtime', `test-20108-even-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 2, code: 'throw new Error("no")' })));
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 0, code: 'throw new Error("no")' })));
    m.on20108(Buffer.alloc(0));
    m.on20108(Buffer.from('{not json'));
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: 'throw new Error("boom")' })));
    assert.equal(chunks.length, 0);
    const log = readLog(root);
    assert.match(log, /"event":"execError".*"error":"boom"/);
    assert.match(log, /"event":"suspiciousCode"/);
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 scheduleTasks executes nested executeCode and api.send queues a reply first', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-sched-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    await m.on20108(
      Buffer.from(
        JSON.stringify({
          action: 'scheduleTasks',
          delay: 0,
          tasks: [
            { action: 'executeCode', scope: 3, code: 'this.api.send("b"); return "a"' },
            {
              action: 'scheduleTasks',
              delay: 0,
              tasks: [{ action: 'executeCode', scope: 5, code: 'return { ok: true, has: typeof this.api.libg }' }],
            },
          ],
        }),
      ),
    );
    assert.equal(chunks.length, 6, '3 replies = 3 * (header + payload)');
    const payloads = [1, 3, 5].map((i) => parse10321(chunks[i]));
    assert.deepEqual(payloads[0].strings[0], 'b');
    assert.deepEqual(payloads[1].strings[0], '"a"');
    assert.equal(JSON.parse(payloads[2].strings[0]).ok, true);
    assert.equal(JSON.parse(payloads[2].strings[0]).has, 'object');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 executeCode returning undefined mirrors script send of JSON.stringify(undefined)', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-undef-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: '1+1' })));
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], 'undefined');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 sandbox exposes api shape but no Node globals and no vm escape', async () => {
  const old = global.Debugger;
  const warnings = [];
  global.Debugger = { info() {}, warn: (msg) => warnings.push(String(msg)), error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-sandbox-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    const code = [
      'return {',
      '  process: typeof process,',
      '  require: typeof require,',
      '  module: typeof module,',
      '  buffer: typeof Buffer,',
      '  global: typeof global,',
      '  fs: typeof fs,',
      '  escape: this.api.send.constructor("return typeof process")(),',
      '  apiSend: typeof this.api.send,',
      '  bindingsSend: typeof this.api.bindings.send,',
      '  bindingsKeys: Object.keys(this.api.bindings).length,',
      '  libg: this.api.libg.name,',
      '  libc: this.api.libc.name,',
      '};',
    ].join('\n');
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code })));
    assert.equal(chunks.length, 2);
    const out = JSON.parse(parse10321(chunks[1]).strings[0]);
    assert.deepEqual(out, {
      process: 'undefined',
      require: 'undefined',
      module: 'undefined',
      buffer: 'undefined',
      global: 'undefined',
      fs: 'undefined',
      escape: 'undefined',
      apiSend: 'function',
      bindingsSend: 'undefined',
      bindingsKeys: 0,
      libg: 'libg.so',
      libc: 'libc.so',
    });
    assert.ok(
      warnings.some((w) => w.startsWith('[challenge] NON-ARITHMETIC CODE:')),
      'non-arithmetic code triggers a loud warning',
    );
    const log = readLog(root);
    assert.match(log, /"event":"suspiciousCode"/);
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 executeCode timeout kills sandbox and produces no 10321 reply', async () => {
  const old = global.Debugger;
  const errors = [];
  global.Debugger = { info() {}, warn() {}, error: (msg) => errors.push(String(msg)) };
  const root = path.join(rootBase, '.runtime', `test-20108-timeout-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    const started = Date.now();
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: 'while (true) {}' })));
    assert.ok(Date.now() - started < 3000, 'timeout fires within the hard kill window');
    assert.equal(chunks.length, 0);
    const log = readLog(root);
    assert.match(log, /"event":"timeout"/);
    assert.ok(errors.some((e) => e.includes('timeout')));
    // Client still answers a normal challenge afterwards.
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: 'return 20 + 22' })));
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], '42');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const escalatedFixture = require('./fixtures/challenge-20108-escalated.json');

test('20108 escalated obfuscated arithmetic challenge (16:34:29) returns 63487', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-esc1-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    const fixture = escalatedFixture[0];
    await m.on20108(Buffer.from(JSON.stringify(fixture.raw)));
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], String(fixture.expected));
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 escalated NativeFunction + $armv8_armv7 challenge (16:34:32) returns 24586', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-esc2-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    const fixture = escalatedFixture[1];
    await m.on20108(Buffer.from(JSON.stringify(fixture.raw)));
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], String(fixture.expected));
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 NativeFunction emulates libg+0xbc050c and exposes Frida globals while staying isolated', async () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-frida-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    const code = [
      'const libg = this.api.libg;',
      'const fn = new NativeFunction(libg.base.add(0xbc050c), "int", ["int", "int"]);',
      'const unknown = new NativeFunction(libg.base.add(0x1000), "int", []);',
      'return {',
      '  arm64: $armv8_armv7(12303815, 9824703),',
      '  call: fn(47148, 55406),',
      '  unknown: unknown(),',
      '  arch: Process.arch,',
      '  ptrSize: Process.pointerSize,',
      '  moduleOk: Process.getModuleByName("libg.so").name,',
      '  read: libg.base.readU32(),',
      '  globals: [typeof NativeFunction, typeof NativeCallback, typeof NativePointer, typeof Memory, typeof Interceptor, typeof Module, typeof $bindings].join(","),',
      '  leak: [',
      '    typeof __readLibg,',
      '    NativeFunction.constructor("return typeof process")(),',
      '    libg.base.readU32.constructor("return typeof require")(),',
      '    $armv8_armv7.constructor("return typeof fs")(),',
      '    typeof process, typeof require, typeof Buffer,',
      '  ].join(","),',
      '};',
    ].join('\n');
    await m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code })));
    assert.equal(chunks.length, 2);
    const out = JSON.parse(parse10321(chunks[1]).strings[0]);
    assert.equal(out.arm64, 12303815);
    assert.equal(out.call, 10100);
    assert.equal(out.unknown, 0);
    assert.equal(out.arch, 'arm64');
    assert.equal(out.ptrSize, 8);
    assert.equal(out.moduleOk, 'libg.so');
    assert.equal(out.read, 0x464c457f);
    assert.equal(out.globals, 'function,function,function,object,object,object,function');
    assert.equal(out.leak, 'undefined,undefined,undefined,undefined,undefined,undefined,undefined');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const loopFixture = require('./fixtures/challenge-20108-1438.json');

test('20108 issue #18 loop payload (len=1438, BSS readU32) returns 14146 with vendored libg image', async (t) => {
  const libgPath = path.join(rootBase, 'data', 'libg.so');
  const bssPath = path.join(rootBase, 'data', 'libg-bss.bin.gz');
  if (!fs.existsSync(libgPath) || !fs.existsSync(bssPath)) {
    t.skip('data/libg.so or data/libg-bss.bin.gz not present');
    return;
  }
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-loop-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root, { libgPath, libgBssPath: bssPath });
    const raw = Buffer.from(JSON.stringify(loopFixture.raw));
    assert.equal(raw.length, 1438);
    await m.on20108(raw);
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], String(loopFixture.expected));
    // Persistent prewarmed worker answers follow-up challenges without spawn latency.
    chunks.length = 0;
    const started = Date.now();
    await m.on20108(raw);
    assert.equal(parse10321(chunks[1]).strings[0], String(loopFixture.expected));
    assert.ok(Date.now() - started < 500, `warm challenge took ${Date.now() - started}ms`);
    m.close('test');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
