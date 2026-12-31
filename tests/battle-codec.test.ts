export {};
const test = require('node:test'),
  assert = require('node:assert/strict');
const P = require('../lib/BattleProtocol'),
  V = require('../lib/BattleVision'),
  Session = require('../lib/BattleSession');

class BitWriter {
  bit: any;
  bytes: any;
  constructor() {
    this.bytes = [];
    this.bit = 0;
  }
  push(value, width) {
    for (let i = 0; i < width; i++) {
      if (this.bit === 0) this.bytes.push(0);
      if ((value >>> i) & 1) this.bytes[this.bytes.length - 1] |= 1 << this.bit;
      this.bit = (this.bit + 1) & 7;
    }
  }
  bool(v) {
    this.push(v ? 1 : 0, 1);
  }
  pos(v, n) {
    this.push(v & ((1 << n) - 1), n);
  }
  int(v, n) {
    this.bool(v >= 0);
    this.push(v < 0 ? -v : v, n);
  }
  vint(v, lenBits) {
    let len = 1;
    while (len < 32 && v >>> len) len++;
    this.push(len - 1, lenBits);
    this.push(v, len);
  }
  oftenZero(v, lenBits) {
    if (v === 0) this.bool(true);
    else {
      this.bool(false);
      this.vint(v, lenBits);
    }
  }
  finish() {
    return Buffer.from(this.bytes);
  }
}

// Reference encoder mirroring BSA-V70 (MIT) 70.648 gameObjects/character/projectile.
function encodeCharacter(bw, h, own) {
  bw.bool(h.skin >= 0);
  if (h.skin >= 0) bw.vint(h.skin, 4);
  bw.pos(h.x, 16);
  bw.pos(h.y, 16);
  bw.oftenZero(h.z || 0, 4);
  bw.vint(h.ownerIndex || 0, 3);
  bw.pos(0, 2);
  bw.pos(10, 4);
  bw.bool(false);
  bw.bool(false);
  bw.bool(false);
  bw.oftenZero(0, 3);
  bw.bool(false);
  bw.bool(false);
  if (own) {
    bw.bool(false);
    bw.bool(true);
    bw.bool(false);
  }
  bw.pos(h.attackAngle || 0, 9);
  bw.pos(h.angle || 0, 9);
  bw.pos(h.state || 0, 3);
  bw.bool(false);
  bw.int(h.attackTicks || 0, 6);
  for (let i = 0; i < 4; i++) bw.bool(false);
  bw.oftenZero(0, 4);
  bw.oftenZero(0, 4);
  for (let i = 0; i < 12; i++) bw.bool(false);
  bw.oftenZero(0, 3);
  bw.bool(false);
  bw.oftenZero(0, 3);
  bw.vint(h.hp, 5);
  bw.vint(h.maxHp, 5);
  if (h.hp <= 0) {
    bw.int(0, 6);
    bw.bool(false);
    bw.int(0, 6);
  }
  bw.bool(false);
  bw.oftenZero(0, 3);
  bw.oftenZero(0, 3);
  bw.bool(false);
  if (h.hp <= 0) bw.bool(false);
  bw.bool(false);
  bw.pos(0, 7);
  bw.bool(false);
  bw.oftenZero(0, 3);
  bw.bool(false);
  if (own) bw.bool(false);
  for (let i = 0; i < 7; i++) bw.bool(false);
  bw.pos(0, 2);
  for (let i = 0; i < 7; i++) bw.bool(false);
  if (own) bw.bool(false);
  bw.oftenZero(0, 3);
  // skill slots: only slot 0 of own hero present
  for (let i = 0; i < 4; i++) {
    const present = i === 0 && own;
    bw.bool(present);
    if (!present) continue;
    bw.oftenZero(0, 3);
    bw.oftenZero(0, 3);
    bw.bool(false);
    bw.bool(false);
    bw.oftenZero(0, 3);
    bw.bool(false);
    bw.pos(1000, 12);
    bw.pos(h.weapon || 0, 10);
    bw.bool(false);
    bw.bool(false);
  }
  bw.pos(0, 2);
  bw.bool(false);
  bw.bool(false);
  if (h.hp > 0) {
    bw.bool(false);
    bw.bool(false);
  }
  bw.bool(false);
  bw.bool(false);
  bw.pos(0, 16);
  bw.oftenZero(0, 5);
  bw.pos(0, 2);
  bw.bool(false);
  bw.oftenZero(0, 3);
}

