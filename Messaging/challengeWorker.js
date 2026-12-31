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
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const vm = require('node:vm');
const { parentPort, workerData } = require('node:worker_threads');

const EXEC_TIMEOUT_MS = 1000;
const LIBG_SIZE = 0x1570000;
const BSS_OVERLAY_FORMAT = 'nulls-libg-bss-v1';
const code = String(workerData && workerData.code != null ? workerData.code : '');

function notifyWarning(message) {
  try {
    parentPort.postMessage({ type: 'warning', message: String(message) });
  } catch {}
}

function bssMetaPathFor(bssPath) {
  if (/[\\/]libg-bss\.bin\.gz$/.test(bssPath)) return path.join(path.dirname(bssPath), 'libg-bss.json');
  if (/\.gz$/i.test(bssPath)) return bssPath.replace(/\.gz$/i, '.json');
  return bssPath + '.json';
}

function sha256File(filePath) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let pos = 0;
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!(n > 0)) break;
      hash.update(buf.subarray(0, n));
      pos += n;
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

const diagSeen = new Set();
function reportNativeDiag(info) {
  try {
    const pc = Number(info && info.pc) || 0;
    const inst = Number(info && info.inst) >>> 0;
    const reason = String((info && info.reason) || 'unsupported-instruction');
    const extra = String((info && info.extra) || '');
    const key = `${pc}:${inst}:${reason}`;
    if (diagSeen.has(key)) return;
    if (diagSeen.size >= 256) diagSeen.clear();
    diagSeen.add(key);
    const opcode = '0x' + inst.toString(16).padStart(8, '0');
    const addr = '0x' + (pc >>> 0).toString(16);
    notifyWarning(`[native] ${reason} at libg+${addr} opcode ${opcode}${extra ? ' (' + extra + ')' : ''}`);
  } catch {}
}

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
    const reportNativeDiag =
      typeof globalThis.__reportNativeDiag === 'function' ? globalThis.__reportNativeDiag : () => {};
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

    // Minimal ARM64 interpreter for NativeFunction. Covers leaf arithmetic/loads,
    // PC-relative literals (LDR literal, ADR/ADRP), simple branches/calls
    // (b/bl/b.cond/cbz/cbnz/tbz/tbnz/ret/br/blr) and stack prologues (ldr/str,
    // ldp/stp with offset/pre/post index). Unsupported instructions are reported
    // through the host diagnostic hook (address + opcode) and deterministically
    // return 0 instead of crashing the sandbox.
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
        } catch {
          bi = 0n;
        }
        if (t === 'int' || t === 'int32' || t === 'uint' || t === 'uint32' || t === 'bool' || t === 'boolean') {
          bi = BigInt.asUintN(32, bi);
        } else {
          bi &= MASK64;
        }
        x[i] = bi;
      }
      let sp = 0x000000007ff00000n;
      const getR = (rn, sf, allowSp) => {
        if (rn === 31) return allowSp ? (sf ? sp : sp & MASK32) : 0n;
        return sf ? x[rn] : x[rn] & MASK32;
      };
      const setR = (rd, value, sf, allowSp) => {
        const v = sf ? value & MASK64 : value & MASK32;
        if (rd === 31) {
          if (allowSp) sp = sf ? v : v & MASK64;
          return;
        }
        x[rd] = v;
      };
      const signExtend = (v, bits) => {
        const mod = 1n << BigInt(bits);
        const u = ((BigInt(v) % mod) + mod) % mod;
        return u >= mod >> 1n ? u - mod : u;
      };
      let fN = false;
      let fZ = false;
      let fC = false;
      let fV = false;
      const setFlagsAddSub = (a, b, isSub, sf) => {
        const bits = sf ? 64 : 32;
        const mod = 1n << BigInt(bits);
        const mask = mod - 1n;
        const ua = a & mask;
        const ub = b & mask;
        let res;
        if (!isSub) {
          res = ua + ub;
          fC = res > mask;
          const sa = BigInt.asIntN(bits, ua);
          const sb = BigInt.asIntN(bits, ub);
          const sr = BigInt.asIntN(bits, res & mask);
          fV = sa >= 0n === sb >= 0n && sr >= 0n !== sa >= 0n;
        } else {
          res = ua - ub;
          fC = ua >= ub;
          const sa = BigInt.asIntN(bits, ua);
          const sb = BigInt.asIntN(bits, ub);
          const sr = BigInt.asIntN(bits, res & mask);
          fV = sa >= 0n !== sb >= 0n && sr >= 0n !== sa >= 0n;
        }
        const r = res & mask;
        fN = ((r >> BigInt(bits - 1)) & 1n) === 1n;
        fZ = r === 0n;
        return r;
      };
      const setFlagsLogical = (res, sf) => {
        const bits = sf ? 64 : 32;
        const r = res & ((1n << BigInt(bits)) - 1n);
        fN = ((r >> BigInt(bits - 1)) & 1n) === 1n;
        fZ = r === 0n;
        fC = false;
        fV = false;
      };
      const condTrue = (cond) => {
        switch (cond & 0xf) {
          case 0:
            return fZ;
          case 1:
            return !fZ;
          case 2:
            return fC;
          case 3:
            return !fC;
          case 4:
            return fN;
          case 5:
            return !fN;
          case 6:
            return fV;
          case 7:
            return !fV;
          case 8:
            return fC && !fZ;
          case 9:
            return !fC || fZ;
          case 10:
            return fN === fV;
          case 11:
            return fN !== fV;
          case 12:
            return !fZ && fN === fV;
          case 13:
            return fZ || fN !== fV;
          case 14:
            return true;
          default:
            return false;
        }
      };
      let diagCount = 0;
      const diag = (reason, atPc, inst, extra) => {
        if (diagCount >= 4) return;
        diagCount++;
        try {
          reportNativeDiag({ pc: atPc, inst: inst >>> 0, reason, extra: extra || '' });
        } catch {}
      };
      const normalizeTarget = (value) => {
        let n = Number(value & MASK64);
        if (n >= LIBG_BASE && n < LIBG_BASE + LIBG_SIZE) n -= LIBG_BASE;
        return n;
      };
      const loadMem = (addr, size, signed) => {
        const n = Number(addr & MASK64);
        if (!Number.isFinite(n)) return 0n;
        if (n >= LIBG_BASE && n < LIBG_BASE + LIBG_SIZE) {
          const b = readBytes(n - LIBG_BASE, size);
          let v = 0n;
          for (let i = size - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i] & 0xff);
          return signed ? BigInt.asIntN(size * 8, v) : v;
        }
        let v = 0n;
        for (let i = size - 1; i >= 0; i--) v = (v << 8n) | BigInt(scratchReadByte(n + i));
        return signed ? BigInt.asIntN(size * 8, v) : v;
      };
      const storeMem = (addr, size, value) => {
        const n = Number(addr & MASK64);
        if (!Number.isFinite(n) || (n >= LIBG_BASE && n < LIBG_BASE + LIBG_SIZE)) return;
        let v = value & MASK64;
        for (let i = 0; i < size; i++) {
          scratch.set(n + i, Number(v & 0xffn));
          v >>= 8n;
        }
      };
      const doLoadStore = (sizeCode, opc, rt, addr) => {
        const size = 1 << sizeCode;
        if (opc === 0) {
          storeMem(addr, size, getR(rt, sizeCode === 3, false));
          return;
        }
        if (sizeCode === 3) {
          if (opc === 1) setR(rt, loadMem(addr, 8, false), true, false);
          return; // opc=2 PRFM / reserved: no-op
        }
        if (opc === 1) {
          setR(rt, loadMem(addr, size, false), false, false);
          return;
        }
        if (opc === 2) {
          setR(rt, loadMem(addr, size, true), true, false);
          return;
        }
        if (size < 4) setR(rt, loadMem(addr, size, true), false, false);
      };
      const MAX_STEPS = 4096;
      const MAX_CALL_DEPTH = 16;
      const callStack = [];
      let pc = Number(offset) || 0;
      let returned = false;
      let step = 0;
      for (; step < MAX_STEPS; step++) {
        if (pc < 0 || pc + 4 > LIBG_SIZE || (pc & 3) !== 0) {
          diag('pc-out-of-range', pc, 0, 'pc=0x' + (pc >>> 0).toString(16));
          break;
        }
        const inst = readWord(pc) >>> 0;
        if (inst === 0) break; // unmapped/zero word: deterministic 0 (leaf-stop)
        if (((inst & 0xfffffc1f) >>> 0) === 0xd65f0000) {
          // RET Xn
          const rn = (inst >>> 5) & 31;
          if (rn === 30 && callStack.length) {
            pc = callStack.pop();
            continue;
          }
          if (rn === 30) {
            returned = true;
            break;
          }
          const target = normalizeTarget(x[rn]);
          if (!Number.isSafeInteger(target) || target < 0 || target + 4 > LIBG_SIZE) {
            returned = true;
            break;
          }
          pc = target;
          continue;
        }
        if (((inst & 0xffff0000) >>> 0) === 0xd5030000) {
          pc += 4;
          continue;
        } // nop/bti/hint/barrier

        // Unconditional branch B / BL.
        if ((inst & 0x7c000000) === 0x14000000) {
          const isBl = (inst >>> 31) & 1;
          const target = pc + Number(signExtend(inst & 0x03ffffff, 26)) * 4;
          if (isBl) {
            if (callStack.length >= MAX_CALL_DEPTH) {
              diag('call-depth-exceeded', pc, inst);
              break;
            }
            x[30] = BigInt(pc + 4);
            callStack.push(pc + 4);
          }
          pc = target;
          continue;
        }

        // Conditional branch B.cond.
        if (((inst & 0xff000010) >>> 0) === 0x54000000) {
          const cond = inst & 0xf;
          const imm = Number(signExtend((inst >>> 5) & 0x7ffff, 19)) * 4;
          pc = condTrue(cond) ? pc + imm : pc + 4;
          continue;
        }

        // CBZ / CBNZ.
        if ((inst & 0x7e000000) === 0x34000000) {
          const sf = (inst >>> 31) & 1;
          const op = (inst >>> 24) & 1;
          const rt = inst & 31;
          const imm = Number(signExtend((inst >>> 5) & 0x7ffff, 19)) * 4;
          const val = getR(rt, sf, false);
          const take = op ? val !== 0n : val === 0n;
          pc = take ? pc + imm : pc + 4;
          continue;
        }

        // TBZ / TBNZ.
        if ((inst & 0x7e000000) === 0x36000000) {
          const op = (inst >>> 24) & 1;
          const b5 = (inst >>> 31) & 1;
          const b40 = (inst >>> 19) & 31;
          const bit = b5 * 32 + b40;
          const rt = inst & 31;
          const imm = Number(signExtend((inst >>> 5) & 0x3fff, 14)) * 4;
          const val = getR(rt, true, false);
          const isOne = ((val >> BigInt(bit)) & 1n) === 1n;
          pc = (op ? isOne : !isOne) ? pc + imm : pc + 4;
          continue;
        }

        // BR / BLR Xn.
        if (((inst & 0xfffffc1f) >>> 0) === 0xd61f0000 || ((inst & 0xfffffc1f) >>> 0) === 0xd63f0000) {
          const isLink = ((inst & 0xfffffc1f) >>> 0) === 0xd63f0000;
          const rn = (inst >>> 5) & 31;
          const target = normalizeTarget(x[rn]);
          if (isLink) {
            if (callStack.length >= MAX_CALL_DEPTH) {
              diag('call-depth-exceeded', pc, inst);
              break;
            }
            x[30] = BigInt(pc + 4);
            callStack.push(pc + 4);
          }
          if (!Number.isSafeInteger(target) || target < 0 || target + 4 > LIBG_SIZE) {
            diag('bad-branch-target', pc, inst, 'target=0x' + (target >>> 0).toString(16));
            break;
          }
          pc = target;
          continue;
        }

        // LDR literal (32/64-bit, LDRSW).
        if ((inst & 0x3f000000) === 0x18000000) {
          const opc = (inst >>> 30) & 3;
          const rt = inst & 31;
          const imm = Number(signExtend((inst >>> 5) & 0x7ffff, 19)) * 4;
          const targetRva = pc + imm;
          if (opc === 3) {
            diag('unsupported-ldr-literal', pc, inst);
            break;
          }
          if (targetRva < 0 || targetRva + 8 > LIBG_SIZE) {
            diag('literal-out-of-range', pc, inst, 'target=0x' + (targetRva >>> 0).toString(16));
            break;
          }
          const addr = BigInt(LIBG_BASE + targetRva);
          if (opc === 0) setR(rt, loadMem(addr, 4, false), false, false);
          else if (opc === 1) setR(rt, loadMem(addr, 8, false), true, false);
          else setR(rt, loadMem(addr, 4, true), true, false);
          pc += 4;
          continue;
        }

        // ADR / ADRP (PC-relative address; result is an absolute libg address).
        if ((inst & 0x1f000000) === 0x10000000) {
          const isPage = (inst >>> 31) & 1;
          const immlo = (inst >>> 29) & 3;
          const immhi = (inst >>> 5) & 0x7ffff;
          const immRaw = signExtend((immhi << 2) | immlo, 21);
          const imm = isPage ? immRaw << 12n : immRaw;
          const rd = inst & 31;
          const base = isPage ? pc & ~0xfff : pc;
          setR(rd, BigInt(LIBG_BASE + base) + imm, true, false);
          pc += 4;
          continue;
        }

        // Wide immediate move: MOVZ/MOVN/MOVK (32/64-bit).
        if (((inst >>> 23) & 0x3f) === 0x25) {
          const sf = (inst >>> 31) & 1;
          const opc = (inst >>> 29) & 3;
          const hw = (inst >>> 21) & 3;
          const imm16 = (inst >>> 5) & 0xffff;
          const rd = inst & 31;
          const shift = BigInt(hw * 16);
          if (opc === 2) setR(rd, BigInt(imm16) << shift, sf, false);
          else if (opc === 0) setR(rd, ~(BigInt(imm16) << shift), sf, false);
          else if (opc === 3) {
            const cur = getR(rd, sf, false);
            const mask = ~(0xffffn << shift) & (sf ? MASK64 : MASK32);
            setR(rd, (cur & mask) | (BigInt(imm16) << shift), sf, false);
          } else {
            diag('unsupported-move-wide', pc, inst);
            break;
          }
          pc += 4;
          continue;
        }

        // ADD/SUB immediate (includes CMP/CMN aliases; S sets flags; Rd/SP rules).
        if ((inst & 0x1f000000) === 0x11000000) {
          const sf = (inst >>> 31) & 1;
          const isSub = ((inst >>> 30) & 1) === 1;
          const setFlags = ((inst >>> 29) & 1) === 1;
          const sh = (inst >>> 22) & 1 ? 12n : 0n;
          const imm = BigInt((inst >>> 10) & 0xfff) << sh;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          const a = getR(rn, sf, true);
          let res;
          if (setFlags) res = setFlagsAddSub(a, imm, isSub, sf);
          else res = isSub ? a - imm : a + imm;
          setR(rd, res, sf, !setFlags);
          pc += 4;
          continue;
        }

        // ADD/SUB shifted register.
        if ((inst & 0x1f000000) === 0x0b000000) {
          const sf = (inst >>> 31) & 1;
          const isSub = ((inst >>> 30) & 1) === 1;
          const setFlags = ((inst >>> 29) & 1) === 1;
          const shiftType = (inst >>> 22) & 3;
          const rm = (inst >>> 16) & 31;
          const imm6 = (inst >>> 10) & 63;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          const bits = sf ? 64 : 32;
          const mask = (1n << BigInt(bits)) - 1n;
          let b = getR(rm, sf, false);
          if (shiftType === 0) b = (b << BigInt(imm6)) & mask;
          else if (shiftType === 1) b = b >> BigInt(imm6);
          else if (shiftType === 2) b = BigInt.asIntN(bits, b) >> BigInt(imm6) & mask;
          else b = ((b >> BigInt(imm6)) | (b << BigInt(bits - imm6))) & mask;
          const a = getR(rn, sf, false);
          let res;
          if (setFlags) res = setFlagsAddSub(a, b, isSub, sf);
          else res = isSub ? a - b : a + b;
          setR(rd, res, sf, false);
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
          const prod = getR(rn, sf, false) * getR(rm, sf, false);
          const acc = getR(ra, sf, false);
          setR(rd, o0 ? acc - prod : acc + prod, sf, false);
          pc += 4;
          continue;
        }

        // Logical shifted register (AND/BIC/ORR/ORN/EOR/EON/ANDS; MOV reg alias).
        if ((inst & 0x1f000000) === 0x0a000000) {
          const sf = (inst >>> 31) & 1;
          const opc = (inst >>> 29) & 3;
          const shiftType = (inst >>> 22) & 3;
          const invert = (inst >>> 21) & 1;
          const rm = (inst >>> 16) & 31;
          const imm6 = (inst >>> 10) & 63;
          const rn = (inst >>> 5) & 31;
          const rd = inst & 31;
          const bits = sf ? 64 : 32;
          const mask = (1n << BigInt(bits)) - 1n;
          const a = getR(rn, sf, false);
          let b = getR(rm, sf, false);
          if (shiftType === 0) b = (b << BigInt(imm6)) & mask;
          else if (shiftType === 1) b = b >> BigInt(imm6);
          else if (shiftType === 2) b = (BigInt.asIntN(bits, b) >> BigInt(imm6)) & mask;
          else b = ((b >> BigInt(imm6)) | (b << BigInt(bits - imm6))) & mask;
          if (invert) b = ~b & mask;
          let res;
          if (opc === 0) res = a & b;
          else if (opc === 1) res = a | b;
          else if (opc === 2) res = a ^ b;
          else res = a & b;
          if (opc === 3) setFlagsLogical(res, sf);
          setR(rd, res, sf, false);
          pc += 4;
          continue;
        }

        // LDR/STR unsigned immediate offset.
        if ((inst & 0x3b000000) === 0x39000000) {
          const sizeCode = (inst >>> 30) & 3;
          const opc = (inst >>> 22) & 3;
          const imm12 = (inst >>> 10) & 0xfff;
          const rn = (inst >>> 5) & 31;
          const rt = inst & 31;
          const offset = BigInt(imm12 << sizeCode);
          const addr = getR(rn, true, true) + offset;
          doLoadStore(sizeCode, opc, rt, addr);
          pc += 4;
          continue;
        }

        // LDUR/STUR (unscaled), pre-index and post-index single register.
        if ((inst & 0x3b200000) === 0x38000000 && ((inst >>> 10) & 3) !== 2) {
          const sizeCode = (inst >>> 30) & 3;
          const opc = (inst >>> 22) & 3;
          const imm9 = signExtend((inst >>> 12) & 0x1ff, 9);
          const mode = (inst >>> 10) & 3;
          const rn = (inst >>> 5) & 31;
          const rt = inst & 31;
          const base = getR(rn, true, true);
          const addr = mode === 1 ? base : base + imm9;
          doLoadStore(sizeCode, opc, rt, addr);
          if (mode === 1 || mode === 3) setR(rn, base + imm9, true, true);
          pc += 4;
          continue;
        }

        // LDP/STP (integer, offset/pre/post index).
        if ((inst & 0x3a000000) === 0x28000000 && ((inst >>> 26) & 1) === 0) {
          const opc = (inst >>> 30) & 3;
          if (opc === 0 || opc === 2) {
            const sf = opc === 2;
            const isLoad = (inst >>> 22) & 1;
            const mode = (inst >>> 23) & 3;
            if (mode === 0 || mode === 1 || mode === 2 || mode === 3) {
              const scale = sf ? 8 : 4;
              const imm7 = signExtend((inst >>> 15) & 0x7f, 7);
              const rt2 = (inst >>> 10) & 31;
              const rn = (inst >>> 5) & 31;
              const rt = inst & 31;
              const base = getR(rn, true, true);
              const offset = imm7 * BigInt(scale);
              const addr = mode === 1 ? base : base + offset;
              if (isLoad) {
                setR(rt, loadMem(addr, scale, false), sf, false);
                setR(rt2, loadMem(addr + BigInt(scale), scale, false), sf, false);
              } else {
                storeMem(addr, scale, getR(rt, sf, false));
                storeMem(addr + BigInt(scale), scale, getR(rt2, sf, false));
              }
              if (mode === 1 || mode === 3) setR(rn, base + offset, true, true);
              pc += 4;
              continue;
            }
          }
        }

        diag('unsupported-instruction', pc, inst);
        break; // unsupported instruction -> deterministic 0
      }
      if (!returned && step >= MAX_STEPS) diag('step-budget-exceeded', pc, readWord(pc) >>> 0);
      if (!returned) return 0;
      const raw = x[0];
      const rt = String(retType || 'int').toLowerCase().replace(/\s+/g, ' ');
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
    try {
      delete globalThis.__reportNativeDiag;
    } catch {}
  })();
