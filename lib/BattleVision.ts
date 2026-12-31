export {};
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
  data: any;
  max: any;
  pos: any;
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
  const player: Record<string, any> = { own: !!isOwn, superCharge: 0, overcharge: 0, heroIndex: 0, alive: false, superReady: false };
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
  const skill: Record<string, any> = {};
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
  const e: Record<string, any> = {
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
  const e: Record<string, any> = {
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
  const old: Map<any, any> = new Map(((prev.entities || []) as any[]).map((e: any) => [e.id, e]));
  for (const e of (world.entities || []) as any[]) {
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
  const prevObjs: Map<any, any> = new Map(((prev.objects || []) as any[]).map((o: any) => [o.id, o]));
  const nowObjs: Map<any, any> = new Map(((world.objects || []) as any[]).map((o: any) => [o.id, o]));
  for (const o of (world.objects || []) as any[]) {
    if (o.kind === 'character') continue;
    const old = prevObjs.get(o.id);
    const baseEv: Record<string, any> = { id: o.id, entityId: o.id, kind: o.kind, dataRef: o.dataRef };
    if (!old) {
      events.push({ type: 'spawn', ...baseEv, x: o.x, y: o.y, z: o.z, ownerIndex: o.ownerIndex });
    } else {
      if ((o.x !== old.x || o.y !== old.y || o.z !== old.z) && Number.isFinite(o.x) && Number.isFinite(old.x))
        events.push({ type: 'move', ...baseEv, fromX: old.x, fromY: old.y, x: o.x, y: o.y, z: o.z });
      if (o.bodyDecoded && old.bodyDecoded) {
        if ((o.itemType || o.itemName) !== (old.itemType || old.itemName) && o.kind === 'item')
          events.push({ type: 'item_change', ...baseEv });
      }
    }
  }
  for (const o of prev.objects || []) {
    if (o.kind === 'character') continue;
    if (!nowObjs.has(o.id)) events.push({ type: 'despawn', id: o.id, entityId: o.id, kind: o.kind, dataRef: o.dataRef });
  }
  const now = new Set((world.entities || []).map((e) => e.id));
  for (const e of prev.entities || []) if (!now.has(e.id)) events.push({ type: 'despawn', id: e.id, entityId: e.id, kind: e.kind });
  return events;
}

function decodeLegacy(data, meta: Record<string, any> = {}) {
  if (!Buffer.isBuffer(data) || !data.length) throw new Error('Empty vision body');
  const br = new BitReader(data, 0);
  const world: Record<string, any> = {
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
    const entry: Record<string, any> = { scoreOverride, kill };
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

function normalizeWorld(world) {
  const players = (world.players || []).map((p) => {
    const idx = p.playerIndex;
    const ch = (world.characters || []).find((c) => (c.ownerIndex & 15) === idx) || null;
    return {
      index: idx,
      own: !!p.own,
      heroIndex: p.heroIndex || 0,
      superCharge: p.superCharge || 0,
      overcharge: p.overcharge || 0,
      chargeType: p.chargeType || 0,
      alive: p.alive === undefined ? undefined : !!p.alive,
      characterId: ch ? ch.id : null,
      ownerIndex: ch ? ch.ownerIndex : null,
      team: ch ? ch.team : null,
      x: ch ? ch.x : null,
      y: ch ? ch.y : null,
      z: ch ? ch.z : null,
      hp: ch ? ch.hp : 0,
      maxHp: ch ? ch.maxHp : 0,
      bodyAlive: ch ? !!ch.alive : false,
      form: ch ? ch.form || 0 : 0,
      ammo: ch ? ch.ammo : undefined,
      weapon: ch ? ch.weaponValue : undefined,
      skills: ch ? ch.skills || [] : [],
      buffs: ch ? (ch.buffs ? (ch.buffs.entries || ch.buffs) : []) : [],
      status: ch ? ch.status : undefined,
      attachments: (p.accList || []).concat(ch ? ch.attachments || [] : []),
      raw: {
        aliveFlag: p.alive, flag151: p.flag151, c: p.c,
        s3a: p.s3a, s3c: p.s3c, s3d: p.s3d, s42: p.s42,
        s3f: p.s3f, s40: p.s40, s41: p.s41,
        h14e: p.h14e, p14f: p.p14f,
        i164: p.i164, i16e: p.i16e, i16f: p.i16f,
        refs16a: p.refs16a || [], refs167: p.refs167 || [],
      },
    };
  });
  const mode = world.mode || {};
  const modeFields: Record<string, any> = {};
  for (const [k, v] of Object.entries(mode)) {
    if (['modeId', 'winnerFlag', 'winner', 'flags4', 'o172', 'o173', 'o174', 'mapObjects05', 'mapRects139', 'effects', 'n139', 'n13b'].includes(k)) continue;
    modeFields[k] = v;
  }
  return {
    tick: world.tick,
    mode: {
      id: mode.modeId ?? null,
      fields: modeFields,
      winnerFlag: mode.winnerFlag,
      winner: mode.winner,
      flags4: mode.flags4,
      mapObjects: mode.mapObjects05 || [],
      mapRects139: mode.mapRects139 || [],
      effects: mode.effects || [],
    },
    map: world.map,
    players,
    entities: (world.entities || []).map((c) => ({
      id: c.id, ownerIndex: c.ownerIndex, team: c.team, playerIndex: c.playerIndex,
      brawlerIndex: c.dataRef, brawlerName: c.brawlerName, skin: c.skin,
      x: c.x, y: c.y, z: c.z, hp: c.hp, maxHp: c.maxHp, alive: c.alive,
      form: c.form, state: c.state, skills: c.skills || [], buffs: c.buffs ? (c.buffs.entries || c.buffs) : [],
      attachments: c.attachments || [], bodyDecoded: !!c.bodyDecoded,
    })),
    objectives: world.objectives || [],
    items: world.items || [],
    projectiles: world.projectiles || [],
    areaEffects: world.areaEffects || [],
    objects: world.objects || [],
    events: world.events || [],
    residual: world.residual,
    unknown: world.unknown,
  };
}

function decodeV70(data, meta: Record<string, any> = {}) {
  if (!Buffer.isBuffer(data) || data.length < 64) throw new Error('short v70 body');
  if (meta.variation !== undefined || meta.rounds !== undefined) {
    return decodeV70Core(data, meta);
  }
  const hb = new BitReader(data, 0);
  let ownIdHeader = 0;
  try { ownIdHeader = hb.positiveInt(21); } catch {}
  const tries = [];
  const seen = new Set();
  const add = (ownSlot, modeId, statusMask, featurePlayer2b) => {
    if (!Number.isInteger(ownSlot) || ownSlot < -1 || ownSlot > 5) return;
    if (!Number.isInteger(modeId) || modeId < 0 || modeId > 255) return;
    if (!Number.isInteger(statusMask) || statusMask < 0 || statusMask > 63) return;
    const key = `${ownSlot}|${modeId}|${statusMask}|${featurePlayer2b ? 1 : 0}`;
    if (seen.has(key)) return;
    seen.add(key);
    tries.push({ ownSlot, modeId, statusMask, featurePlayer2b: !!featurePlayer2b });
  };
  const fromCfg = (c) => c && add(c.ownSlot, c.modeId, c.statusMask, c.featurePlayer2b);
  fromCfg(meta._v70Cfg);
  fromCfg(meta.previous && meta.previous._v70Cfg);
  const flags = meta.flags || {};
  const explicitMode = Number.isInteger(meta.modeId) ? meta.modeId : null;
  const explicitOwn = meta.spectator ? -1 : Number.isInteger(meta.ownPlayerIndex) ? meta.ownPlayerIndex : null;
  const explicitMask = Number.isInteger(flags.statusMask) ? flags.statusMask : null;
  const explicitFeat = !!flags.featurePlayer2b;
  if (explicitMode !== null || explicitOwn !== null || explicitMask !== null) {
    add(explicitOwn ?? 0, explicitMode ?? 0, explicitMask ?? 0x3f, explicitFeat);
  }
  // default friendly-room layout
  add(0, 0, 0x3f, false);
  const slotFromId = ownIdHeader >= 1000000 && ownIdHeader < 1000006 ? ownIdHeader - 1000000 : null;
  const slotGuess = explicitOwn !== null ? explicitOwn : slotFromId !== null ? slotFromId : 0;
  const modeOrder = [0, 21, 26, 36, 16, 1, 6, 0x24, 0x22, 0x27, 0x43, 0x48, 0x4b, 0x4e, 0x11, 0x13, 0x33, 0x38, 0x10, 0x15, 0x1a, 0x2f, 0x36, 0x51, 0x53, 0x56, 0x57, 0x58, 0x59];
  if (explicitMode === null) {
    for (const mask of [0x33, 0x23, 0x3f]) {
      for (const mode of modeOrder.slice(1)) add(slotGuess, mode, mask, false);
    }
    // broader fallback: all masks for likely own slot and priority modes
    for (let mask = 0; mask < 64; mask++) {
      for (const mode of modeOrder) add(slotGuess, mode, mask, false);
    }
    for (const own of [0, 1, 2, 3, 4, 5, -1]) {
      for (const mask of [0x33, 0x23, 0x3f]) add(own, 21, mask, false);
    }
  }
  // Last-resort scan over remaining modes for the likely own slot / common masks.
  const extras = [];
  if (explicitMode === null) {
    for (let mode = 0; mode < 256; mode++) extras.push(mode);
  }
  let best = null;
  let lastErr = null;
  const evalCfg = (cfg) => {
    const m: Record<string, any> = {
      ...meta,
      ownPlayerIndex: cfg.ownSlot,
      spectator: cfg.ownSlot < 0,
      modeId: cfg.modeId,
      flags: { ...(meta.flags || {}), statusMask: cfg.statusMask, featurePlayer2b: cfg.featurePlayer2b },
      _v70Cfg: cfg,
    };
    try {
      const w = decodeV70Core(data, m);
      if (!w || !w.decoded) return null;
      const ownOk = !!(w.own && ownIdHeader && w.own.id === ownIdHeader && !w.own.synthetic &&
        Number.isFinite(w.own.x) && Number.isFinite(w.own.y) && w.own.x > 0 && w.own.y > 0 && w.own.x < 12000 && w.own.y < 12000);
      const healthyPlayers = (w.entities || []).filter((e) => e.brawlerName && e.hp > 0).length;
      const score = (ownOk ? 10000 : 0) + (ownOk && w.own.hp > 0 ? 500 : 0) + healthyPlayers * 100 + (w.entities ? w.entities.length : 0);
      if (!best || score > best.score) best = { world: w, score, ownOk, healthyPlayers };
      return best;
    } catch (e) {
      if (!lastErr) lastErr = e;
      return null;
    }
  };
  // Fast heuristic order: cache/default/explicit are first in tries.
  for (let i = 0; i < tries.length; i++) {
    const hit = evalCfg(tries[i]);
    if (hit && hit.ownOk && hit.healthyPlayers >= Math.min(3, Number.isInteger(meta.playerCount) ? meta.playerCount : 6)) {
      hit.world._v70Cfg = tries[i];
      return hit.world;
    }
  }
  if (explicitMode === null && best == null) {
    for (const mode of extras) {
      for (const mask of [0x33, 0x23, 0x3f]) {
        const hit = evalCfg({ ownSlot: slotGuess, modeId: mode, statusMask: mask, featurePlayer2b: false });
        if (!hit) continue;
        hit.world._v70Cfg = { ownSlot: slotGuess, modeId: mode, statusMask: mask, featurePlayer2b: false };
      }
      if (best && best.ownOk && best.healthyPlayers >= Math.min(3, Number.isInteger(meta.playerCount) ? meta.playerCount : 6)) break;
    }
  }
  if (best && best.ownOk) {
    return best.world;
  }
  throw lastErr || new Error('v70 auto config not found');
}

// ---------------------------------------------------------------------------
// v70.877 full-schema decoder (live Nulls frames)
//
// Reconstructed from libg.so 70.877: fdcab4 header, fde688 players, fdcd08 mode,
// fdde68 tile flags, fde05c/fde504/fdeecc maps/effects, fdf1bc object list,
// Character::decode fa59e0 (base part), Projectile/Area/Item class ids.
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
function mapMeta(mapId) {
  if (mapId !== undefined && mapId !== null) {
    try {
      return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', `map-${mapId}.json`), 'utf8'));
    } catch {}
    const g = mapGridForId(mapId);
    if (g) return g;
  }
  if (_mapMeta !== null) return _mapMeta;
  try {
    _mapMeta = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'map-343.json'), 'utf8'));
  } catch {
    _mapMeta = null;
  }
  return _mapMeta;
}
let _catalog = null;
function brawlerCatalog() {
  if (_catalog) return _catalog;
  try {
    const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'brawlers.json'), 'utf8'));
    _catalog = new Map(list.map((b) => [b.index, b]));
  } catch {
    _catalog = new Map();
  }
  return _catalog;
}
function brawlerOf(dataRef) {
  const b = brawlerCatalog().get(dataRef);
  return b ? { brawlerName: b.name, catalogSkin: b.skin } : { brawlerName: null, catalogSkin: null };
}

