const test = require('node:test'),
  assert = require('node:assert/strict'),
  dgram = require('node:dgram'),
  { EventEmitter } = require('node:events');
const Udp = require('../lib/SpectateUdp'),
  Spectate = require('../lib/Spectate'),
  VisionState = require('../lib/VisionState');
const S = require('../DataStream/ByteStream');

function connectionPayload({ port, host = '127.0.0.1', session, key = null }) {
  const s = new S();
  s.writeVInt(port);
  s.writeRequiredString(host);
  s.writeByteArray(session);
  s.writeOptionalByteArray(key);
  return s.getBytes();
}
// Wrapper layout (docs/BATTLE-LIVE.md): tick, baseFrame, handledInputs, ?, viewers, hash.
function visionPayload({ tick = 10, baseFrame = -1, ack = 0, data = Buffer.from([1, 2, 3]) }) {
  const s = new S();
  [tick, baseFrame, ack, 0, 1, 0].forEach((v) => s.writeVInt(v));
  s.writeBoolean(true);
  s.writeBoolean(false);
  s.writeBoolean(false);
  s.writeByteArray(data);
  return s.getBytes();
}
function datagram(session, type, payload) {
  const s = new S();
  s.writeVInt(type);
  s.writeVInt(payload.length);
  return Buffer.concat([session, s.getBytes(), payload]);
}
class FakeClient extends EventEmitter {
  constructor(handler) {
    super();
    this.state = 'online';
    this.sent = [];
    this.handler = handler;
    this.messaging = {
      send: (type, payload, version) => {
        this.sent.push({ type, payload: Buffer.from(payload), version });
        this.handler?.(type, payload, version, this);
      },
    };
  }
  request(command, args, options) {
    this.sent.push({ command, args });
    return Promise.resolve({ command, confirmed: true });
  }
}

test('24112 parses plaintext nullable key and 80-byte encrypted key, rejects other sizes', () => {
  const session = Buffer.from('00010203040506070809', 'hex');
  const plain = Udp.connection(connectionPayload({ port: 27751, session }));
  assert.equal(plain.host, '127.0.0.1');
  assert.equal(plain.port, 27751);
  assert.equal(plain.session.toString('hex'), session.toString('hex'));
  assert.equal(plain.key, null);
  const key = Buffer.alloc(80, 7);
  const crypt = Udp.connection(connectionPayload({ port: 27752, session, key }));
  assert.equal(crypt.key.length, 80);
  const bad = new S();
  bad.writeVInt(27751);
  bad.writeRequiredString('127.0.0.1');
  bad.writeInt(10);
  bad.writeByteArray(session);
  bad.writeOptionalByteArray(Buffer.alloc(16));
  assert.throws(() => Udp.connection(bad.getBytes()), /ключ/);
  assert.throws(() => Udp.connection(Buffer.alloc(2)), /EOF|Неверн/);
});

test('24109 wrapper decodes tick, ack, flags and byte array with strict layout', () => {
  const data = Buffer.from('0001da', 'hex');
  const v = Udp.vision(visionPayload({ tick: 567, baseFrame: -1, ack: 0, data }));
  assert.equal(v.tick, 567);
  assert.equal(v.baseFrame, -1);
  assert.equal(v.inputAck, 0);
  assert.deepEqual(v.data, data);
  assert.equal(v.fields[0], 567);
  assert.throws(() => Udp.vision(Buffer.from([1, 2, 3])));
  const truncated = visionPayload({ tick: 1, ack: 0, data });
  assert.throws(() => Udp.vision(truncated.subarray(0, truncated.length - 1)));
});

