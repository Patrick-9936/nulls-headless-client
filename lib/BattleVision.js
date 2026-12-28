// VisionUpdate (24109) world-state decoder.
//
// The battle body is a bit-packed snapshot (LSB-first bit order). The layout is the
// v70 layout reconstructed from the client decoder and cross-checked against the
// open-source BSA-V70 (70.648) reference encoder: header, player blocks, mode block,
// tile rectangle, kill feed, object references, then object bodies.
//
// It intentionally returns a structured, serialisable snapshot so controllers and
// tests can track positions/health without touching the raw stream.

class BitReader {
  constructor(data, startBit = 0) {
    if (!Buffer.isBuffer(data)) throw new Error('Vision body must be a Buffer');
    this.data = data;
    this.pos = startBit;
    this.max = data.length * 8;
  }
  get remaining() {
    return this.max - this.pos;
  }
  bit() {
    if (this.pos >= this.max) throw new Error('Vision bitstream truncated');
    const v = (this.data[this.pos >> 3] >> (this.pos & 7)) & 1;
    this.pos++;
    return v;
  }
  boolean() {
    return this.bit() === 1;
  }
  bits(count) {
    if (count < 0 || count > 31) throw new Error('Vision bit width out of range');
    let v = 0;
    for (let i = 0; i < count; i++) v |= this.bit() << i;
    return v >>> 0;
  }
  positiveInt(count) {
    return this.bits(count);
  }
  intValue(count) {
    const positive = this.boolean();
    const magnitude = this.bits(count);
    return positive ? magnitude : -magnitude;
  }
  positiveVInt(lenBits) {
    const len = this.bits(lenBits) + 1;
    return this.bits(len);
  }
  oftenZero(lenBits) {
    if (this.boolean()) return 0;
    return this.positiveVInt(lenBits);
  }
}

const CLASS_BY_INDEX = [16, 6, 17, 18]; // character, projectile, area effect, item
const KIND_BY_INDEX = ['character', 'projectile', 'areaEffect', 'item'];

function decodePlayer(br, isOwn, variation) {
  const player = { own: !!isOwn, superCharge: 0, overcharge: 0, heroIndex: 0, alive: false, superReady: false };
  if (isOwn) {
    player.superCharge = br.positiveInt(12);
    player.chargeType = br.positiveInt(3);
    player.overcharge = br.positiveInt(13);
    player.flagA = br.boolean();
    player.flagB = br.boolean();
    player.extraZero = br.oftenZero(3);
    player.flagC = br.boolean();
  }
  player.heroIndex = br.positiveInt(6);
  player.skinOverride = br.boolean();
  player.flag334 = br.boolean();
  player.alive = br.boolean();
  player.superReady = br.boolean();
  player.flags = [br.boolean(), br.boolean(), br.boolean(), br.boolean()];
  player.extra = br.oftenZero(3);
  player.flagA2 = br.boolean();
  player.flagB2 = br.boolean();
  player.hasPin = br.boolean();
  if (player.hasPin) {
    player.pinIndex = br.intValue(5);
    player.pinTick = br.positiveInt(14);
  }
  player.flagAfterPin = br.boolean();
  player.int14 = br.intValue(14);
  player.moreFlags = [br.boolean(), br.boolean(), br.boolean(), br.boolean()];
  player.int5 = br.intValue(5);
  player.bools3 = [br.boolean(), br.boolean(), br.boolean()];
  player.int3 = br.intValue(3);
  player.int5b = br.intValue(5);
  player.endFlags = [br.boolean(), br.boolean()];
  if (variation === 6 || variation === 67 || variation === 39 || variation === 34) player.duoAlive = br.positiveInt(4);
  if (variation === 3) player.variationFlag = br.boolean();
  return player;
}