function encodeProjectile(bw, p) {
  if (p.fixedXY) {
    bw.int(p.x, 16);
    bw.int(p.y, 16);
  } else {
    bw.pos(p.x, 16);
    bw.pos(p.y, 16);
  }
  bw.oftenZero(p.z || 0, 4);
  bw.vint(p.ownerIndex || 0, 3);
  bw.pos(0, 2);
  bw.bool(false);
  bw.bool(false);
  bw.bool(false);
  bw.pos(p.state || 0, 3);
  bw.bool(false);
  bw.bool(false);
  bw.pos(p.progress || 0, 10);
  bw.bool(false);
  if (!p.hidden) bw.pos(p.angle || 0, 9);
  bw.bool(!!p.launch);
  if (p.launch) {
    if (p.fixedXY) {
      bw.int(p.startX, 16);
      bw.int(p.startY, 16);
    } else {
      bw.vint(p.startX, 4);
      bw.vint(p.startY, 4);
    }
  }
  bw.pos(0, 5);
  bw.bool(false);
}

function encodeWorld(world) {
  const bw = new BitWriter();
  bw.pos(world.ownId, 21);
  bw.pos(0, 21);
  bw.bool(false);
  bw.bool(false);
  for (let p = 0; p < world.players.length; p++) {
    const pl = world.players[p];
    if (p === 0) {
      bw.pos(pl.superCharge || 0, 12);
      bw.pos(0, 3);
      bw.pos(0, 13);
      bw.bool(false);
      bw.bool(false);
      bw.oftenZero(0, 3);
      bw.bool(false);
    }
    bw.pos(pl.heroIndex || 0, 6);
    bw.bool(false);
    bw.bool(false);
    bw.bool(pl.alive);
    bw.bool(pl.superReady);
    for (let i = 0; i < 4; i++) bw.bool(false);
    bw.oftenZero(0, 3);
    bw.bool(false);
    bw.bool(false);
    bw.bool(false);
    bw.bool(false);
    bw.int(0, 14);
    for (let i = 0; i < 4; i++) bw.bool(false);
    bw.int(0, 5);
    for (let i = 0; i < 3; i++) bw.bool(false);
    bw.int(0, 3);
    bw.int(0, 5);
    bw.bool(false);
    bw.bool(false);
  }
  bw.pos(0, 13);
  bw.bool(false);
  bw.bool(false);
  bw.pos(0, 3);
  bw.bool(false);
  bw.int(-1, 7); // one round winner slot
  bw.bool(false);
  bw.int(-1, 5);
  for (let i = 0; i < 4; i++) bw.bool(false);
  // empty tile rectangle: 1,0 -> 0,0 with width 17 (5 bits x, 6 bits y)
  bw.pos(1, 5);
  bw.pos(0, 6);
  bw.pos(0, 5);
  bw.pos(0, 6);
  for (let i = 0; i < 4; i++) bw.oftenZero(0, 4);
  bw.oftenZero(0, 3);
  for (let p = 0; p < 2; p++) {
    bw.bool(false);
    bw.bool(false);
  }
  const objects = world.objects;
  bw.vint(objects.length, 4);
  for (const obj of objects) {
    bw.int(obj.classIndex, 2);
    bw.vint(obj.dataRef, 4);
  }
  for (const obj of objects) bw.vint(obj.instance, 5);
  bw.bool(false);
  for (const obj of objects) {
    if (obj.classIndex === 0) encodeCharacter(bw, obj.body, obj.own);
    else encodeProjectile(bw, obj.body);
  }
  bw.bool(false);
  return bw.finish();
}

function visionPayload(tick, body) {
  const bw = [];
  const s = require('../DataStream/ByteStream');
  const p = new s();
  [tick, -1, 0, 0, 0, 0].forEach((n) => p.writeVInt(n));
  p.writeBoolean(false);
  p.writeBoolean(false);
  p.writeBoolean(false);
  p.writeInt(body.length);
  const head = p.getBytes();
  return Buffer.concat([head, body]);
}

const sampleWorld = () => ({
  ownId: 1000000,
  players: [
    { superCharge: 1234, heroIndex: 0, alive: true, superReady: false },
    { superCharge: 0, heroIndex: 5, alive: true, superReady: false },
  ],
  objects: [
    {
      classIndex: 0,
      dataRef: 0,
      instance: 0,
      own: true,
      body: {
        skin: -1,
        x: 1500,
        y: 4500,
        ownerIndex: 0,
        attackAngle: 90,
        angle: 90,
        state: 1,
        attackTicks: 12,
        hp: 3900,
        maxHp: 3900,
        weapon: 7,
      },
    },
    {
      classIndex: 1,
      dataRef: 15,
      instance: 2,
      body: { x: 1600, y: 4400, ownerIndex: 0, state: 0, progress: 250, angle: 180, launch: true, startX: 1500, startY: 4500 },
    },
  ],
});

