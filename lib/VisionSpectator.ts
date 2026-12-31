export {};
// Spectator / Brawl TV world decoder for VisionUpdate (24109) v70.877 frames.
//
// The live spectator stream (24109 wrapper flag1=true, 10 players) is the same
// libg reader chain as a normal battle (fdcab4 header, fde688 players, fdcd08
// mode, fdf1bc tile/post/object list, fa59e0 Character::decode), but the battle
// context differs from ordinary play:
//   - no own player (header ownId/secondId = 0, every player block non-own);
//   - mode is Showdown (modeId sentinel 1): fdcd08 consumes 0 bits, fdeecc status
//     uses the default positiveVInt(3) width, and fdf1bc's optional field 0x174
//     (func 0x01109198 on battle+0x128) is NOT read;
//   - the map rectangle uses the <22-tile width branch (x 5 bits, y 6 bits) and
//     in observed Brawl TV frames is [0,0,16,61] (17x62 tiles, 1871 tile flag
//     bits in the 28.12.2026 capture);
//   - object data indices are table indices (f38c94/11027c0), so projectile /
//     area / item values can exceed 300 (e.g. 600, 964, 1013); character refs
//     stay <= ~50;
//   - Character base x/y use signed intValue(16) (slot 0x358 / 1100f9c) when the
//     brawler data entry selects the 0x0d special case (Roller in the captured
//     frame: skin 417, x 4612, y 17621), otherwise positiveInt(16) (slot 0x250).
//
// This module is intentionally standalone and does not modify BattleVision.js.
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
    if (this.pos >= this.max) throw new Error('bitstream truncated');
    const v = (this.data[this.pos >> 3] >> (this.pos & 7)) & 1;
    this.pos++;
    return v;
  }
  boolean() {
    return this.bit() === 1;
  }
  bits(count) {
    if (count < 0 || count > 31) throw new Error('bit width out of range');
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

function readDataRef(br) {
  if (!br.boolean()) return null;
  return br.positiveVInt(4);
}

// libg oftenZero readers emit compact single-bit 1 for zero (BitWriter). The
// 6/5-bit zero encoding is still valid positiveVInt(4/3), but on raw frames it
// caused false tile-count matches that landed inside the same object list by
// coincidence (N=1836 vs the real 1871). Require the canonical compact zero.
function oftenZeroStrict(br, lenBits) {
  if (br.boolean()) return 0;
  const v = br.positiveVInt(lenBits);
  if (v === 0) throw new Error('non-canonical zero');
  return v;
}

let _hpTable = null;
function hpTable() {
  if (_hpTable) return _hpTable;
  try {
    _hpTable = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'data', 'brawler-hp.json'), 'utf8'));
  } catch {
    _hpTable = {};
  }
  return _hpTable;
}
let _catalog = null;
function brawlerCatalog() {
  if (_catalog) return _catalog;
  try {
    const list = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'data', 'brawlers.json'), 'utf8'));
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

function decodeHeader(br) {
  const ownId = br.positiveInt(21);
  const secondId = br.positiveInt(21);
  const headerFlag = br.boolean();
  const header: Record<string, any> = { ownId, secondId, headerFlag, headerList: null, headerExtra: 0 };
  if (headerFlag) {
    const count = br.positiveInt(7);
    header.headerList = Array.from({ length: count }, () => br.positiveInt(7));
    if (br.boolean()) header.headerExtra = br.positiveInt(8);
  } else if (br.boolean()) {
    header.headerExtra = br.positiveInt(8);
  }
  return header;
}