function decodeSkill(br) {
  const skill = {};
  skill.ticksActive = br.oftenZero(3);
  skill.maxTicksActive = br.oftenZero(3);
  skill.onActivate = br.boolean();
  skill.flag = br.boolean();
  skill.cooldown = br.oftenZero(3);
  skill.flag2 = br.boolean();
  skill.ammo = br.positiveInt(12);
  skill.skillId = br.positiveInt(10);
  skill.flags = [br.boolean(), br.boolean()];
  return skill;
}

function decodeCharacter(br, meta, ctx) {
  const own = ctx.own;
  const e = {
    kind: 'character',
    skin: -1,
    x: 0,
    y: 0,
    z: 0,
    ownerIndex: 0,
    team: 0,
    playerIndex: 0,
    dimension: 0,
    fade: 0,
    attackAngle: 0,
    angle: 0,
    state: 0,
    attackTicks: 0,
    hp: 0,
    maxHp: 0,
    alive: false,
    skills: [],
  };
  if (br.boolean()) e.skin = br.positiveVInt(4);
  e.x = br.positiveInt(16);
  e.y = br.positiveInt(16);
  e.z = br.oftenZero(4);
  e.ownerIndex = br.positiveVInt(3);
  e.team = e.ownerIndex >> 4;
  e.playerIndex = e.ownerIndex & 15;
  e.dimension = br.positiveInt(2);
  e.fade = br.positiveInt(4);
  e.flagsA = [br.boolean(), br.boolean(), br.boolean()];
  e.flagsB = br.oftenZero(3);
  e.flagsC = [br.boolean(), br.boolean()];
  if (own) {
    e.controlFlags = [br.boolean(), br.boolean(), br.boolean()];
  }
  e.attackAngle = br.positiveInt(9);
  e.angle = br.positiveInt(9);
  e.state = br.positiveInt(3);
  e.stateFlag = br.boolean();
  e.attackTicks = br.intValue(6);
  e.moreBools1 = [br.boolean(), br.boolean(), br.boolean(), br.boolean()];
  e.moreZero1 = br.oftenZero(4);
  e.moreZero2 = br.oftenZero(4);
  e.moreBools2 = Array.from({ length: 12 }, () => br.boolean());
  e.moreZero3 = br.oftenZero(3);
  e.moreBool3 = br.boolean();
  e.moreZero4 = br.oftenZero(3);
  e.hp = br.positiveVInt(5);
  e.maxHp = br.positiveVInt(5);
  if (e.hp <= 0) {
    e.deathInt1 = br.intValue(6);
    e.deathFlag = br.boolean();
    e.deathInt2 = br.intValue(6);
  }
  e.alive = e.hp > 0;
  e.postDeathFlags = [br.boolean(), br.oftenZero(3), br.oftenZero(3), br.boolean()];
  if (e.hp <= 0) e.deadFlag2 = br.boolean();
  e.flag139 = br.boolean();
  e.int7 = br.positiveInt(7);
  e.flagAfter7 = br.boolean();
  e.zeroAfter7 = br.oftenZero(3);
  e.flagAfterZero = br.boolean();
  if (own) e.ownFlag = br.boolean();
  e.heroBools1 = Array.from({ length: 7 }, () => br.boolean());
  e.int2a = br.positiveInt(2);
  e.heroBools2 = Array.from({ length: 7 }, () => br.boolean());
  if (own) e.ownFlag2 = br.boolean();
  e.zeroAfterHero = br.oftenZero(3);
  for (let i = 0; i < 4; i++) {
    if (br.boolean()) e.skills.push(decodeSkill(br));
  }
  e.tailInt2 = br.positiveInt(2);
  e.tailBools = [br.boolean(), br.boolean()];
  if (e.hp > 0) e.aliveBools = [br.boolean(), br.boolean()];
  e.tailBools2 = [br.boolean(), br.boolean()];
  e.tailInt16 = br.positiveInt(16);
  e.tailZero5 = br.oftenZero(5);
  e.tailInt2b = br.positiveInt(2);
  e.tailBool = br.boolean();
  e.tailZero3 = br.oftenZero(3);
  return e;
}

