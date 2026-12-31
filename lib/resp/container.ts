'use strict';
export {};

function readReader(buf) {
  let p = 0;
  const b = buf;
  const need = (n) => {
    if (p + n > b.length) throw new Error(`unexpected end at ${p}`);
  };
  const u8 = () => {
    need(1);
    return b[p++];
  };
  const u16 = () => {
    need(2);
    const v = b.readUInt16LE(p);
    p += 2;
    return v;
  };
  const u32 = () => {
    need(4);
    const v = b.readUInt32LE(p);
    p += 4;
    return v;
  };
  const u64 = () => {
    need(8);
    const v = b.readBigUInt64LE(p);
    p += 8;
    return v;
  };
  const dbl = () => {
    need(8);
    const v = b.readDoubleLE(p);
    p += 8;
    return v;
  };
  const raw = (n) => {
    need(n);
    const out = b.subarray(p, p + n);
    p += n;
    return out;
  };
  const leb = () => {
    let v = 0;
    let sh = 0;
    for (;;) {
      const c = u8();
      v += (c & 0x7f) * 2 ** sh;
      if (!(c & 0x80)) return v;
      sh += 7;
      if (sh > 49) throw new Error(`bad leb at ${p}`);
    }
  };
  const sleb = () => {
    let v = 0;
    let sh = 0;
    for (;;) {
      const c = u8();
      v += (c & 0x7f) * 2 ** sh;
      sh += 7;
      if (!(c & 0x80)) {
        if (c & 0x40) v -= 2 ** sh;
        return v;
      }
      if (sh > 49) throw new Error(`bad sleb at ${p}`);
    }
  };
  return {
    get p() {
      return p;
    },
    set p(v) {
      p = v;
    },
    u8,
    u16,
    u32,
    u64,
    dbl,
    raw,
    leb,
    sleb,
  };
}