// fdcd08 mode switch. The mode id comes from the battle context (20559/meta),
// not from the vision bitstream. Only the modes whose wire layout is recovered
// from libg are decoded; unknown ids consume zero bits (the default branch).
function decodeModeV70(br, meta) {
  const id = Number.isInteger(meta.modeId) ? meta.modeId : 0;
  const flags = meta.flags || {};
  const info: Record<string, any> = { modeId: id, modeVal: 0 };
  const pair7 = (n) => {
    const pairs = [];
    for (let i = 0; i < n; i++) pairs.push([br.positiveInt(7), br.positiveInt(7)]);
    return pairs;
  };
  if ([0, 0x21, 0x2e, 0x41, 0x5a].includes(id)) {
    info.modeVal = br.positiveVInt(4); // tag 0x12b
    return info;
  }
  if (id === 0x11 || id === 0x33) {
    const n = br.positiveInt(3);
    info.modeVal = n;
    info.pairs = pair7(n); // tags 0x12d
    return info;
  }
  if (id === 0x13) {
    info.modeVal = br.positiveInt(3); // tag 0x12e
    info.modeVal2 = br.positiveInt(3);
    return info;
  }
  if (id === 0x38) {
    info.modeVal = br.positiveVInt(4); // tag 299
    const n = br.positiveInt(3);
    info.pairs = pair7(n);
    return info;
  }
  if (id === 0x4b || id === 0x56) {
    info.modeVal = br.positiveInt([9, 0x4e, 0x56].includes(id) ? 5 : 4); // 0x179/0x178
    info.field239 = br.positiveInt(8); // tag 0x239
    info.field23a = br.positiveInt(16); // tag 0x23a
    const n1 = br.positiveInt(8); // tag 0x23b
    info.list1 = Array.from({ length: n1 }, () => ({ value: br.positiveInt(16), flag: br.boolean() }));
    const n2 = br.positiveVInt(4); // tag 0x23f
    info.list2 = Array.from({ length: n2 }, () => ({ value: br.positiveInt(16), extra: br.positiveVInt(5) }));
    return info;
  }
  if ([6, 0x43, 0x48].includes(id) || id === 0x22) {
    info.modeVal = br.positiveInt(4); // tag 0x178
    return info;
  }
  if ([9, 0x4e].includes(id)) {
    info.modeVal = br.positiveInt(3); // tag 0x179
    return info;
  }
  if (id === 0x10) {
    info.modeVal = br.positiveInt(13);
    info.modeVal2 = br.positiveInt(13);
    return info;
  }
  if (id === 0x15 || id === 0x1a) {
    info.modeVal = br.positiveInt(7);
    info.modeVal2 = br.positiveInt(7);
    return info;
  }
  if (id === 0x2f || id === 0x36) {
    info.modeVal = br.positiveInt(7);
    info.modeVal2 = br.positiveInt(7);
    info.modeVal3 = br.positiveInt(7);
    info.modeVal4 = br.positiveInt(7);
    return info;
  }
  if (id === 0x51) {
    info.modeVal = br.positiveInt(7);
    info.modeVal2 = br.positiveInt(8);
    info.modeVal3 = br.positiveInt(7);
    return info;
  }
  if (id === 0x48) {
    info.modeVal = br.positiveInt(7);
    info.modeVal2 = br.positiveInt(7);
    info.modeVal3 = br.positiveInt(7);
    info.modeVal4 = br.positiveInt(7);
    return info;
  }
  if (id === 0x1d) {
    const flag = br.boolean();
    info.modeVal = flag ? br.positiveInt(18) : 0;
    if (flag) info.modeVal2 = br.positiveInt(18);
    info.modeVal3 = br.positiveInt(7);
    info.modeVal4 = br.positiveInt(5);
    info.modeVal5 = br.positiveInt(7);
    info.flag1af = br.boolean();
    return info;
  }
  if (id === 0x24) {
    info.modeVal = br.positiveInt(10);
    info.modeVal2 = br.positiveInt(2);
    info.modeVal3 = br.positiveInt(2);
    return info;
  }
  if (flags.modeBlock) {
    // Caller-supplied mode layout for modes not yet mapped: skip explicit bits.
    info.skipBits = Number(flags.modeBlock);
  }
  return info;
}

function readDataRef(br) {
  if (!br.boolean()) return null;
  return br.positiveVInt(4);
}

// Tile flags fdde68: one bit per condition per tile in row-major rect order.
function decodeTilesV70(br, mm, rect, meta) {
  const [x0, y0, x1, y1] = rect;
  const flags = [];
  if (!mm || !Array.isArray(mm.grid) || !mm.tiles) {
    if (Number.isInteger(meta.tileFlagCount)) {
      for (let i = 0; i < meta.tileFlagCount; i++) if (br.boolean()) flags.push({ index: i });
      return { flags, count: meta.tileFlagCount };
    }
    throw new Error('v70 map metadata required for tile flags');
  }
  if (x0 < 0 || y0 < 0 || x1 >= mm.width || y1 >= mm.height || x0 > x1 || y0 > y1)
    throw new Error('v70 map rect outside map metadata');
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    const row = mm.grid[y] || '';
    for (let x = x0; x <= x1; x++) {
      const t = mm.tiles[row[x]];
      if (t && t.destrOvertime) {
        const bit = br.boolean();
        count++;
        if (bit) flags.push({ x, y, type: 'destroyed' });
      }
      if (t && t.blocksProjectiles) {
        const bit = br.boolean();
        count++;
        if (bit) flags.push({ x, y, type: 'blocksProjectiles' });
      }
    }
  }
  return { flags, count };
}

// Minimal character base header parser (fdbaec/fdbaf8 + attachment component 0x20c).
function parseCharacterPrefix(data, start) {
  const br = new BitReader(data, start);
  try {
    let skin = null;
    if (br.boolean()) skin = br.positiveVInt(4);
    const x = br.positiveInt(16);
    const y = br.positiveInt(16);
    const z = br.oftenZero(4);
    const ownerIndex = br.positiveVInt(3);
    const dimension = br.positiveInt(2);
    const fade = br.positiveInt(4);
    const b20c = br.boolean();
    const b20d = br.boolean();
    let attachments = [];
    if (b20d) {
      const n = br.positiveInt(12);
      if (n > 256) return null;
      for (let i = 0; i < n; i++) attachments.push(br.positiveInt(12));
    }
    const hasSkills = br.boolean();
    let skills = [];
    let form = 0;
    let flag55 = false;
    let parsedSkills = false;
    if (hasSkills) {
      const n = br.positiveInt(3);
      if (n === 0) {
        parsedSkills = true;
        form = br.oftenZero(3);
        flag55 = br.boolean();
      }
    } else {
      parsedSkills = true;
      form = br.oftenZero(3);
      flag55 = br.boolean();
    }
    return {
      start,
      skin,
      x,
      y,
      z,
      ownerIndex,
      team: ownerIndex >> 4,
      playerIndex: ownerIndex & 15,
      dimension,
      fade,
      attachments: b20d ? attachments : [],
      attachmentFlag: b20c,
      hasSkills,
      skills,
      form,
      flag55,
      parsedSkills,
      headerEnd: br.pos,
    };
  } catch {
    return null;
  }
}

function baseCandidate(data, bitPos, ownerExpected, allowOwnerAny = false, maxX = 6500, maxY = 10200) {
  const br = new BitReader(data, bitPos);
  try {
    const skinPresent = br.boolean();
    const skin = skinPresent ? br.positiveVInt(4) : null;
    const x = br.positiveInt(16);
    const y = br.positiveInt(16);
    const z = br.oftenZero(4);
    const ownerIndex = br.positiveVInt(3);
    const w2 = br.positiveInt(2);
    const w4 = br.positiveInt(4);
    if (
      x < 100 || x > maxX || y < 100 || y > maxY || z > 900 ||
      (!allowOwnerAny && ownerIndex !== ownerExpected) ||
      w2 > 1
    )
      return null;
    return {
      start: bitPos, skin, x, y, z, ownerIndex, w2, w4,
      team: ownerIndex >> 4, playerIndex: ownerIndex & 15, baseEnd: br.pos,
    };
  } catch {
    return null;
  }
}

function validatePostAt(data, postStart, width, PLAYER_COUNT, modeId, flags) {
  const br = new BitReader(data, postStart);
  const strictZero = !!flags.strictZero;
  const oz = (n) => {
    if (br.boolean()) return 0;
    const v = br.positiveVInt(n);
    if (strictZero && v === 0) throw new Error('non-canonical zero');
    return v;
  };
  const refWidth = width < 64 ? 12 : 14;
  const coordBits139 = width < 64 ? 8 : 10;
  const fxBits = width < 64 ? 6 : 7;
  try {
    const n05 = oz(4);
    if (n05 > 80) return null;
    for (let i = 0; i < n05; i++) {
      br.positiveInt(refWidth);
      const type = br.positiveInt(6);
      br.boolean();
      if ((type & ~3) === 12) br.positiveInt(2);
    }
    const n139 = oz(4);
    if (n139 > 80) return null;
    for (let i = 0; i < n139; i++) {
      br.positiveInt(coordBits139); br.positiveInt(coordBits139);
      br.positiveInt(coordBits139); br.positiveInt(coordBits139);
    }
    const n13b = oz(4);
    if (n13b > 80) return null;
    for (let i = 0; i < n13b; i++) {
      br.positiveInt(fxBits); br.positiveInt(fxBits);
      br.intValue(6); br.boolean(); readDataRef(br);
    }
    oz(4);
    oz(3);
    if (flags.field174 !== false) oz(4);
    if (flags.field175) { br.boolean(); br.intValue(1); }
    if (flags.field177) { br.intValue(width < 64 ? 6 : 7); br.intValue(width < 64 ? 6 : 7); }
    if (flags.field1ba) br.intValue(2);
    for (let i = 0; i < PLAYER_COUNT; i++) {
      if (br.boolean()) {
        if (modeId === 0xe) br.positiveInt(19);
        else if (modeId === 0xf) br.positiveInt(27);
        else if ([0x1c, 0x27, 0x40, 0x57, 0x58, 0x59].includes(modeId)) { br.positiveInt(4); br.positiveInt(13); }
        else if (modeId === 0x24) br.positiveInt(10);
        else if (modeId === 0x53) br.intValue(5);
        else br.positiveVInt(3);
      }
      if (br.boolean()) {
        const n = br.positiveInt(6);
        if (n > 63) return null;
        for (let k = 0; k < n; k++) { br.positiveInt(6); br.intValue(modeId === 0x22 ? 5 : 3); }
      }
      if (modeId === 0x48 || modeId === 0x4e) br.positiveInt(7);
    }
    const oc = br.positiveVInt(4);
    if (oc < 1 || oc > 120) return null;
    const refs = [];
    for (let i = 0; i < oc; i++) {
      const ci = br.intValue(2), dr = br.positiveVInt(4);
      if (ci < 0 || ci > 3 || dr > 4095) return null;
      refs.push([ci, dr]);
    }
    const ids = [];
    for (let i = 0; i < oc; i++) { const id = br.positiveVInt(5); if (id > 100000) return null; ids.push(id); }
    br.boolean();
    const bodyStart = br.pos;
    let chars = 0;
    for (const r of refs) if (r[0] === 0) chars++;
    if (chars < 1 || chars > 32) return null;
    let lead = 0;
    while (lead < refs.length && refs[lead][0] === 0) lead++;
    if (lead !== chars) return null;
    for (const r of refs) if (r[0] === 0 && r[1] > 4095) return null;
    const maxX = width * 300 + 300;
    const maxY = 14000;
    const c0 = baseCandidate(data, bodyStart, 0, true, Math.max(65500, maxX), maxY);
    if (!c0 || c0.ownerIndex > 63) return null;
    if (chars >= 2) {
      let second = null;
      for (let q = bodyStart + 60; q < Math.min(data.length * 8 - 60, bodyStart + 900); q++) {
        const c1 = baseCandidate(data, q, 0, true, Math.max(65500, maxX), maxY);
        if (c1 && c1.ownerIndex !== c0.ownerIndex) { second = c1; break; }
      }
      if (!second) return null;
    }
    return { oc, bodyStart, refs, chars, ids };
  } catch {
    return null;
  }
}

