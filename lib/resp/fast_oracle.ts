'use strict';
export {};
const vm = require('./fast_vm_sym2.js');
const { hashDecoded } = require('./container.js');

function wordsOf(token) {
  const buf = Buffer.isBuffer(token) ? token : Buffer.from(token);
  if (buf.length !== 24) throw new Error('token must be 24 bytes');
  const words = new Array(6);
  for (let i = 0; i < 6; i++) words[i] = buf.readUInt32LE(i * 4) >>> 0;
  return words;
}

function makeOracle(engine, sourceHash, runtime) {
  let entries = null;
  const getEntries = () => {
    if (!entries) entries = engine.initOracle();
    return entries;
  };
  function computeResp(token) {
    const words = wordsOf(token);
    const { ca, oa } = getEntries();
    const scenario = ca(words);
    const result = oa(scenario);
    const ints = result.resultInts;
    const out = Buffer.alloc(24);
    for (let i = 0; i < 6; i++) out.writeUInt32LE((words[i] ^ ints[i]) >>> 0, i * 4);
    return { resp: out, resultInts: ints, scenario, sourceHash, runtime };
  }
  function ready() {
    getEntries();
    return true;
  }
  return { computeResp, ready, sourceHash, runtime };
}

let _vendored = null;
function vendoredOracle() {
  if (!_vendored) {
    const asset = vm.defaultAsset;
    _vendored = makeOracle(vm.defaultEngine, asset.sourceHash, vm.defaultEngine.options.useAot ? 'vendored-fast' : 'vendored-vm');
  }
  return _vendored;
}

function computeResp(token) {
  return vendoredOracle().computeResp(token);
}

const _oracles = new Map();

function createOracleFromBytecode(bytecode, options: Record<string, any> = {}) {
  const raw = Buffer.isBuffer(bytecode) ? bytecode : Buffer.from(bytecode);
  const sourceHash = hashDecoded(raw);
  if (!options.fresh) {
    const cached = _oracles.get(sourceHash);
    if (cached) return cached;
  }
  const engine = vm.runBytecode(raw, options);
  const runtime = engine.options.useAot ? 'fetched-fast' : 'fetched-vm';
  const oracle = makeOracle(engine, sourceHash, runtime);
  if (!options.fresh) _oracles.set(sourceHash, oracle);
  return oracle;
}

function createOracleFromData(data, sourceHash, options: Record<string, any> = {}) {
  const asset = vm.loadAsset();
  if (!data.builtin) data.builtin = asset.data.builtin;
  if (!data.opc) data.opc = asset.data.opc;
  const aotHash = options.aotHash || sourceHash;
  const useAot = !!(options.useAot && options.aotSource && aotHash === sourceHash);
  const engine = vm.createEngine(data, {
    useAot,
    aotSource: useAot ? options.aotSource : null,
    fastSource: useAot ? options.fastSource || null : null,
    aotHash: useAot ? aotHash : null,
  });
  const runtime = useAot ? options.runtime || 'dynamic-aot' : 'data-vm';
  return makeOracle(engine, sourceHash, runtime);
}

function createOracleFromDynamicAsset(asset, options: Record<string, any> = {}) {
  if (!asset || !asset.aotSource || asset.aotHash !== asset.sourceHash) {
    throw new Error('dynamic asset has no AOT source for its sourceHash');
  }
  return createOracleFromData(asset.data, asset.sourceHash, {
    ...options,
    useAot: true,
    aotSource: asset.aotSource,
    fastSource: asset.fastSource || null,
    aotHash: asset.aotHash,
    runtime: 'dynamic-aot',
  });
}

function runScript(bytecode, token) {
  const oracle = createOracleFromBytecode(bytecode);
  if (token === undefined) return oracle;
  return oracle.computeResp(token);
}

module.exports = {
  computeResp,
  vendoredOracle,
  createOracleFromBytecode,
  createOracleFromData,
  createOracleFromDynamicAsset,
  runScript,
};

if (require.main === module) {
  for (const hex of process.argv.slice(2)) {
    const t = Buffer.from(hex, 'hex');
    const r = computeResp(t);
    console.log(hex + ' ' + r.resp.toString('hex') + ' ' + JSON.stringify(r.resultInts));
  }
}