function parseContainer(buf, tables: Record<string, any> = {}) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 0x4f) throw new Error('container too short');
  if (buf[0x4c] !== 2) throw new Error(`unsupported bytecode version ${buf[0x4c]}`);
  // 4..12 holds a 4-byte marker repeated twice; the literal value is bumped with
  // script revisions (07182096 -> 071823e5 in the Dec 2026 build).
  if (buf.subarray(4, 8).toString('hex') !== buf.subarray(8, 12).toString('hex'))
    throw new Error('bad container marker');

  const builtin = tables.builtin || [];
  const r = readReader(buf);
  r.p = 0x4d;
  const atomCount = r.leb();
  const atoms = [];
  for (let i = 0; i < atomCount; i++) {
    const lenWord = r.leb();
    const wide = lenWord & 1;
    const len = lenWord >>> 1;
    const bytes = r.raw(wide ? len * 2 : len);
    atoms.push(bytes.toString(wide ? 'utf16le' : 'latin1'));
  }

  const funcs = [];
  const funcIds = new Map();

  const resolveAtom = (rid) => {
    if (rid === 0) return null;
    if (rid < 228) {
      if (rid >= 1 && rid <= builtin.length) return builtin[rid - 1];
      return `<builtin${rid}>`;
    }
    const idx = rid - 228;
    if (idx >= 0 && idx < atoms.length) return atoms[idx];
    return `<badatom${rid}>`;
  };
  const readAtomRef = () => {
    const v = r.leb();
    if (v & 1) return `#int${v >>> 1}`;
    return resolveAtom(v >>> 1);
  };
  const readAtomIdx = () => {
    const v = r.leb();
    return v & 1 ? null : (v >>> 1);
  };
  const readString = () => {
    const lw = r.leb();
    const wide = lw & 1;
    const len = lw >>> 1;
    return r.raw(wide ? len * 2 : len).toString(wide ? 'utf16le' : 'latin1');
  };

  let depthGuard = 0;
  const readValue = () => {
    if (++depthGuard > 200) throw new Error('value nesting too deep');
    try {
      const tag = r.u8();
      if (tag === 1) return null;
      if (tag === 2) return { __undef__: true };
      if (tag === 3) return false;
      if (tag === 4) return true;
      if (tag === 5) return r.sleb();
      if (tag === 6) {
        const v = r.dbl();
        if (Number.isNaN(v)) return { __float__: 'NaN' };
        if (v === Infinity) return { __float__: 'Infinity' };
        if (v === -Infinity) return { __float__: '-Infinity' };
        return v;
      }
      if (tag === 7) return readString();
      if (tag === 8) {
        const n = r.leb();
        const out: Record<string, any> = {};
        for (let i = 0; i < n; i++) {
          const k = readAtomRef();
          out[k === null ? 'null' : String(k)] = readValue();
        }
        return out;
      }
      if (tag === 9) {
        const n = r.leb();
        const arr = [];
        for (let i = 0; i < n; i++) arr.push(readValue());
        return arr;
      }
      if (tag === 13) {
        const n = r.leb();
        const arr = [];
        for (let i = 0; i < n; i++) arr.push(readValue());
        readValue();
        return { __template__: arr };
      }
      if (tag === 14) return readFunction();
      if (tag === 15) return readModule();
      if (tag === 16 || tag === 17 || tag === 18) {
        const n = r.leb();
        const hex = tag === 17 ? r.raw(n).toString('hex') : null;
        return { __typed__: tag, n, hex };
      }
      if (tag === 19) return { __date__: readValue() };
      if (tag === 20) return { __objectvalue__: readValue() };
      throw new Error(`bad value tag ${tag} at ${r.p - 1}`);
    } finally {
      depthGuard--;
    }
  };

  const readFunction = () => {
    const off = r.p - 1;
    const f = {
      off,
      flags: r.u16(),
      js_mode: r.u8(),
      name: readAtomRef(),
      arg_count: r.leb(),
      var_count: r.leb(),
      defined_arg_count: r.leb(),
      stack_size: r.leb(),
      closure_var_count: r.leb(),
      cpool_count: r.leb(),
      bc_len: r.leb(),
      vardefs: [],
      closure_vars: [],
      cpool: [],
      bc: '',
    };
    const nv = r.leb();
    for (let i = 0; i < nv; i++) f.vardefs.push([readAtomRef(), r.leb(), r.leb(), r.u8()]);
    for (let i = 0; i < f.closure_var_count; i++) f.closure_vars.push([readAtomRef(), r.leb(), r.u8()]);
    f.bc = r.raw(f.bc_len).toString('hex');
    if (f.flags & (1 << 10)) {
      readAtomRef();
      r.leb();
      const p2l = r.leb();
      r.raw(p2l);
    }
    for (let i = 0; i < f.cpool_count; i++) f.cpool.push(readValue());
    funcs.push(f);
    return f;
  };

  const readModule = () => {
    const name = readAtomRef();
    const reqCount = r.leb();
    for (let i = 0; i < reqCount; i++) readAtomRef();
    const expCount = r.leb();
    for (let i = 0; i < expCount; i++) {
      const et = r.u8();
      r.leb();
      if (et !== 0) readAtomRef();
      readAtomRef();
    }
    const starCount = r.leb();
    for (let i = 0; i < starCount; i++) r.leb();
    const impCount = r.leb();
    for (let i = 0; i < impCount; i++) {
      r.leb();
      readAtomRef();
      r.leb();
    }
    r.leb();
    const tag = r.u8();
    if (tag !== 14) throw new Error(`expected function tag, got ${tag}`);
    const fn = readFunction();
    return { module: name, func: fn };
  };

  const root = readValue();
  if (root === null || typeof root !== 'object' || !root.func) throw new Error('module root missing');
  if (r.p !== buf.length) throw new Error(`trailing bytes: parsed ${r.p} of ${buf.length}`);

  funcs.forEach((f, idx) => funcIds.set(f, idx));
  const convert = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (v.__isFunc) return { __func__: funcIds.get(v) };
    if (Array.isArray(v)) return v.map(convert);
    if (v.__typed__ !== undefined) return { __typed__: v.__typed__, n: v.n, hex: v.hex };
    if (v.__template__ !== undefined) return { __template__: v.__template__.map(convert) };
    if (v.__date__ !== undefined) return { __date__: convert(v.__date__) };
    if (v.__objectvalue__ !== undefined) return { __objectvalue__: convert(v.__objectvalue__) };
    if (v.__undef__ !== undefined) return { __undef__: true };
    if (v.__float__ !== undefined) return { __float__: v.__float__ };
    const out: Record<string, any> = {};
    for (const k of Object.keys(v)) out[k] = convert(v[k]);
    return out;
  };
  // Mark function values before conversion; Function records are also in funcs.
  const markFuncs = (v) => {
    if (!v || typeof v !== 'object') return;
    if (funcIds.has(v)) {
      v.__isFunc = true;
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) markFuncs(x);
      return;
    }
    for (const k of Object.keys(v)) markFuncs(v[k]);
  };
  for (const f of funcs) {
    for (const cp of f.cpool) markFuncs(cp);
  }
  const rootIdx = funcIds.get(root.func);
  const outFuncs = funcs.map((f) => ({
    off: f.off,
    flags: f.flags,
    js_mode: f.js_mode,
    name: f.name,
    arg_count: f.arg_count,
    var_count: f.var_count,
    defined_arg_count: f.defined_arg_count,
    stack_size: f.stack_size,
    closure_var_count: f.closure_var_count,
    cpool_count: f.cpool_count,
    bc_len: f.bc_len,
    bc: f.bc,
    vardefs: f.vardefs,
    closure_vars: f.closure_vars,
    cpool: f.cpool.map(convert),
  }));

  return {
    version: 2,
    atoms,
    builtin: tables.builtin ? tables.builtin.slice() : undefined,
    opc: tables.opc ? tables.opc.map((x) => x.slice()) : undefined,
    funcs: outFuncs,
    root: rootIdx,
    module: root.module,
  };
}

function normalizeDecoded(blob) {
  const out = Buffer.from(blob);
  if (out.length >= 4) out.fill(0, 0, 4);
  return out;
}

function hashDecoded(blob) {
  return require('crypto').createHash('sha256').update(normalizeDecoded(blob)).digest('hex');
}

module.exports = { parseContainer, normalizeDecoded, hashDecoded };