function findTileCountV70(data, tileStart, width, rect, PLAYER_COUNT, modeId, flags) {
  const maxN = Math.max(0, (rect[2] - rect[0] + 1) * (rect[3] - rect[1] + 1) * 2);
  const totalBits = data.length * 8;
  for (const strictZero of [true, false]) {
    const f: Record<string, any> = { ...flags, strictZero };
    let best = null;
    for (let N = 0; N <= maxN && tileStart + N < totalBits - 40; N++) {
      const ok = validatePostAt(data, tileStart + N, width, PLAYER_COUNT, modeId, f);
      if (!ok) continue;
      // Prefer object lists with a full set of leading character objects (players + objectives).
      const score = ok.chars * 1000 + ok.oc;
      if (!best || score > best.score) best = { tileCount: N, bodyStart: ok.bodyStart, score, post: ok };
    }
    if (best) return best;
  }
  return null;
}

function gridTileCount(mm, rect) {
  if (!mm || !Array.isArray(mm.grid) || !mm.tiles) return null;
  const [x0, y0, x1, y1] = rect;
  if (x0 < 0 || y0 < 0 || x1 >= mm.width || y1 >= mm.height || x0 > x1 || y0 > y1) return null;
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    const row = mm.grid[y] || '';
    for (let x = x0; x <= x1; x++) {
      const t = mm.tiles[row[x]];
      if (t && t.destrOvertime) n++;
      if (t && t.blocksProjectiles) n++;
    }
  }
  return n;
}

function probeRectV70(data, rectStart, meta, mm, PLAYER_COUNT, modeId, flags) {
  const widthCandidates = [];
  if (Number.isInteger(meta.width)) widthCandidates.push(meta.width);
  if (mm && Number.isInteger(mm.width)) widthCandidates.push(mm.width);
  for (const w of [21, 33, 64]) if (!widthCandidates.includes(w)) widthCandidates.push(w);
  for (const width of widthCandidates) {
    const xBits = width < 22 ? 5 : width < 64 ? 6 : 7;
    const yBits = width < 64 ? 6 : 7;
    const br = new BitReader(data, rectStart);
    let rect;
    try {
      rect = [br.positiveInt(xBits), br.positiveInt(yBits), br.positiveInt(xBits), br.positiveInt(yBits)];
    } catch {
      continue;
    }
    if (rect[0] > rect[2] || rect[1] > rect[3]) continue;
    const tileStart = br.pos;
    if (mm && width === mm.width) {
      const tc = gridTileCount(mm, rect);
      if (tc !== null && (validatePostAt(data, tileStart + tc, width, PLAYER_COUNT, modeId, { ...flags, strictZero: true }) || validatePostAt(data, tileStart + tc, width, PLAYER_COUNT, modeId, flags))) {
        return { width, xBits, yBits, rect, tileStart, useGrid: true, tileCount: tc };
      }
    }
    const auto = findTileCountV70(data, tileStart, width, rect, PLAYER_COUNT, modeId, flags);
    if (auto) {
      return { width, xBits, yBits, rect, tileStart, useGrid: false, tileCount: auto.tileCount };
    }
  }
  return null;
}


function parseNonCharBase(data, start, kind, width, height, opts: Record<string, any> = {}) {
  const br = new BitReader(data, start);
  try {
    let x, y, z, grid = false;
    const gridMode = !!opts.grid;
    if (kind === 3 && gridMode) {
      const bits = width < 22 ? 5 : width < 64 ? 6 : 7;
      grid = true;
      x = br.positiveInt(bits) * 300;
      y = br.positiveInt(bits) * 300;
      z = 0;
    } else if (opts.xSigned) {
      x = br.intValue(16);
      y = br.intValue(16);
      z = br.oftenZero(4);
    } else {
      x = br.positiveInt(16);
      y = br.positiveInt(16);
      z = br.oftenZero(4);
    }
    const maxX = width * 300 + 300;
    const maxY = Math.max(height || 33, 1) * 300 + 300;
    if (x < 0 || x > maxX || y < 0 || y > maxY || z > 600) return null;
    const ownerIndex = br.positiveVInt(3);
    if (ownerIndex > 63) return null;
    const playerIndex = ownerIndex & 15;
    const team = ownerIndex >> 4;
    const dimension = br.positiveInt(2);
    if (dimension > 1) return null;
    const fade = kind === 1 ? 0 : br.positiveInt(4);
    if (fade > 15) return null;
    const attachmentFlag = br.boolean();
    const hasAttachments = br.boolean();
    const attachments = [];
    if (hasAttachments) {
      const n = br.positiveInt(12);
      if (n > 32) return null;
      for (let i = 0; i < n; i++) attachments.push(br.positiveInt(12));
    }
    let hasSkills = false;
    let skillCount = 0;
    if (br.boolean()) {
      hasSkills = true;
      skillCount = br.positiveInt(3);
      if (skillCount > 0) return null; // skill bodies are decoded by their own classes
    }
    return {
      start, x, y, z, ownerIndex, team, playerIndex, dimension, fade,
      attachments, attachmentFlag, hasSkills, skillCount,
      grid, baseEnd: br.pos,
    };
  } catch {
    return null;
  }
}

function scanNonCharBases(data, refs, startBit, width, height, ownerSet) {
  const total = data.length * 8;
  const out = new Map();
  for (let i = 0; i < refs.length; i++) {
    const kind = refs[i].classIndex === 1 ? 1 : refs[i].classIndex === 2 ? 2 : refs[i].classIndex === 3 ? 3 : 0;
    if (!kind) continue;
    const candidates = [];
    const end = total - 16;
    for (let p = startBit; p < end; p++) {
      const variants = kind === 3 ? [{ grid: false }, { grid: true }] : kind === 1 ? [{}, { xSigned: true }] : [{}];
      for (const opts of variants) {
        const b = parseNonCharBase(data, p, kind, width, height, opts);
        if (!b) continue;
        if (b.x <= 0 || b.y <= 0) continue;
        if ((kind === 1 || kind === 2) && ownerSet.size && !ownerSet.has(b.ownerIndex)) continue;
        if (kind === 3 && b.ownerIndex > 15) continue;
        candidates.push(b);
        break;
      }
    }
    // collapse near-identical sliding candidates
    const compact = [];
    for (const c of candidates) {
      if (compact.length && c.start - compact[compact.length - 1].start <= 4) continue;
      compact.push(c);
    }
    out.set(i, compact);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Full v70.877 body decoders (libg memory dumps 0x78cca5f000 + APK CSV tables)
// ---------------------------------------------------------------------------
const zlib = require('node:zlib');
let _vt = null;
function visionTables() {
  if (_vt) return _vt;
  try {
    _vt = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'vision-tables.json.gz'))));
  } catch {
    _vt = { chars: [], items: [], areas: [], projs: [] };
  }
  return _vt;
}
let _grids = null;
function mapsGrids() {
  if (_grids) return _grids;
  try {
    _grids = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'maps-grids.json.gz'))));
  } catch {
    _grids = {};
  }
  return _grids;
}
function mapGridByName(name) {
  if (!name) return null;
  const g = mapsGrids()[name];
  if (!g) return null;
  const tiles: Record<string, any> = {};
  for (const [ch, fl] of Object.entries((g.t || {}) as Record<string, any>)) tiles[ch] = { destrOvertime: !!fl.d, blocksProjectiles: !!fl.b };
  return { name, width: g.w, height: g.h, grid: g.g, tiles };
}
function mapGridForId(mapId) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'maps.json'), 'utf8'));
    const e = list.find((m) => m.index === Number(mapId));
    if (e) return mapGridByName(e.map);
  } catch {}
  return null;
}
function gridTileCountFor(mm, rect) {
  if (!mm || !Array.isArray(mm.grid) || !mm.tiles) return null;
  const [x0, y0, x1, y1] = rect;
  if (x0 < 0 || y0 < 0 || x1 >= mm.width || y1 >= mm.height || x0 > x1 || y0 > y1) return null;
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    const row = mm.grid[y] || '';
    for (let x = x0; x <= x1; x++) {
      const t = mm.tiles[row[x]];
      if (t && t.destrOvertime) n++;
      if (t && t.blocksProjectiles) n++;
    }
  }
  return n;
}

function findGridForRectV70(rect, tileCount) {
  if (!Number.isFinite(tileCount) || tileCount <= 0) return null;
  const grids: Record<string, any> = mapsGrids();
  const needW = rect[2] + 1, needH = rect[3] + 1;
  let found = null;
  for (const [name, g] of Object.entries(grids)) {
    if (!g || g.w < needW || g.h < needH || !Array.isArray(g.g)) continue;
    const tiles: Record<string, any> = {};
    for (const [ch, fl] of Object.entries((g.t || {}) as Record<string, any>)) tiles[ch] = { destrOvertime: !!fl.d, blocksProjectiles: !!fl.b };
    const mm: Record<string, any> = { name, width: g.w, height: g.h, grid: g.g, tiles };
    if (gridTileCountFor(mm, rect) === tileCount) {
      if (found) return null; // ambiguous match
      found = mm;
    }
  }
  return found;
}

const UINT_BITS: Record<string, any> = { 0x1d0: 0, 0x1d8: 1, 0x1e0: 2, 0x1e8: 3, 0x1f0: 4, 0x1f8: 5, 0x200: 6, 0x208: 7, 0x210: 8, 0x218: 9, 0x220: 10, 0x228: 11, 0x230: 12, 0x238: 13, 0x240: 14, 0x248: 15, 0x250: 16, 0x258: 17 };
// (reader is this BitReader; tag ids only matter as layout labels)

function decodeBaseNonChar(br, kind, def, ctx) {
  const e: Record<string, any> = { kind, grid: false, attachments: [] };
  if (kind === 3 && def && def.align) {
    const bits = (ctx.width || 21) < 22 ? 6 : 7;
    e.x = br.positiveInt(bits) * 300;
    e.y = br.positiveInt(bits) * 300;
    e.z = 0;
    e.grid = true;
  } else {
    const signed = kind === 1 && def && def.ilb;
    e.x = signed ? br.intValue(16) : br.positiveInt(16);
    e.y = signed ? br.intValue(16) : br.positiveInt(16);
    e.z = br.oftenZero(4);
  }
  e.ownerIndex = br.positiveVInt(3);
  e.playerIndex = e.ownerIndex & 15;
  e.team = e.ownerIndex >> 4;
  e.dimension = br.positiveInt(2);
  if (kind !== 1) e.fade = br.positiveInt(4);
  else e.fade = 0;
  e.acc20c = br.boolean();
  e.acc20d = br.boolean();
  if (e.acc20d) {
    const n = br.positiveInt(12);
    if (n > 256) throw new Error('bad attachments');
    for (let i = 0; i < n; i++) e.attachments.push(br.positiveInt(12));
  }
  const hasSkills = br.boolean();
  e.hasSkills = hasSkills;
  if (hasSkills) {
    const n = br.positiveInt(3);
    if (n > 0) throw new Error('nested base skills unsupported');
  }
  return e;
}