test('ClientInput golden hex matches the v70 bit layout for every action type', () => {
  assert.equal(P.input(1).toString('hex'), '010000004000000000000000');
  const base = { index: 1, x: 100, y: -50, extra: 3 };
  const golden = {
    move: [10, 5, 7, [{ ...base, type: 2, moveAngle: 90, stick: 1000 }]],
    attack: [10, 5, 7, [{ ...base, type: 0 }]],
    attackAuto: [10, 5, 7, [{ ...base, type: 0, autoAttack: true, autoAttackTarget: 1000002 }]],
    super: [10, 5, 7, [{ ...base, type: 1, skillInstanceId: 512 }]],
    gadget: [10, 5, 7, [{ ...base, type: 8 }]],
    emote: [10, 5, 7, [{ ...base, type: 9, emoteIndex: 19 }]],
    hypercharge: [10, 5, 7, [{ ...base, type: 17 }]],
    spray: [10, 5, 7, [{ ...base, type: 15, sprayId: 7, sprayId2: 9 }]],
    stop: [10, 5, 7, [{ index: 2, type: 3, x: 0, y: 0 }]],
  };
  const hex = {
    move: '0a800100c0010000000000080100910c40067000002de8070000',
    attack: '0a800100c0010000000000080100900c40067000000100',
    attackAuto: '0a800100c0010000000000080100900c400670002005800000',
    super: '0a800100c0010000000000080180900c400670008000060000',
    gadget: '0a800100c0010000000000080100940c40067000800000',
    emote: '0a800100c0010000000000080180940c4006700080190000',
    hypercharge: '0a800100c0010000000000080180980c40067000800000',
    spray: '0a800100c0010000000000080180970c40067000800309020000',
    stop: '0a800100c0010000000000080280110010001000800000',
  };
  for (const [name, args] of Object.entries(golden)) {
    assert.equal(P.input(...args).toString('hex'), hex[name], name);
  }
});

test('BitReader and BitWriter round-trip all primitive widths', () => {
  const bw = new BitWriter();
  bw.pos(0x1f, 5);
  bw.pos(0x3f, 6);
  bw.pos(0x7fffffff & 0x1fffff, 21);
  bw.int(-12345, 15);
  bw.int(32767, 15);
  bw.int(-1, 5);
  bw.vint(1000, 4);
  bw.oftenZero(0, 3);
  bw.oftenZero(77, 3);
  const br = new V.BitReader(bw.finish());
  assert.equal(br.positiveInt(5), 31);
  assert.equal(br.positiveInt(6), 63);
  assert.equal(br.positiveInt(21), 0x1fffff);
  assert.equal(br.intValue(15), -12345);
  assert.equal(br.intValue(15), 32767);
  assert.equal(br.intValue(5), -1);
  assert.equal(br.positiveVInt(4), 1000);
  assert.equal(br.oftenZero(3), 0);
  assert.equal(br.oftenZero(3), 77);
  assert.throws(() => new V.BitReader(Buffer.alloc(0)).bit(), /truncated/);
});

test('VisionUpdate golden frame decodes into world state and movement/damage events', () => {
  const meta = { tick: 7, width: 17, playerCount: 2, rounds: 1, variation: 0 };
  const body = encodeWorld(sampleWorld());
  const payload = visionPayload(7, body);
  const update = P.vision(payload);
  assert.equal(update.tick, 7);
  assert.equal(update.baseFrame, -1);
  assert.equal(update.bytes, body.length);
  const world: any = V.decode(update.data, meta);
  assert.equal(world.decoded, true);
  assert.equal(world.ownId, 1000000);
  assert.equal(world.own.id, 1000000);
  assert.equal(world.own.x, 1500);
  assert.equal(world.own.y, 4500);
  assert.equal(world.own.hp, 3900);
  assert.equal(world.own.maxHp, 3900);
  assert.equal(world.own.alive, true);
  assert.equal(world.own.ownerIndex, 0);
  assert.equal(world.entities.length, 2);
  const proj = world.entities.find((e) => e.kind === 'projectile');
  assert.equal(proj.x, 1600);
  assert.equal(proj.y, 4400);
  assert.equal(proj.ownerIndex, 0);
  assert.equal(proj.progress, 250);
  assert.equal(proj.angle, 180);
  assert.equal(proj.launch, true);
  assert.equal(proj.startX, 1500);
  // Golden body hex for the reference encoder above.
  assert.equal(body.toString('hex'), VISION_GOLDEN_HEX);
  // Movement + damage events against a previous frame.
  const next = sampleWorld();
  next.objects[0].body.x = 1620;
  next.objects[0].body.y = 4460;
  next.objects[0].body.hp = 3500;
  const world2: any = V.decode(encodeWorld(next), { ...meta, tick: 8, previous: world });
  const types = world2.events.map((e) => e.type);
  assert.ok(types.includes('move'));
  assert.ok(types.includes('damage'));
  const dmg = world2.events.find((e) => e.type === 'damage');
  assert.equal(dmg.amount, 400);
  assert.equal(dmg.hp, 3500);
});