function decodePlayerBlock(br, playerIndex, own, modeId) {
  const p: Record<string, any> = { own, playerIndex };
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
  p.alive = br.boolean();
  p.flag151 = br.boolean();
  p.c = br.boolean();
  if (!p.c) {
    p.b155 = br.boolean();
    if (p.b155) {
      p.i156 = br.intValue(6);
      p.i157 = br.intValue(6);
    }
  } else {
    p.p153 = br.positiveInt(17);
    p.p154 = br.positiveInt(4);
    p.b155 = br.boolean();
    if (p.b155) {
      p.i156 = br.intValue(6);
      p.i157 = br.intValue(6);
    }
  }
  p.b158 = br.boolean();
  if (p.b158) {
    p.p159 = br.positiveInt(5);
    if (p.p159) p.v159 = br.positiveVInt(4);
  }
  p.b15a = br.boolean();
  if (modeId === 0x4b) p.f15b = br.positiveInt(5);
  else if ([6, 0x43, 0x45, 0x48, 0x4b, 0x27, 0x22].includes(modeId)) p.f15b = br.positiveInt(4);
  if (modeId === 3) p.f15c = br.boolean();
  p.oz15d = br.oftenZero(3);
  p.b15e = br.boolean();
  p.b15f = br.boolean();
  p.b160 = br.boolean();
  if (p.b160) {
    p.i161 = br.intValue(5);
    p.p162 = br.positiveInt(14);
  }
  p.b163 = br.boolean();
  p.i164 = br.intValue(14);
  p.b165 = br.boolean();
  if (p.b165) p.p166 = br.positiveInt(20);
  p.acc20c = br.boolean();
  p.acc20d = br.boolean();
  if (p.acc20d) {
    const n = br.positiveInt(12);
    if (n > 256) throw new Error('bad player attachment count');
    p.accList = [];
    for (let i = 0; i < n; i++) p.accList.push(br.positiveInt(12));
  }
  p.b167 = br.boolean();
  if (p.b167) {
    const n = br.intValue(5);
    if (n < 0 || n > 32) throw new Error('bad player dataref list');
    p.refs167 = Array.from({ length: n }, () => readDataRef(br));
  }
  {
    const n = br.intValue(5);
    if (n < 0 || n > 32) throw new Error('bad player dataref list');
    p.refs16a = Array.from({ length: n }, () => readDataRef(br));
  }
  p.b16b = br.boolean();
  p.b16c = br.boolean();
  p.b16d = br.boolean();
  p.i16e = br.intValue(3);
  p.i16f = br.intValue(5);
  p.b170 = br.boolean();
  p.b171 = br.boolean();
  return p;
}