const ITEM_MASK_A = new Set([7, 8, 11, 13, 58, 63]);
const ITEM_MASK_B = new Set([6, 12, 14, 25, 33, 41, 59, 62]);

function decodeItemBody(br, def, ctx) {
  const e = decodeBaseNonChar(br, 3, def, ctx);
  e.bodyDecoded = true;
  e.itemType = def ? def.type : 0;
  e.itemName = def ? def.name : null;
  const t = e.itemType;
  const done = () => {
    // tag 0x1d6 read when item def DisappearingTime (+0x110) > 0
    if (def && def.dis > 0) e.disappearingFlag = br.boolean();
    return e;
  };
  if (t === 5) {
    e.a8 = br.positiveInt(14);
    e.ac = br.positiveInt(14);
    if (t === 0x18) e.b0 = br.positiveInt(14);
    return done();
  }
  if (ITEM_MASK_A.has(t) || t === 0x18) {
    e.a8 = br.positiveInt(14);
    e.ac = br.positiveInt(14);
    if (t === 0x18) e.b0 = br.positiveInt(14);
    return done();
  }
  if (t < 0x3f && ITEM_MASK_B.has(t)) {
    e.a0 = br.positiveInt(6) * 50;
    e.a4 = br.positiveInt(6) * 50;
    return done();
  }
  if ((t & ~7) === 0x10 || t === 0x1e || t === 0x31) {
    e.hasC3 = br.boolean();
    if (e.hasC3) {
      e.b4 = br.positiveInt(2);
      e.b8 = br.positiveInt(6);
    }
    return done();
  }
  if (t === 0x36) {
    e.hasC3 = br.boolean();
    if (!e.hasC3) { e.b4 = 4; e.b8 = 0; }
    else { e.b4 = br.positiveInt(3); e.b8 = br.positiveInt(8); }
    return done();
  }
  if (t === 0x23) { e.flag = br.boolean(); return done(); }
  if (t === 0x1b) { e.b4 = br.positiveInt(3); return done(); }
  if (t === 0x1d) { e.cc = br.positiveInt(2); e.c9 = br.boolean(); return done(); }
  if (t === 0x20) { e.d0 = br.boolean(); e.a4 = br.positiveInt(6) * 50; return done(); }
  if (t === 0x22) { e.a8 = br.intValue(7); return done(); }
  if (t === 0x25) {
    e.d8 = br.intValue(10);
    e.hasC3 = br.boolean();
    if (e.hasC3) { e.b4 = br.positiveInt(2); e.b8 = br.positiveInt(6); }
    return done();
  }
  if (t === 0x28) { e.d0 = br.boolean(); return done(); }
  if (t === 0x2a) {
    const f = br.boolean();
    e.b4 = f ? 3 : 0;
    e.d4 = br.positiveInt(10);
    return done();
  }
  if (t === 0x30) { e.dc = br.positiveInt(7); return done(); }
  if (t === 0x46) { e.d4 = br.positiveInt(10); e.c4 = br.positiveInt(2); return done(); }
  if (t === 0x40) { e.e0 = br.positiveInt(5); e.e4 = br.positiveInt(4); return done(); }
  if (t === 0x48) {
    e.f0 = [];
    for (let i = 0; i < 5; i++) e.f0.push(br.positiveInt(4) - 1);
    e.ec = br.positiveInt(4) - 1;
    return done();
  }
  if (t === 0x3c) { e.a0 = br.positiveInt(6); return done(); }
  if (t === 0x41) {
    e.b4 = br.positiveInt(2);
    e.b8 = br.positiveInt(7);
    e.c0 = br.positiveInt(7);
    e.c4 = br.positiveInt(2);
    e.f8 = br.boolean();
    return done();
  }
  if (t === 0x3d) { e.c4 = br.positiveInt(3); return done(); }
  if (t === 0x43) { e.e8 = br.positiveInt(4); return done(); }
  if ((t & ~1) === 0x2e) {
    const f = br.boolean();
    e.b4 = f ? 3 : 0;
    e.dc = br.positiveInt(7);
    return done();
  }
  if (t === 0x35) {
    e.f110 = br.boolean();
    e.b4 = br.positiveInt(3);
    e.d4 = br.positiveInt(10);
    return done();
  }
  return done();
}

function decodeAreaBody(br, def, ctx) {
  const e = decodeBaseNonChar(br, 2, def, ctx);
  e.bodyDecoded = true;
  e.areaName = def ? def.name : null;
  e.areaType = def ? def.type : 0;
  if (def && def.type === 8) e.flag43 = br.boolean();
  e.b0 = br.positiveInt(10);
  if (def && (def.type & ~1) === 4) e.b4 = br.positiveInt(7);
  const f46 = br.boolean();
  e.hasUnknown = f46;
  if (f46) e.b8 = br.positiveInt(27);
  e.bc = br.oftenZero(4);
  e.c0 = br.oftenZero(4);
  if (def && (def.type & ~2) === 1) {
    const f = br.boolean();
    if (f) e.c4 = br.positiveInt(9); else e.c4 = 0;
  }
  if (def && (def.tri || def.rect)) {
    const m = br.positiveInt(3);
    if (m === 2) {
      e.g1 = br.positiveInt(9);
      e.g2 = br.positiveInt(13);
      e.g3 = br.positiveInt(13);
    } else if (m === 1) {
      e.g1 = br.intValue(15);
      e.g2 = br.intValue(15);
      e.g3 = br.intValue(15);
      e.g4 = br.intValue(15);
      e.g5 = br.intValue(15);
      e.g6 = br.intValue(15);
    }
  }
  br.positiveInt(5); // tag 0x4d
  e.d0 = br.boolean();
  e.d1 = br.boolean();
  return e;
}

function decodeProjectileBody(br, def, ctx) {
  const e = decodeBaseNonChar(br, 1, def, ctx);
  e.bodyDecoded = true;
  e.projectileName = def ? def.name : null;
  e.a8 = br.positiveInt(3); // tag 1da
  if (br.boolean()) {
    const bits = ctx.mapWidth > 21 ? 14 : 12;
    e.b210 = br.positiveInt(bits);
  }
  // SpecialVisualState (def+0x254) absent in v70 projectiles
  if (def && def.ste) e.b204 = br.positiveInt(2);
  e.b208 = br.boolean();
  if (def && def.tse) {
    const f = br.boolean();
    if (f) e.a0 = br.positiveVInt(4);
  }
  if (def && def.pre > 0) { e.b1ec = br.positiveVInt(4); e.b1f0 = br.positiveVInt(4); }
  e.b1f8 = br.positiveInt(10);
  if (br.boolean()) { e.b220 = br.positiveInt(10); e.b224 = br.positiveInt(10); }
  if (!def || !def.dnr) e.b214 = br.positiveInt(9);
  const f1eb = br.boolean();
  if (f1eb) {
    if (def && def.ilb) { e.b228 = br.intValue(16); e.b22c = br.intValue(16); }
    else { e.b228 = br.positiveVInt(4); e.b22c = br.positiveVInt(4); }
  }
  br.positiveInt(5); // tag 1ed
  e.spawnList = [];
  const f1f9 = br.boolean();
  if (f1f9) {
    const n = br.positiveInt(6);
    for (let i = 0; i < n; i++) {
      const o: Record<string, any> = { id: br.oftenZero(4) };
      // 01020d94 nested projectile component
      o.field = br.positiveInt(9);
      const f = br.boolean();
      o.v14 = f ? br.positiveInt(6) : -1;
      const f2 = br.boolean();
      o.v18 = f2 ? br.positiveInt(5) - 1 : -1;
      const f3 = br.boolean();
      o.v1c = f3 ? br.positiveVInt(4) : -1;
      o.v10 = br.boolean();
      const f4 = br.boolean();
      o.v28 = f4 ? br.positiveInt(10) : 100;
      const f5 = br.boolean();
      o.v2c = f5 ? br.positiveInt(10) : 100;
      const f6 = br.boolean();
      o.v30 = f6;
      if (f6) o.v34 = br.intValue(10); else o.v34 = 0;
      e.spawnList.push(o);
    }
  }
  return e;
}

function decodeBuffList(br) {
  const out: Record<string, any> = { entries: [] };
  let n = br.oftenZero(3);
  if (n === 0xff) n = br.positiveVInt(5) + 0xff;
  if (n <= 0) return out;
  const readEntry = () => ({
    value: br.intValue(15),
    flag: br.boolean(),
    kind: br.oftenZero(3) === 0xff ? br.positiveVInt(5) + 0xff : 0,
  });
  // first entry: tag fa bool, tag fe oz3 escape, tag fb bool, optional tag fc pi7*3
  const first: Record<string, any> = {};
  first.value = br.intValue(15);
  first.flag = br.boolean();
  let k = br.oftenZero(3);
  if (k === 0xff) k = br.positiveVInt(5) + 0xff;
  first.kind = k;
  const fb = br.boolean();
  if (fb) first.id = br.positiveInt(7) * 3;
  out.entries.push(first);
  for (let i = 1; i < n; i++) {
    const skipValue = br.boolean(); // tag ff
    let entry;
    if (!skipValue) {
      entry = { value: br.intValue(15) };
      const skipAll = br.boolean(); // tag 100
      if (!skipAll) {
        entry.flag = br.boolean();
        let kk = br.oftenZero(3);
        if (kk === 0xff) kk = br.positiveVInt(5) + 0xff;
        entry.kind = kk;
        if (br.boolean()) entry.id = br.positiveInt(7) * 3;
      }
      out.entries.push(entry);
    } else {
      const skipAll = br.boolean();
      if (!skipAll) {
        entry = { flag: br.boolean() };
        let kk = br.oftenZero(3);
        if (kk === 0xff) kk = br.positiveVInt(5) + 0xff;
        entry.kind = kk;
        if (br.boolean()) entry.id = br.positiveInt(7) * 3;
        out.entries.push(entry);
      }
    }
  }
  return out;
}

function decodeSkillState(br, skillDef, charUp, opts: Record<string, any> = {}) {
  const s: Record<string, any> = {
    name: skillDef ? skillDef.n : null,
    cooldownMs: br.oftenZero(3) * 50,
    maxCooldownMs: br.oftenZero(3) * 50,
    active: br.boolean(),
    charging: br.boolean(),
    timerMs: br.oftenZero(3) * 50,
    flag24: br.boolean(),
  };
  const maxCharge = skillDef ? skillDef.mc || 0 : 0;
  if (maxCharge > 0) s.chargeMs = br.positiveInt(12);
  // libg ffca34: tag 0x1f5 (uint10) is read when f7b554(skill) != 0
  // (skill SkillChangeType set) or character UniqueProperty == 0x5f.
  const sct = skillDef ? skillDef.sct || '' : '';
  if (sct !== '' || (opts && opts.value1f5)) s.value1f5 = br.positiveInt(10);
  // tag 0x1f6 appears for character UniqueProperty 0x4b/0x5c/0x5e.
  if (charUp === 0x4b || charUp === 0x5c || charUp === 0x5e) s.flag1f6 = br.boolean();
  s.flag1f7 = br.boolean();
  s.flag1f8 = br.boolean();
  return s;
}

function consumeBaseSkillBody(br, entry, opts) {
  // Optional test hook: skip a fixed number of bits.
  if (opts && opts.baseSkillBody === 'skip' && Number.isInteger(opts.baseSkillSkip)) {
    br.pos += opts.baseSkillSkip;
    return;
  }
  // libg skill class 20 (MagicalGirl base skill entry) writes one bool.
  if (entry && entry.type === 20) {
    br.boolean();
    return;
  }
  throw new Error('base-skill-entry');
}

