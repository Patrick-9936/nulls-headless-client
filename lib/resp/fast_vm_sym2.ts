// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
const { loadAsset, loadDynamicAsset } = require('./asset.js');
const { parseContainer, hashDecoded } = require('./container.js');

function _evalCode(src) {
  if (!src) return null;
  const mod = { exports: {} };
  new Function('module', 'exports', src)(mod, mod.exports);
  return mod.exports;
}

// Maps caller script data to the engine-prepared private copy of its functions.
const _PREPARED = new WeakMap();

function createEngine(input, options: Record<string, any> = {}) {
if (!input || !Array.isArray(input.funcs) || !Array.isArray(input.atoms) || !Array.isArray(input.opc))
  throw new Error('bad script data');
const atoms = input.atoms;
const builtin = input.builtin;
const opc = input.opc;

// ---- decode cpool values ----
function convVal(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(convVal);
  if ('__func__' in v) return { __funcId: v.__func__ };
  if ('__undef__' in v) return undefined;
  if ('__float__' in v) return v.__float__ === 'NaN' ? NaN : (v.__float__ === 'Infinity' ? Infinity : -Infinity);
  if ('__typed__' in v) return new Uint8Array(Buffer.from(v.hex || '', 'hex'));
  if ('__bytes__' in v) return Buffer.from(v.__bytes__, 'hex');
  const o: Record<string, any> = {};
  for (const k of Object.keys(v)) o[k] = convVal(v[k]);
  return o;
}
// Prepare private copies of the function records: loadAsset() caches one shared data
// object and script_watch/script_diff compare it with freshly parsed containers.
let funcs = _PREPARED.get(input);
if (!funcs) {
  funcs = new Array(input.funcs.length);
  for (let i = 0; i < input.funcs.length; i++) {
    const f = input.funcs[i];
    const g = { ...f, idx: i };
    if (g.buffer && !g.buf) { g.buf = g.buffer; delete g.buffer; }
    if (!g.buf) { g.buf = Buffer.from(g.bc, 'hex'); delete g.bc; }
    if (!g._cpoolReady) { g.cpool = g.cpool.map(convVal); g._cpoolReady = true; }
    funcs[i] = g;
  }
  _PREPARED.set(input, funcs);
}
const data = { ...input, funcs };

const UNINIT = Symbol('uninit');
let AOTFNS = null;
let FASTFNS = null;
const _W_CACHE = new Map();
function getAotWrapper(n) {
  let f = _W_CACHE.get(n);
  if (!f) {
    const params = Array.from({length: n}, (_, i) => 'a' + i).join(',');
    const extra = n ? ', ' + params : '';
    f = new Function('aot', 'meta', "'use strict'; return function(" + params + ") { return aot(meta, this, new.target" + extra + "); };");
    _W_CACHE.set(n, f);
  }
  return f;
}
const VM_META = new WeakMap();

function atomName(raw) {
  if (raw & 0x80000000) return raw & 0x7fffffff;
  if (raw === 0) return null;
  if (raw < 228) {
    if (raw >= 1 && raw <= builtin.length) return builtin[raw - 1];
    return '<builtin' + raw + '>';
  }
  const idx = raw - 228;
  if (idx >= 0 && idx < atoms.length) return atoms[idx];
  return '<badatom:' + raw + '>';
}
function propKey(raw) { return atomName(raw); }

// ---- frame / closure ----
const _ZERO_CACHE = new Map();
function makeClosure(fid, parent) {
  const def = funcs[fid];
  if (def.closure_vars.length === 0) {
    const z = _ZERO_CACHE.get(fid);
    if (z) return z;
  }
  const cells = [];
  for (let i = 0; i < def.closure_vars.length; i++) {
    const cv = def.closure_vars[i];
    const name = cv[0], vi = cv[1], flags = cv[2];
    const isLocal = flags & 1;
    const isArg = (flags >> 1) & 1;
    let cell;
    if (isLocal) {
      cell = isArg ? parent.args[vi] : parent.locals[vi];
    } else {
      cell = parent.closure[vi];
    }
    if (!cell) {
      throw new Error('bad closure capture fn=' + fid + ' cv#' + i + ' name=' + name + ' vi=' + vi + ' flags=' + flags + ' isLocal=' + isLocal + ' isArg=' + isArg);
    }
    cells.push(cell);
  }
  const meta = { fid, def, closure: cells };
  const factory = (FASTFNS && FASTFNS[fid]) || (AOTFNS ? AOTFNS.fns[fid] : null);
  let fn;
  if (factory) {
    fn = factory(meta);
  } else {
    fn = function (...argv) {
      const isNew = new.target !== undefined;
      return runFunction(meta, argv, this, isNew ? new.target : undefined);
    };
  }
  VM_META.set(fn, meta);
  if (def.closure_vars.length === 0) _ZERO_CACHE.set(fid, fn);
  return fn;
}

function makeFrame(def, closure, argv, thisVal, newTarget) {
  const args = [];
  for (let i = 0; i < def.arg_count; i++) args.push({ v: i < argv.length ? argv[i] : undefined });
  const locals = [];
  for (let i = 0; i < def.var_count; i++) locals.push({ v: undefined });
  return { def, closure, argv, args, locals, thisVal, newTarget, st: [], pc: 0 };
}

function runFunction(meta, argv, thisVal, newTarget) {
  const def = meta.def;
  if (def.flags & (1 << 3)) { /* derived ctor: TODO */ }
  const fr = makeFrame(def, meta.closure, argv, thisVal, newTarget);
  return runFrame(fr);
}

const callStack = [];

function runFrame(fr, opts) {
  const def = fr.def;
  const bc = def.buf;
  const st = fr.st;
  const args = fr.args;
  const locals = fr.locals;
  const closure = fr.closure;
  const strict = (def.js_mode & 1) !== 0;
  let pc = fr.pc;
  const stopPc = opts && opts.stopPc !== undefined ? opts.stopPc : -1;
  callStack.push({ fid: def.idx, off: def.off, pc: 0 });

  function push(v) { st.push(v); }
  function pop() { if (st.length === 0) throw new Error('stack underflow'); return st.pop(); }
  function getLocal(i) { return locals[i].v; }
  function setLocal(i, v) { locals[i].v = v; }
  function checkLocal(i) { const v = locals[i].v; if (v === UNINIT) throw new ReferenceError('uninitialized local ' + i); return v; }
  function getArg(i) { return i < args.length ? args[i].v : undefined; }
  function setArg(i, v) { while (args.length <= i) args.push({ v: undefined }); args[i].v = v; }
  function getRef(i) { return closure[i].v; }
  function checkRef(i) { const v = closure[i].v; if (v === UNINIT) throw new ReferenceError('uninitialized closure ' + i); return v; }
  function setRef(i, v) { closure[i].v = v; }
  function binary(fn) { const b = pop(); const a = pop(); push(fn(a, b)); }

  try {
    while (pc < bc.length) {
      if (pc === stopPc) { fr.pc = pc; return undefined; }
      const opAddr = pc;
      const op = bc[pc];
      const info = opc[op];
      if (!info) throw new Error('bad opcode ' + op + ' at ' + pc);
      const nm = info[0], sz = info[1], fmt = info[2];
      const as = pc + 1;
      pc += sz;
      callStack[callStack.length - 1].pc = opAddr;

      switch (nm) {
        case 'push_i32': push(bc.readInt32LE(as)); break;
        case 'push_const': { const idx = bc.readUInt32LE(as); push(def.cpool[idx]); break; }
        case 'push_const8': { const idx = bc[as]; push(def.cpool[idx]); break; }
        case 'fclosure': { const idx = bc.readUInt32LE(as); push(makeClosureFromCpool(def.cpool[idx], fr)); break; }
        case 'fclosure8': { const idx = bc[as]; push(makeClosureFromCpool(def.cpool[idx], fr)); break; }
        case 'push_atom_value': { const raw = bc.readUInt32LE(as); push(atomName(raw)); break; }
        case 'private_symbol': { const raw = bc.readUInt32LE(as); push(Symbol(atomName(raw))); break; }
        case 'undefined': push(undefined); break;
        case 'null': push(null); break;
        case 'push_false': push(false); break;
        case 'push_true': push(true); break;
        case 'push_this':
          if (strict) push(fr.thisVal);
          else if (fr.thisVal === null || fr.thisVal === undefined) push(globalThis);
          else push(Object(fr.thisVal));
          break;
        case 'object': push({}); break;
        case 'special_object': {
          const kind = bc[as];
          // OP_SPECIAL_OBJECT_ARGUMENTS=0, MAPPED=1, THIS_FUNC=2, NEW_TARGET=3, HOME_OBJECT=4, VAR_OBJECT=5, IMPORT_META=6
          if (kind === 0 || kind === 1) {
            const a = fr.argv.slice();
            // arguments object as array-like
            push(a);
          } else if (kind === 2) {
            // current function: not tracked; return null placeholder
            push(fr.fnObj || undefined);
          } else if (kind === 3) push(fr.newTarget);
          else if (kind === 4) push(undefined);
          else if (kind === 5) push(Object.create(null));
          else if (kind === 6) push({ url: 'file:///bs-new-epoch.js' });
          else throw new Error('special_object kind ' + kind);
          break;
        }
        case 'rest': {
          const first = bc.readUInt16LE(as);
          push(fr.argv.slice(first));
          break;
        }
        case 'drop': pop(); break;
        case 'nip': { const b = pop(); pop(); push(b); break; }
        case 'nip1': { const c = pop(); const b = pop(); pop(); push(b); push(c); break; }
        case 'dup': push(st[st.length - 1]); break;
        case 'dup1': { const b = pop(); const a = pop(); push(a); push(a); push(b); break; }
        case 'dup2': { const b = pop(); const a = pop(); push(a); push(b); push(a); push(b); break; }
        case 'dup3': { const c = pop(); const b = pop(); const a = pop(); push(a); push(b); push(c); push(a); push(b); push(c); break; }
        case 'insert2': { const a = pop(), b = pop(); push(a); push(b); push(a); break; }
        case 'insert3': { const a = pop(), b = pop(), c = pop(); push(a); push(c); push(b); push(a); break; }
        case 'insert4': { const a = pop(), b = pop(), c = pop(), d = pop(); push(a); push(d); push(c); push(b); push(a); break; }
        case 'perm3': { const b = pop(), a = pop(), o = pop(); push(a); push(o); push(b); break; }
        case 'perm4': { const b = pop(), a = pop(), p = pop(), o = pop(); push(a); push(o); push(p); push(b); break; }
        case 'perm5': { const b = pop(), a = pop(), p = pop(), o = pop(), t = pop(); push(a); push(t); push(o); push(p); push(b); break; }
        case 'swap': { const b = pop(), a = pop(); push(b); push(a); break; }
        case 'swap2': { const d = pop(), c = pop(), b = pop(), a = pop(); push(c); push(d); push(a); push(b); break; }
        case 'rot3l': { const b = pop(), a = pop(), x = pop(); push(a); push(b); push(x); break; }
        case 'rot3r': { const x = pop(), b = pop(), a = pop(); push(x); push(a); push(b); break; }
        case 'rot4l': { const c = pop(), b = pop(), a = pop(), x = pop(); push(a); push(b); push(c); push(x); break; }
        case 'rot5l': { const d = pop(), c = pop(), b = pop(), a = pop(), x = pop(); push(a); push(b); push(c); push(d); push(x); break; }
        case 'NEW1': { const b = pop(); pop(); push(b); break; } // behaves as nip in observed uses

        case 'call': case 'tail_call': {
          const argc = bc.readUInt16LE(as);
          const argv = st.splice(st.length - argc, argc);
          const func = pop();
          const r = callValue(func, undefined, argv);
          if (nm === 'tail_call') return r;
          push(r);
          break;
        }
        case 'call0': case 'call1': case 'call2': case 'call3': {
          const argc = op - 240; // compact 240=call0..243=call3
          const argv = st.splice(st.length - argc, argc);
          const func = pop();
          push(callValue(func, undefined, argv));
          break;
        }
        case 'call_method': case 'tail_call_method': {
          const argc = bc.readUInt16LE(as);
          const argv = st.splice(st.length - argc, argc);
          const func = pop();
          const thisArg = pop();
          const r = callValue(func, thisArg, argv);
          if (nm === 'tail_call_method') return r;
          push(r);
          break;
        }
        case 'call_constructor': {
          const argc = bc.readUInt16LE(as);
          const argv = st.splice(st.length - argc, argc);
          const newTarget = pop();
          const func = pop();
          push(constructValue(func, newTarget, argv));
          break;
        }
        case 'array_from': {
          const argc = bc.readUInt16LE(as);
          const argv = st.splice(st.length - argc, argc);
          push(argv);
          break;
        }
        case 'apply': {
          const magic = bc.readUInt16LE(as);
          const argArray = pop();
          const thisArg = pop();
          const func = pop();
          push(Reflect.apply(func, thisArg, Array.from(argArray || [])));
          break;
        }
        case 'return': return pop();
        case 'return_undef': return undefined;
        case 'return_async': return undefined;
        case 'check_ctor': break;
        case 'check_ctor_return': { /* derived ctor; minimal */ break; }
        case 'throw': throw pop();

        case 'get_var_undef': case 'get_var': {
          const raw = bc.readUInt32LE(as); const key = propKey(raw);
          if (key in globalThis) push(globalThis[key]);
          else if (nm === 'get_var_undef') push(undefined);
          else throw new ReferenceError(key + ' is not defined');
          break;
        }
        case 'put_var': case 'put_var_init': {
          const raw = bc.readUInt32LE(as); const key = propKey(raw);
          globalThis[key] = pop(); break;
        }
        case 'get_var_ref': push(getRef(bc.readUInt16LE(as))); break;
        case 'get_var_ref_check': push(checkRef(bc.readUInt16LE(as))); break;
        case 'put_var_ref': setRef(bc.readUInt16LE(as), pop()); break;
        case 'put_var_ref_check': { const i = bc.readUInt16LE(as); checkRef(i); setRef(i, pop()); break; }
        case 'put_var_ref_check_init': { const i = bc.readUInt16LE(as); if (closure[i].v !== UNINIT) throw new ReferenceError('already init'); setRef(i, pop()); break; }
        case 'set_var_ref': { const i = bc.readUInt16LE(as); setRef(i, st[st.length - 1]); break; }
        case 'get_var_ref0': push(getRef(0)); break;
        case 'get_var_ref1': push(getRef(1)); break;
        case 'get_var_ref2': push(getRef(2)); break;
        case 'get_var_ref3': push(getRef(3)); break;
        case 'put_var_ref0': setRef(0, pop()); break;
        case 'put_var_ref1': setRef(1, pop()); break;
        case 'put_var_ref2': setRef(2, pop()); break;
        case 'put_var_ref3': setRef(3, pop()); break;
        case 'set_var_ref0': setRef(0, st[st.length - 1]); break;
        case 'set_var_ref1': setRef(1, st[st.length - 1]); break;
        case 'set_var_ref2': setRef(2, st[st.length - 1]); break;
        case 'set_var_ref3': setRef(3, st[st.length - 1]); break;

        case 'get_loc': push(getLocal(bc.readUInt16LE(as))); break;
        case 'get_loc_check': push(checkLocal(bc.readUInt16LE(as))); break;
        case 'put_loc': setLocal(bc.readUInt16LE(as), pop()); break;
        case 'put_loc_check': { const i = bc.readUInt16LE(as); checkLocal(i); setLocal(i, pop()); break; }
        case 'put_loc_check_init': { const i = bc.readUInt16LE(as); if (locals[i].v !== UNINIT) throw new ReferenceError('already init loc'); setLocal(i, pop()); break; }
        case 'set_loc': { const i = bc.readUInt16LE(as); setLocal(i, st[st.length - 1]); break; }
        case 'set_loc_uninitialized': setLocal(bc.readUInt16LE(as), UNINIT); break;
        case 'close_loc': break;
        case 'get_loc8': push(getLocal(bc[as])); break;
        case 'put_loc8': setLocal(bc[as], pop()); break;
        case 'set_loc8': setLocal(bc[as], st[st.length - 1]); break;
        case 'get_loc0': push(getLocal(0)); break;
        case 'get_loc1': push(getLocal(1)); break;
        case 'get_loc2': push(getLocal(2)); break;
        case 'get_loc3': push(getLocal(3)); break;
        case 'put_loc0': setLocal(0, pop()); break;
        case 'put_loc1': setLocal(1, pop()); break;
        case 'put_loc2': setLocal(2, pop()); break;
        case 'put_loc3': setLocal(3, pop()); break;
        case 'set_loc0': setLocal(0, st[st.length - 1]); break;
        case 'set_loc1': setLocal(1, st[st.length - 1]); break;
        case 'set_loc2': setLocal(2, st[st.length - 1]); break;
        case 'set_loc3': setLocal(3, st[st.length - 1]); break;

        case 'get_arg': push(getArg(bc.readUInt16LE(as))); break;
        case 'put_arg': setArg(bc.readUInt16LE(as), pop()); break;
        case 'set_arg': { const i = bc.readUInt16LE(as); setArg(i, st[st.length - 1]); break; }
        case 'get_arg0': push(getArg(0)); break;
        case 'get_arg1': push(getArg(1)); break;
        case 'get_arg2': push(getArg(2)); break;
        case 'get_arg3': push(getArg(3)); break;
        case 'put_arg0': setArg(0, pop()); break;
        case 'put_arg1': setArg(1, pop()); break;
        case 'put_arg2': setArg(2, pop()); break;
        case 'put_arg3': setArg(3, pop()); break;
        case 'set_arg0': setArg(0, st[st.length - 1]); break;
        case 'set_arg1': setArg(1, st[st.length - 1]); break;
        case 'set_arg2': setArg(2, st[st.length - 1]); break;
        case 'set_arg3': setArg(3, st[st.length - 1]); break;

        case 'get_field': {
          const key = propKey(bc.readUInt32LE(as));
          const obj = pop();
          push(obj == null ? undefined : obj[key]);
          if (obj == null) throw new TypeError('cannot read property '+String(key)+' of '+obj);
          break;
        }
        case 'get_field2': {
          const key = propKey(bc.readUInt32LE(as));
          const obj = st[st.length - 1];
          if (obj == null) throw new TypeError('cannot read property '+String(key)+' of '+obj);
          push(obj[key]);
          break;
        }
        case 'put_field': {
          const key = propKey(bc.readUInt32LE(as));
          const val = pop(); const obj = pop();
          obj[key] = val;
          break;
        }
        case 'get_array_el': {
          const key = pop(); const obj = pop();
          push(obj == null ? undefined : obj[key]);
          if (obj == null) throw new TypeError('cannot read value of '+obj);
          break;
        }
        case 'get_array_el2': {
          const key = pop(); const obj = st[st.length - 1];
          push(obj[key]);
          break;
        }
        case 'put_array_el': {
          const val = pop(); const key = pop(); const obj = pop();
          obj[key] = val;
          break;
        }
        case 'define_field': {
          const key = propKey(bc.readUInt32LE(as));
          const val = pop(); const obj = st[st.length - 1];
          Object.defineProperty(obj, key, { value: val, writable: true, enumerable: true, configurable: true });
          break;
        }
        case 'define_array_el': {
          const val = pop(); const key = st[st.length - 1]; const obj = st[st.length - 2];
          Object.defineProperty(obj, key, { value: val, writable: true, enumerable: true, configurable: true });
          break;
        }
        case 'define_method': {
          const key = propKey(bc.readUInt32LE(as));
          const flags = bc[as + 4];
          const val = pop(); const obj = st[st.length - 1];
          const kind = flags & 3;
          const enumerable = (flags & 4) !== 0;
          const desc = { configurable: true, enumerable };
          if (kind === 0) { desc.value = val; desc.writable = true; }
          else if (kind === 1) desc.get = val;
          else desc.set = val;
          Object.defineProperty(obj, key, desc);
          break;
        }
        case 'define_class': {
          const raw = bc.readUInt32LE(as);
          const classFlags = bc[as + 4];
          const bfuncVal = pop();
          const parentClass = pop();
          const hasHeritage = (classFlags & 1) !== 0;
          let parentCtor, parentProto;
          if (hasHeritage) {
            if (parentClass === null) { parentCtor = Function.prototype; parentProto = null; }
            else { parentCtor = parentClass; parentProto = parentClass.prototype; }
          } else { parentCtor = Function.prototype; parentProto = Object.prototype; }
          const proto = Object.create(parentProto);
          const ctor = makeClosureFromCpool(bfuncVal, fr);
          Object.setPrototypeOf(ctor, parentCtor);
          try { Object.defineProperty(ctor, 'prototype', { value: proto, writable: true, enumerable: false, configurable: false }); } catch(e) { ctor.prototype = proto; }
          Object.defineProperty(proto, 'constructor', { value: ctor, writable: true, enumerable: false, configurable: true });
          push(ctor); push(proto);
          break;
        }
        case 'set_name': {
          const raw = bc.readUInt32LE(as);
          break;
        }
        case 'set_home_object': break;
        case 'append': {
          const enumobj = pop();
          const pos = pop();
          const arr = st[st.length - 1];
          let p = pos;
          for (const v of enumobj) arr[p++] = v;
          push(p);
          break;
        }
        case 'copy_data_properties': {
          const mask = bc[as];
          const top = st.length - 1;
          const target = st[top - (mask & 3)];
          const source = st[top - ((mask >> 2) & 7)];
          const exclude = st[top - ((mask >> 5) & 7)];
          if (source !== null && (typeof source === 'object' || typeof source === 'function')) {
            for (const k of Reflect.ownKeys(source)) {
              const d = Object.getOwnPropertyDescriptor(source, k);
              if (!d || !d.enumerable) continue;
              if (exclude !== null && (typeof exclude === 'object' || typeof exclude === 'function')) {
                if (Object.prototype.hasOwnProperty.call(exclude, k)) continue;
              }
              const val = source[k];
              Object.defineProperty(target, k, { value: val, writable: true, enumerable: true, configurable: true });
            }
          }
          break;
        }
        case 'get_private_field': {
          const name = pop(); const obj = pop();
          if (typeof name !== 'symbol') throw new TypeError('not a symbol');
          const d = Object.getOwnPropertyDescriptor(obj, name);
          if (!d) throw new TypeError('private field does not exist');
          push(d.value);
          break;
        }
        case 'put_private_field': {
          const name = pop(); const val = pop(); const obj = pop();
          if (!Object.prototype.hasOwnProperty.call(obj, name)) throw new TypeError('private field does not exist');
          Object.defineProperty(obj, name, { value: val, writable: true, enumerable: true, configurable: true });
          break;
        }
        case 'define_private_field': {
          const val = pop(); const name = pop(); const obj = st[st.length - 1];
          if (Object.prototype.hasOwnProperty.call(obj, name)) throw new TypeError('private field already exists');
          Object.defineProperty(obj, name, { value: val, writable: true, enumerable: true, configurable: true });
          break;
        }
        case 'set_proto': { const proto = pop(); const obj = st[st.length-1]; if (proto === null || typeof proto === 'object' || typeof proto === 'function') Object.setPrototypeOf(obj, proto); break; }
        case 'to_object': { const v = pop(); if (v === null || v === undefined) throw new TypeError('cannot convert to object'); push(Object(v)); break; }
        case 'to_propkey2': break;
        case 'get_length': { const v = pop(); push(v == null ? (()=>{throw new TypeError('no length')})() : v.length); break; }
        case 'make_loc_ref':
        case 'make_arg_ref':
        case 'make_var_ref_ref': {
          // u32 atom, u16 idx -> push a var-ref object and its atom name
          const name = atomName(bc.readUInt32LE(as));
          const idx = bc.readUInt16LE(as + 4);
          const cell = nm === 'make_loc_ref' ? locals[idx] : nm === 'make_arg_ref' ? args[idx] : closure[idx];
          const obj: Record<string, any> = {};
          Object.defineProperty(obj, name, {
            get() { return cell ? cell.v : undefined; },
            set(v) { if (cell) cell.v = v; },
            enumerable: true,
            configurable: true,
          });
          push(obj);
          push(name);
          break;
        }
        case 'make_var_ref': {
          const name = atomName(bc.readUInt32LE(as));
          push(globalThis);
          push(name);
          break;
        }
        case 'get_ref_value': {
          const name = pop();
          const obj = pop();
          if (obj === undefined || obj === null) throw new ReferenceError(name + ' is not defined');
          push(obj[name]);
          break;
        }
        case 'put_ref_value': {
          const val = pop();
          const name = pop();
          const obj = pop();
          if (obj === undefined || obj === null) throw new ReferenceError(name + ' is not defined');
          obj[name] = val;
          break;
        }

        case 'for_of_start': {
          const iterable = pop();
          if (iterable === null || iterable === undefined) throw new TypeError('not iterable');
          const iter = iterable[Symbol.iterator]();
          push(iter);            // iter_obj
          push(iter.next);       // next method
          push({ __catch: true }); // catch offset placeholder
          break;
        }
        case 'for_of_next': {
          const b = bc[as];
          const offset = -3 - b;
          const sp = st.length;
          const iter = st[sp + offset];
          const next = st[sp + offset + 1];
          let value = undefined, done = true;
          if (iter !== undefined) {
            const res = next.call(iter);
            if (res === null || (typeof res !== 'object' && typeof res !== 'function')) throw new TypeError('iterator result not object');
            done = !!res.done;
            value = done ? undefined : res.value;
            if (done) st[sp + offset] = undefined;
          }
          push(value); push(!!done);
          break;
        }
        case 'iterator_close': {
          const catchOff = pop();
          const next = pop();
          const iter = pop();
          if (iter !== undefined && iter !== null) {
            const ret = iter['return'];
            if (typeof ret === 'function') ret.call(iter);
          }
          break;
        }
        case 'for_in_start': throw new Error('for_in_start unimplemented');
        case 'for_in_next': throw new Error('for_in_next unimplemented');

        case 'if_false': { const off = bc.readInt32LE(as); const cond = pop(); if (!cond) pc = as + off; break; }
        case 'if_true': { const off = bc.readInt32LE(as); const cond = pop(); if (cond) pc = as + off; break; }
        case 'goto': { const off = bc.readInt32LE(as); pc = as + off; break; }
        case 'if_false8': { const off = bc.readInt8(as); const cond = pop(); if (!cond) pc = as + off; break; }
        case 'if_true8': { const off = bc.readInt8(as); const cond = pop(); if (cond) pc = as + off; break; }
        case 'goto8': { const off = bc.readInt8(as); pc = as + off; break; }
        case 'goto16': { const off = bc.readInt16LE(as); pc = as + off; break; }
        case 'nop': break;

        case 'push_minus1': push(-1); break;
        case 'push_0': push(0); break;
        case 'push_1': push(1); break;
        case 'push_2': push(2); break;
        case 'push_3': push(3); break;
        case 'push_4': push(4); break;
        case 'push_5': push(5); break;
        case 'push_6': push(6); break;
        case 'push_7': push(7); break;
        case 'push_i8': push(bc.readInt8(as)); break;
        case 'push_i16': push(bc.readInt16LE(as)); break;
        case 'push_empty_string': push(''); break;

        case 'neg': { const v = pop(); push(-Number(v)); break; }
        case 'plus': { const v = pop(); push(+v); break; }
        case 'inc': { const v = pop(); push(Number(v) + 1); break; }
        case 'dec': { const v = pop(); push(Number(v) - 1); break; }
        case 'post_inc': { const v = Number(pop()); push(v); push(v + 1); break; }
        case 'post_dec': { const v = Number(pop()); push(v); push(v - 1); break; }
        case 'inc_loc': { const i = bc[as]; locals[i].v = Number(locals[i].v) + 1; break; }
        case 'dec_loc': { const i = bc[as]; locals[i].v = Number(locals[i].v) - 1; break; }
        case 'add_loc': { const i = bc[as]; const v = pop(); locals[i].v = locals[i].v + v; break; }
        case 'not': { const v = pop(); push(~v); break; }
        case 'lnot': { const v = pop(); push(!v); break; }
        case 'typeof': { const v = pop(); push(typeof v); break; }
        case 'delete': { const key = pop(); const obj = pop(); try { delete obj[key]; } catch(e) {} push(true); break; }
        case 'delete_var': { const raw=bc.readUInt32LE(as); push(delete globalThis[propKey(raw)]); break; }
        case 'mul': binary((a,b)=>a*b); break;
        case 'div': binary((a,b)=>a/b); break;
        case 'mod': binary((a,b)=>a%b); break;
        case 'add': binary((a,b)=>a+b); break;
        case 'sub': binary((a,b)=>a-b); break;
        case 'pow': binary((a,b)=>a**b); break;
        case 'shl': binary((a,b)=>a<<b); break;
        case 'sar': binary((a,b)=>a>>b); break;
        case 'shr': binary((a,b)=>a>>>b); break;
        case 'lt': binary((a,b)=>a<b); break;
        case 'lte': binary((a,b)=>a<=b); break;
        case 'gt': binary((a,b)=>a>b); break;
        case 'gte': binary((a,b)=>a>=b); break;
        case 'eq': binary((a,b)=>a==b); break;
        case 'neq': binary((a,b)=>a!=b); break;
        case 'strict_eq': binary((a,b)=>a===b); break;
        case 'strict_neq': binary((a,b)=>a!==b); break;
        case 'and': binary((a,b)=>a&b); break;
        case 'xor': binary((a,b)=>a^b); break;
        case 'or': binary((a,b)=>a|b); break;
        case 'in': { const obj = pop(); const key = pop(); push(key in obj); break; }
        case 'instanceof': { const rhs = pop(); const lhs = pop(); push(lhs instanceof rhs); break; }
        case 'is_undefined_or_null': { const v = pop(); push(v === undefined || v === null); break; }
        case 'is_undefined': { const v = pop(); push(v === undefined); break; }
        case 'is_null': { const v = pop(); push(v === null); break; }
        case 'typeof_is_undefined': { const v = pop(); push(typeof v === 'undefined'); break; }
        case 'typeof_is_function': { const v = pop(); push(typeof v === 'function'); break; }

        default:
          throw new Error('unimplemented opcode ' + nm + ' (' + op + ') at fn ' + def.idx + ' pc 0x' + opAddr.toString(16));
      }
    }
    throw new Error('pc out of bounds fn ' + def.idx);
  } catch (e) {
    const cur = callStack[callStack.length - 1];
    if (e && !e.__vmtraced) {
      e.__vmtraced = true;
      e.message += ' [vm stack: ' + callStack.map(x => 'fn' + x.fid + '@0x' + x.pc.toString(16)).join(' <- ') + ']';
    }
    throw e;
  } finally {
    callStack.pop();
  }
}

function makeClosureFromCpool(cp, fr) {
  if (!cp || typeof cp !== 'object' || !('__funcId' in cp)) {
    throw new Error('fclosure on non-function cpool entry ' + JSON.stringify(cp));
  }
  const fn = makeClosure(cp.__funcId, fr);
  return fn;
}

function callValue(func, thisArg, argv) {
  if (typeof func !== 'function') {
    throw new TypeError('not a function: ' + String(func));
  }
  return Reflect.apply(func, thisArg, argv);
}
function constructValue(func, newTarget, argv) {
  if (typeof func !== 'function') throw new TypeError('not a constructor: ' + String(func));
  let nt = newTarget;
  if (nt && typeof nt === 'object' && '__vmfunc' in nt) nt = nt.__vmfunc;
  try {
    return Reflect.construct(func, argv, nt && typeof nt === 'function' ? nt : func);
  } catch (e) {
    // fallback if newTarget is weird
    return Reflect.construct(func, argv);
  }
}

// ---- module setup ----
function computeRootStopPc(rootDef) {
  const bc = rootDef.buf;
  const ops = [];
  let p = 0;
  while (p < bc.length) {
    const info = opc[bc[p]];
    if (!info) break;
    ops.push({ p, nm: info[0] });
    p += info[1];
  }
  const calls = ops.filter((o) => o.nm === 'call0');
  if (calls.length >= 2) {
    const target = calls[calls.length - 2].p;
    const idx = ops.findIndex((o) => o.p === target);
    return idx > 0 ? ops[idx - 1].p : target;
  }
  return bc.length;
}
const ROOT_STOP_PC = computeRootStopPc(funcs[data.root]);

function createModule() {
  const ROOT_ID = data.root;
  const rootDef = funcs[ROOT_ID];
  const rootCells = [];
  for (let i = 0; i < rootDef.closure_vars.length; i++) rootCells.push({ v: UNINIT });
  globalThis.__ROOTCELLS = rootCells;
  const rootParent = { args: [], locals: [], closure: rootCells };
  const rootFrameBase = makeFrame(rootDef, rootCells, [], true, undefined);
  rootFrameBase.thisVal = true;
  rootFrameBase.args = [];
  runFrame(rootFrameBase);
  const rf = makeFrame(rootDef, rootCells, [], undefined, undefined);
  runFrame(rf, { stopPc: ROOT_STOP_PC });
  return { rootCells, rootDef, stopPc: ROOT_STOP_PC };
}

function _rootVarIndex(name, fallback) {
  const cv = funcs[data.root].closure_vars;
  for (const row of cv) if (row[0] === name) return row[1];
  return fallback;
}

function _findInitFid(stopPc) {
  const root = funcs[data.root];
  const bc = root.buf;
  const target = _rootVarIndex('la', -1);
  const ins = [];
  let p = 0;
  while (p < stopPc) {
    const info = opc[bc[p]];
    if (!info) break;
    const [nm, sz] = info;
    let arg = null;
    if (nm === 'fclosure' || nm === 'push_const') arg = bc.readUInt32LE(p + 1);
    else if (nm === 'fclosure8' || nm === 'push_const8') arg = bc[p + 1];
    else if (nm === 'put_var_ref') arg = bc.readUInt16LE(p + 1);
    ins.push({ p, nm, arg });
    p += sz;
  }
  if (target >= 0) {
    for (let i = ins.length - 1; i >= 0; i--) {
      const it = ins[i];
      if (it.p >= stopPc) continue;
      if (it.nm === 'put_var_ref' && it.arg === target) {
        for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
          const q = ins[j];
          if ((q.nm === 'fclosure' || q.nm === 'fclosure8') && q.arg !== null) {
            const cp = root.cpool[q.arg];
            if (cp && cp.__funcId !== undefined) return cp.__funcId;
          }
        }
      }
    }
  }
  return 520 < funcs.length ? 520 : null;
}

