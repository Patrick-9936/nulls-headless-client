'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const nacl = require('tweetnacl');
const { loadAsset } = require('./asset.js');
const { parseContainer, hashDecoded } = require('./container.js');

const CHECK_URL = 'https://wildcat-api.dnull.xyz/check';
const SCRIPT_ROOT = 'https://wildcat-api.dnull.xyz/v2/script';
const DEFAULT_PACKAGE = 'daniillnull.nulls.brawlstars';
const DEFAULT_VERSION = '70.877';
const SERVER_PK = Buffer.from('884045ecc249b4f065077ba63f8514de6e9dd56a46efb93bbb13141fc7f32247', 'hex');
const USER_AGENT = 'wildcat/4.2.1';
const CHANGED_WARNING = 'Wildcat script changed: resp oracle may be stale';
const FAILED_PREFIX = 'Wildcat script check failed';

function scriptVersion(config = {}) {
  if (config.appBinaryVersion) return String(config.appBinaryVersion);
  if (config.major !== undefined && config.minor !== undefined) return `${config.major}.${config.minor}`;
  return DEFAULT_VERSION;
}

function scriptUrl(config = {}) {
  const pkg = config.appPackage || DEFAULT_PACKAGE;
  return `${SCRIPT_ROOT}/${encodeURIComponent(pkg)}/${encodeURIComponent(scriptVersion(config))}/release`;
}