// Parse the post-tile part (map objects/effects, statuses, object refs/ids).
// Throws on invalid data so the tile-count scan can reject wrong offsets.
function parsePost(br, width, playerCount, modeId, opts: Record<string, any> = {}) {
  const strictZero = opts.strictZero !== false;
  const oz4 = () => (strictZero ? oftenZeroStrict(br, 4) : br.oftenZero(4));
  const oz3 = () => (strictZero ? oftenZeroStrict(br, 3) : br.oftenZero(3));
  const n05 = oz4();
  if (n05 > 200) throw new Error('bad map object count');
  const refWidth = width < 64 ? 12 : 14;
  const mapObjects05 = [];
  for (let i = 0; i < n05; i++) {
    const ref = br.positiveInt(refWidth);
    const type = br.positiveInt(6);
    const flag = br.boolean();
    const extra = (type & ~3) === 12 ? br.positiveInt(2) : null;
    mapObjects05.push({ ref, type, flag, extra });
  }
  const n139 = oz4();
  if (n139 > 200) throw new Error('bad map list 139');
  const coordBits139 = width < 64 ? 8 : 10;
  const mapRects139 = [];
  for (let i = 0; i < n139; i++)
    mapRects139.push([
      br.positiveInt(coordBits139),
      br.positiveInt(coordBits139),
      br.positiveInt(coordBits139),
      br.positiveInt(coordBits139),
    ]);
  const n13b = oz4();
  if (n13b > 200) throw new Error('bad map effects count');
  const fxBits = width < 64 ? 6 : 7;
  const effects = [];
  for (let i = 0; i < n13b; i++) {
    const x = br.positiveInt(fxBits);
    const y = br.positiveInt(fxBits);
    const kind = br.intValue(6);
    const fl = br.boolean();
    const dr = readDataRef(br);
    effects.push({ x, y, kind, fl, dr });
  }
  const o172 = oz4();
  const o173 = oz3();
  // Spectator Showdown battle context: fdf1bc skips tag 0x174 (battle+0x128 check false).
  let o174 = null;
  if (opts.field174 === true) o174 = oz4();
  let f175 = null;
  if (opts.field175) {
    const b = br.boolean();
    f175 = { flag: b, value: br.intValue(1) };
  }
  let f177 = null;
  if (opts.field177) f177 = [br.intValue(width < 64 ? 6 : 7), br.intValue(width < 64 ? 6 : 7)];
  let f1ba = null;
  if (opts.field1ba) f1ba = br.intValue(2);
  const playerStatus = [];
  for (let i = 0; i < playerCount; i++) {
    const st: Record<string, any> = {};
    if (br.boolean()) {
      if (modeId === 0xe) st.v193 = br.positiveInt(19);
      else if (modeId === 0xf) st.v193 = br.positiveInt(27);
      else if ([0x1c, 0x27, 0x40, 0x57, 0x58, 0x59].includes(modeId)) {
        st.v193 = br.positiveInt(4);
        st.v194 = br.positiveInt(13);
      } else if (modeId === 0x24) st.v193 = br.positiveInt(10);
      else if (modeId === 0x53) st.v193 = br.intValue(5);
      else st.v193 = br.positiveVInt(3);
    }
    if (br.boolean()) {
      const n = br.positiveInt(6);
      if (n > 63) throw new Error('bad status pair count');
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
  if (oc < 1 || oc > 120) throw new Error('bad object count');
  const refs = [];
  for (let i = 0; i < oc; i++) {
    const classIndex = br.intValue(2);
    const dataRef = br.positiveVInt(4);
    if (classIndex < 0 || classIndex > 3 || dataRef > 4095) throw new Error('bad object ref');
    refs.push({ classIndex, dataRef });
  }
  const ids = [];
  for (let i = 0; i < oc; i++) {
    const id = br.positiveVInt(5);
    if (id > 100000) throw new Error('bad object id');
    ids.push(id);
  }
  const tailFlag = br.boolean();
  const bodyStart = br.pos;
  return {
    n05, n139, n13b, mapObjects05, mapRects139, effects,
    o172, o173, o174, f175, f177, f1ba, playerStatus, oc, refs, ids, tailFlag, bodyStart,
  };
}

let _grids = null;
function mapsGrids() {
  if (_grids) return _grids;
  try {
    const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
    _grids = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'maps-grids.json.gz'))));
  } catch { _grids = {}; }
  return _grids;
}
function gridFromEntry(name: any, g: any) {
  const tiles: Record<string, any> = {};
  for (const [ch, fl] of Object.entries((g.t || {}) as Record<string, any>)) tiles[ch] = { destrOvertime: !!fl.d, blocksProjectiles: !!fl.b };
  return { name, width: g.w, height: g.h, grid: g.g, tiles };
}
function mapGridForMeta(meta) {
  if (!meta) return null;
  if (meta.mapName) {
    const g = mapsGrids()[meta.mapName];
    if (g) return gridFromEntry(meta.mapName, g);
  }
  if (Number.isInteger(meta.mapId)) {
    try {
      const fs = require('node:fs'), path = require('node:path');
      const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'maps.json'), 'utf8'));
      const e = list.find((m) => m.index === Number(meta.mapId));
      if (e && mapsGrids()[e.map]) return gridFromEntry(e.map, mapsGrids()[e.map]);
    } catch {}
  }
  return null;
}
function gridFlagCount(mm, rect) {
  if (!mm || !Array.isArray(mm.grid) || !mm.tiles) return null;
  const [x0, y0, x1, y1] = rect;
  if (x0 < 0 || y0 < 0 || x1 >= mm.width || y1 >= mm.height) return null;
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
let _rectGridCache = new Map();
function findGridForRect(rect, tileCount, meta) {
  const exact = mapGridForMeta(meta);
  if (exact && gridFlagCount(exact, rect) === tileCount) return exact;
  const cacheKey = `${rect.join(',')}:${tileCount}`;
  if (_rectGridCache.has(cacheKey)) return _rectGridCache.get(cacheKey);
  const needW = rect[2] + 1, needH = rect[3] + 1;
  const matches = [];
  for (const [name, g] of Object.entries(mapsGrids() as Record<string, any>)) {
    if (g.w < needW || g.h < needH) continue;
    const mm = gridFromEntry(name, g);
    if (gridFlagCount(mm, rect) === tileCount) {
      matches.push(mm);
      if (matches.length > 4) break;
    }
  }
  const found = matches.length ? matches[0] : null;
  if (_rectGridCache.size > 64) _rectGridCache.clear();
  _rectGridCache.set(cacheKey, found);
  return found;
}
function decodeTileFlags(data, tileStart, tileCount, rect, meta) {
  const bits = [];
  const br = new BitReader(data, tileStart);
  for (let i = 0; i < tileCount; i++) bits.push(br.bit());
  const mm = findGridForRect(rect, tileCount, meta);
  const flags = [];
  if (mm) {
    let k = 0;
    const [x0, y0, x1, y1] = rect;
    for (let y = y0; y <= y1; y++) {
      const row = mm.grid[y] || '';
      for (let x = x0; x <= x1; x++) {
        const t = mm.tiles[row[x]];
        if (t && t.destrOvertime) {
          if (bits[k]) flags.push({ x, y, type: 'destroyed' });
          k++;
        }
        if (t && t.blocksProjectiles) {
          if (bits[k]) flags.push({ x, y, type: 'blocksProjectiles' });
          k++;
        }
      }
    }
  } else {
    for (let i = 0; i < bits.length; i++) if (bits[i]) flags.push({ index: i, type: 'flag' });
  }
  return {
    tileBits: bits,
    tileFlags: flags,
    gridAvailable: !!mm,
    matchedMap: mm ? mm.name : null,
    grid: mm ? mm.grid.slice(rect[1], rect[3] + 1).map((row) => (row || '').slice(rect[0], rect[2] + 1)) : [],
  };
}

function parentOf(ref) {
  return {
    ...ref,
    dataClass: [16, 6, 17, 18][ref.classIndex] ?? ref.classIndex,
    kind: ['character', 'projectile', 'areaEffect', 'item'][ref.classIndex] ?? 'unknown',
  };
}

function tryBase(data, bitPos, signed, maxX, maxY) {
  const br = new BitReader(data, bitPos);
  try {
    const skinPresent = br.boolean();
    if (!skinPresent) return null;
    const skin = br.positiveVInt(4);
    if (skin > 4095) return null;
    const x = signed ? br.intValue(16) : br.positiveInt(16);
    const y = signed ? br.intValue(16) : br.positiveInt(16);
    const z = br.oftenZero(4);
    const ownerIndex = br.positiveVInt(3);
    const dimension = br.positiveInt(2);
    const fade = br.positiveInt(4);
    if (x < 0 || x > maxX || y < 0 || y > maxY) return null;
    if (z > 900 || ownerIndex > 255 || dimension > 1) return null;
    return {
      start: bitPos,
      skin,
      x,
      y,
      z,
      ownerIndex,
      team: ownerIndex >> 4,
      playerIndex: ownerIndex & 15,
      dimension,
      fade,
      signed,
      baseEnd: br.pos,
    };
  } catch {
    return null;
  }
}

function baseCandidateAt(data, bitPos, maxX, maxY) {
  // Prefer unsigned (normal live slot 0x250); signed is the special data-class
  // 0x0d branch (slot 0x358). Both are checked because the per-brawler data
  // table is not available to the headless client.
  const unsigned = tryBase(data, bitPos, false, maxX, maxY);
  const signed = tryBase(data, bitPos, true, maxX, maxY);
  if (unsigned && signed) {
    // Prefer the variant that keeps the position inside 300-unit tile space
    // (both may be in range after the signed reinterpretation; unsigned is the
    // common case and signed only selected when dataRef resolves to 0x0d).
    return unsigned;
  }
  return unsigned || signed;
}

function findStatusAt(data, start, end) {
  let best = null;
  const total = data.length * 8;
  const stop = Math.min(end, total - 10);
  for (let p = start; p < stop; p++) {
    const br = new BitReader(data, p);
    try {
      const hp = br.positiveVInt(5);
      const maxHp = br.positiveVInt(5);
      if (hp > 0 && hp <= maxHp && maxHp >= 500 && maxHp <= 40000 && maxHp % 100 === 0) {
        if (!best) best = { hp, maxHp, at: p };
        if (hp === maxHp) return { hp, maxHp, at: p };
      }
    } catch {}
  }
  return best;
}

function validatePostAt(data, postStart, width, playerCount, modeId, maxX, maxY, opts) {
  const br = new BitReader(data, postStart);
  try {
    const post = parsePost(br, width, playerCount, modeId, { ...opts, strictZero: opts.strictZero !== false });
    const chars = [];
    for (let i = 0; i < post.refs.length; i++) {
      if (post.refs[i].classIndex === 0) chars.push(i);
      else break;
    }
    if (chars.length < 1 || chars.length > 40) return null;
    if (chars.length > playerCount + 30) return null;
    // First character body begins right at bodyStart.
    const c0 = baseCandidateAt(data, post.bodyStart, maxX, maxY);
    if (!c0) return null;
    if (chars.length >= 2) {
      let second = null;
      for (let q = post.bodyStart + 70; q < Math.min(data.length * 8 - 60, post.bodyStart + 900); q++) {
        const c1 = baseCandidateAt(data, q, maxX, maxY);
        if (c1 && c1.ownerIndex !== c0.ownerIndex && (c1.x !== c0.x || c1.y !== c0.y)) {
          second = c1;
          break;
        }
      }
      if (!second) return null;
    }
    return { post, chars, c0 };
  } catch {
    return null;
  }
}

function findRectAndPost(data, rectStart, meta) {
  const playerCount = meta.playerCount ?? 10;
  const modeId = meta.modeId ?? 1;
  const opts = {
    field174: meta.field174 === true,
    field175: meta.field175 === true,
    field177: meta.field177 === true,
    field1ba: meta.field1ba === true,
  };
  const widthCandidates = Number.isInteger(meta.width) ? [meta.width] : [21, 33, 64];
  for (const strictZero of [true, false]) {
    const passOpts = { ...opts, strictZero };
    outer: for (const width of widthCandidates) {
      const xBits = width < 22 ? 5 : width < 64 ? 6 : 7;
      const yBits = width < 64 ? 6 : 7;
      const rb = new BitReader(data, rectStart);
      let rect;
      try {
        rect = [rb.positiveInt(xBits), rb.positiveInt(yBits), rb.positiveInt(xBits), rb.positiveInt(yBits)];
      } catch {
        continue;
      }
      if (rect[0] > rect[2] || rect[1] > rect[3] || rect[2] > 127 || rect[3] > 127) continue;
      const tileStart = rb.pos;
      const maxX = (rect[2] + 1) * 300 + 300;
      const maxY = (rect[3] + 1) * 300 + 300;
      const maxN = Math.min((rect[2] - rect[0] + 1) * (rect[3] - rect[1] + 1) * 2, 6000);
      for (let n = 0; n <= maxN; n++) {
        if (tileStart + n >= data.length * 8 - 60) break;
        const hit = validatePostAt(data, tileStart + n, width, playerCount, modeId, maxX, maxY, passOpts);
        if (hit) {
          return {
            width, xBits, yBits, rect, tileStart, tileCount: n,
            post: hit.post, charIndexes: hit.chars, maxX, maxY, opts: passOpts,
          };
        }
      }
    }
  }
  return null;
}

function scanCharacters(data, post, refs, charIndexes, maxX, maxY, totalBits) {
  const chars = [];
  let searchFrom = post.bodyStart;
  for (let ci = 0; ci < charIndexes.length; ci++) {
    const ref = refs[charIndexes[ci]];
    let start = null;
    let base = null;
    let hp = null;
    if (ci === 0) {
      base = baseCandidateAt(data, post.bodyStart, maxX, maxY);
      if (base) {
        start = post.bodyStart;
        hp = findStatusAt(data, base.baseEnd, Math.min(totalBits - 20, base.baseEnd + 130));
      }
    } else {
      const minPos = Math.max(searchFrom + 36, post.bodyStart + 70);
      // In the live v70 layout hp/maxHp sit ~55-75 bits after the character
      // base (and always < 200 bits). Requiring that pair rejects base-shaped
      // bit patterns inside the previous body without relying on Showdown
      // power-cube-modified max HP.
      for (let p = minPos; p < totalBits - 80; p++) {
        const cand = baseCandidateAt(data, p, maxX, maxY);
        if (!cand) continue;
        const status = findStatusAt(data, cand.baseEnd, Math.min(totalBits - 20, cand.baseEnd + 130));
        if (status && status.hp <= status.maxHp && status.maxHp >= 500) {
          base = cand;
          start = p;
          hp = status;
          break;
        }
      }
    }
    if (!base || start === null) break;
    const cat = brawlerOf(ref.dataRef);
    const ent = {
      ...base,
      kind: 'character',
      instance: post.ids[charIndexes[ci]],
      id: 1000000 + post.ids[charIndexes[ci]],
      refIndex: charIndexes[ci],
      dataRef: ref.dataRef,
      dataClass: 16,
      brawlerIndex: ref.dataRef,
      brawlerName: cat.brawlerName,
      catalogSkin: cat.catalogSkin,
      hp: hp ? hp.hp : 0,
      maxHp: hp ? hp.maxHp : 0,
      alive: hp ? hp.hp > 0 : true,
      form: 0,
      state: 0,
      skills: [],
      attachments: [],
    };
    chars.push(ent);
    searchFrom = hp ? hp.at : base.baseEnd;
  }
  return chars;
}

function diffWorld(prev, world) {
  const events = [];
  if (!prev || !prev.decoded) return events;
  const prevEnts: Map<any, any> = new Map(((prev.entities || []) as any[]).map((e: any) => [e.id, e]));
  for (const e of (world.entities || []) as any[]) {
    const old = prevEnts.get(e.id);
    if (!old) events.push({ type: 'spawn', id: e.id, kind: e.kind, x: e.x, y: e.y });
    else {
      if (old.x !== e.x || old.y !== e.y || old.z !== e.z)
        events.push({ type: 'move', id: e.id, from: [old.x, old.y, old.z], to: [e.x, e.y, e.z] });
      if (e.maxHp && old.maxHp && e.hp < old.hp)
        events.push({ type: 'damage', id: e.id, amount: old.hp - e.hp, hp: e.hp });
      if (old.alive && !e.alive) events.push({ type: 'death', id: e.id });
      if (!old.alive && e.alive) events.push({ type: 'revive', id: e.id, hp: e.hp });
    }
  }
  for (const [id, old] of prevEnts) {
    if (!(world.entities || []).some((e) => e.id === id))
      events.push({ type: 'despawn', id, kind: old.kind });
  }
  return events;
}

function decodeDirect(data, meta: Record<string, any> = {}) {
  if (!Buffer.isBuffer(data) || data.length < 64) throw new Error('short spectator body');
  const totalBits = data.length * 8;
  const br = new BitReader(data, 0);
  const header = decodeHeader(br);
  const playerCount = Number.isInteger(meta.playerCount) ? meta.playerCount : 10;
  const modeId = Number.isInteger(meta.modeId) ? meta.modeId : 1;
  const players = [];
  for (let pi = 0; pi < playerCount; pi++) players.push(decodePlayerBlock(br, pi, false, modeId));
  // fdcd08 for Showdown sentinel modeId 1 consumes no bits (verified by rect
  // alignment across every captured spectator frame).
  if (Number.isInteger(meta.modeSkipBits) && meta.modeSkipBits > 0)
    for (let i = 0; i < meta.modeSkipBits; i++) br.bit();
  const frameFlag135 = br.boolean();
  const frameValue136 = br.intValue(5);
  const frameFlags137 = [br.boolean(), br.boolean(), br.boolean(), br.boolean()];
  const rectStart = br.pos;
  const found = findRectAndPost(data, rectStart, meta);
  if (!found) throw new Error('spectator map rect/tile scan failed');
  const { width, rect, tileStart, tileCount, post, charIndexes, maxX, maxY } = found;
  const tileDecoded = decodeTileFlags(data, tileStart, tileCount, rect, meta);
  const objects = post.refs.map((r, i) => ({
    ...parentOf(r),
    instance: post.ids[i],
    id: ([1000000, 2000000, 3000000, 4000000][r.classIndex] ?? 1000000) + post.ids[i],
  }));
  const characters = scanCharacters(data, post, post.refs, charIndexes, maxX, maxY, totalBits);
  const projectiles = [];
  const areaEffects = [];
  const items = [];
  for (let i = 0; i < objects.length; i++) {
    if (objects[i].classIndex === 0) continue;
    const obj = objects[i];
    const entity: Record<string, any> = { ...obj, bodyDecoded: false };
    // Objects after characters are not decoded bit-exactly (bodies depend on
    // class data tables); expose metadata and refs.
    if (obj.kind === 'projectile') projectiles.push(entity);
    else if (obj.kind === 'areaEffect') areaEffects.push(entity);
    else if (obj.kind === 'item') items.push(entity);
  }
  const world = {
    decoded: true,
    format: 'v70.877-spectator',
    spectator: true,
    brawlTv: true,
    tick: Number.isInteger(meta.tick) ? meta.tick : null,
    inputAck: Number.isInteger(meta.inputAck) ? meta.inputAck : null,
    ownId: header.ownId,
    secondId: header.secondId,
    headerFlag: header.headerFlag,
    headerList: header.headerList,
    headerExtra: header.headerExtra,
    own: null,
    players,
    playerCount: players.length,
    playersDecoded: players.length,
    entities: characters,
    characters,
    objects,
    projectiles,
    areaEffects,
    items,
    objectCount: objects.length,
    refs: objects.map((o) => ({
      classIndex: o.classIndex,
      dataClass: o.dataClass,
      dataRef: o.dataRef,
      kind: o.kind,
    })),
    ids: post.ids,
    playerStatus: post.playerStatus,
    mode: {
      modeId,
      modeVal: 0,
      winnerFlag: frameFlag135,
      winner: frameValue136,
      flags4: frameFlags137,
      mapObjects05: post.mapObjects05,
      mapRects139: post.mapRects139,
      effects: post.effects,
      o172: post.o172,
      o173: post.o173,
      o174: post.o174,
    },
    map: {
      x0: rect[0], y0: rect[1], x1: rect[2], y1: rect[3],
      width: rect[2] - rect[0] + 1,
      height: rect[3] - rect[1] + 1,
      rowWidth: rect[2] - rect[0] + 1,
      rect,
      tileStart,
      tileFlagCount: tileCount,
      tileFlags: tileDecoded.tileFlags,
      tileBits: tileDecoded.tileBits,
      tileFlagsUnknown: false,
      gridAvailable: tileDecoded.gridAvailable,
      matchedMap: tileDecoded.matchedMap,
      grid: tileDecoded.grid,
      tileWidthCategory: width,
    },
    killFeed: [],
    bodyStart: post.bodyStart,
    bitsUsed: post.bodyStart,
    bitsTotal: totalBits,
    bytes: data.length,
    events: [],
  };
  world.events = diffWorld(meta.previous, world);
  return world;
}


let _preferredVariant = null;
function decode(data, meta: Record<string, any> = {}) {
  let firstError = null;
  try {
    const w = decodeDirect(data, meta);
    _preferredVariant = { playerCount: meta.playerCount, modeId: meta.modeId };
    return w;
  } catch (e) { firstError = e; }
  const variants = [];
  if (_preferredVariant) variants.push(_preferredVariant);
  variants.push(
    { playerCount: 10, modeId: 1 },
    { playerCount: 6, modeId: 0x4e },
    { playerCount: 6, modeId: 1 },
    { playerCount: 10, modeId: 0x4e },
    { playerCount: 8, modeId: 0x4e },
    { playerCount: 6, modeId: 6 },
    { playerCount: 10, modeId: 6 },
  );
  for (const v of variants) {
    try {
      const w = decodeDirect(data, { ...meta, playerCount: v.playerCount, modeId: v.modeId });
      _preferredVariant = v;
      return w;
    } catch {}
  }
  throw firstError || new Error('spectator decode failed');
}

module.exports = { decode, decodeDirect, decodeHeader, decodePlayerBlock, parsePost, baseCandidateAt, oftenZeroStrict, BitReader };