`;

// libg.so PT_LOAD segments are not all identity-mapped above the first segment, and the
// image has a runtime-initialized .bss whose small-integer globals the server challenge
// code reads via `libg.base.add(off).readU32()`. Translate RVA through PT_LOAD headers,
// overlay deterministic BSS values captured from real v70.877 dumps, and refuse to apply
// that overlay when libg.so's sha256/size does not match data/libg-bss.json.
//
// The worker deliberately holds NO long-lived fd: worker_threads share the process fd
// table and hard-timeout terminate() never runs close(), so a persistent fd would leak.
// Each uncached range is opened/read/closed in one call and memoized (a challenge probes
// only a few hundred distinct ranges; page cache keeps the syscalls cheap).
function buildLibgReader(libgPath, bssPath, libgMetaHint) {
  let fileSize = 0;
  try {
    if (libgPath && fs.existsSync(libgPath)) fileSize = fs.statSync(libgPath).size;
  } catch {
    fileSize = 0;
  }
  let libgSha256 = null;
  if (fileSize > 0) {
    const hintedSha =
      libgMetaHint && typeof libgMetaHint.sha256 === 'string' ? libgMetaHint.sha256.toLowerCase() : null;
    const hintedSize = libgMetaHint && Number(libgMetaHint.size);
    if (hintedSha && hintedSize === fileSize) libgSha256 = hintedSha;
    else libgSha256 = sha256File(libgPath);
  }
  const filePath = fileSize > 0 ? libgPath : null;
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
    if (filePath === null || len <= 0 || pos < 0 || pos >= fileSize) return out;
    let fd = null;
    try {
      fd = fs.openSync(filePath, 'r');
      const want = Math.min(len, fileSize - pos);
      let done = 0;
      while (done < want) {
        const n = fs.readSync(fd, out, done, want - done, pos + done);
        if (!(n > 0)) break;
        done += n;
      }
    } catch {
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    }
    if (key) {
      if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
      cache.set(key, out);
    }
    return out;
  };
  const segments = [];
  if (filePath !== null && fileSize >= 64) {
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
  if (!segments.length && filePath !== null) {
    // Synthetic test stub / non-ELF fallback: file offset == RVA.
    segments.push({ off: 0, vaddr: 0, filesz: Math.min(fileSize, LIBG_SIZE) });
  }
  const overlay = new Map();
  const overlayStatus = {
    applied: false,
    reason: 'no-overlay-path',
    metaPath: null,
    libgSha256: libgSha256 || null,
    libgSize: fileSize || 0,
    entries: 0,
  };
  if (bssPath) {
    const metaPath = bssMetaPathFor(bssPath);
    overlayStatus.metaPath = metaPath;
    if (!fs.existsSync(bssPath)) {
      overlayStatus.reason = 'overlay-file-missing';
    } else if (!libgSha256 || fileSize <= 0) {
      overlayStatus.reason = 'libg-missing-or-unreadable';
    } else {
      let meta = null;
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch {}
      if (!meta || typeof meta !== 'object') {
        overlayStatus.reason = `metadata-missing-or-invalid:${metaPath}`;
      } else if (meta.format !== BSS_OVERLAY_FORMAT) {
        overlayStatus.reason = `metadata-format-mismatch:${meta.format}`;
      } else if (String(meta.libgSha256 || '').toLowerCase() !== libgSha256) {
        overlayStatus.reason =
          `libg-sha256-mismatch: libg.so sha mismatch: expected ${meta.libgSha256 || '?'}` +
          ` (${meta.libgVersion || 'unknown version'}), got ${libgSha256}; .bss overlay disabled`;
      } else if (Number(meta.libgSize) !== fileSize) {
        overlayStatus.reason = `libg-size-mismatch: libg.so=${fileSize}, overlay expects ${meta.libgSize}`;
      } else if (
        meta.overlaySha256 &&
        String(meta.overlaySha256).toLowerCase() !== String(sha256File(bssPath) || '').toLowerCase()
      ) {
        overlayStatus.reason = `overlay-sha256-mismatch:${bssPath}`;
      } else {
        try {
          const raw = zlib.gunzipSync(fs.readFileSync(bssPath));
          if (raw.length % 8 !== 0) {
            overlayStatus.reason = 'overlay-length-not-multiple-of-8';
          } else if (meta.entryCount !== undefined && raw.length / 8 !== Number(meta.entryCount)) {
            overlayStatus.reason = `overlay-entry-count-mismatch:${raw.length / 8}!=${meta.entryCount}`;
          } else {
            for (let i = 0; i + 8 <= raw.length; i += 8) {
              const off = raw.readUInt32LE(i);
              const val = raw.readUInt32LE(i + 4);
              if (off + 4 <= LIBG_SIZE && val !== 0) overlay.set(off, val);
            }
            overlayStatus.applied = true;
            overlayStatus.reason = 'ok';
            overlayStatus.entries = overlay.size;
          }
        } catch (error) {
          overlayStatus.reason = `overlay-read-failed:${(error && error.message) || error}`;
        }
      }
    }
    if (!overlayStatus.applied) {
      notifyWarning(
        `[bss-overlay] disabled: ${overlayStatus.reason}; capture a new runtime .bss dump for this libg.so` +
          ` and update ${metaPath} (format ${BSS_OVERLAY_FORMAT})`,
      );
    }
  }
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
  reader.overlayStatus = overlayStatus;
  reader.close = () => {
    cache.clear();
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
      { __readLibg: reader, __reportNativeDiag: reportNativeDiag },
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
    reader = buildLibgReader(workerData.libgPath, workerData.bssPath, workerData.libgMeta);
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
        reader = buildLibgReader(message.libgPath, message.bssPath, message.libgMeta);
        try {
          parentPort.postMessage({ id: message.id, ok: true, configured: true });
        } catch {}
      }
    });
    return;
  }
  reader = buildLibgReader(
    workerData && workerData.libgPath,
    workerData && workerData.bssPath,
    workerData && workerData.libgMeta,
  );
  finish(executeCode(workerData));
}

main();
