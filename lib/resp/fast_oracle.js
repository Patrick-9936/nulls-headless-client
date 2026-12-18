'use strict';
// Fast resp oracle (AOT-compiled Wildcat simulation)
// Usage: node fast_oracle.js <token-hex-48> [more tokens...]
const vm = require('./fast_vm_sym2.js');

let _ca = null, _oa = null;
function init() {
  if (_ca) return;
  const mod = vm.createModule();
  const rc = mod.rootCells;
  vm.makeClosure(520, { args: [], locals: [], closure: rc })();
  _ca = rc[272].v;
  _oa = rc[241].v;
}
function computeResp(token) {
  if (!Buffer.isBuffer(token)) token = Buffer.from(token);
  if (token.length !== 24) throw new Error('token must be 24 bytes');
  init();
  const words = new Array(6);
  for (let i = 0; i < 6; i++) words[i] = token.readUInt32LE(i * 4) >>> 0;
  const scenario = _ca(words);
  const result = _oa(scenario);
  const ints = result.resultInts;
  const out = Buffer.alloc(24);
  for (let i = 0; i < 6; i++) out.writeUInt32LE(((words[i] ^ ints[i]) >>> 0) >>> 0, i * 4);
  return { resp: out, resultInts: ints, scenario };
}
module.exports = { computeResp, init };
if (require.main === module) {
  for (const hex of process.argv.slice(2)) {
    const t = Buffer.from(hex, 'hex');
    const r = computeResp(t);
    console.log(hex + ' ' + r.resp.toString('hex') + ' ' + JSON.stringify(r.resultInts));
  }
}