function initOracle() {
  const mod = createModule();
  const rc = mod.rootCells;
  const caIdx = _rootVarIndex('ca', 272);
  const oaIdx = _rootVarIndex('oa', 241);
  const initFid = _findInitFid(mod.stopPc);
  if (initFid !== null && funcs[initFid]) {
    makeClosure(initFid, { args: [], locals: [], closure: rc })();
  }
  const ca = rc[caIdx] && rc[caIdx].v;
  const oa = rc[oaIdx] && rc[oaIdx].v;
  if (typeof ca !== 'function' || typeof oa !== 'function') throw new Error('entry points unavailable');
  return { ca, oa, rootCells: rc };
}


// ---- AOT runtime ----
const RT = {
  UNINIT,
  throwRef(i) { throw new ReferenceError('uninitialized var/ref ' + i); },
  getVar(name) {
    if (name in globalThis) return globalThis[name];
    throw new ReferenceError(name + ' is not defined');
  },
  constructValue,
  makeClosureFromCpool,
  defineClass(bfuncVal, parentClass, fr, raw, classFlags) {
    const hasHeritage = (classFlags & 1) !== 0;
    let parentCtor, parentProto;
    if (hasHeritage) {
      if (parentClass === null) { parentCtor = Function.prototype; parentProto = null; }
      else { parentCtor = parentClass; parentProto = parentClass.prototype; }
    } else { parentCtor = Function.prototype; parentProto = Object.prototype; }
    const proto = Object.create(parentProto);
    const ctor = makeClosureFromCpool(bfuncVal, fr);
    Object.setPrototypeOf(ctor, parentCtor);
    try { Object.defineProperty(ctor, 'prototype', { value: proto, writable: true, enumerable: false, configurable: false }); } catch(e) { ctor.prototype = proto; }
    Object.defineProperty(proto, 'constructor', { value: ctor, writable: true, enumerable: false, configurable: true });
    return [ctor, proto];
  },
  copyDataProps(target, source, exclude) {
    if (source !== null && (typeof source === 'object' || typeof source === 'function')) {
      const ex = (exclude !== null && (typeof exclude === 'object' || typeof exclude === 'function')) ? exclude : null;
      for (const k in source) {
        if (!Object.prototype.hasOwnProperty.call(source, k)) continue;
        if (ex !== null && Object.prototype.hasOwnProperty.call(ex, k)) continue;
        target[k] = source[k];
      }
    }
  },
  getPrivate(obj, name) {
    if (typeof name !== 'symbol') throw new TypeError('not a symbol');
    const d = Object.getOwnPropertyDescriptor(obj, name);
    if (!d) throw new TypeError('private field does not exist');
    return d.value;
  },
  putPrivate(obj, name, val) {
    if (!Object.prototype.hasOwnProperty.call(obj, name)) throw new TypeError('private field does not exist');
    Object.defineProperty(obj, name, { value: val, writable: true, enumerable: true, configurable: true });
  },
  definePrivate(obj, name, val) {
    if (Object.prototype.hasOwnProperty.call(obj, name)) throw new TypeError('private field already exists');
    Object.defineProperty(obj, name, { value: val, writable: true, enumerable: true, configurable: true });
  },
  setProto(obj, proto) {
    if (proto === null || typeof proto === 'object' || typeof proto === 'function') Object.setPrototypeOf(obj, proto);
    return obj;
  },
  toObject(v) {
    if (v === null || v === undefined) throw new TypeError('cannot convert to object');
    return Object(v);
  },
  apply(func, thisArg, argArray) {
    return Reflect.apply(func, thisArg, Array.from(argArray || []));
  }
};
if (options.useAot) {
  if (options.aotSource) {
    globalThis.__AOT_RT = RT;
    const aot = _evalCode(options.aotSource);
    AOTFNS = aot && aot.fns ? aot : null;
    if (!AOTFNS) throw new Error('compiled code has no function table');
  }
  if (options.fastSource) FASTFNS = _evalCode(options.fastSource) || null;
}
return { data, funcs, atoms, builtin, opc, UNINIT, VM_META, makeClosure, makeFrame, runFrame, createModule, initOracle, atomName, callValue, constructValue, options };
}

