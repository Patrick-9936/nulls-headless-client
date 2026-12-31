export {};
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  { EventEmitter } = require('node:events');
const Play = require('../lib/Play'),
  Actions = require('../lib/Actions'),
  BattleProtocol = require('../lib/BattleProtocol'),
  VisionState = require('../lib/VisionState'),
  S = require('../DataStream/ByteStream'),
  { parse } = require('../lib/Args'),
  CLI = require('../lib/CLI');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function makeBlob(len1 = 195, len2 = 441, seed = 3) {
  const buf = Buffer.alloc(60 + len1 + len2);
  let x = seed >>> 0;
  for (let i = 0; i < buf.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = (x >>> 24) & 255;
  }
  buf.writeUInt16LE(len1, 56);
  buf.writeUInt16LE(len2, 58 + len1);
  return buf;
}
function writePool(dir, blobs) {
  fs.mkdirSync(path.join(dir, 'licenses'), { recursive: true });
  const licenses: Record<string, any> = {};
  for (const blob of blobs) {
    const digest = sha(blob);
    fs.writeFileSync(path.join(dir, 'licenses', `${digest}.bin`), blob);
    licenses[digest] = {
      size: blob.length,
      len1: blob.readUInt16LE(56),
      len2: blob.readUInt16LE(58 + blob.readUInt16LE(56)),
    };
  }
  fs.writeFileSync(path.join(dir, 'licenses', 'index.json'), JSON.stringify({ licenses }));
}
function connectionPayload(port, session) {
  const s = new S();
  s.writeVInt(port);
  s.writeRequiredString('127.0.0.1');
  s.writeInt(10);
  return Buffer.concat([s.getBytes(), session, Buffer.from([255, 255, 255, 255])]);
}
function world(tick, cx = 2550, cy = 9750) {
  const own = {
    kind: 'character', id: 1000000, instance: 0, x: cx, y: cy, z: 0,
    team: 0, ownerIndex: 0, playerIndex: 0, hp: 7800, maxHp: 7800, alive: true,
    superCharge: 5000,
  };
  const mate = {
    kind: 'character', id: 1000001, instance: 1, x: cx + 200, y: cy, z: 0,
    team: 0, ownerIndex: 1, playerIndex: 1, hp: 7000, maxHp: 7000, alive: true,
  };
  const enemy = {
    kind: 'character', id: 1000003, instance: 3, x: cx + 300, y: cy - 200, z: 0,
    team: 1, ownerIndex: 19, playerIndex: 3, hp: 5600, maxHp: 5600, alive: true,
  };
  return {
    decoded: true, format: 'v70.877-full', tick, inputAck: tick,
    own, players: [{ own: true, playerIndex: 0, superCharge: 5000, alive: true }],
    entities: [own, mate, enemy], characters: [own, mate, enemy],
    projectiles: [], areaEffects: [], items: [],
  };
}
class FakeSession extends EventEmitter {
  constructor(connection) {
    super();
    this.connection = connection;
    this.actions = [];
    this.timer = null;
  }
  move(x, y) { this.actions.push(['move', x, y]); return this.actions.length; }
  attack(x, y) { this.actions.push(['attack', x, y]); return this.actions.length; }
  super(x, y) { this.actions.push(['super', x, y]); return this.actions.length; }
  gadget(x, y) { this.actions.push(['gadget', x, y]); return this.actions.length; }
  emote(n) { this.actions.push(['emote', n]); return this.actions.length; }
  spray(a, b) { this.actions.push(['spray', a, b]); return this.actions.length; }
  hypercharge() { this.actions.push(['hypercharge']); return this.actions.length; }
  status() { return { state: 'active', sent: 10, received: 8, visionUpdates: 8, invalid: 0, inputAck: 4 }; }
  close() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
class FakeClient extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.root = options.root;
    this.account = { name: 'TestBot' };
    this.team = null;
    this.closed = false;
    this.messaging = {
      sent: [],
      send: (id) => {
        this.messaging.sent.push(id);
        if (id !== 14355) return;
        setTimeout(() => {
          if (this.closed) return;
          this._packet(20559, Buffer.from([1, 2, 3]));
          this._packet(24112, connectionPayload(4001, FakeClient.freshSession));
          setTimeout(() => {
            if (this.closed) return;
            this._packet(24112, connectionPayload(4002, FakeClient.newestSession));
          }, 250);
        }, 5);
      },
    };
    FakeClient.last = this;
  }
  async connect() {
    this._packet(24112, connectionPayload(4000, FakeClient.staleSession));
    return this;
  }
  _packet(type, payload) {
    if (type !== 24112) return;
    const connection = BattleProtocol.connection(payload);
    if (this.battleSession) this.battleSession.close();
    const session = new FakeSession(connection);
    this.battleSession = session;
    (FakeClient.sessions ||= []).push(session);
    let tick = 0;
    const isFresh =
      connection.session.equals(FakeClient.freshSession) ||
      connection.session.equals(FakeClient.newestSession);
    session.timer = setInterval(() => {
      if (this.closed) return;
      tick++;
      if (isFresh) {
        const w = world(tick, tick > 12 ? 2650 : 2550, tick > 12 ? 9650 : 9750);
        const update = { tick, inputAck: tick, world: w };
        this.emit('battle-vision', update);
        session.emit('vision', update);
        session.emit('world', w);
      }
    }, 50);
  }
  close() {
    this.closed = true;
    this.battleSession?.close();
    this.emit('close');
  }
}
FakeClient.staleSession = Buffer.from('0102030405060708090a', 'hex');
FakeClient.freshSession = Buffer.from('1112131415161718191a', 'hex');
FakeClient.newestSession = Buffer.from('2122232425262728292a', 'hex');