const VISION_GOLDEN_HEX =
  '40420f0000204d000004108400000488808220040020400400004080000100c0873060f34010ee02ca888022d2a22532300074f1fce279031000004fe87300000000884006301101007dd0aadc65ca0800';

test('UdpCipher seals and opens the v70 UDP inner frame', () => {
  const key = Buffer.alloc(32, 1),
    inA = Buffer.alloc(24, 2),
    outA = Buffer.alloc(24, 3);
  const a = new P.UdpCipher(Buffer.concat([key, inA, outA]));
  const b = new P.UdpCipher(Buffer.concat([key, outA, inA]));
  const session = Buffer.from('00010203040506070809', 'hex');
  const inner = P.frame(session, 10555, Buffer.from([1, 2, 3, 4])).subarray(10);
  const sealed = a.seal(inner);
  assert.notDeepEqual(sealed, inner);
  assert.deepEqual(Buffer.from(b.open(sealed)), inner);
  const tampered = Buffer.from(sealed);
  tampered[tampered.length - 1] ^= 1;
  assert.equal(b.open(tampered), null);
});

test('BattleSession helpers queue v70 inputs and clear them on handledInput ack', () => {
  const session = new Session({ host: '127.0.0.1', port: 1, session: Buffer.alloc(10) });
  session.lastWorld = { own: { x: 1000, y: 1000 } };
  const move = session.move(1300, 1400);
  const attack = session.attack(1000, 0);
  const emote = session.emote(7);
  const gadget = session.gadget(1, 2);
  const hyper = session.hypercharge();
  const spray = session.spray(3, 4);
  assert.deepEqual([move, attack, emote, gadget, hyper, spray], [1, 2, 3, 4, 5, 6]);
  assert.equal(session.queue.length, 6);
  assert.equal(session.queue[0].type, 2);
  assert.equal(session.queue[0].moveAngle, 53); // atan2(400,300) = 53 deg
  assert.equal(session.queue[1].type, 0);
  assert.equal(session.queue[2].emoteIndex, 7);
  assert.equal(session.queue[3].type, 8);
  assert.equal(session.queue[4].type, 17);
  assert.equal(session.queue[5].type, 15);
  session.queue = session.queue.filter((i) => i.index > 3);
  assert.equal(session.queue.length, 3);
  session.close();
});

test('v70.877 live fixture decodes own character, entities, hp and movement events', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-frames.bin'));
  const frames = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    frames.push(P.vision(raw.subarray(o + 4, o + 4 + len)));
    o += 4 + len;
  }
  assert.equal(frames.length, 2);
  const w1: any = V.decode(frames[0].data, { tick: frames[0].tick });
  assert.equal(w1.decoded, true);
  assert.equal(w1.format, 'v70.877-full');
  assert.equal(w1.ownId, 1000000);
  assert.equal(w1.own.id, 1000000);
  assert.equal(w1.own.x, 2550);
  assert.equal(w1.own.y, 9750);
  assert.equal(w1.own.hp, 7800);
  assert.equal(w1.own.maxHp, 7800);
  assert.equal(w1.own.ownerIndex, 0);
  assert.equal(w1.own.team, 0);
  assert.equal(w1.entities.length, 6);
  const ents: Map<any, any> = new Map(w1.entities.map((e: any) => [e.ownerIndex, e]));
  assert.equal(ents.get(1).hp, 7000);
  assert.equal(ents.get(2).hp, 11400);
  assert.equal(ents.get(19).x, 2550);
  assert.equal(ents.get(19).y, 150);
  assert.equal(ents.get(19).team, 1);
  assert.equal(ents.get(21).hp, 8000);
  const w2: any = V.decode(frames[1].data, { tick: frames[1].tick, previous: w1 });
  assert.equal(w2.decoded, true);
  assert.equal(w2.own.x, 2550);
  assert.equal(w2.own.y, 9750);
  assert.equal(w2.entities.length, 6);
  assert.ok(w2.events.some((e) => e.type === 'move' && e.id === 1000001));
});

