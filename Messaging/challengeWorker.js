// Disposable worker for 20108 `executeCode` (Wildcat challenge).
// Runs the server-supplied code string inside a fresh `node:vm` context with no Node
// globals (require/process/Buffer/fs/module/global) and only the stub `this.api`
// surface expected by the real script: { bindings, libg, libc, send }.
// The worker itself never touches the network; api.send results are collected in a
// sandbox-local array and posted back to the parent for 10321 framing.
// Real libg bytes are exposed to the sandbox only through bounded numeric readers, and
// `NativeFunction` emulates simple ARM64 leaf functions (e.g. libg+0xbc050c:
//   mov w0, #0x2774 ; ret -> 10100) by decoding libg.so instructions from those bytes.
const fs = require('node:fs');
const zlib = require('node:zlib');
const vm = require('node:vm');
const { parentPort, workerData } = require('node:worker_threads');

const EXEC_TIMEOUT_MS = 1000;
const LIBG_SIZE = 0x1570000;
const code = String(workerData && workerData.code != null ? workerData.code : '');

const BOOTSTRAP = `
  globalThis.__outbox = [];
  // Atomics.wait can block a thread outside the vm timeout; SharedArrayBuffer has no use here.
  globalThis.Atomics = undefined;
  globalThis.SharedArrayBuffer = undefined;
  globalThis.WebAssembly = undefined;
  // QuickJS/Wildcat exposes console; keep it inert and context-local (no host I/O).
  globalThis.console = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
  // STUBS matching the real Wildcat/Frida surface used by server-supplied code.
  (() => {
    const readLibgRaw = globalThis.__readLibg;
    const LIBG_BASE = 0x70000000;
    const LIBC_BASE = 0x74000000;
    const LIBG_SIZE = 0x1570000;
    const MASK64 = 0xffffffffffffffffn;
    const MASK32 = 0xffffffffn;

    const readBytes = (off, size) => {
      off = Number(off) || 0;
      size = Number(size) || 0;
      if (!(size > 0)) return new Uint8Array(0);
      if (off < 0) off = 0;
      const b = readLibgRaw(off, size | 0);
      return b || new Uint8Array(size);
    };
    const readWord = (off) => {
      off = Number(off) || 0;
      if (off < 0 || off + 4 > LIBG_SIZE) return 0;
      const b = readLibgRaw(off, 4);
      return ((b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0);
    };

    // Sparse scratch memory for Memory.alloc/write and non-libg modules.
    const scratch = new Map();
    const strings = new Map();
    let scratchNext = 0x71000000;
    const scratchAlloc = (size) => {
      const addr = scratchNext;
      scratchNext += Math.max(16, (Number(size) || 0) + 16);
      return addr;
    };
    const scratchReadByte = (addr) => {
      const v = scratch.get(addr);
      return v === undefined ? 0 : v & 0xff;
    };
    const readIntAt = (addr, size, signed) => {
      let val = 0n;
      for (let i = size - 1; i >= 0; i--) val = (val << 8n) | BigInt(scratchReadByte(addr + i));
      return signed
        ? Number(BigInt.asIntN(size * 8, val))
        : Number(BigInt.asUintN(size * 8, val));
    };
    const writeIntAt = (addr, size, value) => {
      let v = BigInt(typeof value === 'bigint' ? value : Math.trunc(Number(value) || 0)) & MASK64;
      for (let i = 0; i < size; i++) {
        scratch.set(addr + i, Number(v & 0xffn));
        v >>= 8n;
      }
    };

    const readMem = (mod, addr, relOff, size, signed) => {
      const abs = addr + Number(relOff || 0);
      const inLibg = abs >= LIBG_BASE && abs < LIBG_BASE + LIBG_SIZE;
      if (mod === 'libg.so' || (mod === null && inLibg)) {
        const rel = abs - LIBG_BASE;
        if (rel < 0 || rel >= LIBG_SIZE) return 0;
        if (size === 8) {
          const b = readBytes(rel, 8);
          let val = 0n;
          for (let i = 7; i >= 0; i--) val = (val << 8n) | BigInt(b[i] & 0xff);
          return signed ? Number(BigInt.asIntN(64, val)) : Number(BigInt.asUintN(64, val));
        }
        const b = readBytes(rel, size);
        let val = 0;
        for (let i = size - 1; i >= 0; i--) val = val * 256 + (b[i] & 0xff);
        if (signed && val >= 0x80000000 && size === 4) val -= 0x100000000;
        if (signed && val >= 0x8000 && size === 2) val -= 0x10000;
        if (signed && val >= 0x80 && size === 1) val -= 0x100;
        return val;
      }
      if (size === 8) return readIntAt(abs, 8, false);
      return readIntAt(abs, size, signed);
    };

    const makePointer = (address, mod) => {
      const addr = Number(address) || 0;
      const pointer = {
        valueOf() { return addr; },
        toString() { return '0x' + (addr >>> 0).toString(16); },
        toJSON() { return addr; },
        isNull() { return addr === 0; },
        equals(other) { return Number(other) === addr; },
        compare(other) { const o = Number(other); return addr < o ? -1 : addr > o ? 1 : 0; },
        add(delta) { return makePointer(addr + Number(delta || 0), mod); },
        sub(delta) { return makePointer(addr - Number(delta || 0), mod); },
        and(mask) { return makePointer(addr & Number(mask || 0), mod); },
        or(mask) { return makePointer(addr | Number(mask || 0), mod); },
        xor(mask) { return makePointer((addr ^ Number(mask || 0)) >>> 0, mod); },
        shl(n) { return makePointer(addr * Math.pow(2, Number(n) || 0), mod); },
        shr(n) { return makePointer(Math.floor(addr / Math.pow(2, Number(n) || 0)), mod); },
        isNullPointer() { return addr === 0; },
        readU8(off = 0) { return readMem(mod, addr, off, 1, false); },
        readS8(off = 0) { return readMem(mod, addr, off, 1, true); },
        readU16(off = 0) { return readMem(mod, addr, off, 2, false); },
        readS16(off = 0) { return readMem(mod, addr, off, 2, true); },
        readU32(off = 0) { return readMem(mod, addr, off, 4, false); },
        readS32(off = 0) { return readMem(mod, addr, off, 4, true); },
        readU64(off = 0) { return makePointer(readMem(mod, addr, off, 8, false), mod); },
        readS64(off = 0) { return makePointer(readMem(mod, addr, off, 8, true), mod); },
        readPointer(off = 0) { return makePointer((readMem(mod, addr, off, 8, false) & 0xffffffff) >>> 0, mod); },
        writeU8(off, value) { writeIntAt(addr + Number(off || 0), 1, value); return pointer; },
        writeU16(off, value) { writeIntAt(addr + Number(off || 0), 2, value); return pointer; },
        writeU32(off, value) { writeIntAt(addr + Number(off || 0), 4, value); return pointer; },
        writePointer(off, value) { writeIntAt(addr + Number(off || 0), 4, Number(value)); return pointer; },
        readUtf8String(off = 0, len) {
          const abs = addr + Number(off || 0);
          if (strings.has(abs)) return strings.get(abs);
          if (mod === 'libg.so') {
            const rel = abs - LIBG_BASE;
            if (rel < 0 || rel >= LIBG_SIZE) return '';
            const max = len === undefined ? 256 : Math.min(Number(len) || 0, 4096);
            const b = readBytes(rel, max);
            let out = '';
            for (let i = 0; i < b.length; i++) {
              const c = b[i] & 0xff;
              if (c === 0 && len === undefined) break;
              out += String.fromCharCode(c);
            }
            return out;
          }
          return '';
        },
        readByteArray(off = 0, len = 0) {
          const abs = addr + Number(off || 0);
          const n = Math.max(0, Math.min(Number(len) || 0, 4096));
          const arr = new Array(n);
          if (mod === 'libg.so' || (mod === null && abs >= LIBG_BASE && abs < LIBG_BASE + LIBG_SIZE)) {
            const rel = abs - LIBG_BASE;
            if (rel >= 0 && rel < LIBG_SIZE) {
              const b = readBytes(rel, n);
              for (let i = 0; i < n; i++) arr[i] = b[i] & 0xff;
              return arr;
            }
          }
          for (let i = 0; i < n; i++) arr[i] = readIntAt(abs + i, 1, false);
          return arr;
        },
      };
      return pointer;
    };

    const createModule = (name, baseAddr) => {
      const mod = {
        name,
        path: name,
        base: makePointer(baseAddr, name),
        size: name === 'libg.so' ? LIBG_SIZE : 0x100000,
        findExportByName: () => null,
        getExportByName: () => null,
        findExportByNameSync: () => null,
        getExportByNameSync: () => null,
        enumerateExports: () => [],
        enumerateSymbols: () => [],
        enumerateRanges: () => [],
        enumerateDependencies: () => [],
      };
      return mod;
    };

    const libg = createModule('libg.so', LIBG_BASE);
    const libc = createModule('libc.so', LIBC_BASE);

    // Wildcat/Frida helper: chooses the ARM64 value on armv8 and the ARMv7 value on armv7.
    // Our emulated module image is data/libg.so (ARM64), so always take the arm64 branch.
    const archSelect = (arm64Value, armv7Value) => arm64Value;

    const setReg = (x, rd, value, sf) => {
      if (rd === 31) return;
      x[rd] = sf ? (value & MASK64) : (value & MASK32);
    };
    const getReg = (x, rn, sf) => {
      if (rn === 31) return 0n;
      return sf ? x[rn] : (x[rn] & MASK32);
    };

    // Minimal ARM64 leaf-function emulator for NativeFunction: movz/movn/movk,
    // add/sub (imm and shifted reg), logical shifted reg, madd/msub, ret, hints.
    const emulateArm64 = (offset, args, retType, argTypes) => {
      const x = new Array(31).fill(0n);
      const types = Array.isArray(argTypes) ? argTypes : [];
      const vals = Array.isArray(args) ? args : [];
      for (let i = 0; i < Math.min(8, vals.length); i++) {
        const t = String(types[i] || '').toLowerCase();
        let v = vals[i];
        let bi;
        try {
          if (typeof v === 'bigint') bi = v;
          else if (typeof v === 'object' && v !== null) bi = BigInt(Math.trunc(Number(v)));
          else bi = BigInt(Math.trunc(Number(v) || 0));
        } catch { bi = 0n; }
        if (t === 'int' || t === 'int32' || t === 'uint' || t === 'uint32' || t === 'bool' || t === 'boolean') {
          bi = BigInt.asUintN(32, bi);
        } else {
          bi &= MASK64;
        }
        x[i] = bi;
      }
      let pc = Number(offset) || 0;
      let returned = false;
      for (let step = 0; step < 128; step++) {
        const inst = readWord(pc);
        if (inst === 0) break;
        if (inst === 0xd65f03c0 || (inst & 0xfffffc1f) === 0xd65f0000) {
          returned = true;
          break;
        }
        if ((inst & 0xffff0000) === 0xd5030000) { pc += 4; continue; } // nop/bti/hint/barrier

        // Wide immediate move: MOVZ/MOVN/MOVK (32/64-bit).
        if (((inst >>> 23) & 0x3f) === 0x25) {
          const sf = (inst >>> 31) & 1;
          const opc = (inst >>> 29) & 3;
          const hw = (inst >>> 21) & 3;
          const imm16 = (inst >>> 5) & 0xffff;
          const rd = inst & 31;
          const shift = BigInt(hw * 16);
          if (opc === 2) setReg(x, rd, BigInt(imm16) << shift, sf);
          else if (opc === 0) setReg(x, rd, ~(BigInt(imm16) << shift), sf);
          else if (opc === 3) {
            const cur = getReg(x, rd, sf);
            const mask = ~(0xffffn << shift) & (sf ? MASK64 : MASK32);
            setReg(x, rd, (cur & mask) | (BigInt(imm16) << shift), sf);
          } else break;
          pc += 4;
          continue;
        }

        // ADD/SUB immediate.
        if ((inst & 0x1f000000) === 0x11000000) {
          const sf = (inst >>> 31) & 1;
          const isSub = ((inst >>> 30) & 1) === 1;
          const sh = ((inst >>> 22) & 1) ? 12n : 0n;
          const imm = BigInt((inst >>> 10) & 0xfff) << sh;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          const a = getReg(x, rn, sf);
          setReg(x, rd, isSub ? a - imm : a + imm, sf);
          pc += 4;
          continue;
        }

        // ADD/SUB shifted register.
        if ((inst & 0x1f000000) === 0x0b000000) {
          const sf = (inst >>> 31) & 1;
          const isSub = ((inst >>> 30) & 1) === 1;
          const shiftType = (inst >>> 22) & 3;
          const rm = (inst >>> 16) & 31;
          const imm6 = (inst >>> 10) & 63;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          let b = getReg(x, rm, sf);
          if (shiftType === 0) b = b << BigInt(imm6);
          else if (shiftType === 1) b = b >> BigInt(imm6);
          else if (shiftType === 2) b = BigInt.asIntN(sf ? 64 : 32, b) >> BigInt(imm6);
          else break;
          const a = getReg(x, rn, sf);
          setReg(x, rd, isSub ? a - b : a + b, sf);
          pc += 4;
          continue;
        }

        // MADD/MSUB (covers MUL alias with Ra=31).
        if ((inst & 0x7f000000) === 0x1b000000) {
          const sf = (inst >>> 31) & 1;
          const rm = (inst >>> 16) & 31;
          const o0 = (inst >>> 15) & 1;
          const ra = (inst >>> 10) & 31;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          const prod = getReg(x, rn, sf) * getReg(x, rm, sf);
          const acc = getReg(x, ra, sf);
          setReg(x, rd, o0 ? acc - prod : acc + prod, sf);
          pc += 4;
          continue;
        }

        // Logical shifted register (AND/BIC/ORR/ORN/EOR/EON; covers MOV reg alias).
        if ((inst & 0x1f000000) === 0x0a000000) {
          const sf = (inst >>> 31) & 1;
          const opc = (inst >>> 29) & 3;
          const shiftType = (inst >>> 22) & 3;
          const invert = (inst >>> 21) & 1;
          const rm = (inst >>> 16) & 31;
          const imm6 = (inst >>> 10) & 63;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          const a = getReg(x, rn, sf);
          let b = getReg(x, rm, sf);
          if (shiftType === 0) b = b << BigInt(imm6);
          else if (shiftType === 1) b = b >> BigInt(imm6);
          else if (shiftType === 2) b = BigInt.asIntN(sf ? 64 : 32, b) >> BigInt(imm6);
          else break;
          if (invert) b = ~b;
          let res;
          if (opc === 0) res = a & b;
          else if (opc === 1) res = a | b;
          else if (opc === 2) res = a ^ b;
          else break;
          setReg(x, rd, res, sf);
          pc += 4;
          continue;
        }

        break; // unsupported instruction -> deterministic 0
      }
      if (!returned) return 0;
      const raw = x[0];
      const rt = String(retType || 'int').toLowerCase().replace(/\\s+/g, ' ');
      if (rt === 'void') return undefined;
      if (rt === 'int' || rt === 'int32' || rt === 'ssize_t') return Number(BigInt.asIntN(32, raw));
      if (rt === 'uint' || rt === 'uint32' || rt === 'size_t') return Number(BigInt.asUintN(32, raw));
      if (rt === 'bool' || rt === 'boolean') return Number(raw & 0xffn) ? 1 : 0;
      if (rt === 'int64' || rt === 'long') return Number(BigInt.asIntN(64, raw));
      if (rt.includes('double') || rt.includes('float')) return Number(raw);
      return Number(BigInt.asUintN(64, raw));
    };

    const nativeCall = (address, retType, argTypes, args) => {
      const abs = Number(address) || 0;
      if (abs >= LIBG_BASE && abs < LIBG_BASE + LIBG_SIZE) {
        return emulateArm64(abs - LIBG_BASE, args, retType, argTypes);
      }
      return 0; // unknown module/address: deterministic 0
    };

    function NativeFunction(addr, retType, argTypes, options) {
      const address = Number(addr) || 0;
      return function (...callArgs) {
        return nativeCall(address, retType, argTypes, callArgs);
      };
    }
    function NativeCallback() { return function () { return 0; }; }
    function NativePointer(value) { return makePointer(value, null); }
    NativePointer.prototype = {};

    const Process = {
      arch: 'arm64',
      platform: 'linux',
      pointerSize: 8,
      pageSize: 4096,
      id: 4242,
      getModuleByName: (n) => (n === 'libg.so' ? libg : n === 'libc.so' ? libc : null),
      findModuleByName: (n) => (n === 'libg.so' ? libg : n === 'libc.so' ? libc : null),
      enumerateModules: () => [libg, libc],
      findModuleByAddress: (a) => {
        const n = Number(a) || 0;
        return n >= LIBG_BASE && n < LIBG_BASE + LIBG_SIZE ? libg : null;
      },
      getModuleByAddress: (a) => Process.findModuleByAddress(a),
      findRangeByAddress: () => null,
      enumerateRanges: () => [],
      getCurrentThreadId: () => 1,
      enumerateThreads: () => [],
    };

    const Module = {
      load: () => null,
      findBaseAddress: () => null,
      getBaseAddress: () => null,
      findExportByName: () => null,
      getExportByName: () => null,
      enumerateImports: () => [],
      enumerateExports: () => [],
    };

    const Memory = {
      readU8: (p, off = 0) => readMem(null, Number(p) || 0, off, 1, false),
      readS8: (p, off = 0) => readMem(null, Number(p) || 0, off, 1, true),
      readU16: (p, off = 0) => readMem(null, Number(p) || 0, off, 2, false),
      readS16: (p, off = 0) => readMem(null, Number(p) || 0, off, 2, true),
      readU32: (p, off = 0) => readMem(null, Number(p) || 0, off, 4, false),
      readS32: (p, off = 0) => readMem(null, Number(p) || 0, off, 4, true),
      readPointer: (p, off = 0) => makePointer(readMem(null, Number(p) || 0, off, 8, false), null),
      readUtf8String: (p) => {
        const abs = Number(p) || 0;
        return strings.has(abs) ? strings.get(abs) : '';
      },
      writeU8: (p, v) => { writeIntAt(Number(p) || 0, 1, v); },
      writeU16: (p, v) => { writeIntAt(Number(p) || 0, 2, v); },
      writeU32: (p, v) => { writeIntAt(Number(p) || 0, 4, v); },
      writePointer: (p, v) => { writeIntAt(Number(p) || 0, 8, Number(v)); },
      alloc: (size) => makePointer(scratchAlloc(size), null),
      allocUtf8String: (str) => {
        const addr = scratchAlloc(String(str).length + 1);
        strings.set(addr, String(str));
        return makePointer(addr, null);
      },
      protect: () => true,
      patchCode: () => true,
      scan: () => [],
      freeze: () => {},
    };

    const Interceptor = {
      attach: () => ({ detach() {} }),
      replace: () => ({ detach() {} }),
      replaceFast: () => ({ detach() {} }),
      revert: () => {},
      flush: () => {},
    };

    const bindings = {};
    const send = (value) => { globalThis.__outbox.push(String(value)); };
    const api = { bindings, libg, libc, send };

    globalThis.__api = api;
    globalThis.NativeFunction = NativeFunction;
    globalThis.NativeCallback = NativeCallback;
    globalThis.NativePointer = NativePointer;
    globalThis.Process = Process;
    globalThis.Module = Module;
    globalThis.Memory = Memory;
    globalThis.Interceptor = Interceptor;
    globalThis.$armv8_armv7 = archSelect;
    globalThis.$bindings = () => bindings;
    // Drop the host reader after it is captured by the sandbox closures.
    try { delete globalThis.__readLibg; } catch {}
  })();
`;