// Attempt full character body decode. Returns {e, end, consumed} or throws.
function decodeCharacterTailV2(data, start, def, opts: Record<string, any> = {}) {
  const br = new BitReader(data, start);
  const own = !!opts.own;
  const TR = (label) => { if (opts.trace) opts.trace.push([label, br.pos]); };
  const t = def ? def.t || 0 : 0;
  const pr = (x) => x === 0 || x === 26;
  const e: Record<string, any> = { kind: 'character' };
  const sp = br.boolean();
  e.skin = sp ? br.positiveVInt(4) : -1;
  e.x = br.positiveInt(16);
  e.y = br.positiveInt(16);
  e.z = br.oftenZero(4);
  e.ownerIndex = br.positiveVInt(3);
  e.team = e.ownerIndex >> 4;
  e.playerIndex = e.ownerIndex & 15;
  e.dimension = br.positiveInt(2);
  e.fade = br.positiveInt(4);
  TR('base');
  e.acc20c = br.boolean();
  e.acc20d = br.boolean();
  e.attachments = [];
  if (e.acc20d) {
    const n = br.positiveInt(12);
    if (n > 256) throw new Error('bad char attachments');
    for (let i = 0; i < n; i++) e.attachments.push(br.positiveInt(12));
  }
  const hasSkills = br.boolean();
  e.hasSkills = hasSkills;
  e.baseSkills = [];
  if (hasSkills) {
    const n = br.positiveInt(3);
    if (n > 0) {
      // libg 1015ab4: per entry tag 0x31 pi7 type, 0x32 pv4 id, 0x33 bool
      // hasRef -> 0x34 DataRef-like (pi7 type, if nonzero pv4 id); then the
      // skill object's own decode method reads its body from the same reader.
      for (let i = 0; i < n; i++) {
        const type = br.positiveInt(7);
        const id = br.positiveVInt(4);
        const hasRef = br.boolean();
        let ref = null;
        if (hasRef) {
          const rtype = br.positiveInt(7);
          const rid = rtype !== 0 ? br.positiveVInt(4) : 0;
          ref = { type: rtype, id: rid };
        }
        e.baseSkills.push({ type, id, hasRef, ref });
        consumeBaseSkillBody(br, e.baseSkills[e.baseSkills.length - 1], opts);
      }
    }
  }
  TR('afterSkills');
  const formRaw = br.oftenZero(3);
  e.formRaw = formRaw;
  e.formIndex = formRaw - 1;
  e.flag55 = br.boolean();
  TR('form55');
  // hero/type specific branches
  if (t === 13) {
    br.positiveInt(3);
    br.positiveInt(9);
    br.positiveInt(9);
    e.earlyReturn = true;
    TR('end');
  e.end = br.pos;
    return { e, end: br.pos };
  }
  // stationarity branch (Speed==0 and no auto attack) not expected for heroes; fallback throw
  if ((def.dmg || 0) === 0 && (def.am || 0) === 0 && (def.sp || 0) === 0) throw new Error('stationary-branch');
  TR('preFlag51');
  e.flag51 = br.boolean();
  if (e.flag51) br.intValue(6);
  TR('flag51');
  let bVar1;
  if (!own) {
    e.aimX = br.positiveInt(9);
    e.aimY = br.positiveInt(9);
    bVar1 = true;
  } else {
    e.o57 = br.boolean();
    e.o58 = br.boolean();
    e.o59 = br.boolean();
    if (e.o59 || e.o57 || e.o58 || e.flag51) {
      e.aimX = br.positiveInt(9);
      e.aimY = br.positiveInt(9);
      bVar1 = true;
    } else bVar1 = false;
  }
  TR('aim');
  const v5c = br.positiveInt(3);
  e.ammo = v5c;
  TR('ammo');
  br.boolean();
  e.weaponValue = br.intValue(6);
  br.boolean();
  br.boolean();
  br.boolean();
  br.boolean();
  TR('preLt');
  if ((def.lt || 0) > 0) e.lifeTimeValue = br.positiveInt(9);
  TR('postLt');
  const v67 = br.oftenZero(4);
  if (v67 > 0) br.positiveInt(6);
  br.oftenZero(4);
  br.boolean();
  br.boolean();
  if (br.boolean()) { br.positiveInt(3); br.positiveVInt(4); }
  br.boolean();
  br.boolean();
  br.boolean();
  br.boolean();
  br.boolean();
  if (br.boolean()) br.positiveInt(3);
  br.boolean();
  if (br.boolean()) { br.intValue(6); br.boolean(); }
  if (br.boolean()) br.intValue(7);
  br.oftenZero(3);
  TR('preNested');
  // 01021164 nested component list (tag 0x1f9)
  if (br.boolean()) throw new Error('nested-components');
  br.oftenZero(3);
  e.hp = br.positiveVInt(5);
  e.maxHp = br.positiveVInt(5);
  e.alive = e.hp > 0;
  if (e.hp < 1) {
    br.intValue(6);
    e.deathRef = br.boolean() ? br.positiveVInt(4) : null;
    br.intValue(6);
  }
  TR('preT15');
  if (t === 15) br.boolean();
  TR('postT15');
  TR('pre388');
  const flag388 = br.boolean();
  if (flag388) e.f38c = br.positiveInt(9);
  const eff = e.formIndex < 0 ? t : e.formIndex;
  if (pr(eff) || t === 15) {
    e.f274 = br.oftenZero(3);
    e.f2e4 = br.oftenZero(3);
    e.f365 = br.boolean();
    if (e.hp <= 0) e.f380 = br.boolean();
  }
  TR('pre8b');
  // fa1284
  const f8b = br.boolean();
  if (f8b) { e.f378 = br.positiveInt(14); e.f37c = br.positiveInt(14); }
  else { e.f378 = 0; e.f37c = 0; }
  if (def.up === 0x18 || eff === 0x17) e.f381 = br.boolean();
  // fa16ec for mode 0: pi7 tag 0x8f
  TR('pre8f');
  e.f2cc = br.positiveInt(7);
  TR('post8f');
  if (!pr(eff)) throw new Error('non-hero-tail');
  if (br.boolean()) { br.oftenZero(4); br.oftenZero(4); br.positiveVInt(4); } // 0x92 -> 0x93 x2 + 0x94
  br.oftenZero(3); // 0x95
  const f96 = br.boolean();
  let flag240 = 0;
  if (!f96) {
    e.f240 = 0;
  } else {
    flag240 = br.boolean() as any;
    e.f240 = flag240;
    e.f2dc = br.boolean();
    br.boolean(); br.boolean(); br.boolean(); br.boolean();
  }
  TR('preStatus');
  // player status block (tag 0x9d..0xa0). played players presence assumed
  if (opts.statusBlock !== false) {
    e.status = { s9d: br.boolean(), s9e: br.boolean(), s9f: br.boolean(), sa0: br.boolean() };
  } else e.status = { s9d: false, s9e: false, s9f: false, sa0: false };
  if (own) {
    if (br.boolean()) { br.intValue(16); br.intValue(16); }
  }
  TR('preWS');
  // WeaponSkill block
  const ws = def.ws;
  if (ws) {
    if ((ws.cs || 0) > 0) br.intValue(2);
    if (own && (ws.ap === 13 || def.up === 0x4c)) br.oftenZero(3);
    if ([15, 17, 26].includes(ws.ap) || /(?:^|;)UseHoldAim(?:;|$)/.test(ws.ba || '')) {
      const c = br.oftenZero(3);
      if (c > 0) br.positiveInt(9);
    }
  }
  TR('preSep');
  if (def.sep) br.boolean();
  else if (def.up === 13) br.boolean();
  if (def.pl === 1) br.positiveInt(3);
  else if (def.up === 1) br.positiveInt(2);
  else if (def.pl === 2) { br.positiveInt(5); br.boolean(); }
  TR('preAc');
  const fAc = br.boolean();
  if (fAc) { br.intValue(4); br.positiveInt(3); }
  if (flag240) {
    br.positiveInt(8);
    const v250 = br.positiveInt(5);
    br.positiveInt(5);
    if (v250 === 0x11) br.boolean();
  }
  TR('preUs');
  const us = def.us;
  if (us && us.pr) {
    const pn = us.pr.split(';')[0];
    const pdef = visionTables().projs.find((p) => p.name === pn);
    if (pdef && pdef.up === 5) {
      if (br.boolean()) { br.positiveVInt(4); br.positiveVInt(4); }
    }
  }
  if (def.up === 19) { if (br.boolean()) br.positiveVInt(4); }
  // state type 0 (default)
  TR('preF8');
  // +0xf8 skill entries list (2 skills from player data)
  e.skillEntries = [];
  for (let i = 0; i < 2; i++) {
    const active = br.boolean();
    const t4 = opts.skillTypeFlags && opts.skillTypeFlags[i] === '1';
    const val = t4 ? br.positiveInt(10) : 0;
    e.skillEntries.push({ active, value: val });
  }
  TR('preMegaboss');
  if (eff === 0x1e) throw new Error('megaboss');
  if (eff === 0x1f) { br.boolean(); br.boolean(); }
  else if ((def.pad || 0) > 0) e.f338 = br.positiveInt(10);
  if (own && opts.compOwn) {
    br.positiveInt(10);
  }
  if (def.pet) e.petFlag = br.boolean();
  const up = def.up || 0;
  if (up === 9) e.up9 = br.boolean();
  else if (up === 28) e.up28 = br.boolean();
  else if (up === 26) {
    br.boolean();
    if (br.boolean()) { br.intValue(16); br.intValue(16); }
  } else if (up === 18) e.up18 = br.boolean();
  else if (up === 20) { if (br.boolean()) br.positiveVInt(4); }
  else if (up === 47) br.positiveInt(2);
  else if (up === 55 || up === 79) br.positiveInt(2);
  TR('pre31c8');
  // fa31c8
  if (up === 0x1a) {
    if (up === 0x16) { if (br.boolean()) { br.positiveVInt(4); br.boolean(); if (br.boolean()) br.positiveVInt(4); } }
    else if (br.boolean()) br.positiveVInt(4);
  } else {
    br.boolean();
    br.boolean();
    if (up !== 0x16) { if (br.boolean()) br.positiveVInt(4); }
    else {
      if (br.boolean()) { br.positiveVInt(4); br.boolean(); if (br.boolean()) br.positiveVInt(4); }
    }
  }
  TR('preInt6');
  if (br.boolean()) br.intValue(6);
  TR('postInt6');
  if (eff === 21) br.boolean();
  if (up === 0x20) {
    if (br.boolean()) {
      if (!br.boolean()) { br.positiveInt(9); br.positiveInt(9); }
    }
  }
  if (pr(eff)) {
    if (br.boolean()) br.positiveInt(9);
  }
  if (eff === 19) throw new Error('payload-mode');
  TR('preE9');
  br.boolean(); // e9
  br.positiveInt(2); // ea
  br.boolean(); // eb
  br.boolean(); // ec
  if (br.boolean()) br.positiveInt(9);
  br.boolean(); br.boolean(); br.boolean(); br.boolean();
  if (e.dimension === 1) { br.positiveInt(8); br.positiveInt(8); br.intValue(6); }
  if (own) br.boolean();
  TR('preBuffs');
  e.buffs = decodeBuffList(br);
  TR('postBuffs');
  TR('preSlots');
  // 4 base skill state slots + optional accessory/component skill slots
  e.skillStates = [];
  const skills = [ws, us, def.ous, def.ows];
  for (let i = 0; i < 4; i++) {
    const present = br.boolean();
    if (present) e.skillStates.push(decodeSkillState(br, skills[i] || null, def.up || 0, { value1f5: false }));
  }
  const extraSlots = opts.extraSlots || [];
  for (let i = 0; i < extraSlots.length; i++) {
    const present = br.boolean();
    if (!present) continue;
    const ex = extraSlots[i] || {};
    e.skillStates.push(decodeSkillState(br, { n: null, mc: ex.mc ? 1 : 0, sct: ex.sct ? 'x' : '' }, def.up || 0, { value1f5: false }));
  }
  TR('postSlots');
  br.positiveInt(2);
  const f103 = br.boolean();
  const f104 = br.boolean();
  if (f104 && f103 && pr(eff)) { /* status-dependent extras skipped for no-buff players */ }
  if (e.hp > 0 && e.maxHp > 0) { e.aliveFlags = [br.boolean(), br.boolean()]; }
  if (br.boolean()) e.f440 = br.positiveInt(10);
  br.boolean();
  e.f248 = br.positiveInt(16);
  e.f2ec = br.oftenZero(5);
  e.f464 = br.positiveInt(2);
  e.f468 = br.boolean();
  e.f2d0 = br.oftenZero(3);
  e.end = br.pos;
  return { e, end: br.pos };
}