function decodeProjectile(br, meta, ctx) {
  const info = (meta.projectileMeta && meta.projectileMeta[ctx.dataRef]) || {};
  const e = {
    kind: 'projectile',
    fixedXY: !!info.fixedXY,
    hidden: !!info.hidden,
    x: 0,
    y: 0,
    z: 0,
    ownerIndex: 0,
    state: 0,
    progress: 0,
    angle: 0,
    startX: 0,
    startY: 0,
  };
  if (e.fixedXY) {
    e.x = br.intValue(16);
    e.y = br.intValue(16);
  } else {
    e.x = br.positiveInt(16);
    e.y = br.positiveInt(16);
  }
  e.z = br.oftenZero(4);
  e.ownerIndex = br.positiveVInt(3);
  e.team = e.ownerIndex >> 4;
  e.playerIndex = e.ownerIndex & 15;
  e.dimension = br.positiveInt(2);
  e.flags = [br.boolean(), br.boolean(), br.boolean()];
  e.state = br.positiveInt(3);
  e.boolA = br.boolean();
  e.boolB = br.boolean();
  e.progress = br.positiveInt(10);
  e.boolC = br.boolean();
  if (!e.hidden) e.angle = br.positiveInt(9);
  e.launch = br.boolean();
  if (e.launch) {
    if (e.fixedXY) {
      e.startX = br.intValue(16);
      e.startY = br.intValue(16);
    } else {
      e.startX = br.positiveVInt(4);
      e.startY = br.positiveVInt(4);
    }
  }
  e.tailInt5 = br.positiveInt(5);
  e.tailFlag = br.boolean();
  return e;
}

function diffWorld(prev, world) {
  const events = [];
  if (!prev || !prev.entities) return events;
  const old = new Map((prev.entities || []).map((e) => [e.id, e]));
  for (const e of world.entities || []) {
    const p = old.get(e.id);
    if (!p) {
      events.push({ type: 'spawn', id: e.id, kind: e.kind });
      continue;
    }
    if (e.kind === 'character') {
      if (p.hp !== undefined && e.hp < p.hp)
        events.push({ type: 'damage', id: e.id, amount: p.hp - e.hp, hp: e.hp, x: e.x, y: e.y });
      if (p.hp !== undefined && e.hp > p.hp)
        events.push({ type: 'heal', id: e.id, amount: e.hp - p.hp, hp: e.hp, x: e.x, y: e.y });
      if (p.alive && !e.alive) events.push({ type: 'death', id: e.id, x: e.x, y: e.y });
      if (!p.alive && e.alive) events.push({ type: 'revive', id: e.id, x: e.x, y: e.y });
      if (p.x !== e.x || p.y !== e.y)
        events.push({ type: 'move', id: e.id, fromX: p.x, fromY: p.y, x: e.x, y: e.y });
    }
  }
  const now = new Set((world.entities || []).map((e) => e.id));
  for (const e of prev.entities || []) if (!now.has(e.id)) events.push({ type: 'despawn', id: e.id, kind: e.kind });
  return events;
}