test('play leases a pool licence, ignores stale 24112 and drives the fresh battle session', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'battle-play-'));
  const pool = path.join(root, 'pool');
  const blob = makeBlob();
  writePool(pool, [blob]);
  fs.writeFileSync(path.join(root, 'account.json'), JSON.stringify({ hi: 0, lo: 77, name: 'TestBot' }));
  const actions = [];
  const mockActions = {
    async execute(client, command, args) {
      actions.push({ command, args });
      if (command === 'create-room') {
        client.team = { type: args.type, members: [{ hi: 0, lo: 77 }] };
      }
      return { confirmed: true };
    },
  };
  let report = null;
  try {
    await Play.run({
      root,
      options: {
        account: 'account.json', licensePoolPath: pool, seconds: 1, matchmake: true, quiet: true,
        gadget: true, emote: 1, hypercharge: true, spray: 2, battleWait: 2,
        controlInterval: 10, attackInterval: 10, superInterval: 10,
      },
      logger: { result: (value) => { report = value; } },
      ClientClass: FakeClient,
      actions: mockActions,
    });
    assert.notEqual(FakeClient.last, null);
    const cfgPath = path.resolve(root, FakeClient.last.options.config.clientLicensePath);
    assert.deepEqual(fs.readFileSync(cfgPath), blob);
    assert.equal(report.mode, 'matchmake');
    assert.equal(report.license.pooled, true);
    assert.equal(report.license.sha256, sha(blob));
    assert.equal(report.license.bytes, blob.length);
    assert.equal(report.battleStarted, true);
    assert.equal(report.loading20559, 1);
    assert.equal(report.endpoint.session, FakeClient.newestSession.toString('hex'));
    assert.equal(report.bindings, 2);
    const finalSession = FakeClient.sessions[FakeClient.sessions.length - 1];
    assert.equal(finalSession.connection.session.equals(FakeClient.newestSession), true);
    assert.ok(finalSession.actions.some((a) => a[0] === 'move'));
    assert.ok(finalSession.actions.some((a) => a[0] === 'attack'));
    assert.ok(finalSession.actions.some((a) => a[0] === 'super'));
    assert.equal(report.worldDecoded, true);
    assert.equal(report.visionFrames > 0, true);
    assert.equal(report.decodedFrames > 0, true);
    assert.equal(report.own.alive, true);
    assert.equal(report.own.hp, 7800);
    assert.equal(report.entities, 3);
    assert.equal(report.ownMoved, true);
    assert.ok(report.inputAck > 0);
    assert.ok(report.controller.moves > 0);
    assert.ok(report.controller.attacks > 0);
    assert.ok(report.controller.supers > 0);
    assert.ok(report.controller.gadgets > 0);
    assert.ok(report.controller.emotes > 0);
    assert.ok(report.controller.hypercharges > 0);
    assert.ok(report.controller.sprays > 0);
    assert.deepEqual(actions.map((a) => a.command), ['leave-room', 'create-room']);
    assert.equal(actions[1].args.type, 0);
    assert.equal(FakeClient.last.messaging.sent.includes(14355), true);
    assert.equal(report.udp.state, 'active');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller filters teammates out of enemy targets and reacts to optional inputs', () => {
  const BattleController = require('../lib/BattleController');
  const session = new EventEmitter();
  const sent = [];
  session.move = (x, y) => { sent.push(['move', x, y]); return 1; };
  session.attack = (x, y) => { sent.push(['attack', x, y]); return 2; };
  session.super = (x, y) => { sent.push(['super', x, y]); return 3; };
  session.gadget = (x, y) => { sent.push(['gadget', x, y]); return 4; };
  session.emote = (n) => { sent.push(['emote', n]); return 5; };
  session.spray = (a, b) => { sent.push(['spray', a, b]); return 6; };
  session.hypercharge = () => { sent.push(['hypercharge']); return 7; };
  const c = new BattleController(session, {
    gadget: true, emote: 1, hypercharge: true, spray: 2,
    controlIntervalMs: 0, attackIntervalMs: 0, superIntervalMs: 0,
  }).start();
  const w = world(1);
  const enemies = c.enemiesFrom(w);
  assert.deepEqual(enemies.map((e) => e.id), [1000003]);
  session.emit('world', w);
  const target = sent.find((a) => a[0] === 'attack');
  assert.ok(target);
  // Direction is toward enemy (300,-200), not toward the teammate (+200,0).
  assert.ok(target[1] > 0 && target[2] < 0);
  assert.ok(sent.some((a) => a[0] === 'move'));
  assert.ok(sent.some((a) => a[0] === 'super'));
  assert.ok(sent.some((a) => a[0] === 'gadget'));
  assert.ok(sent.some((a) => a[0] === 'emote' && a[1] === 1));
  assert.ok(sent.some((a) => a[0] === 'spray' && a[1] === 2));
  assert.ok(sent.some((a) => a[0] === 'hypercharge'));
  c.stop();
});

