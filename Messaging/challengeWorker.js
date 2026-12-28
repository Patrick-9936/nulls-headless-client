// Disposable worker for 20108 `executeCode` (Wildcat challenge).
// Runs the server-supplied code string inside a fresh `node:vm` context with no Node
// globals (require/process/Buffer/fs/module/global) and only the stub `this.api`
// surface expected by the real script: { bindings, libg, libc, send }.
// The worker itself never touches the network or the filesystem; api.send results are
// collected in a sandbox-local array and posted back to the parent for 10321 framing.
const vm = require('node:vm');
const { parentPort, workerData } = require('node:worker_threads');

const EXEC_TIMEOUT_MS = 1000;
const code = String(workerData && workerData.code != null ? workerData.code : '');

const BOOTSTRAP = `
  globalThis.__outbox = [];
  // Atomics.wait can block a thread outside the vm timeout; SharedArrayBuffer has no use here.
  globalThis.Atomics = undefined;
  globalThis.SharedArrayBuffer = undefined;
  globalThis.WebAssembly = undefined;
  // QuickJS/Wildcat exposes console; keep it inert and context-local (no host I/O).
  globalThis.console = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
  // STUBS ONLY. Real Wildcat passes Frida Module objects for libg.so/libc.so and a
  // $bindings(libg.base) dictionary; these are plain non-native placeholders with the
  // same top-level API shape (name/path/base/export lookups returning empty values).
  globalThis.__api = (() => {
    const base = new Number(0x70000000);
    base.add = (off) => new Number(0x70000000 + Number(off || 0));
    const read = (off, size) => globalThis.__readLibg(Number(off || 0), size);
    base.readU32 = (off = 0) => read(off, 4).readUInt32LE(0);
    base.readS32 = (off = 0) => read(off, 4).readInt32LE(0);
    base.readU16 = (off = 0) => read(off, 2).readUInt16LE(0);
    base.readU8 = (off = 0) => read(off, 1).readUInt8(0);
    base.readPointer = (off = 0) => new Number(read(off, 8).readBigUInt64LE(0) & 0xffffffffn);
    base.toString = () => '0x70000000';
    const makeModule = (name) => ({
      name,
      path: name,
      base,
      size: 0x1570000,
      findExportByName: () => null,
      getExportByName: () => null,
      enumerateExports: () => [],
      enumerateSymbols: () => [],
      enumerateRanges: () => [],
    });
    const bindings = {};
    const send = (value) => { globalThis.__outbox.push(String(value)); };
    return { bindings, libg: makeModule('libg.so'), libc: makeModule('libc.so'), send };
  })();
`;

function makeLibgReader() {
  try {
    const fs = require('node:fs');
    const p = workerData && workerData.libgPath;
    if (!p || !fs.existsSync(p)) return () => Buffer.alloc(8);
    const fd = fs.openSync(p, 'r');
    const head = Buffer.alloc(4096);
    fs.readSync(fd, head, 0, 4096, 0);
    return (off, size) => {
      off = Number(off) || 0;
      if (off < 0) off = 0;
      if (off + size <= head.length) return head.subarray(off, off + size);
      const tmp = Buffer.alloc(size);
      fs.readSync(fd, tmp, 0, size, off);
      return tmp;
    };
  } catch {
    return () => Buffer.alloc(8);
  }
}

function finish(message) {
  try {
    parentPort.postMessage(message);
  } catch {}
  try {
    parentPort.close();
  } catch {}
}

function main() {
  let context;
  try {
    context = vm.createContext(
      { __readLibg: makeLibgReader() },
      {
        name: 'challenge-20108',
        codeGeneration: { strings: true, wasm: false },
        // Run promise microtasks inside the timeout window as well.
        microtaskMode: 'afterEvaluate',
      },
    );
    vm.runInContext(BOOTSTRAP, context, { timeout: 200 });
  } catch (error) {
    finish({ ok: false, kind: 'execError', error: String((error && error.message) || error) });
    return;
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
    finish({
      ok: false,
      kind: timedOut ? 'timeout' : 'execError',
      error: String((error && error.message) || error),
    });
    return;
  }

  let threw;
  try {
    threw = vm.runInContext('globalThis.__threw', context, { timeout: 100 });
  } catch (error) {
    finish({ ok: false, kind: 'execError', error: String((error && error.message) || error) });
    return;
  }
  if (threw) {
    finish({ ok: false, kind: 'execError', error: String(threw) });
    return;
  }

  let outbox;
  try {
    outbox = Array.from(vm.runInContext('globalThis.__outbox.slice()', context, { timeout: 100 }));
  } catch (error) {
    finish({ ok: false, kind: 'execError', error: String((error && error.message) || error) });
    return;
  }
  finish({ ok: true, outbox: outbox.map((item) => String(item)) });
}

main();