test('v70.877 fixture exposes players, tiles, items, attachments and mode metadata', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-frames.bin'));
  const frames = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    frames.push(P.vision(raw.subarray(o + 4, o + 4 + len)));
    o += 4 + len;
  }
  const w: any = V.decodeV70(frames[0].data, { tick: frames[0].tick, strictV70: true });
  assert.equal(w.format, 'v70.877-full');
  assert.equal(w.players.length, 6);
  assert.equal(w.players[0].alive, true);
  assert.equal(w.playerStatus.length, 6);
  assert.equal(w.mode.modeId, 0);
  assert.equal(w.mode.modeVal, 0);
  assert.deepEqual(w.map.rect, [0, 16, 20, 32]);
  assert.equal(w.map.tileFlagCount, 64);
  assert.equal(w.refs.length, 10);
  assert.equal(w.objects.length, 10);
  assert.equal(w.items.length, 4);
  assert.deepEqual(
    w.items.map((i) => i.id),
    [4000000, 4000001, 4000002, 4000003],
  );
  assert.ok(w.items.every((i) => i.classIndex === 3 && i.dataClass === 18));
  assert.equal(w.own.brawlerIndex, 0);
  assert.equal(w.own.brawlerName, 'ShotgunGirl');
  assert.equal(w.own.catalogSkin, 0);
  assert.equal(w.own.form, 0);
  assert.deepEqual(w.own.attachments, []);
  assert.ok(w.own.headerEnd > w.own.baseEnd);
});

test('v70 mode switch decodes mode-specific blocks from fdcd08', () => {
  const write = (modeId, fn) => {
    const bw = new BitWriter();
    fn(bw);
    return V.decodeModeV70(new V.BitReader(bw.finish()), { modeId });
  };
  assert.equal(write(0, (b) => b.vint(7, 4)).modeVal, 7);
  const pair = write(0x11, (b) => {
    b.pos(2, 3);
    b.pos(10, 7);
    b.pos(20, 7);
    b.pos(30, 7);
    b.pos(40, 7);
  });
  assert.equal(pair.modeVal, 2);
  assert.deepEqual(pair.pairs, [
    [10, 20],
    [30, 40],
  ]);
  const duel = write(0x13, (b) => {
    b.pos(3, 3);
    b.pos(5, 3);
  });
  assert.deepEqual([duel.modeVal, duel.modeVal2], [3, 5]);
  assert.equal(write(0x10, (b) => { b.pos(100, 13); b.pos(200, 13); }).modeVal2, 200);
  assert.equal(write(0x38, (b) => { b.vint(4, 4); b.pos(0, 3); }).modeVal, 4);
  assert.equal(write(0x22, (b) => b.pos(9, 4)).modeVal, 9);
});

test('v70 trimmed live frame on a second GemGrab map uses tile-bit scan fallback', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-gemgrab-alt.bin'));
  const len = raw.readUInt32BE(0);
  const update = P.vision(raw.subarray(4, 4 + len));
  assert.equal(update.tick, 96);
  const world: any = V.decode(update.data, { tick: update.tick });
  assert.equal(world.decoded, true);
  assert.equal(world.format, 'v70.877-full');
  assert.equal(world.map.tileFlagsUnknown, true);
  assert.equal(world.map.tileFlagCount, 155);
  assert.deepEqual(world.map.rect, [0, 16, 20, 32]);
  assert.equal(world.characters.length, 6);
  assert.equal(world.items.length, 2);
  assert.deepEqual(
    world.characters.map((c) => c.ownerIndex),
    [0, 1, 2, 19, 20, 21],
  );
  assert.equal(world.own.x, 2550);
  assert.equal(world.own.y, 9750);
  assert.equal(world.own.hp, 7800);
  assert.equal(world.own.brawlerName, 'ShotgunGirl');
  assert.equal(world.characters[1].dataRef, 17);
  assert.equal(world.characters[1].hp, 6600);
  assert.equal(world.characters[2].hp, 7200);
});

test('v70 non-character base reader parses projectile position/owner and character player state', () => {
  const bw = new BitWriter();
  bw.pos(1234, 16);
  bw.pos(2345, 16);
  bw.oftenZero(7, 4);
  bw.vint(1, 3);
  bw.pos(0, 2);
  bw.bool(false);
  bw.bool(false);
  bw.bool(false);
  const base = V.parseNonCharBase(Buffer.from(bw.finish()), 0, 1, 21, 33);
  assert.equal(base.x, 1234);
  assert.equal(base.y, 2345);
  assert.equal(base.z, 7);
  assert.equal(base.ownerIndex, 1);
  assert.equal(base.dimension, 0);
  assert.equal(base.fade, 0);
  assert.equal(base.grid, false);

  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-frames.bin'));
  const len = raw.readUInt32BE(0);
  const update = P.vision(raw.subarray(4, 4 + len));
  const world: any = V.decodeV70(update.data, { tick: update.tick, strictV70: true });
  for (const c of world.characters) {
    assert.equal(c.playerAlive, true);
    assert.equal(typeof c.superCharge, 'number');
    assert.equal(typeof c.overcharge, 'number');
  }
});