function buildDefaultEngine() {
  const asset = loadAsset();
  const useAot = !!(asset.aotSource && asset.aotHash && asset.aotHash === asset.sourceHash);
  return createEngine(asset.data, {
    useAot,
    aotSource: useAot ? asset.aotSource : null,
    fastSource: useAot ? asset.fastSource : null,
    aotHash: asset.aotHash,
  });
}

function runBytecode(bytecode, options: Record<string, any> = {}) {
  const asset = loadAsset();
  const raw = Buffer.isBuffer(bytecode) ? bytecode : Buffer.from(bytecode);
  const data = parseContainer(raw, { builtin: asset.data.builtin, opc: asset.data.opc });
  const sourceHash = hashDecoded(raw);
  let aot = null;
  if (options.useAot !== false) {
    if (options.aotSource && (options.aotHash || sourceHash) === sourceHash) {
      aot = { aotSource: options.aotSource, fastSource: options.fastSource || null, aotHash: options.aotHash || sourceHash };
    } else if (sourceHash === asset.sourceHash && asset.aotSource && asset.aotHash === sourceHash) {
      aot = asset;
    } else if (options.dynamicAsset !== false) {
      try {
        const dynamic = loadDynamicAsset(sourceHash, options.dynamicAssetPath || undefined);
        if (dynamic && dynamic.aotSource && dynamic.aotHash === sourceHash) aot = dynamic;
      } catch {
        aot = null;
      }
    }
  }
  return createEngine(data, {
    useAot: !!aot,
    aotSource: aot ? aot.aotSource : null,
    fastSource: aot ? aot.fastSource : null,
    aotHash: aot ? aot.aotHash : null,
    sourceHash,
  });
}

const _defaultAsset = loadAsset();
const _defaultEngine = buildDefaultEngine();
module.exports = {
  ..._defaultEngine,
  createEngine,
  runBytecode,
  loadAsset,
  defaultEngine: _defaultEngine,
  defaultAsset: _defaultAsset,
};
