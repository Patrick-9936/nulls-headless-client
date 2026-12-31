// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const P = require('../lib/BattleProtocol'),
  VS = require('../lib/VisionState'),
  TV = require('../lib/BrawlTV'),
  Spectator = require('../lib/VisionSpectator');
const ByteStream = require('../DataStream/ByteStream');

function loadFixture() {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-brawltv.bin'));
  const frames = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    frames.push(P.vision(raw.subarray(o + 4, o + 4 + len)));
    o += 4 + len;
  }
  return frames;
}

test('Brawl TV fixture (24109 flag1=true, 10 players) decodes spectator world, map and entities', () => {
  const frames = loadFixture();
  assert.equal(frames.length, 2);
  assert.equal(frames[0].flags.flag1, true);
  assert.equal(frames[0].flags.isFragment, false);
  const state = VS.create({ brawlTv: true });
  const w1 = VS.apply(state, frames[0].data, {
    tick: frames[0].tick,
    inputAck: frames[0].inputAck,
    fields: frames[0].fields,
    flags: frames[0].flags,
    extras: frames[0].extras,
    transport: 'udp',
  });
  assert.equal(w1.decoded, true);
  assert.equal(w1.format, 'v70.877-spectator');
  assert.equal(w1.spectator, true);
  assert.equal(w1.players.length, 10);
  assert.equal(w1.playerCount, 10);
  assert.equal(w1.entities.length, 9);
  assert.equal(w1.entityCount, 9);
  assert.equal(w1.objects.length, 13);
  assert.equal(w1.projectiles.length, 3);
  assert.equal(w1.items.length, 1);
  assert.deepEqual(w1.map.rect, [0, 0, 16, 61]);
  assert.equal(w1.map.width, 17);
  assert.equal(w1.map.height, 62);
  assert.equal(w1.map.tileFlagCount, 1871);
  assert.equal(w1.map.tileFlagsUnknown, false);
  assert.equal(w1.map.tileBits.length, 1871);
  assert.equal(w1.mode.modeId, 1);
  // First character uses the signed intValue(16) coordinate branch (data class 0x0d).
  assert.equal(w1.entities[0].id, 1000000);
  assert.equal(w1.entities[0].skin, 417);
  assert.equal(w1.entities[0].x, 4612);
  assert.equal(w1.entities[0].y, 17621);
  assert.equal(w1.entities[0].signed, true);
  assert.equal(w1.entities[0].hp, 7000);
  assert.equal(w1.entities[0].maxHp, 7000);
  // Second character uses the ordinary positiveInt(16) branch.
  assert.equal(w1.entities[1].skin, 60);
  assert.equal(w1.entities[1].x, 2075);
  assert.equal(w1.entities[1].y, 17494);
  assert.equal(w1.entities[1].signed, false);
  assert.equal(w1.entities[1].ownerIndex, 1);
  assert.equal(w1.entities[1].maxHp, 7200);
  assert.equal(w1.entities[2].hp, 7800);
  assert.equal(w1.projectiles[0].dataRef, 600);
  assert.equal(w1.projectiles[2].dataRef, 1013);
  assert.equal(w1.items[0].dataRef, 30);
  // Wrapper flag1=true enters the spectator decoder through VisionState.
  assert.equal(VS.spectatorRequested({ flags: { flag1: true } }), true);
  assert.equal(VS.spectatorRequested({ flags: { flag1: false } }), false);
});


test('live Brawl TV Showdown capture decodes 10 players, boxes and tile flag bits', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-brawltv-live.bin'));
  const frames = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    frames.push(P.vision(raw.subarray(o + 4, o + 4 + len)));
    o += 4 + len;
  }
  assert.equal(frames.length, 2);
  const state = VS.create({ brawlTv: true });
  const w = VS.apply(state, frames[0].data, {
    tick: frames[0].tick,
    inputAck: frames[0].baseFrame,
    flags: frames[0].flags,
    extras: frames[0].extras,
    transport: 'udp',
  });
  assert.equal(w.decoded, true);
  assert.equal(w.format, 'v70.877-spectator');
  assert.equal(w.players.length, 10);
  assert.deepEqual(w.map.rect, [0, 0, 16, 61]);
  assert.equal(w.map.tileFlagCount, 1615);
  assert.equal(w.map.tileFlagsUnknown, false);
  assert.equal(w.map.tileBits.length, 1615);
  assert.equal(w.map.gridAvailable, false);
  assert.ok(w.entities.length >= 20);
  assert.equal(w.items.length, 8);
  assert.ok(w.entities.some((e) => e.dataRef === 129));
});

test('live Brawl TV 6-player capture matches Wanted_18 grid and decodes tile flags', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-brawltv-live6.bin'));
  const frames = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    frames.push(P.vision(raw.subarray(o + 4, o + 4 + len)));
    o += 4 + len;
  }
  const state = VS.create({ brawlTv: true });
  const w = VS.apply(state, frames[0].data, {
    tick: frames[0].tick,
    inputAck: frames[0].baseFrame,
    flags: frames[0].flags,
    extras: frames[0].extras,
    transport: 'udp',
  });
  assert.equal(w.decoded, true);
  assert.equal(w.players.length, 6);
  assert.deepEqual(w.map.rect, [0, 0, 20, 32]);
  assert.equal(w.map.tileFlagCount, 355);
  assert.equal(w.map.gridAvailable, true);
  assert.equal(w.map.matchedMap, 'Wanted_18');
  assert.deepEqual(w.map.tileFlags, [{ x: 10, y: 12, type: 'destroyed' }]);
  assert.equal(w.entities.length, 5);
  assert.equal(w.items.length, 3);
});

