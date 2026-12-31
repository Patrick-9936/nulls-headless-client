export {};
const test = require('node:test'),
  assert = require('node:assert/strict');
const TV = require('../lib/BrawlTV'),
  P = require('../lib/Protocol'),
  A = require('../lib/Actions');
const ByteStream = require('../DataStream/ByteStream'),
  { parse } = require('../lib/Args');
function list() {
  const s = new ByteStream();
  s.writeVInt(1);
  s.writeVInt(2);
  s.writeRequiredString('Live');
  s.writeRequiredString('Test channel');
  return s.getBytes();
}
function next(channel = 2, live = true, id = { hi: 0, lo: 123 }) {
  const s = new ByteStream();
  s.writeVInt(channel);
  s.writeVInt(7);
  s.writeBoolean(live);
  if (live) s.writeLong(id.hi, id.lo);
  else s.writeRequiredString('https://example.invalid/test');
  return s.getBytes();
}
test('v70 14104 carries LogicLong + TV flag + nullable byte array, version 9', () => {
  const tag = { hi: 0, lo: 123 };
  // Golden bytes: long(0,123) + bool 0 + int32 -1 (nullable third field, v70 libg 0x108f460/0x108f420).
  assert.equal(P.encode('spectate', { tag }).payload.toString('hex'), '000000000000007b00ffffffff');
  for (const command of [
    P.encode('brawl-tv', { tag }),
    P.encode('spectate', { tag, brawlTv: true }),
    P.encode('spectate', { tag, afterDeath: true }),
  ]) {
    assert.equal(command.id, 14104);
    assert.equal(command.version, 9);
    assert.equal(command.payload.toString('hex'), '000000000000007b01ffffffff');
  }
  assert.equal(P.encode('spectate', { tag, brawlTv: false, afterDeath: true }).payload.at(-5), 0);
  assert.equal(
    P.encode('brawl-tv', { tag, spectateData: 'aabb' }).payload.toString('hex'),
    '000000000000007b0100000002aabb',
  );
  assert.deepEqual(parse(['spectate', '--brawl-tv']).options, { brawlTv: true });
  assert.equal(P.encode('brawl-tv-channels').payload.toString('hex'), '7f01');
  assert.equal(P.encode('brawl-tv-channels').version, 33);
  assert.equal(P.encode('brawl-tv-next', { channel: 2 }).payload.toString('hex'), '027f');
  assert.equal(P.encode('brawl-tv-next', { channel: 2 }).version, 33);
  assert.throws(() => P.encode('brawl-tv-next', { channel: -1 }), /channel/);
});
test('TV responses decode channel strings, live IDs, unavailable sentinels and external streams strictly', () => {
  assert.deepEqual(TV.channels(list()), [{ id: 2, title: 'Live', description: 'Test channel' }]);
  assert.equal(TV.nextUp(next()).available, true);
  assert.equal(TV.nextUp(next()).player.lo, 123);
  assert.equal(TV.nextUp(next(2, true, { hi: 0, lo: 0 })).available, false);
  assert.equal(TV.nextUp(next(2, true, { hi: 0xffffffff, lo: 0xffffffff })).available, false);
  assert.equal(TV.nextUp(next(2, false)).stream, 'https://example.invalid/test');
  for (const bytes of [list().subarray(0, 2), Buffer.concat([list(), Buffer.from([0])]), Buffer.alloc(65537)])
    assert.throws(() => TV.channels(bytes));
  for (const bytes of [next().subarray(0, 4), Buffer.concat([next(), Buffer.from([0])])])
    assert.throws(() => TV.nextUp(bytes));
});
test('brawl-tv family is no longer behind --experimental and spectate without tag requires input', async () => {
  assert.equal(A.experimental.includes('brawl-tv'), false);
  assert.equal(A.experimental.includes('spectate'), false);
  await assert.rejects(() => A.execute({ state: 'stopped' }, 'spectate', {}), /--tag|tag/);
});
test('TV decoding runs in the packet handler and leaves connection establishment intact', async () => {
  const Client = require('../lib/Client'),
    Proxy = require('../utils/ProxyConnect'),
    EventEmitter = require('node:events');
  const client = Object.create(Client.prototype);
  EventEmitter.call(client);
  Object.assign(client, { config: { packetIds: {} }, pending: new Set() });
  client.on('warning', (error) => assert.fail(error.message));
  client._packet(24700, list());
  assert.equal(client.tvChannels[0].id, 2);
  client._packet(24701, next());
  assert.equal(client.tvNext.player.lo, 123);
  const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-connect-'));
  let live;
  const original = Proxy.connectSocket;
  let invoked = false;
  try {
    fs.copyFileSync(path.join(__dirname, '../config.json'), path.join(root, 'config.json'));
    fs.copyFileSync(path.join(__dirname, '../client-license.bin'), path.join(root, 'client-license.bin'));
    Proxy.connectSocket = () => {
      invoked = true;
    };
    live = new Client({ root, connectTimeout: 1000 });
    const opened = live.connect();
    opened.catch(() => {});
    assert.equal(invoked, true);
    assert.equal(live.state, 'connecting');
    live.close();
    await assert.rejects(opened, /остановлен/);
  } finally {
    live?.close();
    Proxy.connectSocket = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