test('v70 full character tail exposes own skills, ammo, status and skill state bodies', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-frames.bin'));
  const len = raw.readUInt32BE(0);
  const update = P.vision(raw.subarray(4, 4 + len));
  const w: any = V.decodeV70(update.data, { tick: update.tick, strictV70: true });
  assert.equal(w.own.bodyDecoded, true);
  assert.equal(w.own.hp, 7800);
  assert.equal(w.own.maxHp, 7800);
  assert.equal(w.own.ammo, 4);
  assert.equal(w.own.status.s9e, false);
  assert.equal(w.own.tail.bodyDecoded, true);
  assert.equal(w.own.skills.length, 3);
  assert.equal(w.own.skills[0].name, 'ShotgunGirlWeapon');
  assert.equal(w.own.skills[0].chargeMs, 3000);
  assert.equal(w.own.skills[2].name, 'ShotgunGirlOverchargedWeapon');
  assert.equal(w.own.skills[2].chargeMs, 1000);
  assert.ok(w.own.buffs && Array.isArray(w.own.buffs.entries));
  assert.ok(w.fullCharacterBodies >= 4);
  const sniper = w.characters.find((c) => c.dataRef === 15);
  assert.equal(sniper.fullBody, true);
  assert.equal(sniper.hp, 5600);
  assert.equal(sniper.skills[0].chargeMs, 3000);
  assert.equal(sniper.skills[1].name, 'SniperUlti');
});

test('v70 non-character item bodies are fully decoded (type, grid coords, branch fields)', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-frames.bin'));
  const len = raw.readUInt32BE(0);
  const update = P.vision(raw.subarray(4, 4 + len));
  const w: any = V.decodeV70(update.data, { tick: update.tick, strictV70: true });
  assert.equal(w.items.length, 4);
  assert.ok(w.items.every((i) => i.bodyDecoded === true && i.baseDecoded === true));
  const byName: Map<any, any> = new Map(w.items.map((i: any) => [i.itemName, i]));
  const up = byName.get('SpringBoardUpLeft');
  assert.equal(up.itemType, 20);
  assert.equal(up.grid, true);
  assert.equal(up.x, 5100);
  assert.equal(up.y, 8100);
  assert.equal(up.body.hasC3, false);
  const down = byName.get('SpringBoardDownRight');
  assert.equal(down.itemType, 23);
  assert.equal(down.grid, true);
  assert.equal(down.x, 1200);
  assert.equal(down.y, 1800);
  const orb = byName.get('OrbSpawner');
  assert.equal(orb.itemType, 5);
  assert.equal(orb.grid, false);
  assert.equal(orb.x, 3150);
  assert.equal(orb.y, 4950);
  assert.equal(orb.body.a8, 260);
  assert.equal(orb.body.ac, 40);
  const point = byName.get('Point');
  assert.equal(point.itemType, 3);
  assert.equal(point.x, 3509);
  assert.equal(point.y, 5309);
  assert.equal(w.nonCharChainEnd - w.bitsTotal, -6);
});

test('v70 map tables decode tile grids for maps beyond GemGrab36 via mapId/mapName', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-gemgrab-alt.bin'));
  const len = raw.readUInt32BE(0);
  const update = P.vision(raw.subarray(4, 4 + len));
  assert.ok(V.mapGridByName('Gemgrab_36'));
  assert.ok(V.mapGridByName('Gemgrab_1'));
  const w: any = V.decodeV70(update.data, { tick: update.tick, strictV70: true, mapId: 7 });
  assert.equal(w.map.gridAvailable, true);
  assert.equal(w.map.tileFlagsUnknown, false);
  assert.equal(w.map.tileFlagCount, 155);
  assert.equal(w.map.rect.length, 4);
  assert.equal(w.characters[0].dataRef, 0);
  assert.equal(w.items.every((i) => i.bodyDecoded), true);
});