test('spectator frames update positions/HP and emit move/damage events', () => {
  const frames = loadFixture();
  const state = VS.create({ brawlTv: true });
  const meta = (f) => ({
    tick: f.tick,
    inputAck: f.inputAck,
    fields: f.fields,
    flags: f.flags,
    extras: f.extras,
    transport: 'udp',
  });
  const w1 = VS.apply(state, frames[0].data, meta(frames[0]));
  const w2 = VS.apply(state, frames[1].data, meta(frames[1]));
  assert.equal(w2.decoded, true);
  const e0 = w2.entities.find((e) => e.id === 1000000);
  const e2 = w2.entities.find((e) => e.id === 1000002);
  assert.equal(e0.x, w1.entities.find((e) => e.id === 1000000).x + 120);
  assert.equal(e0.y, w1.entities.find((e) => e.id === 1000000).y - 75);
  assert.equal(e2.hp, 6000);
  assert.equal(e2.maxHp, 7800);
  assert.ok(w2.events.some((e) => e.type === 'move' && e.id === 1000000));
  assert.ok(w2.events.some((e) => e.type === 'damage' && e.id === 1000002 && e.amount === 1800));
});

test('VisionSpectator rejects non-canonical zero post headers and reports failures via VisionState', () => {
  // A zero-bit run decodes as positiveVInt(4/3)=0, which is non-canonical for the
  // server writer (compact boolean 1); parsePost must reject it.
  const zeros = Buffer.alloc(64);
  const br = new Spectator.BitReader(zeros, 0);
  assert.throws(
    () => Spectator.parsePost(br, 21, 10, 1, { strictZero: true }),
    /non-canonical zero/,
  );
  const state = VS.create({ brawlTv: true });
  const out = VS.apply(state, Buffer.alloc(32), {
    tick: 1,
    flags: { flag1: true },
  });
  assert.equal(out.decoded, false);
  assert.equal(out.entityCount, 0);
  assert.ok(out.error);
});

test('BrawlTV query retries once after a 20108 challenge answered during the wait', async () => {
  const payload = (() => {
    const s = new ByteStream();
    s.writeVInt(1);
    s.writeVInt(2);
    s.writeRequiredString('Live');
    s.writeRequiredString('Test');
    return s.getBytes();
  })();
  let calls = 0;
  const client = {
    messaging: { _challengeChain: null },
    async request(command, args, options) {
      calls++;
      if (calls === 1) {
        client.messaging._challengeChain = Promise.resolve();
        const err = new Error('timeout');
        err.code = 'TIMEOUT';
        throw err;
      }
      return { command, confirmed: true, response: 24700, payload };
    },
  };
  const res = await TV.getChannels(client, { timeout: 100 });
  assert.equal(calls, 2);
  // packet payload is read from the normal client.request return in real flow;
  // here check retry occurred and check-style decode path was reached.
  assert.equal(res.command, 'brawl-tv-channels');
  assert.equal(res.confirmed, true);
});

test('brawl-tv without --channel skips dead/external channels and picks first live one', async () => {
  const { EventEmitter } = require('node:events');
  const Spectate = require('../lib/Spectate');
  const origCh = TV.getChannels,
    origNext = TV.getNext;
  const calls = [];
  const broadcasts = {
    1: { channel: 1, marker: 0, live: false, stream: 'https://example.invalid/tv', available: true },
    2: { channel: 2, marker: 0, live: true, available: true, player: { hi: 0, lo: 123 } },
    3: { channel: 3, marker: 0, live: true, available: true, player: { hi: 0, lo: 124 } },
  };
  TV.getChannels = async () => ({ channels: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  TV.getNext = async (client, args) => {
    calls.push(args.channel);
    return { broadcast: broadcasts[args.channel] };
  };
  class FakeClient extends EventEmitter {
    constructor() {
      super();
      this.state = 'online';
      this.messaging = {
        send: (type, payload) => {
          if (type === 14104)
            setTimeout(() => this.emit('packet', { type: 23456, payload: Buffer.from([0]) }), 5);
        },
      };
    }
  }
  try {
    const result = await Spectate.run(new FakeClient(), { brawlTv: true, mode: 'brawl-tv', seconds: 1 });
    assert.deepEqual(calls, [1, 2]);
    assert.equal(result.stopped, 'battle-end');
    assert.equal(result.player.tag, '#CLR8');
    assert.equal(result.broadcast.channel, 2);

    // No live channel at all: return the first available external stream.
    calls.length = 0;
    broadcasts[2] = { channel: 2, marker: 0, live: false, stream: '', available: false };
    broadcasts[3] = { channel: 3, marker: 0, live: false, stream: '', available: false };
    const ext = await Spectate.run(new FakeClient(), { brawlTv: true, mode: 'brawl-tv', seconds: 1 });
    assert.deepEqual(calls, [1, 2, 3]);
    assert.equal(ext.confirmed, false);
    assert.equal(ext.stage, 'external-stream');
    assert.equal(ext.channel, 1);
    assert.match(ext.broadcast.stream, /example\.invalid/);
  } finally {
    TV.getChannels = origCh;
    TV.getNext = origNext;
  }
});