function tryDecodeChar(body, start, endTarget, def, own, opts) {
  const sfs = opts && opts.skillTypes ? [opts.skillTypes] : ['00', '01', '10', '11'];
  // Extra accessory/component skill states may follow the four base slots.
  // Their static defs are not in vision-tables, so try presence of 0..2
  // extra slots with the two bit-width flags (MaxCharge>0 / SkillChangeType).
  const extra1 = [[{ mc: true, sct: false }], [{ mc: false, sct: false }],
    [{ mc: true, sct: true }], [{ mc: false, sct: true }]];
  const extra2 = [];
  for (const a of extra1) for (const b of extra1) extra2.push([a[0], b[0]]);
  const passes = [[[]], extra1.concat(extra2)];
  let fallback = null;
  const matches = (r) => {
    if (Array.isArray(endTarget)) {
      if (endTarget.indexOf(r.end) >= 0) return Object.assign(r.e, { _endTarget: r.end });
      return null;
    }
    return r.end === endTarget ? r.e : null;
  };
  for (const slotVariants of passes) {
    for (const statusBlock of [true, false]) {
      for (const sf of sfs) {
        for (const extraSlots of slotVariants) {
          try {
            const r = decodeCharacterTailV2(body, start, def, {
              own, statusBlock, skillTypeFlags: sf, extraSlots,
            });
            const hit = matches(r);
            if (hit) return hit;
            if (!Array.isArray(endTarget) && (!fallback || Math.abs(r.end - endTarget) < Math.abs(fallback.end - endTarget)))
              fallback = { ...r, end: r.end };
          } catch {}
        }
      }
    }
  }
  return null;
}

function tryDecodeCharToBase(body, start, def, own, prevChar, maxX, maxY, totalBits, nextValidator = null) {
  const sfs = ['00', '01', '10', '11'];
  const extra1 = [[{ mc: true, sct: false }], [{ mc: false, sct: false }],
    [{ mc: true, sct: true }], [{ mc: false, sct: true }]];
  const extra2 = [];
  for (const a of extra1) for (const b of extra1) extra2.push([a[0], b[0]]);
  const passes = [[[]], extra1.concat(extra2)];
  let best = null;
  for (const slotVariants of passes) {
    for (const statusBlock of [true, false]) {
      for (const sf of sfs) {
        for (const extraSlots of slotVariants) {
          try {
            const r = decodeCharacterTailV2(body, start, def, {
              own, statusBlock, skillTypeFlags: sf, extraSlots,
            });
            if (r.end <= start + 40 || r.end >= totalBits - 20 || r.end - start > 1600) continue;
            if (best && r.end >= best._endTarget) continue;
            const b = baseCandidate(body, r.end, 0, true, maxX, maxY);
            if (!b || b.ownerIndex === prevChar.ownerIndex) continue;
            if (nextValidator && !nextValidator(b)) continue;
            best = Object.assign(r.e, { _endTarget: r.end });
          } catch {}
        }
      }
    }
  }
  return best;
}

function decodeNonCharChain(data, bitsStart, objects, kinds, width, height) {
  const br = new BitReader(data, bitsStart);
  const out = [];
  try {
    for (const obj of objects) {
      const tables = visionTables();
      const def = obj.kind === 'item' ? tables.items[obj.dataRef] : obj.kind === 'areaEffect' ? tables.areas[obj.dataRef] : tables.projs[obj.dataRef];
      let e;
      if (obj.kind === 'item') e = decodeItemBody(br, def, { width });
      else if (obj.kind === 'areaEffect') e = decodeAreaBody(br, def, { width });
      else if (obj.kind === 'projectile') e = decodeProjectileBody(br, def, { width, mapWidth: width });
      else throw new Error('kind');
      const hgt = 33;
      if (e.x < 0 || e.y < 0 || e.x > width * 300 + 300 || e.y > hgt * 300 + 600 || e.z > 2000) throw new Error('bounds');
      out.push({ obj, e });
    }
    return { end: br.pos, list: out };
  } catch {
    return null;
  }
}
function findNonCharChain(data, minStart, nonChars, widthCandidates) {
  const total = data.length * 8;
  for (const width of widthCandidates) {
    for (let p = minStart; p < total - 8; p++) {
      const r = decodeNonCharChain(data, p, nonChars, null, width, 0);
      if (r && r.end <= total && total - r.end <= 8) {
        let ok = true;
        for (let q = r.end; q < total; q++) {
          if ((data[q >> 3] >> (q & 7)) & 1) { ok = false; break; }
        }
        if (ok) return { start: p, width, ...r };
      }
    }
  }
  return null;
}