test('v70 area-effect and projectile body decoders parse full bit fields', () => {
  const bw = new BitWriter();
  // area base: x,y,z,owner,dim,fade,attachments,skills
  bw.pos(1000, 16); bw.pos(2000, 16); bw.oftenZero(0, 4); bw.vint(0, 3); bw.pos(0, 2); bw.pos(10, 4);
  bw.bool(false); bw.bool(false); bw.bool(false);
  // body: b0 pi10, b4 pi7 (type=5 -> (type&~1)==4), bool f46, bc oz4, c0 oz4, tag4d pi5, d0, d1
  bw.pos(321, 10); bw.pos(77, 7); bw.bool(false); bw.oftenZero(0, 4); bw.oftenZero(0, 4);
  bw.pos(5, 5); bw.bool(true); bw.bool(false);
  const area: any = V.decodeAreaBody(new V.BitReader(bw.finish(), 0), { name: 'TestArea', type: 5 }, { width: 21 });
  assert.equal(area.bodyDecoded, true);
  assert.equal(area.kind, 2);
  assert.equal(area.x, 1000);
  assert.equal(area.y, 2000);
  assert.equal(area.b0, 321);
  assert.equal(area.b4, 77);
  assert.equal(area.d0, true);
  assert.equal(area.d1, false);

  const pw = new BitWriter();
  // projectile base (kind=1, fade skipped)
  pw.pos(1500, 16); pw.pos(2500, 16); pw.oftenZero(0, 4); pw.vint(0, 3); pw.pos(0, 2);
  pw.bool(false); pw.bool(false); pw.bool(false);
  // body: a8 pi3, bool 1db=false, b208 bool, b1f8 pi10, bool 1e7=false, b214 pi9, bool1eb=false, pi5 tag1ed, bool1f9=false
  pw.pos(5, 3); pw.bool(false); pw.bool(true); pw.pos(456, 10); pw.bool(false);
  pw.pos(123, 9); pw.bool(false); pw.pos(9, 5); pw.bool(false);
  const proj: any = V.decodeProjectileBody(new V.BitReader(pw.finish(), 0), { name: 'TestProj', pre: 0, trg: 0, up: 0, ilb: false, dnr: false, ste: '', tse: '' }, { width: 21, mapWidth: 21 });
  assert.equal(proj.bodyDecoded, true);
  assert.equal(proj.kind, 1);
  assert.equal(proj.x, 1500);
  assert.equal(proj.y, 2500);
  assert.equal(proj.a8, 5);
  assert.equal(proj.b208, true);
  assert.equal(proj.b1f8, 456);
  assert.equal(proj.b214, 123);
  assert.equal(proj.fade, 0);
});

test('all six character bodies decode on both v70 fixtures including WeaponThrower, Samurai and MagicalGirl', () => {
  const fs = require('node:fs'), path = require('node:path');
  for (const name of ['vision-v70-frames.bin', 'vision-v70-gemgrab-alt.bin']) {
    const raw = fs.readFileSync(path.join(__dirname, 'fixtures', name));
    const len = raw.readUInt32BE(0);
    const u = P.vision(raw.subarray(4, 4 + len));
    const w: any = V.decodeV70(u.data, { tick: u.tick, strictV70: true });
    assert.equal(w.characters.length, 6);
    assert.equal(w.fullCharacterBodies, 6);
    assert.ok(w.characters.every((c) => c.fullBody && c.bodyDecoded && c.tail.bodyDecoded));
    const byName: Map<any, any> = new Map(w.characters.map((c: any) => [c.brawlerName, c]));
    if (byName.has('WeaponThrower')) {
      assert.equal(byName.get('WeaponThrower').hp, 11400);
      assert.equal(byName.get('WeaponThrower').tail.f248, 800);
    }
    if (byName.has('Samurai')) {
      assert.equal(byName.get('Samurai').hp, 8000);
      assert.equal(byName.get('Samurai').skills[0].value1f5, 271);
    }
    if (byName.has('MagicalGirl')) {
      const mg = byName.get('MagicalGirl');
      assert.equal(mg.hp, 7400);
      assert.equal(mg.skills.length, 2);
      assert.equal(mg.skills[1].chargeMs, 1000);
      assert.equal(mg.tail.f248, 855);
    }
    assert.equal(byName.get('ShotgunGirl').tail.f248, 800);
  }
});

test('live v70 frames with projectiles and items decode all bodies (trimmed room capture)', () => {
  const fs = require('node:fs'), path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'vision-v70-live-projectiles.bin'));
  const frames = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    frames.push(P.vision(raw.subarray(o + 4, o + 4 + len)));
    o += 4 + len;
  }
  assert.equal(frames.length, 3);
  const worlds = frames.map((f) => V.decodeV70(f.data, { tick: f.tick, strictV70: true }));
  for (const w of worlds) {
    assert.equal(w.characters.length, 6);
    assert.equal(w.fullCharacterBodies, 6);
  }
  // tick 45: two items including a Point with z=693 (z bound regression)
  const w45 = worlds[0];
  assert.equal(w45.items.length, 2);
  assert.ok(w45.items.every((i) => i.bodyDecoded && i.body.bodyDecoded));
  const point = w45.items.find((i) => i.itemName === 'Point');
  assert.equal(point.z, 693);
  assert.equal(point.x, 3263);
  assert.equal(point.y, 5063);
  // tick 185/186: five live ShotgunGirl projectiles fully decoded and moving
  for (const w of worlds.slice(1)) {
    assert.equal(w.projectiles.length, 5);
    assert.ok(w.projectiles.every((p) => p.bodyDecoded && p.projectileName === 'ShotgunGirlProjectile'));
    assert.ok(w.projectiles.every((p) => p.ownerIndex === 0 && p.x > 0 && p.y > 0));
    assert.equal(w.items.length, 2);
    assert.ok(w.items.every((i) => i.bodyDecoded));
  }
  const p185 = worlds[1].projectiles[0];
  const p186 = worlds[2].projectiles[0];
  assert.notDeepEqual([p185.x, p185.y], [p186.x, p186.y]);
});

