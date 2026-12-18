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
  assert.equal(parsed.atoms.length, 1865);
  assert.equal(parsed.funcs.length, 607);
  assert.equal(parsed.root, 606);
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
    assert.equal(changed.warning, 'Wildcat script changed: resp oracle may be stale');
    assert.equal(changed.saved, 'lib/resp/script.new.json');
    assert.equal(changed.runtimeReady, true);
    assert.equal(changed.fetched, changedHash);
    assert.ok(changed.instructions.some((line) => line.includes('scripts/pack_resp_asset.js')));
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'lib/resp/script.new.json'), 'utf8'));
    assert.equal(saved.sourceHash, changedHash);
    assert.equal(saved.funcs.length, 607);
    const warning = watch.loginWarningText(changed);
    assert.match(warning, /Wildcat script changed: resp oracle may be stale/);
    assert.match(warning, /lib\/resp\/script\.new\.json/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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