async function request(url, { timeoutMs = 5000, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function unmask(stage1) {
  const key = Buffer.alloc(8);
  for (let r = 0; r < 8; r++) {
    const counts = new Uint32Array(256);
    for (let i = r; i < stage1.length; i += 8) counts[stage1[i]]++;
    let best = 0;
    let byte = 0;
    for (let v = 0; v < 256; v++) {
      if (counts[v] > best) {
        best = counts[v];
        byte = v;
      }
    }
    key[r] = byte;
  }
  const out = Buffer.alloc(stage1.length);
  for (let i = 0; i < stage1.length; i++) out[i] = stage1[i] ^ key[i & 7];
  if (out.subarray(4, 12).toString('hex') !== '0718209607182096') throw new Error('unmask check failed');
  if (out[0x4c] !== 2) throw new Error(`unsupported bytecode version ${out[0x4c]}`);
  return out;
}

function decryptWire(body, secretKey) {
  if (body.length < 44) throw new Error('script body too short');
  const declared = body.readUInt32BE(0);
  if (declared !== body.length - 4) throw new Error('bad script length prefix');
  const nonce = body.subarray(4, 28);
  const sealed = body.subarray(28);
  const opened = nacl.box.open(new Uint8Array(sealed), new Uint8Array(nonce), new Uint8Array(SERVER_PK), new Uint8Array(secretKey));
  if (!opened) throw new Error('script decryption failed');
  return Buffer.from(opened);
}

async function fetchScript(config = {}, options = {}) {
  const pair = nacl.box.keyPair();
  const clientPk = Buffer.from(pair.publicKey).toString('hex').toUpperCase();
  const url = `${scriptUrl(config)}?client_pk=${clientPk}`;
  const { status, body } = await request(url, options);
  const stage1 = decryptWire(body, Buffer.from(pair.secretKey));
  const raw = unmask(stage1);
  return { status, url: scriptUrl(config), raw, sourceHash: hashDecoded(raw), stamp: raw.readUInt32BE(0) };
}

async function fetchCheck(options = {}) {
  const { body, status } = await request(CHECK_URL, options);
  let parsed = null;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    parsed = null;
  }
  return { status, selection: parsed && parsed.selection !== undefined ? parsed.selection : null, body: parsed };
}

function attachInternal(report, internal) {
  Object.defineProperty(report, '_internal', { value: internal, enumerable: false, configurable: true });
  return report;
}

function instructionsFor({ saved, fetchedHash, runtimeReady, runtimeError }) {
  const lines = [
    `Fetched script saved to ${saved} (sha256: ${fetchedHash}).`,
    runtimeReady
      ? 'The client will compute resp from the fetched script at runtime while it differs from the vendored copy.'
      : `Runtime execution of the fetched script failed: ${runtimeError}. Login will stop until the vendored oracle is updated.`,
    `To vendor it: node scripts/pack_resp_asset.js ${saved}`,
    'Then re-run: node Program.js script-check',
  ];
  return lines;
}

async function checkScript(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..', '..'));
  const config = options.config || {};
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const requestOptions = { timeoutMs, fetchImpl };
  let asset;
  try {
    asset = loadAsset();
  } catch (error) {
    const report = {
      ok: false,
      status: 'error',
      changed: false,
      vendored: null,
      fetched: null,
      selection: null,
      warning: `${FAILED_PREFIX}: vendored asset unreadable (${error.message}); using vendored oracle`,
      error: error.message,
      instructions: [],
    };
    return attachInternal(report, { ok: false, error });
  }

  const report = {
    ok: true,
    status: 'ok',
    changed: false,
    vendored: asset.sourceHash,
    fetched: null,
    selection: null,
    check: null,
    warning: null,
    error: null,
    saved: null,
    runtimeReady: false,
    runtime: 'vendored',
    instructions: [],
  };

  try {
    const checked = await (options.fetchCheckImpl || fetchCheck)(requestOptions);
    report.selection = checked.selection;
    report.check = { ok: true, status: checked.status, selection: checked.selection };
  } catch (error) {
    report.check = { ok: false, error: error.message };
  }

  let fetched;
  try {
    fetched = await (options.fetchScriptImpl || fetchScript)(config, requestOptions);
  } catch (error) {
    report.ok = false;
    report.status = 'error';
    report.error = error.message;
    report.warning = `${FAILED_PREFIX}: ${error.message}; using vendored oracle`;
    if (!report.check.ok) report.warning += ` (/check: ${report.check.error})`;
    return attachInternal(report, { ok: false, error, raw: null, data: null, oracle: null });
  }

  report.fetched = fetched.sourceHash;
  if (fetched.sourceHash === asset.sourceHash) {
    report.runtime = 'vendored';
    return attachInternal(report, {
      ok: true,
      raw: fetched.raw,
      data: null,
      oracle: null,
      sourceHash: fetched.sourceHash,
    });
  }

  report.changed = true;
  report.status = 'changed';
  report.warning = CHANGED_WARNING;
  let data;
  let parseError = null;
  try {
    data = parseContainer(fetched.raw, { builtin: asset.data.builtin, opc: asset.data.opc });
  } catch (error) {
    parseError = error;
  }
  const savedRel = 'lib/resp/script.new.json';
  const savedAbs = path.join(root, savedRel);
  if (data && options.writeOnChange !== false) {
    fs.mkdirSync(path.dirname(savedAbs), { recursive: true });
    const json = { ...data, sourceHash: fetched.sourceHash };
    fs.writeFileSync(savedAbs, JSON.stringify(json, null, 2));
    report.saved = savedRel;
  }
  let oracle = null;
  let runtimeError = parseError ? parseError.message : null;
  if (data) {
    try {
      const { createOracleFromData } = require('./fast_oracle.js');
      oracle = createOracleFromData(data, fetched.sourceHash);
      oracle.ready();
      report.runtimeReady = true;
      report.runtime = 'fetched-vm';
    } catch (error) {
      runtimeError = error.message;
      oracle = null;
    }
  }
  if (runtimeError) {
    report.error = runtimeError;
    report.instructions = instructionsFor({
      saved: report.saved || savedRel,
      fetchedHash: fetched.sourceHash,
      runtimeReady: false,
      runtimeError,
    });
  } else {
    report.instructions = instructionsFor({
      saved: report.saved || savedRel,
      fetchedHash: fetched.sourceHash,
      runtimeReady: true,
      runtimeError: null,
    });
  }
  return attachInternal(report, {
    ok: true,
    raw: fetched.raw,
    data,
    oracle,
    sourceHash: fetched.sourceHash,
  });
}

let _cache = null;
const _warned = new Set();

function ensureScriptState(options = {}) {
  if (options.fresh || options.fetchImpl) {
    return checkScript(options).catch((error) => ({
      ok: false,
      status: 'error',
      changed: false,
      vendored: null,
      fetched: null,
      selection: null,
      warning: `${FAILED_PREFIX}: ${error.message}; using vendored oracle`,
      error: error.message,
      instructions: [],
    }));
  }
  const config = options.config || {};
  const root = path.resolve(options.root || path.join(__dirname, '..', '..'));
  const key = root + '|' + scriptUrl(config);
  const now = Date.now();
  if (_cache && _cache.key === key && now - _cache.at < 300000) return _cache.promise;
  const promise = checkScript({ ...options, root, config }).catch((error) => ({
    ok: false,
    status: 'error',
    changed: false,
    vendored: null,
    fetched: null,
    selection: null,
    warning: `${FAILED_PREFIX}: ${error.message}; using vendored oracle`,
    error: error.message,
    instructions: [],
  }));
  _cache = { key, at: now, promise };
  return promise;
}

function resetScriptCache() {
  _cache = null;
  _warned.clear();
}

function loginWarningText(report) {
  if (!report) return null;
  if (report.status === 'changed') {
    const lines = [report.warning || CHANGED_WARNING];
    if (Array.isArray(report.instructions)) lines.push(...report.instructions);
    return lines.join('\n');
  }
  if (report.status === 'error') return report.warning || `${FAILED_PREFIX}; using vendored oracle`;
  return null;
}

function warnOnceForLogin(report) {
  const text = loginWarningText(report);
  if (!text) return null;
  const key = report.status === 'changed' ? `changed:${report.fetched}` : `error:${report.error || report.warning}`;
  if (_warned.has(key)) return null;
  _warned.add(key);
  return text;
}

module.exports = {
  CHECK_URL,
  SCRIPT_ROOT,
  CHANGED_WARNING,
  scriptUrl,
  fetchCheck,
  fetchScript,
  unmask,
  decryptWire,
  checkScript,
  ensureScriptState,
  resetScriptCache,
  loginWarningText,
  warnOnceForLogin,
};