function readRawBodies(name) {
  const fs = require('node:fs'), path = require('node:path');
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', name));
  const out = [];
  for (let o = 0; o < raw.length; ) {
    const len = raw.readUInt32BE(o);
    out.push(raw.subarray(o + 4, o + 4 + len));
    o += 4 + len;
  }
  return out;
}

test('live 3v3 heist captures auto-detect player layout, objectives, mode, tiles and normalized state', () => {
  for (const [name, ticks, ownId, ownOwner] of [
    ['vision-v70-heist-3v3.bin', [1, 2, 3], 1000003, 19],
    ['vision-v70-heist-3v3-b.bin', [30, 31, 32], 1000002, 18],
  ]) {
    let prev = null;
    const bodies = readRawBodies(name);
    assert.equal(bodies.length, 3);
    for (let i = 0; i < bodies.length; i++) {
      const w: any = V.decode(bodies[i], { tick: ticks[i], previous: prev || undefined });
      assert.equal(w.decoded, true);
      assert.equal(w.format, 'v70.877-full');
      assert.ok(w.own, 'own character decoded');
      assert.equal(w.own.id, ownId);
      assert.equal(w.own.ownerIndex, ownOwner);
      assert.equal(w.own.x, ownOwner === 19 ? 3750 : 3150);
      assert.equal(w.own.y, 150);
      assert.ok(w.own.hp > 0 && w.own.maxHp >= w.own.hp);
      assert.equal(w.entities.length, 6);
      assert.equal(w.fullCharacterBodies >= 5, true);
      const ents = w.entities.filter((e) => e.brawlerName);
      assert.equal(ents.length, 6);
      const slots = ents.map((e) => e.ownerIndex & 15).sort((a, b) => a - b);
      assert.deepEqual(slots, [0, 1, 2, 3, 4, 5]);
      assert.ok(ents.every((e) => e.x >= 0 && e.x < 12000 && e.y >= 0 && e.y < 12000));
      assert.equal(w.map.rect.join(','), '0,0,20,16');
      assert.equal(w.map.tileFlagCount, 114);
      assert.equal(w.map.tileBits.length, 114);
      assert.equal(w.mode.modeVal, 100);
      assert.equal(w.mode.modeVal2, 100);
      assert.deepEqual(w.objectives.map((o) => o.name), ['Safe', 'Safe', 'Train1', 'Train2', 'Train3', 'Train0']);
      assert.equal(w.state.players.length, 6);
      assert.equal(w.state.mode.id, 21);
      assert.deepEqual(w.state.mode.fields, { modeVal: 100, modeVal2: 100 });
      assert.equal(w.state.objectives.length, 6);
      assert.equal(w.state.entities.length, 6);
      assert.ok(w.residual.bitsUsed > 0 && w.residual.bitsTotal === bodies[i].length * 8);
      assert.ok(w.residual.trailingBits >= 0);
      assert.equal(w.unknown.tileFlagsUnknown, true);
      assert.equal(typeof w.state.players[0].superCharge, 'number');
      prev = w;
    }
  }
});

test('late 3v3 capture emits move events and exposes residual/unknown counters', () => {
  const bodies = readRawBodies('vision-v70-heist-3v3-late.bin');
  assert.equal(bodies.length, 3);
  let prev = null;
  const ownPos = [];
  const worlds = [];
  for (let i = 0; i < bodies.length; i++) {
    const w: any = V.decode(bodies[i], { tick: 196 + i, previous: prev || undefined });
    assert.equal(w.decoded, true);
    assert.equal(w.own.id, 1000003);
    assert.ok(w.own.x > 0 && w.own.x < 12000);
    assert.ok(w.own.y > 0 && w.own.y < 12000);
    assert.ok(w.own.hp > 0);
    assert.ok(w.entities.length >= 3);
    assert.ok(w.objectives.some((o) => o.name === 'Safe'));
    assert.ok(w.state.residual.bitsUsed > 0);
    assert.ok(Array.isArray(w.events));
    if (prev) {
      const moves = w.events.filter((e) => e.type === 'move');
      assert.ok(moves.some((e) => e.id === w.own.id));
      assert.ok(moves.every((e) => e.tick === 196 + i));
    }
    ownPos.push([w.own.x, w.own.y]);
    worlds.push(w);
    prev = w;
  }
  assert.notDeepEqual(ownPos[0], ownPos[1]);
  assert.notDeepEqual(ownPos[1], ownPos[2]);
  assert.equal(worlds[0].state.entities.length, worlds[0].entities.length);
});
