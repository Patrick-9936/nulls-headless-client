export {};
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TOKEN = Buffer.from('00112233445566778899aabbccddeeff0011223344556677', 'hex');
const EXPECTED = 'fe332084576872f9f43768f80c6597311b3637ca4df167f9';

test('oracle: vendored script produces the known resp vector', () => {
  const { computeResp, vendoredOracle } = require('../lib/resp/fast_oracle');
  const oracle = vendoredOracle();
  assert.equal(oracle.sourceHash, require('../lib/resp/asset').loadAsset().sourceHash);
  const r = computeResp(TOKEN);
  assert.equal(r.resp.toString('hex'), EXPECTED);
  assert.equal(r.resp.toString('hex'), 'fe332084576872f9f43768f80c6597311b3637ca4df167f9');
  assert.equal(r.sourceHash, oracle.sourceHash);
});

test('container parser reproduces the vendored script data', () => {
  const { loadAsset } = require('../lib/resp/asset');
  const { parseContainer } = require('../lib/resp/container');
  const asset = loadAsset();
  const parsed = parseContainer(asset.raw, { builtin: asset.data.builtin, opc: asset.data.opc });
  assert.equal(parsed.atoms.length, 1875);
  assert.equal(parsed.funcs.length, 610);
  assert.equal(parsed.root, 609);
  assert.equal(parsed.module, '/bs-new-epoch.js');
  assert.deepStrictEqual(parsed, asset.data);
});

// The general (non-AOT) VM path allocates heavily and takes ~40 s; it OOMs a 2-3 GB device.
// Run explicitly with NB_HEAVY_TESTS=1 on a machine with enough RAM.
test('runScript executes bytecode through the general runtime path', { skip: process.env.NB_HEAVY_TESTS !== '1' }, () => {
  const { runScript } = require('../lib/resp/fast_oracle');
  const { loadAsset } = require('../lib/resp/asset');
  const asset = loadAsset();
  const oracle = runScript(asset.raw);
  assert.equal(typeof oracle.computeResp, 'function');
  assert.equal(oracle.sourceHash, asset.sourceHash);
  const result = oracle.computeResp(TOKEN);
  assert.equal(result.resp.toString('hex'), EXPECTED);
  const viaDispatch = runScript(asset.raw, TOKEN);
  assert.equal(viaDispatch.resp.toString('hex'), EXPECTED);
});