// libg.so PT_LOAD segments are not all identity-mapped above the first segment, and the
// image has a runtime-initialized .bss whose small-integer globals the server challenge
// code reads via `libg.base.add(off).readU32()`. Load the ELF once, translate RVA through
// PT_LOAD headers, and overlay deterministic BSS values captured from real v70.877 dumps.
function buildLibgReader(libgPath, bssPath) {
  // Do not read the whole 22 MB libg.so into the worker heap: keep an fd and read
  // only the small ranges the challenge code actually probes (page cache is shared
  // by the OS). The worker still answers reads at any RVA through PT_LOAD headers.
  let fd = null;
  let fileSize = 0;
  try {
    if (libgPath && fs.existsSync(libgPath)) {
      fd = fs.openSync(libgPath, 'r');
      fileSize = fs.fstatSync(fd).size;
    }
  } catch {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    fd = null;
    fileSize = 0;
  }
  const cache = new Map();
  const CACHE_MAX_ENTRIES = 4096;
  const CACHE_MAX_LEN = 4096;
  const readFileBytes = (pos, len) => {
    const cacheable = len > 0 && len <= CACHE_MAX_LEN;
    const key = cacheable ? `${pos}:${len}` : null;
    if (key) {
      const hit = cache.get(key);
      if (hit) return hit;
    }
    const out = Buffer.alloc(len);
    if (fd === null || len <= 0 || pos < 0 || pos >= fileSize) return out;
    try {
      const want = Math.min(len, fileSize - pos);
      let done = 0;
      while (done < want) {
        const n = fs.readSync(fd, out, done, want - done, pos + done);
        if (!(n > 0)) break;
        done += n;
      }
    } catch {}
    if (key) {
      if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
      cache.set(key, out);
    }
    return out;
  };
  const segments = [];
  if (fd !== null && fileSize >= 64) {
    const ident = readFileBytes(0, 64);
    if (ident[0] === 0x7f && ident[1] === 0x45 && ident[2] === 0x4c && ident[3] === 0x46 && ident[4] === 2) {
      try {
        const phoff = Number(ident.readBigUInt64LE(32));
        const phentsize = ident.readUInt16LE(54);
        const phnum = ident.readUInt16LE(56);
        if (phentsize >= 56 && phnum > 0 && phnum < 256) {
          const table = readFileBytes(phoff, phentsize * phnum);
          for (let i = 0; i < phnum; i++) {
            const o = i * phentsize;
            if (o + 56 > table.length) break;
            if (table.readUInt32LE(o) !== 1) continue; // PT_LOAD
            const off = Number(table.readBigUInt64LE(o + 8));
            const vaddr = Number(table.readBigUInt64LE(o + 16));
            const filesz = Number(table.readBigUInt64LE(o + 32));
            if (filesz > 0 && off + filesz <= fileSize && vaddr + filesz <= LIBG_SIZE)
              segments.push({ off, vaddr, filesz });
          }
        }
      } catch {}
    }
  }
  if (!segments.length && fd !== null) {
    // Synthetic test stub / non-ELF fallback: file offset == RVA.
    segments.push({ off: 0, vaddr: 0, filesz: Math.min(fileSize, LIBG_SIZE) });
  }
  const overlay = new Map();
  try {
    if (bssPath && fs.existsSync(bssPath)) {
      const raw = zlib.gunzipSync(fs.readFileSync(bssPath));
      for (let i = 0; i + 8 <= raw.length; i += 8) {
        const off = raw.readUInt32LE(i);
        const val = raw.readUInt32LE(i + 4);
        if (off + 4 <= LIBG_SIZE && val !== 0) overlay.set(off, val);
      }
    }
  } catch {}
  const segmentForByte = (rva) => {
    for (const seg of segments) {
      if (rva >= seg.vaddr && rva < seg.vaddr + seg.filesz) return seg;
    }
    return null;
  };
  const readByteAt = (rva) => {
    if (rva < 0 || rva >= LIBG_SIZE) return 0;
    const seg = segmentForByte(rva);
    if (seg) {
      const b = readFileBytes(seg.off + rva - seg.vaddr, 1);
      return b[0];
    }
    const word = overlay.get(rva & ~3);
    if (word === undefined) return 0;
    return (word >>> ((rva & 3) * 8)) & 0xff;
  };
  const reader = (off, size) => {
    const start = Number(off) || 0;
    const len = Math.max(0, Math.floor(Number(size) || 0));
    if (!len) return Buffer.alloc(0);
    for (const seg of segments) {
      if (start >= seg.vaddr && start + len <= seg.vaddr + seg.filesz) {
        return readFileBytes(seg.off + start - seg.vaddr, len);
      }
    }
    const out = Buffer.alloc(len);
    for (let i = 0; i < len; i++) out[i] = readByteAt(start + i);
    return out;
  };
  reader.close = () => {
    cache.clear();
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
      fd = null;
    }
  };
  return reader;
}