test('matchmake action auto-creates a type 0 room when solo and reuses an existing team', async () => {
  const calls = [];
  const client = {
    state: 'online',
    account: { hi: 0, lo: 5 },
    team: null,
    async request(command, args, options) {
      calls.push({ command, args, options });
      if (command === 'create-room') client.team = { type: args.type, members: [{ hi: 0, lo: 5 }] };
      return { command, confirmed: true, response: command === 'create-room' ? 24124 : 20405 };
    },
  };
  const result = await Actions.execute(client, 'matchmake', { roomType: 0, timeout: 5000 });
  assert.equal(result.stage, 'queued');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, 'create-room');
  assert.equal(calls[0].args.type, 0);
  assert.equal(calls[1].command, 'ready');
  assert.deepEqual(calls[1].options.types, [20405, 20559, 24112]);
  calls.length = 0;
  client.team = { type: 0, members: [{ hi: 0, lo: 5, brawler: { index: 1 } }] };
  client.request = async (command, args, options) => {
    calls.push({ command, args, options });
    return { command, confirmed: true, response: 20559 };
  };
  const again = await Actions.execute(client, 'matchmake', { timeout: 5000 });
  assert.equal(again.stage, 'loading');
  assert.deepEqual(calls.map((c) => c.command), ['ready']);
});

test('args accept play licence-path/pool-path and force-super; explicit pool path enables the pool', () => {
  const { options } = parse([
    '--account', 'a.json', '--license-path', '/data/x.bin', '--license-pool-path', '/pool',
    '--force-super', '--gadget', '--emote', '1', '--spray', '2', '--matchmake',
  ]);
  assert.equal(options.licensePath, '/data/x.bin');
  assert.equal(options.licensePoolPath, '/pool');
  assert.equal(options.forceSuper, true);
  assert.equal(options.gadget, true);
  assert.equal(options.emote, '1');
  assert.equal(options.spray, '2');
  assert.equal(options.matchmake, true);
  assert.equal(CLI.licensePoolEnabled({ licensePoolPath: '/pool' }, {}), true);
  assert.equal(CLI.licensePoolEnabled({ licensePoolPath: '/pool', noLicensePool: true }, {}), false);
});

test('VisionState delegates real v70 wrapper data to the decoder for own/entity sanity', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-frames.bin'));
  const n = raw.readUInt32BE(0);
  const payload = raw.subarray(4, 4 + n);
  const update = BattleProtocol.vision(payload);
  const w = VisionState.decodeWorld(update.data, { tick: update.tick, baseFrame: update.baseFrame, inputAck: update.inputAck });
  assert.equal(w.decoded, true);
  assert.equal(w.own.id, 1000000);
  assert.equal(w.own.ownerIndex, 0);
  assert.equal(w.own.team, 0);
  assert.equal(w.own.alive, true);
  assert.equal(w.own.hp > 0, true);
  assert.equal(w.entities.filter((e) => e.kind === 'character' && e.team === 0).length, 3);
  assert.equal(w.entities.filter((e) => e.kind === 'character' && e.team === 1).length, 3);
});