function decodeV70Core(data, meta: Record<string, any> = {}) {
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
  const PLAYER_COUNT = Number.isInteger(meta.playerCount) ? meta.playerCount : 6;
  const ownSlot = meta.spectator ? -1 : Number.isInteger(meta.ownPlayerIndex) ? meta.ownPlayerIndex : 0;
  const modeId = Number.isInteger(meta.modeId) ? meta.modeId : 0;
  const flags = meta.flags || {};
  const modeCtx = flags.modeCtx || {};
  for (let pi = 0; pi < PLAYER_COUNT; pi++) {
    const own = pi === ownSlot;
    const p: Record<string, any> = { own, playerIndex: pi };
    if (own) {
      p.superCharge = br.positiveInt(12);
      p.chargeType = br.positiveInt(3);
      p.overcharge = br.positiveInt(13);
      p.flag144 = br.boolean();
      p.flag145 = br.boolean();
      p.often146 = br.oftenZero(3);
      if (flags.featurePlayer2b) {
        p.has147 = br.boolean();
        if (p.has147) p.p148 = br.positiveVInt(5);
      }
      p.has149 = br.boolean();
      if (p.has149) {
        p.p149a = br.positiveInt(2);
        p.p149b = br.positiveInt(14);
      }
    }
    p.heroIndex = br.positiveInt(6);
    p.skin = readDataRef(br);
    // status component (f9a3a0): optional, allocated per player (player+0x250)
    const statusMask = Number.isInteger(flags.statusMask) ? flags.statusMask : 0x3f;
    if ((statusMask >> pi) & 1) {
      if (own) {
        p.s3a = br.boolean();
        if (p.s3a) p.s3b = br.positiveVInt(4);
        p.s3c = br.positiveVInt(4);
        p.s3d = br.oftenZero(3);
        p.s42 = br.positiveInt(6);
        if (flags.status3a) p.s3e = br.positiveVInt(4);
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
    } else p.statusAbsent = true;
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
    // 0x15b mode-dependent player field
    if (modeId === 0x4b) p.f15b = br.positiveInt(5);
    else if ([6, 0x43, 0x48].includes(modeId)) p.f15b = br.positiveInt(4);
    else if (modeId === 0x27) p.f15b = br.positiveInt(6);
    else if (modeId === 0x22) p.f15b = br.positiveInt(4);
    if (modeId === 3) p.f15c = br.boolean();
    p.oz15d = br.oftenZero(3);
    p.b15e = br.boolean();
    p.b15f = br.boolean();
    p.b160 = br.boolean();
    if (p.b160) { p.i161 = br.intValue(5); p.p162 = br.positiveInt(14); }
    p.b163 = br.boolean();
    p.i164 = br.intValue(14);
    p.b165 = br.boolean();
    if (p.b165) p.p166 = br.positiveInt(20);
    // 1026acc attachments on player
    p.acc20c = br.boolean();
    p.acc20d = br.boolean();
    if (p.acc20d) {
      const n = br.positiveInt(12);
      if (n > 256) throw new Error('v70 bad player attachment count');
      p.accList = [];
      for (let i = 0; i < n; i++) p.accList.push(br.positiveInt(12));
    }
    p.b167 = br.boolean();
    if (p.b167) {
      const n = br.intValue(5);
      if (n < 0 || n > 32) throw new Error('v70 bad player dataref list');
      p.refs167 = Array.from({ length: n }, () => readDataRef(br));
    }
    {
      const n = br.intValue(5);
      if (n < 0 || n > 32) throw new Error('v70 bad player dataref list');
      p.refs16a = Array.from({ length: n }, () => readDataRef(br));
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

  const mode = decodeModeV70(br, meta);
  if (mode.skipBits) for (let i = 0; i < mode.skipBits; i++) br.bit();
  const frameFlag135 = br.boolean();
  const frameValue136 = br.intValue(5);
  const frameFlags137 = [br.boolean(), br.boolean(), br.boolean(), br.boolean()];

  let mm = meta.mapMeta || (meta.mapName ? mapGridByName(meta.mapName) : null) || mapMeta(meta.mapId);
  let width = Number.isInteger(meta.width) ? meta.width : mm ? mm.width : 21;
  const rectStart = br.pos;
  const probe = probeRectV70(data, rectStart, meta, mm, PLAYER_COUNT, modeId, flags);
  if (!probe) throw new Error('v70 map rect/tile scan failed');
  width = probe.width;
  const effWidth = probe.width;
  const rect = probe.rect;
  br.pos = probe.tileStart;
  const tileStart = probe.tileStart;
  let tileRes;
  if (probe.useGrid) {
    tileRes = decodeTilesV70(br, mm, rect, meta);
  } else {
    br.pos = tileStart + probe.tileCount;
    tileRes = { flags: [], count: probe.tileCount, unknown: true };
  }
  const tileFlags = tileRes.flags;
  const tileCount = tileRes.count;
  let tileFlagsUnknown = !!tileRes.unknown;
  const tileBits = [];
  const tileSetIndices = [];
  for (let i = 0; i < tileCount; i++) {
    const bit = (data[(tileStart + i) >> 3] >> ((tileStart + i) & 7)) & 1;
    tileBits.push(bit);
    if (bit) tileSetIndices.push(i);
  }
  if (tileFlagsUnknown) {
    const matched = findGridForRectV70(rect, tileCount);
    if (matched) {
      mm = matched;
      probe.useGrid = true;
      const r2 = decodeTilesV70(new BitReader(data, tileStart), mm, rect, meta);
      if (r2.flags) {
        tileRes = r2;
        tileFlagsUnknown = false;
        tileFlags.length = 0;
        for (const f of r2.flags) tileFlags.push(f);
      }
    }
  }

  // fde05c map objects / effects
  const n05 = br.oftenZero(4);
  if (n05 > 200) throw new Error('v70 bad map object count');
  const refWidth = width < 64 ? 12 : 14;
  const mapObjects05 = [];
  for (let i = 0; i < n05; i++) {
    const ref = br.positiveInt(refWidth);
    const type = br.positiveInt(6);
    const flag = br.boolean();
    const extra = (type & ~3) === 12 ? br.positiveInt(2) : null;
    mapObjects05.push({ ref, type, flag, extra });
  }
  const n139 = br.oftenZero(4);
  if (n139 > 200) throw new Error('v70 bad map list 139');
  const mapRects139 = [];
  const coordBits139 = width < 64 ? 8 : 10;
  for (let i = 0; i < n139; i++) {
    mapRects139.push([br.positiveInt(coordBits139), br.positiveInt(coordBits139), br.positiveInt(coordBits139), br.positiveInt(coordBits139)]);
  }
  const n13b = br.oftenZero(4);
  if (n13b > 200) throw new Error('v70 bad map effects count');
  const effects = [];
  const fxBits = width < 64 ? 6 : 7;
  for (let i = 0; i < n13b; i++) {
    const x = br.positiveInt(fxBits);
    const y = br.positiveInt(fxBits);
    const kind = br.intValue(6);
    const fl = br.boolean();
    const dr = readDataRef(br);
    effects.push({ x, y, kind, fl, dr });
  }
  const o172 = br.oftenZero(4);
  const o173 = br.oftenZero(3);
  const o174 = flags.field174 === false ? 0 : br.oftenZero(4);
  if (flags.field175) { const b175 = br.boolean(); const o176 = br.intValue(1); mode.f175 = b175; mode.f176 = o176; }
  if (flags.field177) { const v1 = br.intValue(width < 64 ? 6 : 7); const v2 = br.intValue(width < 64 ? 6 : 7); mode.f177 = [v1, v2]; }
  if (flags.field1ba) mode.f1ba = br.intValue(2);

  // fdeecc per-player status lists
  const playerStatus = [];
  for (let i = 0; i < PLAYER_COUNT; i++) {
    const st: Record<string, any> = {};
    if (br.boolean()) {
      if (modeId === 0xe) st.v193 = br.positiveInt(19);
      else if (modeId === 0xf) st.v193 = br.positiveInt(27);
      else if ([0x1c, 0x27, 0x40, 0x57, 0x58, 0x59].includes(modeId)) { st.v193 = br.positiveInt(4); st.v194 = br.positiveInt(13); }
      else if (modeId === 0x24) st.v193 = br.positiveInt(10);
      else if (modeId === 0x53) st.v193 = br.intValue(5);
      else st.v193 = br.positiveVInt(3);
    }
    if (br.boolean()) {
      const n = br.positiveInt(6);
      st.pairs = [];
      for (let k = 0; k < n; k++) {
        const a = br.positiveInt(6);
        const b = modeId === 0x22 ? br.intValue(5) : br.intValue(3);
        st.pairs.push([a, b]);
      }
    }
    if (modeId === 0x48 || modeId === 0x4e) st.v1bb = br.positiveInt(7);
    playerStatus.push(st);
  }

  const oc = br.positiveVInt(4);
  if (oc < 1 || oc > 200) throw new Error('v70 bad object count');
  const refs = [];
  for (let i = 0; i < oc; i++) {
    const classIndex = br.intValue(2);
    const dataRef = br.positiveVInt(4);
    refs.push({
      classIndex,
      dataClass: CLASS_BY_INDEX[classIndex] ?? classIndex,
      dataRef,
      kind: KIND_BY_INDEX[classIndex] ?? 'unknown',
    });
  }
  const ids = [];
  for (let i = 0; i < oc; i++) ids.push(br.positiveVInt(5));
  const tailFlag = br.boolean();
  const bodyStart = br.pos;
  const idPrefix = [1000000, 2000000, 3000000, 4000000];
  const objects = refs.map((r, i) => {
    const o: Record<string, any> = {
      ...r,
      instance: ids[i],
      id: (idPrefix[r.classIndex] ?? 1000000) + ids[i],
    };
    if (r.classIndex === 0 && !brawlerOf(r.dataRef).brawlerName) {
      const def = visionTables().chars[r.dataRef];
      o.objective = true;
      o.name = def ? def.name : null;
    }
    return o;
  });

  const charIndexes = [];
  for (let i = 0; i < oc; i++) if (refs[i].classIndex === 0) charIndexes.push(i);
  if (!charIndexes.length || charIndexes[0] !== 0) throw new Error('v70 no leading characters');
  for (let k = 0; k < charIndexes.length; k++)
    if (charIndexes[k] !== k) throw new Error('v70 interleaved character objects');

  const maxX = (mm && mm.width ? mm.width * 300 + 300 : 6500);
  const maxY = mm && mm.height ? mm.height * 300 + 300 : 10200;
  const chars = [];
  const charTables = visionTables();
  let lastEnd = bodyStart;
  const usedPlayerIdx = new Set();
  let playerSearchFrom = bodyStart;
  let nextFixed = null;
  let expectedSlot = null;
  const playerCharIndexes = charIndexes.filter((i) => !!brawlerOf(refs[i].dataRef).brawlerName);
  const mapCharIndexes = charIndexes.filter((i) => !brawlerOf(refs[i].dataRef).brawlerName);
  for (let ci = 0; ci < playerCharIndexes.length; ci++) {
    const ref = refs[playerCharIndexes[ci]];
    const def = charTables.chars[ref.dataRef];
    const id = 1000000 + ids[playerCharIndexes[ci]];
    const isOwnChar = id === ownId;
    const cat = brawlerOf(ref.dataRef);
    let cand = null;
    const validPlayerBase = (c, strictFade, useExpected) => {
      if (!c) return false;
      const slot = c.ownerIndex & 15;
      if (slot >= PLAYER_COUNT || (c.ownerIndex >> 4) >= 2) return false;
      if (usedPlayerIdx.has(slot)) return false;
      if (c.skin === null) return false;
      if (c.z !== 0 || c.w2 !== 0) return false;
      if (useExpected && expectedSlot !== null && slot !== expectedSlot) return false;
      if (strictFade && c.w4 !== 10) return false;
      return true;
    };
    const pick = (strictFade, useExpected) => {
      for (let q = playerSearchFrom; q < totalBits - 60; q++) {
        const c = baseCandidate(data, q, 0, true, maxX, maxY);
        if (validPlayerBase(c, strictFade, useExpected)) return c;
      }
      return null;
    };
    if (nextFixed != null) {
      const c = baseCandidate(data, nextFixed, 0, true, maxX, maxY);
      if (validPlayerBase(c, true, true)) cand = c;
    }
    if (!cand) cand = pick(true, true) || pick(true, false) || pick(false, false);
    nextFixed = null;
    if (!cand) throw new Error('v70 character base not found #' + ci);
    const pref: Record<string, any> = parseCharacterPrefix(data, cand.start) || {};
    cand.refIndex = playerCharIndexes[ci];
    cand.id = id;
    cand.dataRef = ref.dataRef;
    cand.brawlerIndex = ref.dataRef;
    cand.brawlerName = cat.brawlerName;
    cand.catalogSkin = cat.catalogSkin;
    cand.kind = 'character';
    cand.dimension = cand.w2;
    cand.fade = cand.w4;
    cand.attachments = pref.attachments || [];
    cand.attachmentFlag = !!pref.attachmentFlag;
    cand.hasSkills = !!pref.hasSkills;
    cand.skills = pref.skills || [];
    cand.form = pref.form || 0;
    cand.flag55 = !!pref.flag55;
    cand.state = pref.form || 0;
    cand.headerEnd = pref.headerEnd || cand.baseEnd;
    const foundSlot = cand.ownerIndex & 15;
    usedPlayerIdx.add(foundSlot);
    expectedSlot = foundSlot + 1;
    playerSearchFrom = Math.max(playerSearchFrom, cand.headerEnd);
    chars.push(cand);
    const nextRef = playerCharIndexes[ci + 1] !== undefined ? refs[playerCharIndexes[ci + 1]] : null;
    if (def && nextRef && brawlerOf(nextRef.dataRef).brawlerName) {
      try {
        const validator = (b) => {
          const sl = b.ownerIndex & 15;
          return sl < PLAYER_COUNT && (b.ownerIndex >> 4) < 2 && !usedPlayerIdx.has(sl) &&
            sl === expectedSlot && b.w4 === 10 && b.skin !== null && b.z === 0 && b.w2 === 0;
        };
        const probe = tryDecodeCharToBase(data, cand.start, def, isOwnChar, cand, maxX, maxY, totalBits, validator);
        if (probe && probe._endTarget > cand.start + 40) { cand._pre = probe; nextFixed = probe._endTarget; }
      } catch {}
    }
    if (!nextRef || !brawlerOf(nextRef.dataRef).brawlerName) lastEnd = cand.headerEnd;
  }
  // map objective characters (Safe/Train/etc.) are decoded best-effort; failure must not break player state
  for (const mci of mapCharIndexes) {
    const ref = refs[mci];
    const cat = brawlerOf(ref.dataRef);
    let cand = null;
    try {
      cand = baseCandidate(data, lastEnd, 0, true, maxX, maxY);
      if (!cand) {
        for (let q = lastEnd + 2; q < Math.min(totalBits - 60, lastEnd + 2200); q++) {
          const c = baseCandidate(data, q, 0, true, maxX, maxY);
          if (c) { cand = c; break; }
        }
      }
    } catch {}
    if (!cand) break;
    const pref: Record<string, any> = parseCharacterPrefix(data, cand.start) || {};
    const def = charTables.chars[ref.dataRef];
    cand.refIndex = mci;
    cand.id = 1000000 + ids[mci];
    cand.dataRef = ref.dataRef;
    cand.brawlerIndex = ref.dataRef;
    cand.brawlerName = def?.name || cat.brawlerName || null;
    cand.catalogSkin = cat.catalogSkin;
    cand.kind = 'character';
    cand.dimension = cand.w2;
    cand.fade = cand.w4;
    cand.attachments = pref.attachments || [];
    cand.attachmentFlag = !!pref.attachmentFlag;
    cand.hasSkills = !!pref.hasSkills;
    cand.skills = pref.skills || [];
    cand.form = pref.form || 0;
    cand.flag55 = !!pref.flag55;
    cand.state = pref.form || 0;
    cand.headerEnd = pref.headerEnd || cand.baseEnd;
    cand.mapObjective = true;
    chars.push(cand);
    lastEnd = cand.headerEnd;
    if (def) {
      try {
        const probe = tryDecodeCharToBase(data, cand.start, def, false, cand, maxX, maxY, totalBits);
        if (probe && probe._endTarget > cand.start + 20) { cand._pre = probe; lastEnd = probe._endTarget; }
      } catch {}
    }
  }
  let cur = lastEnd;
  const hpMap = hpTable();
  for (let ci = 0; ci < chars.length; ci++) {
    const c = chars[ci];
    const start = c.start;
    const end = ci + 1 < chars.length ? chars[ci + 1].start : Math.min(totalBits, start + 600);
    const baseHp = hpMap[c.dataRef];
    const expectedMax = baseHp ? baseHp * 2 : null;
    let found = null;
    let equalFallback = null;
    for (let p = start; p < end - 20; p++) {
      const b1 = new BitReader(data, p);
      try {
        const hp = b1.positiveVInt(5);
        const maxHp = b1.positiveVInt(5);
        if (hp > 0 && hp <= maxHp && maxHp >= 500 && maxHp <= 30000 && maxHp % 100 === 0) {
          if (expectedMax && maxHp === expectedMax && hp === maxHp) { found = { hp, maxHp }; break; }
          if (!equalFallback && hp === maxHp) equalFallback = { hp, maxHp };
          if (!found) found = { hp, maxHp };
        }
      } catch {}
    }
    if (expectedMax && found && found.maxHp !== expectedMax) found = equalFallback || found;
    c.hp = found ? found.hp : 0;
    c.maxHp = found ? found.maxHp : expectedMax || 0;
    c.alive = c.hp > 0;
  }
  // ---- full v70 bodies (character tails + non-character objects) ----
  const nonCharObjs = objects.filter((o) => o.kind !== 'character');
  let nonCharChain = null;
  if (nonCharObjs.length) {
    const minStart = chars.length ? chars[chars.length - 1].start + 120 : bodyStart;
    const widths = [...new Set([width, mm && mm.width, 21, 33, 64].filter((w) => Number.isInteger(w) && w > 0))];
    try {
      nonCharChain = findNonCharChain(data, minStart, nonCharObjs, widths);
    } catch {}
  }
  const lastCharEnd = nonCharChain ? nonCharChain.start : totalBits;
  const tables = visionTables();
  let fullChars = 0;
  const refreshChar = (c) => {
    const b = baseCandidate(data, c.start, 0, true, maxX, maxY);
    const pr = parseCharacterPrefix(data, c.start);
    if (!b || !pr) return;
    c.skin = b.skin; c.x = b.x; c.y = b.y; c.z = b.z;
    c.ownerIndex = b.ownerIndex; c.team = b.ownerIndex >> 4; c.playerIndex = b.ownerIndex & 15;
    c.w2 = b.w2; c.w4 = b.w4; c.baseEnd = b.baseEnd;
    c.dimension = pr.dimension; c.fade = pr.fade;
    c.attachments = pr.attachments || []; c.attachmentFlag = !!pr.attachmentFlag;
    c.hasSkills = !!pr.hasSkills; c.skills = pr.skills || [];
    c.form = pr.form || 0; c.flag55 = !!pr.flag55; c.state = pr.form || 0;
    c.headerEnd = pr.headerEnd || b.baseEnd;
  };
  for (let ci = 0; ci < chars.length; ci++) {
    const c = chars[ci];
    if (ci > 0) refreshChar(c);
    const def = tables.chars[c.dataRef];
    if (!def) continue;
    let endTarget;
    const isOwn = c.id === ownId;
    let e = null;
    if (ci + 1 < chars.length && c._pre) {
      e = c._pre;
    } else if (ci + 1 < chars.length) {
      const center = chars[ci + 1].start;
      const cands = [center];
      for (let p = Math.max(c.start + 60, center - 24); p <= center + 24; p++) {
        if (p === center) continue;
        const b = baseCandidate(data, p, 0, true, maxX, maxY);
        if (b && b.ownerIndex !== c.ownerIndex) cands.push(p);
      }
      e = tryDecodeChar(data, c.start, cands, def, isOwn, {});
      if (!e) e = tryDecodeCharToBase(data, c.start, def, isOwn, c, maxX, maxY, totalBits);
    } else {
      e = tryDecodeChar(data, c.start, lastCharEnd, def, isOwn, {});
    }
    if (!e) continue;
    fullChars++;
    c.fullBody = true;
    c.bodyDecoded = true;
    c.hp = e.hp; c.maxHp = e.maxHp; c.alive = e.alive;
    c.ammo = e.ammo;
    c.weaponValue = e.weaponValue;
    c.skills = e.skillStates || [];
    c.buffs = e.buffs || { entries: [] };
    c.status = e.status;
    c.skillEntries = e.skillEntries;
    c.formIndex = e.formIndex;
    c.flag55 = e.flag55;
    c.bodyEnd = e.end;
    c.tail = {
      formRaw: e.formRaw, flag51: e.flag51, aimX: e.aimX, aimY: e.aimY,
      f274: e.f274, f2e4: e.f2e4, f2cc: e.f2cc, f365: e.f365, f240: e.f240,
      lifeTimeValue: e.lifeTimeValue, aliveFlags: e.aliveFlags, petFlag: e.petFlag,
      f248: e.f248, f2ec: e.f2ec, f464: e.f464, f468: e.f468, f2d0: e.f2d0,
      statusFlags: e.status, skillEntries: e.skillEntries, bodyDecoded: true,
    };
    if (isOwn) c.own = true;
  }
  const mapObjectiveBodies = chars.filter((c) => c.mapObjective && c.fullBody);
  const characters = chars.filter((c) => !c.mapObjective || c.fullBody);
  let own = characters.find((c) => c.id === ownId) || null;
  if (!own && !meta.spectator && PLAYER_COUNT > 0) {
    const prevOwn = meta.previous && meta.previous.own;
    if (prevOwn) {
      own = { ...prevOwn, alive: false, hp: 0, state: 0, deadThisFrame: true };
    } else if (ownId !== 0) {
      const p0 = players.find((p) => p.own) || players[0];
      own = {
        kind: 'character', id: ownId, ownerIndex: 0, team: 0, playerIndex: 0,
        x: 0, y: 0, z: 0, skin: -1, hp: 0, maxHp: 0, alive: false,
        superCharge: p0?.superCharge || 0, overcharge: p0?.overcharge || 0,
        state: 0, skills: [], form: 0, deadThisFrame: true, synthetic: true,
      };
    }
  }
  if (meta.strictV70 && !own && ownId !== 0 && !meta.allowMissingOwn && !(meta.previous && meta.previous.own)) {
    throw new Error('v70 own character missing');
  }
  const ownerSet = new Set(characters.map((c) => c.ownerIndex));
  for (const c of characters) {
    const slot = c.ownerIndex & 15;
    const p = players.find((pl) => pl.playerIndex === slot) || players[slot];
    if (p) {
      c.superCharge = p.superCharge || 0;
      c.overcharge = p.overcharge || 0;
      c.chargeType = p.chargeType || 0;
      c.playerAlive = !!p.alive;
      c.heroIndex = p.heroIndex || 0;
    }
  }
  const projectiles = [];
  const areaEffects = [];
  const items = [];
  const nonCharRefs = [];
  for (const obj of objects) {
    if (obj.kind === 'character') continue;
    nonCharRefs.push(obj);
    if (obj.kind === 'projectile') projectiles.push(obj);
    else if (obj.kind === 'areaEffect') areaEffects.push(obj);
    else if (obj.kind === 'item') items.push(obj);
  }
  let objectBases: Map<any, any> = new Map();
  if (characters.length) {
    const lastChar = characters[characters.length - 1];
    const mapH = mm && probe.useGrid ? mm.height : Math.max(rect[3] + 1, 33);
    try {
      objectBases = scanNonCharBases(data, refs, lastChar.start + 180, width, mapH, ownerSet);
    } catch {}
    const prevObjs: Map<any, any> = new Map(
      (((meta.previous && meta.previous.objects) || []) as any[]).map((o: any) => [o.id, o]),
    );
    for (let oi = 0; oi < refs.length; oi++) {
      const obj = objects[oi];
      if (obj.kind === 'character') continue;
      const list = objectBases.get(oi) || [];
      obj.bases = list.slice(0, 24);
      if (list.length) {
        let best = list[0];
        const prev = prevObjs.get(obj.id);
        if (prev && prev.kind === obj.kind) {
          const prevBases = Array.isArray(prev.bases) ? prev.bases : [];
          let matched = null;
          for (const c of list) {
            const key = `${c.x},${c.y},${c.z},${c.ownerIndex},${c.grid}`;
            if (
              prevBases.some((pb) => `${pb.x},${pb.y},${pb.z},${pb.ownerIndex},${pb.grid}` === key)
            ) { matched = c; break; }
          }
          if (!matched && Number.isFinite(prev.x)) {
            matched = list.find((c) => c.x === prev.x && c.y === prev.y) || null;
          }
          if (matched) best = matched;
        }
        Object.assign(obj, {
          x: best.x, y: best.y, z: best.z,
          ownerIndex: best.ownerIndex, team: best.team, playerIndex: best.playerIndex,
          dimension: best.dimension, fade: best.fade,
          attachments: best.attachments, grid: best.grid,
          baseStart: best.start, baseEnd: best.baseEnd, baseDecoded: true, bodyDecoded: false,
        });
      }
    }
  }
  if (nonCharChain) {
    let k = 0;
    for (const obj of objects) {
      if (obj.kind === 'character') continue;
      const item = nonCharChain.list[k++];
      if (!item) continue;
      const e = item.e;
      Object.assign(obj, {
        x: e.x, y: e.y, z: e.z, ownerIndex: e.ownerIndex, team: e.team,
        playerIndex: e.playerIndex, dimension: e.dimension, fade: e.fade,
        grid: !!e.grid, attachments: e.attachments, baseDecoded: true, bodyDecoded: true,
        body: e,
      });
      if (obj.kind === 'item') {
        obj.itemType = e.itemType; obj.itemName = e.itemName;
        obj.disappearingFlag = e.disappearingFlag;
      } else if (obj.kind === 'projectile') {
        obj.projectileName = e.projectileName;
      } else if (obj.kind === 'areaEffect') {
        obj.areaName = e.areaName; obj.areaType = e.areaType;
      }
    }
    for (const list of [projectiles, areaEffects, items]) {
      for (const obj of list) {
        if (!obj.bodyDecoded) continue;
        // keep entity-like top-level convenience fields
      }
    }
  }
  const world: Record<string, any> = {
    decoded: true,
    format: 'v70.877-full',
    tick: Number.isInteger(meta.tick) ? meta.tick : null,
    baseFrame: Number.isInteger(meta.baseFrame) ? meta.baseFrame : null,
    inputAck: Number.isInteger(meta.inputAck) ? meta.inputAck : null,
    ownId,
    secondId,
    headerFlag,
    headerExtra,
    own: own || characters[0] || null,
    players,
    entities: characters,
    characters,
    objects,
    projectiles,
    areaEffects,
    items,
    objectCount: oc,
    refs,
    ids,
    playerStatus,
    mode: {
      ...mode,
      modeId,
      modeVal: mode.modeVal ?? 0,
      winnerFlag: frameFlag135,
      winner: frameValue136,
      flags4: frameFlags137,
      o172, o173, o174, mapObjects05, mapRects139, effects, n139, n13b,
    },
    map: {
      x0: rect[0], y0: rect[1], x1: rect[2], y1: rect[3],
      width,
      height: mm && probe.useGrid ? mm.height : Math.max(rect[3] + 1, 33),
      rowWidth: rect[2] - rect[0] + 1,
      gridAvailable: !! (mm && probe.useGrid),
      tiles: tileFlags,
      rect,
      tileStart,
      tileFlagCount: tileCount,
      tileBits,
      tileSetIndices,
      tileFlagsUnknown,
    },
    objectives: objects.filter((o) => o.kind === 'character' && !brawlerOf(o.dataRef).brawlerName).map((o) => ({
      id: o.id, instance: o.instance, dataRef: o.dataRef,
      name: (charTables.chars[o.dataRef] && charTables.chars[o.dataRef].name) || null,
      kind: 'objective', mapObjective: true,
    })),
    killFeed: [],
    bodyStart,
    fullCharacterBodies: fullChars,
    nonCharChainStart: nonCharChain ? nonCharChain.start : null,
    nonCharChainEnd: nonCharChain ? nonCharChain.end : null,
    bitsUsed: cur,
    bitsTotal: totalBits,
    bytes: data.length,
    events: [],
  };
  world.events = diffWorld(meta.previous, world);
  for (const ev of world.events) ev.tick = world.tick;
  const trailingBits = Math.max(0, (data.length * 8) - cur);
  world.residual = {
    bitsUsed: cur,
    bitsTotal: data.length * 8,
    trailingBits,
    bodyStart,
    nonCharChainStart: world.nonCharChainStart,
    nonCharChainEnd: world.nonCharChainEnd,
    tileFlagsUnknown,
    mapObjects05: mapObjects05.length,
    mapRects139: mapRects139.length,
    effects: effects.length,
    playerStatus: playerStatus.filter((x) => Object.keys(x).length).length,
    nonCharChain: !!nonCharChain,
  };
  world.unknown = {
    modeIdKnown: Number.isInteger(meta.modeId) || !!(meta._v70Cfg),
    tileFlagsUnknown,
    playerStatusRaw: playerStatus,
    modeFields: { ...mode },
    o172, o173, o174,
    playerFlagsAbsent: players.map((p) => !!p.statusAbsent),
  };
  world.state = normalizeWorld(world);
  if (meta._v70Cfg) world._v70Cfg = meta._v70Cfg;
  return world;
}

function decode(data, meta: Record<string, any> = {}) {
  let v70Error = null;
  try {
    const world = decodeV70(data, meta);
    if (world && world.decoded && world.own && world.entities && world.entities.length) return world;
    v70Error = new Error('v70 returned incomplete world');
  } catch (e) {
    v70Error = e;
    if (meta && meta.strictV70) throw e;
  }
  try {
    return decodeLegacy(data, meta);
  } catch (e) {
    if (v70Error) e.message = `${e.message} [v70: ${v70Error.message}]`;
    throw e;
  }
}

module.exports = { BitReader, decode, decodeLegacy, decodeV70, decodeModeV70, diffWorld, normalizeWorld, parseNonCharBase, decodeCharacterTailV2, decodeItemBody, decodeAreaBody, decodeProjectileBody, decodeNonCharChain, visionTables, mapsGrids, mapGridByName, decodeWorld: decode, decodeVisionData: decode };