function finish(message) {
  try {
    parentPort.postMessage(message);
  } catch {}
  try {
    parentPort.close();
  } catch {}
}

let reader = null;
let bootstrapScript = null;

function executeCode(request) {
  const code = String(request && request.code != null ? request.code : '');
  let context;
  try {
    context = vm.createContext(
      { __readLibg: reader },
      {
        name: 'challenge-20108',
        codeGeneration: { strings: true, wasm: false },
        // Run promise microtasks inside the timeout window as well.
        microtaskMode: 'afterEvaluate',
      },
    );
    if (!bootstrapScript) bootstrapScript = new vm.Script(BOOTSTRAP, { filename: 'challenge-bootstrap.js' });
    bootstrapScript.runInContext(context, { timeout: 200 });
  } catch (error) {
    return { ok: false, kind: 'execError', error: String((error && error.message) || error) };
  }

  // Mirrors fn191: new Function(task.code).call({ api: ctx }); ctx.send(JSON.stringify(result)).
  // Any throw inside the server code (or in JSON.stringify) suppresses the automatic reply.
  const script = `
    globalThis.__threw = null;
    globalThis.__outbox.length = 0;
    (function () {
      try {
        const result = new Function(${JSON.stringify(code)}).call({ api: globalThis.__api });
        globalThis.__outbox.push(JSON.stringify(result));
      } catch (error) {
        globalThis.__threw = String((error && error.message) || error);
      }
    })();
  `;

  try {
    vm.runInContext(script, context, { timeout: EXEC_TIMEOUT_MS });
  } catch (error) {
    const timedOut = error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    return { ok: false, kind: timedOut ? 'timeout' : 'execError', error: String((error && error.message) || error) };
  }

  let threw;
  try {
    threw = vm.runInContext('globalThis.__threw', context, { timeout: 100 });
  } catch (error) {
    return { ok: false, kind: 'execError', error: String((error && error.message) || error) };
  }
  if (threw) return { ok: false, kind: 'execError', error: String(threw) };

  let outbox;
  try {
    outbox = Array.from(vm.runInContext('globalThis.__outbox.slice()', context, { timeout: 100 }));
  } catch (error) {
    return { ok: false, kind: 'execError', error: String((error && error.message) || error) };
  }
  return { ok: true, outbox: outbox.map((item) => String(item)) };
}

function main() {
  if (workerData && workerData.persistent) {
    reader = buildLibgReader(workerData.libgPath, workerData.bssPath);
    parentPort.on('message', (message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'execute') {
        let result;
        try {
          result = executeCode(message);
        } catch (error) {
          result = { ok: false, kind: 'execError', error: String((error && error.message) || error) };
        }
        try {
          parentPort.postMessage({ id: message.id, ...result });
        } catch {}
      } else if (message.type === 'configure') {
        if (reader && typeof reader.close === 'function') reader.close();
        reader = buildLibgReader(message.libgPath, message.bssPath);
        try {
          parentPort.postMessage({ id: message.id, ok: true, configured: true });
        } catch {}
      }
    });
    return;
  }
  reader = buildLibgReader(workerData && workerData.libgPath, workerData && workerData.bssPath);
  finish(executeCode(workerData));
}

main();
