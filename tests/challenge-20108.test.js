const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Messaging = require('../Messaging/Messaging');

const rootBase = path.resolve(__dirname, '..');
const baseConfig = require('../config.json');

function makeMessaging(root) {
  const chunks = [];
  const socket = {
    destroyed: false,
    write: (b) => {
      chunks.push(Buffer.from(b));
    },
  };
  const m = new Messaging(socket, null, {
    config: { ...baseConfig },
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

test('20108 executeCode with odd scope runs code and replies via 10321 v9', () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: 'return 1+2' })));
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
    const log = fs.readFileSync(path.join(root, '.runtime', 'challenge-log.jsonl'), 'utf8');
    assert.match(log, /"event":"recv20108"/);
    assert.match(log, /"event":"send10321"/);
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 ignores even scope, empty payloads and malformed JSON', () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error() {} };
  const root = path.join(rootBase, '.runtime', `test-20108-even-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 2, code: 'throw new Error("no")' })));
    m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 0, code: 'throw new Error("no")' })));
    m.on20108(Buffer.alloc(0));
    m.on20108(Buffer.from('{not json'));
    m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: 'throw new Error("boom")' })));
    assert.equal(chunks.length, 0);
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('20108 scheduleTasks executes nested executeCode and bindings.send stub works', () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-sched-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    m.on20108(
      Buffer.from(
        JSON.stringify({
          action: 'scheduleTasks',
          delay: 0,
          tasks: [
            { action: 'executeCode', scope: 3, code: 'this.api.bindings.send("b"); return "a"' },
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

test('20108 executeCode returning undefined mirrors script send of JSON.stringify(undefined)', () => {
  const old = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (msg) => assert.fail(msg) };
  const root = path.join(rootBase, '.runtime', `test-20108-undef-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const { m, chunks } = makeMessaging(root);
    m.on20108(Buffer.from(JSON.stringify({ action: 'executeCode', scope: 1, code: '1+1' })));
    assert.equal(chunks.length, 2);
    assert.equal(parse10321(chunks[1]).strings[0], 'undefined');
  } finally {
    global.Debugger = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