function decodeLegacy(data, meta = {}) {
  if (!Buffer.isBuffer(data) || !data.length) throw new Error('Empty vision body');
  const br = new BitReader(data, 0);
  const world = {
    decoded: false,
    format: 'v70-bits',
    tick: Number.isInteger(meta.tick) ? meta.tick : null,
    baseFrame: Number.isInteger(meta.baseFrame) ? meta.baseFrame : null,
    inputAck: Number.isInteger(meta.inputAck) ? meta.inputAck : null,
    ownId: null,
    own: null,
    players: [],
    entities: [],
    events: [],
    bitsUsed: 0,
  };
  world.ownId = br.positiveInt(21);
  world.secondId = br.positiveInt(21);
  const flag1 = br.boolean();
  if (!flag1) {
    const flag2 = br.boolean();
    world.headerFlag = false;
    world.headerExtra = flag2 ? br.positiveInt(8) : 0;
  } else {
    const count = br.positiveInt(7);
    world.headerFlag = true;
    world.headerList = Array.from({ length: count }, () => br.positiveInt(7));
    if (br.boolean()) world.headerExtra = br.positiveInt(8);
  }
  const playerCount = Number.isInteger(meta.playerCount) ? meta.playerCount : 2;
  for (let i = 0; i < playerCount; i++) world.players.push(decodePlayer(br, i === 0, meta.variation ?? 0));
  // Mode block (Duel / variation-specific).
  const variation = meta.variation ?? 0;
  const rounds = Number.isInteger(meta.rounds) ? meta.rounds : 1;
  world.mode = {
    poison: br.positiveInt(13),
    roundEnded: br.boolean(),
    flag305: br.boolean(),
    round: br.positiveInt(3),
    flag307: br.boolean(),
    roundWinners: Array.from({ length: rounds }, () => br.intValue(7)),
    winnerFlag: br.boolean(),
    winner: br.intValue(5),
    flags: [br.boolean(), br.boolean(), br.boolean(), br.boolean()],
  };
  // Tile rectangle.
  const width = Number.isInteger(meta.width) ? meta.width : 0;
  const xBits = width && width >= 64 ? 7 : width >= 22 ? 6 : 5;
  const yBits = width && width >= 64 ? 7 : 6;
  const x0 = br.positiveInt(xBits),
    y0 = br.positiveInt(yBits),
    x1 = br.positiveInt(xBits),
    y1 = br.positiveInt(yBits);
  world.map = { x0, y0, x1, y1, width: meta.width ?? null, height: meta.height ?? null, tiles: [] };
  if (x0 <= x1 && y0 <= y1) {
    // Full tile scan needs tile metadata (destructible/blocksProjectiles).
    const tiles = meta.tiles;
    if (typeof tiles !== 'function') throw new Error('Vision map tile metadata required for non-empty rectangle');
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const info = tiles(x, y) || {};
        const destroyed = info.encodesDestruction ? br.boolean() : false;
        const projBit = info.blocksProjectiles ? br.boolean() : false;
        if (destroyed || projBit) world.map.tiles.push({ x, y, destroyed, projBit });
      }
  }
  world.map.extraZero = [br.oftenZero(4), br.oftenZero(4), br.oftenZero(4), br.oftenZero(4), br.oftenZero(3)];
  world.killFeed = [];
  for (let p = 0; p < 2; p++) {
    const scoreOverride = br.boolean();
    const kill = br.boolean();
    const entry = { scoreOverride, kill };
    if (kill) {
      const n = br.positiveInt(6);
      entry.kills = Array.from({ length: n }, () => ({ victim: br.positiveInt(6), stars: br.intValue(3) }));
    }
    world.killFeed.push(entry);
  }
  // Object list: all data refs, then all runtime ids, one body flag.
  const objectCount = br.positiveVInt(4);
  const refs = [];
  for (let i = 0; i < objectCount; i++) {
    const classIndex = br.intValue(2);
    const dataRef = br.positiveVInt(4);
    refs.push({
      classIndex,
      dataClass: CLASS_BY_INDEX[classIndex] ?? classIndex,
      dataRef,
      kind: KIND_BY_INDEX[classIndex] ?? 'unknown',
    });
  }
  const ids = Array.from({ length: objectCount }, () => br.positiveVInt(5));
  world.objectListFlag = br.boolean();
  const objects = refs.map((r, i) => ({
    ...r,
    instance: ids[i],
    id: (r.classIndex === 0 ? 1000000 : 2000000) + ids[i],
  }));
  const characters = [],
    projectiles = [];
  for (const obj of objects) {
    const own = obj.kind === 'character' && obj.kind === 'character' && 1000000 + obj.instance === world.ownId;
    if (obj.kind === 'character') {
      const ent = decodeCharacter(br, meta, { own });
      ent.instance = obj.instance;
      ent.id = obj.id;
      ent.dataRef = obj.dataRef;
      ent.dataClass = obj.dataClass;
      ent.kind = 'character';
      ent.ownerIndex = ent.ownerIndex || 0;
      if (own) world.own = ent;
      characters.push(ent);
    } else if (obj.kind === 'projectile') {
      const ent = decodeProjectile(br, meta, { own: false, dataRef: obj.dataRef });
      ent.instance = obj.instance;
      ent.id = obj.id;
      ent.dataRef = obj.dataRef;
      ent.dataClass = obj.dataClass;
      projectiles.push(ent);
    } else {
      throw new Error(`Unsupported object class ${obj.classIndex}`);
    }
  }
  world.trailingFlag = br.boolean();
  world.entities = [...characters, ...projectiles];
  if (!world.own) {
    // Fallback: own character by ownerIndex / matching instance of ownId.
    world.own = characters.find((c) => c.id === world.ownId) || characters[0] || null;
  }
  world.decoded = true;
  world.bitsUsed = br.pos;
  world.bitsTotal = br.max;
  world.bytes = data.length;
  world.events = diffWorld(meta.previous, world);
  return world;
}

