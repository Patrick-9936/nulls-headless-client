// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const nacl = require('tweetnacl');
const { loadAsset, loadDynamicAsset } = require('./asset.js');
const { parseContainer, hashDecoded } = require('./container.js');
const { diffScripts, buildDiffFile } = require('./script_diff.js');

const CHECK_URL = 'https://wildcat-api.dnull.xyz/check';
const SCRIPT_ROOT = 'https://wildcat-api.dnull.xyz/v2/script';
const DEFAULT_PACKAGE = 'daniillnull.nulls.brawlstars';
const DEFAULT_VERSION = '70.877';
const SERVER_PK = Buffer.from('884045ecc249b4f065077ba63f8514de6e9dd56a46efb93bbb13141fc7f32247', 'hex');
const USER_AGENT = 'wildcat/4.2.1';
const CHANGED_WARNING = 'Wildcat script changed: resp oracle may be stale';
const FAILED_PREFIX = 'Wildcat script check failed';

function scriptVersion(config: Record<string, any> = {}) {
  if (config.appBinaryVersion) return String(config.appBinaryVersion);
  if (config.major !== undefined && config.minor !== undefined) return `${config.major}.${config.minor}`;
  return DEFAULT_VERSION;
}

function scriptUrl(config: Record<string, any> = {}) {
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
  if (out.subarray(4, 8).toString('hex') !== out.subarray(8, 12).toString('hex')) throw new Error('unmask check failed');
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

async function fetchScript(config: Record<string, any> = {}, options: Record<string, any> = {}) {
  const pair = nacl.box.keyPair();
  const clientPk = Buffer.from(pair.publicKey).toString('hex').toUpperCase();
  const url = `${scriptUrl(config)}?client_pk=${clientPk}`;
  const { status, body } = await request(url, options);
  const stage1 = decryptWire(body, Buffer.from(pair.secretKey));
  const raw = unmask(stage1);
  return { status, url: scriptUrl(config), raw, sourceHash: hashDecoded(raw), stamp: raw.readUInt32BE(0) };
}

async function fetchCheck(options: Record<string, any> = {}) {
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

function instructionsFor({ saved, fetchedHash, runtimeReady, runtimeError, runtime = 'fetched-vm', summary = '', dynamicAsset = null, dynamicError = null }) {
  const lines = [`Fetched script saved to ${saved} (sha256: ${fetchedHash}).`];
  if (summary) lines.push(`Change scope: ${summary}`);
  if (runtime === 'dynamic-aot' || runtime === 'fetched-fast') {
    lines.push(`Fast AOT oracle loaded from ${dynamicAsset || 'lib/resp/script.dynamic.bin'} (sourceHash matches fetched script).`);
    lines.push('No rebuild needed: login computes resp from this script at AOT speed.');
  } else if (runtimeReady) {
    lines.push('Runtime execution of the fetched script uses the interpreter (~41 s per token) while it differs from the vendored copy.');
    lines.push('To compute resp at AOT speed: node Program.js resp-rebuild');
    lines.push('  (or: python3 scripts/build_resp_aot.py lib/resp/script.new.json --out lib/resp/script.dynamic.bin)');
    if (dynamicError) lines.push(`Dynamic AOT asset not usable: ${dynamicError}`);
    lines.push('Then re-run: node Program.js script-check — script.dynamic.bin is loaded when its sourceHash matches the fetched script.');
  } else {
    lines.push(`Runtime execution of the fetched script failed: ${runtimeError}. Login will stop until the vendored oracle is updated.`);
    lines.push('To build a fast AOT asset for the fetched script: node Program.js resp-rebuild');
    lines.push('Then re-run: node Program.js script-check');
  }
  lines.push(`To vendor it: node scripts/pack_resp_asset.js ${saved} --aot <aot.js> --fast <fast.js> (optional)`);
  return lines;
}

async function checkScript(options: Record<string, any> = {}) {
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
    dynamic: null,
    diff: null,
    changeScope: null,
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
  const diffRel = 'lib/resp/script.diff.json';
  const dynamicRel = 'lib/resp/script.dynamic.bin';
  const savedAbs = path.join(root, savedRel);
  if (data && options.writeOnChange !== false) {
    fs.mkdirSync(path.dirname(savedAbs), { recursive: true });
    const json = { ...data, sourceHash: fetched.sourceHash };
    fs.writeFileSync(savedAbs, JSON.stringify(json, null, 2));
    report.saved = savedRel;
  }

  // Lightweight structural diff against the vendored script: no VM run.
  let diff = null;
  let summary = '';
  if (data) {
    try {
      diff = diffScripts(asset.data, data);
      summary = diff.summary;
      report.changeScope = {
        summary,
        respChanged: diff.respChanged,
        respChanges: diff.respChanges.slice(0, 8),
        atomsAdded: diff.atoms.added.length,
        atomsRemoved: diff.atoms.removed.length,
        notableAtomsAdded: diff.atoms.notableAdded.slice(0, 12),
        notableAtomsRemoved: diff.atoms.notableRemoved.slice(0, 12),
        functionsChanged: diff.functions.changed.length,
        functionsAdded: diff.functions.added.length,
        functionsRemoved: diff.functions.removed.length,
      };
      report.warning = `${CHANGED_WARNING} — ${summary}`;
      if (options.writeOnChange !== false) {
        const diffAbs = path.join(root, diffRel);
        fs.mkdirSync(path.dirname(diffAbs), { recursive: true });
        fs.writeFileSync(
          diffAbs,
          JSON.stringify(buildDiffFile(diff, { vendoredHash: asset.sourceHash, fetchedHash: fetched.sourceHash }), null, 2),
        );
        report.diff = diffRel;
      }
    } catch (error) {
      report.diffError = error.message;
    }
  }

  // Oracle creation is lazy: script-check only needs the diff and the asset check;
  // the engine (AOT or interpreter) is built when login actually computes resp.
  let oracle = null;
  let runtimeError = parseError ? parseError.message : null;
  let dynamicError = null;
  let dynamicAsset = null;
  let getOracle = null;
  if (data) {
    // A rebuilt asset (script.dynamic.bin) matching the fetched sourceHash runs at AOT speed.
    const dynamicAbs = options.dynamicAssetPath ? path.resolve(root, options.dynamicAssetPath) : path.join(root, dynamicRel);
    try {
      dynamicAsset = loadDynamicAsset(fetched.sourceHash, dynamicAbs);
      if (dynamicAsset) {
        report.runtimeReady = true;
        report.runtime = 'dynamic-aot';
        report.dynamic = { loaded: true, file: dynamicRel, sourceHash: dynamicAsset.sourceHash, aotHash: dynamicAsset.aotHash };
      } else {
        report.dynamic = { loaded: false, file: dynamicRel, reason: 'absent or sourceHash mismatch' };
      }
    } catch (error) {
      dynamicAsset = null;
      dynamicError = error.message;
      report.dynamic = { loaded: false, file: dynamicRel, error: error.message };
    }
    if (!dynamicAsset) {
      report.runtimeReady = true;
      report.runtime = 'fetched-vm';
    }
    getOracle = () => {
      if (oracle) return oracle;
      const respOracle = require('./fast_oracle.js');
      oracle = dynamicAsset
        ? respOracle.createOracleFromDynamicAsset(dynamicAsset)
        : respOracle.createOracleFromData(data, fetched.sourceHash);
      oracle.ready();
      return oracle;
    };
  }
  if (runtimeError) {
    report.error = runtimeError;
    report.instructions = instructionsFor({
      saved: report.saved || savedRel,
      fetchedHash: fetched.sourceHash,
      runtimeReady: false,
      runtimeError,
      runtime: report.runtime,
      summary,
      dynamicAsset: report.dynamic && report.dynamic.loaded ? report.dynamic.file : null,
      dynamicError,
    });
  } else {
    report.instructions = instructionsFor({
      saved: report.saved || savedRel,
      fetchedHash: fetched.sourceHash,
      runtimeReady: true,
      runtimeError: null,
      runtime: report.runtime,
      summary,
      dynamicAsset: report.dynamic && report.dynamic.loaded ? report.dynamic.file : null,
      dynamicError,
    });
  }
  return attachInternal(report, {
    ok: true,
    raw: fetched.raw,
    data,
    oracle,
    getOracle,
    sourceHash: fetched.sourceHash,
  });
}

let _cache = null;
const _warned = new Set();

function ensureScriptState(options: Record<string, any> = {}) {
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