test('play re-readies after TCP 23456 battle end and rebinds the next fresh session', async () => {
  class ReBattleClient extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.root = options.root;
      this.account = { name: 'ReBot' };
      this.team = null;
      this.closed = false;
      this.readyCount = 0;
      this.sessions = [];
      ReBattleClient.last = this;
      this.messaging = {
        send: (id) => {
          if (id !== 14355) return;
          this.readyCount++;
          const n = this.readyCount;
          const sessionId = Buffer.alloc(10, n);
          setTimeout(() => {
            if (this.closed) return;
            this._packet(24112, connectionPayload(4100 + n, sessionId));
            if (n === 1)
              setTimeout(() => {
                if (!this.closed) this._packet(23456, Buffer.from([0, 0, 0, 1]));
              }, 120);
          }, 5);
        },
      };
    }
    async connect() { return this; }
    _packet(type, payload) {
      if (type === 23456) {
        this.emit('packet', { type, payload });
        this.battleSession?.close();
        return;
      }
      if (type !== 24112) {
        this.emit('packet', { type, payload });
        return;
      }
      const connection = BattleProtocol.connection(payload);
      this.battleSession?.close();
      const session = new FakeSession(connection);
      this.battleSession = session;
      this.sessions.push(session);
      let tick = 0;
      session.timer = setInterval(() => {
        if (this.closed) return;
        tick++;
        const w = world(tick);
        const update = { tick, inputAck: tick, world: w };
        session.emit('vision', update);
        session.emit('world', w);
      }, 40);
    }
    close() {
      this.closed = true;
      this.battleSession?.close();
      this.emit('close');
    }
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'battle-reready-'));
  fs.writeFileSync(path.join(root, 'account.json'), JSON.stringify({ hi: 0, lo: 9, name: 'ReBot' }));
  fs.writeFileSync(path.join(root, 'lic.bin'), makeBlob(195, 441, 9));
  const mockActions = {
    async execute(client, command, args) {
      if (command === 'create-room') client.team = { type: args.type, members: [{ hi: 0, lo: 9 }] };
      if (command === 'ready') client.messaging.send(14355, Buffer.alloc(0), 0);
      return { confirmed: true };
    },
  };
  let report = null;
  try {
    await Play.run({
      root,
      options: {
        account: 'account.json', licenseFile: path.join(root, 'lic.bin'),
        seconds: 1, roomType: 1, battleWait: 2, quiet: true,
        controlInterval: 10, attackInterval: 10, superInterval: 10,
      },
      logger: { result: (value) => { report = value; } },
      ClientClass: ReBattleClient,
      actions: mockActions,
    });
    assert.equal(report.license.source, 'file');
    assert.equal(report.license.pooled, false);
    assert.equal(report.mode, 'room');
    assert.equal(report.battleEnds, 1);
    assert.equal(report.reready, 1);
    assert.equal(ReBattleClient.last.readyCount, 2);
    assert.ok(report.bindings >= 2);
    assert.equal(report.endpoint.session, Buffer.alloc(10, 2).toString('hex'));
    assert.equal(report.udp.state, 'active');
    assert.ok(report.controller && report.controller.worlds > 0);
  } finally {
    ReBattleClient.last?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller --blind never runs blind inputs alongside a decoded world', () => {
  const BattleController = require('../lib/BattleController');
  const { EventEmitter: EE } = require('node:events');
  const session = new EE();
  const sent = [];
  session.move = (x, y) => { sent.push(['move', x, y]); return 1; };
  session.attack = (x, y) => { sent.push(['attack', x, y]); return 2; };
  session.super = () => 3;
  session.gadget = () => 4;
  session.emote = () => 5;
  session.spray = () => 6;
  session.hypercharge = () => 7;
  const c = new BattleController(session, { blind: true, controlIntervalMs: 0, attackIntervalMs: 0 }).start();
  session.emit('vision', {});
  session.emit('world', world(1));
  assert.equal(c.blindInterval, null);
  assert.equal(c.stats.blindMoves, 0);
  assert.ok(sent.some((a) => a[0] === 'move'));
  c.stop();
});