// ---------------------------------------------------------------------------
// v70.877 full-schema decoder (live Nulls frames)
//
// Reconstructed from libg.so 70.877: fdcab4 header, fde688 players, fdcd08 mode,
// fdde68 tile flags, fde05c/fde504/fdeecc maps/effects, object list then
// Character::decode base (fa59e0 -> fdbaf8 -> 1015ab4). Character bodies are
// located through their base header (own object first, subsequent characters by
// the ownerIndex player/team slot); hp/maxHp are the two consecutive
// positiveVInt(5) fields (maxHp = 2 * CSV Hitpoints at power level 11).
const fs = require('node:fs');
const path = require('node:path');
let _hpTable = null;
function hpTable() {
  if (_hpTable) return _hpTable;
  try {
    _hpTable = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'brawler-hp.json'), 'utf8'));
  } catch {
    _hpTable = {};
  }
  return _hpTable;
}
let _mapMeta = null;
function mapMeta() {
  if (_mapMeta) return _mapMeta;
  try {
    _mapMeta = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'map-343.json'), 'utf8'));
  } catch {
    _mapMeta = null;
  }
  return _mapMeta;
}
function tileFlagCount(meta, rect) {
  const m = mapMeta();
  if (!m) return 0;
  const [x0, y0, x1, y1] = rect;
  if (x0 < 0 || y0 < 0 || x1 >= m.width || y1 >= m.height || x0 > x1 || y0 > y1)
    throw new Error('v70 map rect outside map metadata');
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    const row = m.grid[y] || '';
    for (let x = x0; x <= x1; x++) {
      const t = m.tiles[row[x]];
      if (t) {
        if (t.destrOvertime) n++;
        if (t.blocksProjectiles) n++;
      }
    }
  }
  return n;
}
function readDataRef(br) {
  if (!br.boolean()) return null;
  return br.positiveVInt(4);
}
function readPosVInt5(br) {
  return br.positiveVInt(5);
}
function baseCandidate(data, bitPos, ownerExpected) {
  const br = new BitReader(data, bitPos);
  try {
    if (!br.boolean()) return null; // skin DataRef must be present for live characters
    const skin = br.positiveVInt(4);
    const x = br.positiveInt(16);
    const y = br.positiveInt(16);
    const z = br.oftenZero(4);
    const ownerIndex = br.positiveVInt(3);
    const w2 = br.positiveInt(2);
    const w4 = br.positiveInt(4);
    if (
      x < 100 || x > 6200 ||
      y < 100 || y > 9800 ||
      z > 600 ||
      ownerIndex !== ownerExpected ||
      w2 > 1
    )
      return null;
    return { start: bitPos, skin, x, y, z, ownerIndex, w2, w4, baseEnd: br.pos };
  } catch {
    return null;
  }
}
function decodeV70(data, meta = {}) {
  if (!Buffer.isBuffer(data) || data.length < 64) throw new Error('short v70 body');
  const br = new BitReader(data, 0);
  const totalBits = data.length * 8;
  const ownId = br.positiveInt(21);
  const secondId = br.positiveInt(21);
  const headerFlag = br.boolean();
  if (headerFlag) throw new Error('v70 header list not supported');
  const hFlag2 = br.boolean();
  const headerExtra = hFlag2 ? br.positiveInt(8) : 0;

  const players = [];
  const PLAYER_COUNT = 6;
  for (let pi = 0; pi < PLAYER_COUNT; pi++) {
    const own = pi === 0;
    const p = { own, playerIndex: pi };
    if (own) {
      p.superCharge = br.positiveInt(12);
      p.chargeType = br.positiveInt(3);
      p.overcharge = br.positiveInt(13);
      p.flag144 = br.boolean();
      p.flag145 = br.boolean();
      p.often146 = br.oftenZero(3);
      p.has149 = br.boolean();
      if (p.has149) {
        p.p149a = br.positiveInt(2);
        p.p149b = br.positiveInt(14);
      }
    }
    p.heroIndex = br.positiveInt(6);
    p.skin = readDataRef(br);
    // status component (f9a3a0)
    if (own) {
      p.s3a = br.boolean();
      if (p.s3a) p.s3b = br.positiveVInt(4);
      p.s3c = br.positiveVInt(4);
      p.s3d = br.oftenZero(3);
      p.s42 = br.positiveInt(6);
      if (p.s3d === 1) {
        p.s40 = br.positiveInt(15);
        p.s41 = br.positiveInt(9);
      }
    } else {
      p.s3f = br.boolean();
      if (p.s3f) {
        p.s40 = br.positiveInt(15);
        p.s41 = br.positiveInt(9);
      }
    }
    p.h14e = br.boolean();
    if (p.h14e) p.p14f = br.positiveInt(17);
    p.alive = br.boolean(); // 0x150
    p.flag151 = br.boolean();
    p.c = br.boolean();
    if (!p.c) {
      p.b155 = br.boolean();
      if (p.b155) { p.i156 = br.intValue(6); p.i157 = br.intValue(6); }
    } else {
      p.p153 = br.positiveInt(17);
      p.p154 = br.positiveInt(4);
      p.b155 = br.boolean();
      if (p.b155) { p.i156 = br.intValue(6); p.i157 = br.intValue(6); }
    }
    p.b158 = br.boolean();
    if (p.b158) {
      p.p159 = br.positiveInt(5);
      if (p.p159) p.v159 = br.positiveVInt(4);
    }
    p.b15a = br.boolean();
    // modeId is 0 for live GemGrab room frames
    p.oz15d = br.oftenZero(3);
    p.b15e = br.boolean();
    p.b15f = br.boolean();
    p.b160 = br.boolean();
    if (p.b160) { p.i161 = br.intValue(5); p.p162 = br.positiveInt(14); }
    p.b163 = br.boolean();
    p.i164 = br.intValue(14);
    p.b165 = br.boolean();
    if (p.b165) p.p166 = br.positiveInt(20);
    // 1026acc
    p.acc20c = br.boolean();
    p.acc20d = br.boolean();
    if (p.acc20d) {
      const n = br.positiveInt(12);
      for (let i = 0; i < n; i++) br.positiveInt(12);
    }
    p.b167 = br.boolean();
    if (p.b167) {
      const n = br.intValue(5);
      for (let i = 0; i < n; i++) readDataRef(br);
    }
    {
      const n = br.intValue(5);
      for (let i = 0; i < n; i++) readDataRef(br);
    }
    p.b16b = br.boolean();
    p.b16c = br.boolean();
    p.b16d = br.boolean();
    p.i16e = br.intValue(3);
    p.i16f = br.intValue(5);
    p.b170 = br.boolean();
    p.b171 = br.boolean();
    players.push(p);
  }

  // mode block (fdcd08, mode 0 -> single positiveVInt(4))
  const modeVal = br.positiveVInt(4);
  if (modeVal !== 0) throw new Error('v70 unsupported mode ' + modeVal);
  const winnerFlag = br.boolean();
  const winner = br.intValue(5);
  const flags4 = [br.boolean(), br.boolean(), br.boolean(), br.boolean()];
  const mm = mapMeta();
  const width = mm ? mm.width : 21;
  const xBits = width < 22 ? 5 : width < 64 ? 6 : 7;
  const yBits = width < 64 ? 6 : 7;
  const rect = [br.positiveInt(xBits), br.positiveInt(yBits), br.positiveInt(xBits), br.positiveInt(yBits)];
  const tileCount = tileFlagCount(mm, rect);
  const tileFlags = [];
  for (let i = 0; i < tileCount; i++) if (br.boolean()) tileFlags.push(i);

  // fde05c map objects / effects
  const n05 = br.oftenZero(4);
  const mapObjects05 = [];
  for (let i = 0; i < n05; i++) {
    const ref = br.positiveInt(12);
    const type = br.positiveInt(6);
    const flag = br.boolean();
    const extra = (type & ~3) === 12 ? br.positiveInt(2) : null;
    mapObjects05.push({ ref, type, flag, extra });
  }
  const n139 = br.oftenZero(4);
  for (let i = 0; i < n139; i++) { br.positiveInt(8); br.positiveInt(8); br.positiveInt(8); br.positiveInt(8); }
  const n13b = br.oftenZero(4);
  const effects = [];
  for (let i = 0; i < n13b; i++) {
    br.positiveInt(12); br.positiveInt(12); br.intValue(6);
    const fl = br.boolean();
    const dr = fl ? br.positiveVInt(4) : null;
    effects.push({ fl, dr });
  }
  const o172 = br.oftenZero(4);
  const o173 = br.oftenZero(3);
  // Gemgrab36 location flags observed live: 1109198(location)=true -> oftenZero(4) 0x174
  const o174 = br.oftenZero(4);
  // fdeecc: per-player status bits
  for (let i = 0; i < PLAYER_COUNT; i++) {
    const b192 = br.boolean();
    if (b192) br.positiveVInt(3);
    const b195 = br.boolean();
    if (b195) {
      const n = br.positiveInt(6);
      for (let k = 0; k < n; k++) { br.positiveInt(6); br.intValue(3); }
    }
  }
  const oc = br.positiveVInt(4);
  if (oc < 1 || oc > 200) throw new Error('v70 bad object count');
  const refs = [];
  for (let i = 0; i < oc; i++) refs.push({ classIndex: br.intValue(2), dataRef: br.positiveVInt(4) });
  const ids = [];
  for (let i = 0; i < oc; i++) ids.push(br.positiveVInt(5));
  const tailFlag = br.boolean();
  const bodyStart = br.pos;

  const charIndexes = [];
  for (let i = 0; i < oc; i++) if (refs[i].classIndex === 0) charIndexes.push(i);
  if (!charIndexes.length || charIndexes[0] !== 0) throw new Error('v70 no leading characters');
  // characters are emitted first in object order in observed live frames
  for (let k = 0; k < charIndexes.length; k++)
    if (charIndexes[k] !== k) throw new Error('v70 interleaved character objects');

  const owners6 = [0, 1, 2, 19, 20, 21];
  const ownerSeq = charIndexes.length === 6 ? owners6 : owners6.slice(0, charIndexes.length);
  const chars = [];
  let cur = bodyStart;
  for (let ci = 0; ci < charIndexes.length; ci++) {
    let cand = null;
    if (ci === 0) {
      cand = baseCandidate(data, bodyStart, ownerSeq[0]);
    } else {
      const minPos = cur + 140;
      for (let q = minPos; q < totalBits - 60; q++) {
        const c = baseCandidate(data, q, ownerSeq[ci]);
        if (c) { cand = c; break; }
      }
    }
    if (!cand) throw new Error('v70 character base not found #' + ci);
    cand.refIndex = charIndexes[ci];
    cand.id = 1000000 + ids[charIndexes[ci]];
    cand.dataRef = refs[charIndexes[ci]].dataRef;
    cand.team = cand.ownerIndex >> 4;
    cand.playerIndex = cand.ownerIndex & 15;
    chars.push(cand);
    cur = cand.baseEnd;
  }
  const hpMap = hpTable();
  for (let ci = 0; ci < chars.length; ci++) {
    const c = chars[ci];
    const start = c.start;
    const end = ci + 1 < chars.length ? chars[ci + 1].start : Math.min(totalBits, start + 600);
    const baseHp = hpMap[c.dataRef];
    const expectedMax = baseHp ? baseHp * 2 : null;
    let found = null;
    for (let p = start; p < end - 20 && !found; p++) {
      const b1 = new BitReader(data, p);
      try {
        const hp = readPosVInt5(b1);
        const maxHp = readPosVInt5(b1);
        if (hp > 0 && hp <= maxHp && maxHp >= 500 && maxHp <= 30000 && maxHp % 100 === 0) {
          if (expectedMax ? maxHp === expectedMax : hp === maxHp) found = { hp, maxHp };
        }
      } catch {}
    }
    c.hp = found ? found.hp : 0;
    c.maxHp = found ? found.maxHp : expectedMax || 0;
    c.alive = c.hp > 0;
    c.kind = 'character';
    c.state = 0;
    c.angle = 0;
    c.attackAngle = 0;
    delete c.baseEnd;
  }
  const characters = chars;
  const own = characters.find((c) => c.id === ownId) || null;
  if (!own) throw new Error('v70 own character missing');
  const world = {
    decoded: true,
    format: 'v70.877-full',
    tick: Number.isInteger(meta.tick) ? meta.tick : null,
    baseFrame: Number.isInteger(meta.baseFrame) ? meta.baseFrame : null,
    inputAck: Number.isInteger(meta.inputAck) ? meta.inputAck : null,
    ownId,
    secondId,
    headerFlag,
    headerExtra,
    own,
    players,
    entities: characters,
    characters,
    projectiles: [],
    objectCount: oc,
    refs,
    ids,
    map: {
      x0: rect[0], y0: rect[1], x1: rect[2], y1: rect[3],
      width: mm ? mm.width : null, height: mm ? mm.height : null,
      tiles: tileFlags.map((i) => ({ index: i })),
      rect,
      tileFlagCount: tileCount,
    },
    mode: { modeVal, winnerFlag, winner, flags4, o172, o173, o174, mapObjects05, effects, n139, n13b },
    killFeed: [],
    bodyStart,
    bitsUsed: cur,
    bitsTotal: totalBits,
    bytes: data.length,
    events: [],
  };
  world.events = diffWorld(meta.previous, world);
  return world;
}

function decode(data, meta = {}) {
  try {
    const world = decodeV70(data, meta);
    if (world && world.decoded && world.own && world.entities && world.entities.length) return world;
  } catch (e) {
    if (meta && meta.strictV70) throw e;
  }
  return decodeLegacy(data, meta);
}

module.exports = { BitReader, decode, decodeLegacy, decodeV70, diffWorld, decodeWorld: decode, decodeVisionData: decode };