test('script-check reports unchanged live shape and changed script writes script.new.json', async () => {
  const watch = require('../lib/resp/script_watch');
  const { loadAsset } = require('../lib/resp/asset');
  const { hashDecoded } = require('../lib/resp/container');
  const asset = loadAsset();
  const ok = await watch.checkScript({
    root: ROOT,
    config: {},
    fetchCheckImpl: async () => ({ status: 200, selection: 0, body: { selection: 0 } }),
    fetchScriptImpl: async () => ({ raw: asset.raw, sourceHash: asset.sourceHash, status: 200 }),
  });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.changed, false);
  assert.equal(ok.selection, 0);
  assert.equal(ok.fetched, asset.sourceHash);

  const raw = Buffer.from(asset.raw);
  raw[20] ^= 0xff; // header signature area: original bytes differ, parsed script stays valid
  const changedHash = hashDecoded(raw);
  assert.notEqual(changedHash, asset.sourceHash);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-script-watch-'));
  try {
    const changed = await watch.checkScript({
      root,
      config: {},
      fetchCheckImpl: async () => ({ status: 200, selection: 0, body: { selection: 0 } }),
      fetchScriptImpl: async () => ({ raw, sourceHash: changedHash, status: 200 }),
    });
    assert.equal(changed.status, 'changed');
    assert.equal(changed.changed, true);
    assert.match(changed.warning, /^Wildcat script changed: resp oracle may be stale — /);
    assert.match(changed.warning, /resp logic unchanged; no function\/atom changes detected/);
    assert.equal(changed.changeScope.respChanged, false);
    assert.equal(changed.saved, 'lib/resp/script.new.json');
    assert.equal(changed.diff, 'lib/resp/script.diff.json');
    assert.equal(changed.runtimeReady, true);
    assert.equal(changed.runtime, 'fetched-vm');
    assert.equal(changed.dynamic.loaded, false);
    assert.equal(changed.fetched, changedHash);
    assert.ok(changed.instructions.some((line) => line.includes('scripts/pack_resp_asset.js')));
    assert.ok(changed.instructions.some((line) => line.includes('resp-rebuild')));
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'lib/resp/script.new.json'), 'utf8'));
    assert.equal(saved.sourceHash, changedHash);
    assert.equal(saved.funcs.length, 610);
    const diffFile = JSON.parse(fs.readFileSync(path.join(root, 'lib/resp/script.diff.json'), 'utf8'));
    assert.equal(diffFile.vendoredHash, asset.sourceHash);
    assert.equal(diffFile.fetchedHash, changedHash);
    assert.equal(diffFile.respChanged, false);
    assert.match(diffFile.summary, /resp logic unchanged/);
    const warning = watch.loginWarningText(changed);
    assert.match(warning, /Wildcat script changed: resp oracle may be stale/);
    assert.match(warning, /Change scope: resp logic unchanged/);
    assert.match(warning, /lib\/resp\/script\.new\.json/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dynamic asset matching the fetched hash selects the AOT path without building an engine', async () => {
  const watch = require('../lib/resp/script_watch');
  const { loadAsset, encodeAssetBuffer } = require('../lib/resp/asset');
  const { hashDecoded } = require('../lib/resp/container');
  const asset = loadAsset();
  const raw = Buffer.from(asset.raw);
  raw[20] ^= 0x5a;
  const changedHash = hashDecoded(raw);
  assert.notEqual(changedHash, asset.sourceHash);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-script-dynamic-'));
  try {
    const dynDir = path.join(root, 'lib/resp');
    fs.mkdirSync(dynDir, { recursive: true });
    // Tiny stub asset: only the header fields matter for loadDynamicAsset; no script data/heavy JS.
    const stubBuf = encodeAssetBuffer({
      sourceHash: changedHash,
      raw: null,
      data: { funcs: [], atoms: [], root: 0, module: '/stub' },
      builtin: [],
      opc: [],
      aotSource: "'use strict'; module.exports = { fns: {} };",
      fastSource: null,
      aotHash: changedHash,
    });
    fs.writeFileSync(path.join(dynDir, 'script.dynamic.bin'), stubBuf);
    const report = await watch.checkScript({
      root,
      config: {},
      fetchCheckImpl: async () => ({ status: 200, selection: 0, body: { selection: 0 } }),
      fetchScriptImpl: async () => ({ raw, sourceHash: changedHash, status: 200 }),
    });
    assert.equal(report.status, 'changed');
    assert.equal(report.runtime, 'dynamic-aot');
    assert.equal(report.runtimeReady, true);
    assert.equal(report.dynamic.loaded, true);
    assert.equal(report._internal.oracle, null, 'oracle is created lazily');
    assert.equal(typeof report._internal.getOracle, 'function');
    assert.ok(report.instructions.some((line) => /Fast AOT oracle loaded/.test(line)));
    assert.ok(!report.instructions.some((line) => line.includes('~41 s')));

    // Wrong sourceHash in the dynamic asset must be ignored (falls back to interpreter path).
    const stale = encodeAssetBuffer({
      sourceHash: 'f'.repeat(64),
      raw: null,
      data: { funcs: [], atoms: [], root: 0, module: '/stub' },
      builtin: [],
      opc: [],
      aotSource: "'use strict'; module.exports = { fns: {} };",
      fastSource: null,
      aotHash: 'f'.repeat(64),
    });
    fs.writeFileSync(path.join(dynDir, 'script.dynamic.bin'), stale);
    const staleReport = await watch.checkScript({
      root,
      config: {},
      fetchCheckImpl: async () => ({ status: 200, selection: 0, body: { selection: 0 } }),
      fetchScriptImpl: async () => ({ raw, sourceHash: changedHash, status: 200 }),
    });
    assert.equal(staleReport.runtime, 'fetched-vm');
    assert.equal(staleReport.dynamic.loaded, false);
    assert.equal(staleReport._internal.oracle, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dynamic AOT asset computes resp for a changed hash', { skip: process.env.NB_HEAVY_TESTS !== '1' }, async () => {
  const watch = require('../lib/resp/script_watch');
  const { loadAsset, encodeAssetBuffer } = require('../lib/resp/asset');
  const { hashDecoded } = require('../lib/resp/container');
  const asset = loadAsset();
  const raw = Buffer.from(asset.raw);
  raw[20] ^= 0x77;
  const changedHash = hashDecoded(raw);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-script-dynamic-heavy-'));
  try {
    const dynDir = path.join(root, 'lib/resp');
    fs.mkdirSync(dynDir, { recursive: true });
    fs.writeFileSync(
      path.join(dynDir, 'script.dynamic.bin'),
      encodeAssetBuffer({
        sourceHash: changedHash,
        raw: null,
        data: asset.data,
        builtin: asset.data.builtin,
        opc: asset.data.opc,
        aotSource: asset.aotSource,
        fastSource: asset.fastSource,
        aotHash: changedHash,
      }),
    );
    const report = await watch.checkScript({
      root,
      config: {},
      fetchCheckImpl: async () => ({ status: 200, selection: 0, body: { selection: 0 } }),
      fetchScriptImpl: async () => ({ raw, sourceHash: changedHash, status: 200 }),
    });
    assert.equal(report.runtime, 'dynamic-aot');
    const oracle = report._internal.getOracle();
    assert.equal(oracle.runtime, 'dynamic-aot');
    assert.equal(oracle.computeResp(TOKEN).resp.toString('hex'), EXPECTED);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('script diff detects resp logic changes, notable atoms and function add/remove', () => {
  const { diffScripts } = require('../lib/resp/script_diff');
  const func = (over: Record<string, any> = {}) => ({
    off: 0,
    flags: 0,
    js_mode: 0,
    name: 'fn',
    arg_count: 0,
    var_count: 0,
    defined_arg_count: 0,
    stack_size: 1,
    closure_var_count: 0,
    cpool_count: 0,
    bc_len: 1,
    vardefs: [],
    closure_vars: [],
    cpool: [],
    bc: '00',
    ...over,
  });
  const oldData = {
    atoms: ['keep', 'oldHook::encode'],
    funcs: [func({ name: 'sim', bc: '10' }), func({ name: 'helper', bc: '20' })],
    root: 0,
  };
  const newData = {
    atoms: ['keep', 'LoginMessage::encode', 'modificationIds'],
    funcs: [func({ name: 'sim', bc: '11' }), func({ name: 'helper', bc: '20' }), func({ name: 'extra', bc: '30' })],
    root: 0,
  };
  const diff = diffScripts(oldData, newData, { respFids: [0] });
  assert.equal(diff.respChanged, true);
  assert.equal(diff.respChanges[0].fid, 0);
  assert.deepEqual(diff.respChanges[0].fields, ['bc']);
  assert.deepEqual(diff.atoms.added, ['LoginMessage::encode', 'modificationIds']);
  assert.deepEqual(diff.atoms.removed, ['oldHook::encode']);
  assert.deepEqual(diff.atoms.notableAdded, ['LoginMessage::encode', 'modificationIds']);
  assert.ok(diff.atoms.notableRemoved.includes('oldHook::encode'));
  assert.equal(diff.functions.added.length, 1);
  assert.match(diff.summary, /resp logic changed \(fid 0 sim: bc\)/);
  assert.match(diff.summary, /other changes: atoms \+2\/-1/);
  assert.match(diff.summary, /functions added 1/);

  const nonResp = diffScripts(oldData, newData, { respFids: [1] });
  assert.equal(nonResp.respChanged, false);
  assert.match(nonResp.summary, /^resp logic unchanged; other changes detected:/);
  assert.match(nonResp.summary, /LoginMessage::encode/);
});

test('script-check fetch failure warns but does not throw', async () => {
  const watch = require('../lib/resp/script_watch');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-script-fail-'));
  try {
    const report = await watch.checkScript({
      root,
      config: {},
      fetchCheckImpl: async () => {
        throw new Error('offline');
      },
      fetchScriptImpl: async () => {
        throw new Error('offline');
      },
    });
    assert.equal(report.status, 'error');
    assert.equal(report.changed, false);
    assert.match(report.warning, /Wildcat script check failed: offline; using vendored oracle/);
    assert.equal(watch.loginWarningText(report), report.warning);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('login rejection diagnostic saves session token and timestamp', () => {
  const Client = require('../lib/Client');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-login-reject-'));
  const logged = [];
  const previous = global.Debugger;
  global.Debugger = { info() {}, warn() {}, error: (...args) => logged.push(args.join(' ')) };
  const makeClient = () => {
    const client = Object.create(Client.prototype);
    Object.assign(client, {
      root,
      config: { packetIds: { loginFailed: 20103 } },
      messaging: { crypto: { sessionKey: Buffer.alloc(24, 0xab) } },
      pending: new Set(),
      permanentError: null,
      _rejectionReported: false,
      emit() {},
      status() {},
      rejectOpen: null,
      openPromise: null,
    });
    return client;
  };
  try {
    const sample = makeClient();
    sample._recordLoginRejection('silent-close', null);
    assert.equal(logged.length, 1);
    assert.equal(
      logged[0],
      'login rejected silently — possibly Wildcat script changed; run `node Program.js script-check`',
    );
    const saved = JSON.parse(fs.readFileSync(path.join(root, '.runtime/last-rejected.json'), 'utf8'));
    assert.equal(saved.token, 'ab'.repeat(24));
    assert.equal(saved.timestamp, new Date(saved.timestamp).toISOString());
    assert.equal(saved.reason, 'silent-close');

    const unknown = makeClient();
    unknown._packet(20103, Buffer.from([0, 0, 0, 99]));
    assert.equal(logged.length, 2);
    assert.equal(unknown.permanentError, 'Сервер отклонил вход: 99');
    const savedUnknown = JSON.parse(fs.readFileSync(path.join(root, '.runtime/last-rejected.json'), 'utf8'));
    assert.equal(savedUnknown.serverCode, 99);
    assert.equal(savedUnknown.reason, 'login-failed');

    const known = makeClient();
    known._packet(20103, Buffer.from([0, 0, 0, 7]));
    assert.equal(logged.length, 2, 'known LoginFailed code 7 must not print the script-change hint');
    assert.equal(known.permanentError, 'Сервер отклонил вход: 7');
  } finally {
    global.Debugger = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