test('spectator UDP session sends 10555 keepalive, confirms 24109 and updates ack/state', async () => {
  const server = dgram.createSocket('udp4');
  await new Promise((r) => server.bind(0, '127.0.0.1', r));
  const session = Buffer.from('a1b2c3d4e5f60718293a', 'hex');
  const inputs = [];
  server.on('message', (b, peer) => {
    assert.equal(b.subarray(0, 10).toString('hex'), session.toString('hex'));
    const s = new S();
    s.set(b.subarray(10));
    assert.equal(s.readVInt(), 10555);
    const len = s.readVInt();
    inputs.push(Buffer.from(s.payload.subarray(s.offset, s.offset + len)));
    if (inputs.length === 1)
      server.send(datagram(session, 24109, visionPayload({ tick: 42, ack: 3 })), peer.port, peer.address);
  });
  const conn = Udp.connection(connectionPayload({ port: server.address().port, session }));
  const udp = new Udp.SpectateUdpSession(conn);
  try {
    const seen = [];
    udp.on('vision', (v) => seen.push(v));
    await udp.start();
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no vision')), 2000);
      udp.once('vision', () => {
        clearTimeout(t);
        resolve();
      });
      udp.once('warning', reject);
    });
    assert.equal(seen[0].tick, 42);
    assert.equal(udp.visionUpdates, 1);
    assert.equal(udp.ack, 42);
    assert.equal(udp.inputAck, 3);
    assert.equal(udp.status().state, 'active');
    assert.equal(inputs[0].length, 12);
  } finally {
    udp.close();
    await new Promise((r) => server.close(r));
  }
});

test('VisionState keeps honest frame statistics when no world decoder is exported', () => {
  const state = VisionState.create({ brawlTv: true });
  const snap = VisionState.apply(state, Buffer.from('0001da', 'hex'), { tick: 9, inputAck: -1, transport: 'udp' });
  assert.equal(snap.tick, 9);
  assert.equal(snap.bytes, 3);
  assert.equal(VisionState.frames(state), 1);
  assert.deepEqual(VisionState.ticks(state), { first: 9, last: 9, count: 1 });
  assert.equal(VisionState.snapshot(state).transport, 'udp');
});

test('spectate flow: 14104 -> 20559/24112 -> UDP vision -> clean stop on seconds', async () => {
  const server = dgram.createSocket('udp4');
  await new Promise((r) => server.bind(0, '127.0.0.1', r));
  const session = Buffer.from('0102030405060708090a', 'hex');
  server.on('message', (b, peer) => {
    if (b.subarray(0, 10).equals(session))
      server.send(datagram(session, 24109, visionPayload({ tick: 77, ack: 0 })), peer.port, peer.address);
  });
  const client = new FakeClient((type, payload, version, self) => {
    if (type !== 14104) return;
    assert.equal(payload.toString('hex'), '000000000000007b01ffffffff');
    assert.equal(version, 9);
    setTimeout(() => {
      self.emit('packet', { type: 20559, payload: Buffer.from([1, 2]) });
      self.emit('packet', {
        type: 24112,
        payload: connectionPayload({ port: server.address().port, session }),
      });
    }, 5);
  });
  try {
    const result = await Spectate.run(client, { tag: { hi: 0, lo: 123 }, brawlTv: true, seconds: 0.15 });
    assert.equal(result.mode, 'brawl-tv');
    assert.equal(result.stage, 'watching');
    assert.equal(result.player.tag, '#CLR8');
    assert.equal(result.udp.encrypted, false);
    assert.ok(result.vision.frames >= 1);
    assert.equal(result.vision.ticks.first, 77);
    assert.equal(result.stopped, 'seconds');
    assert.ok(client.sent.some((m) => m.type === 14107));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('spectate flow surfaces 24105 refusal with server code and BattleEnd stops cleanly', async () => {
  const refused = new FakeClient((type, payload, version, self) => {
    if (type === 14104)
      setTimeout(() => self.emit('packet', { type: 24105, payload: Buffer.from([0, 0, 0, 0]) }), 5);
  });
  await assert.rejects(
    () => Spectate.run(refused, { tag: { hi: 0, lo: 123 }, seconds: 1 }),
    (error) => error.details?.serverCode === 0 && /24105/.test(error.message),
  );
  assert.equal(refused.sent.some((m) => m.type === 14107), false);

  const ended = new FakeClient((type, payload, version, self) => {
    if (type === 14104)
      setTimeout(() => self.emit('packet', { type: 23456, payload: Buffer.from([0]) }), 5);
  });
  const result = await Spectate.run(ended, { tag: { hi: 0, lo: 123 }, seconds: 5 });
  assert.equal(result.stopped, 'battle-end');
  assert.equal(result.battleEnd.packet, 23456);
});
