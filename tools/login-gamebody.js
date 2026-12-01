#!/usr/bin/env node
'use strict';
// Experiment runner: send the v70 ClientHello, wait for ServerHello, then send a
// Login whose plaintext is
//
//     [u8 0x18][A 24][B 24][BODY 235 = the live game's body]
//
// The body is taken verbatim from tools/fixtures/v70-live/login-plain-284.bin
// bytes 49..284, so nothing about the account content differs from the game.
// Only A/B (the two 24-byte client values) are varied between runs. The
// envelope is produced by the real v70 seal (tools/v70-engine, sealk with a
// pre-derived K for a fresh csk) — no crypto is faked.
//
// Usage:
//   node tools/login-gamebody.js --label randomab [--ab <48 hex>] [--random]
//        [--csk <64 hex>] [--k <64 hex>] [--timeout ms] [--body <path>] [--verbose]
//
// If --csk/--k are omitted the pinned keypair from config.json (v70CskHex/v70K)
// is used. Output is one JSON object on the last line.

const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const Store = require('../lib/Store');
const ModernClientHello = require('../Messaging/Messages/Client/ModernClientHelloMessage');
const License = require('../utils/NullsLicense');

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const flag = (name) => argv.includes('--' + name);

const timeout = Number(opt('timeout', 9000));
const label = opt('label', 'run');
const bodyPath = opt('body', path.join(ROOT, 'tools', 'fixtures', 'v70-live', 'login-plain-284.bin'));
const verbose = flag('verbose');

const config = require('../lib/Config').load(ROOT);
try {
  License.apply(config, ROOT);
} catch (e) {
  if (verbose) console.error('license:', e.message);
}

// --- plaintext body: the live game's own -----------------------------------
const fixture = fs.readFileSync(bodyPath);
const body = Buffer.from(fixture.subarray(49, 284));
if (body.length !== 235) throw new Error(`fixture body is ${body.length} B, expected 235`);
if (fixture[0] !== 0x18) throw new Error(`fixture prefix is 0x${fixture[0].toString(16)}, expected 0x18`);

// --- A / B -----------------------------------------------------------------
const abHex = opt('ab', null);
let A, B;
if (abHex) {
  const ab = Buffer.from(abHex, 'hex');
  if (ab.length !== 48) throw new Error('--ab must be 48 bytes (96 hex chars)');
  A = ab.subarray(0, 24);
  B = ab.subarray(24, 48);
} else {
  A = crypto.randomBytes(24);
  B = crypto.randomBytes(24);
}

const plain = Buffer.concat([Buffer.from([0x18]), A, B, body]);
if (plain.length !== 284) throw new Error(`plaintext is ${plain.length} B, expected 284`);

// --- seal with the real engine ---------------------------------------------
const cskHex = opt('csk', config.v70CskHex);
const kHex = opt('k', config.v70K);
const engineDir = config.v70EngineDir || path.join(ROOT, 'tools', 'v70-engine');
const env = { ...process.env };
if (config.libg64Path) env.LIBG64_PATH = config.libg64Path;

const sealArgs = kHex
  ? ['sealk', cskHex, config.serverPublicKeyHex, kHex, plain.toString('hex')]
  : ['seal', cskHex, config.serverPublicKeyHex, plain.toString('hex')];
const sealStarted = Date.now();
const sealOut = execFileSync(config.pythonPath || 'python3', [path.join(engineDir, 'engine_cli.py'), ...sealArgs], {
  env,
  maxBuffer: 1 << 20,
  timeout: 180000,
});
const sealed = Buffer.from(sealOut.toString('utf8').trim().split(/\s+/)[0], 'hex');
const sealMs = Date.now() - sealStarted;
if (sealed.length !== 284 + 48) throw new Error(`envelope is ${sealed.length} B, expected 332`);

// --- frames ----------------------------------------------------------------
function frame(type, payload, version) {
  const header = Buffer.alloc(7);
  header.writeUInt16BE(type, 0);
  header.writeUIntBE(payload.length, 2, 3);
  header.writeUInt16BE(version, 5);
  return Buffer.concat([header, payload]);
}

const hello = new ModernClientHello(config);
hello.encode();
const helloFrame = frame(config.packetIds.clientHello ?? 10100, hello.ByteStream.getBytes(), 0);
const loginFrame = frame(config.packetIds.login ?? 10101, sealed, config.loginHeaderVersion ?? 10);

const report = {
  label,
  ab: A.toString('hex') + B.toString('hex'),
  plainLen: plain.length,
  plainHead: plain.subarray(0, 8).toString('hex'),
  bodyHead: body.subarray(0, 16).toString('hex'),
  csk: cskHex.slice(0, 8) + '…',
  cpk: sealed.subarray(0, 32).toString('hex'),
  mac: sealed.subarray(32, 48).toString('hex'),
  helloLen: helloFrame.length,
  loginLen: loginFrame.length,
  sealMs,
  frames: [],
  outcome: 'UNKNOWN',
  sentHelloMs: null,
  sentLoginMs: null,
  finAfterMs: null,
  closed: false,
};

if (flag('dry')) {
  report.outcome = 'DRY';
  console.log(JSON.stringify(report));
  process.exit(0);
}

// --- transport -------------------------------------------------------------
const socket = new net.Socket();
const t0 = Date.now();
let buf = Buffer.alloc(0);
let done = false;
let gotServerHello = false;

function finish(outcome, extra) {
  if (done) return;
  done = true;
  report.outcome = outcome;
  if (extra) Object.assign(report, extra);
  clearTimeout(timer);
  try {
    socket.destroy();
  } catch (e) {}
  console.log(JSON.stringify(report));
  process.exit(0);
}

socket.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 7) {
    const type = buf.readUInt16BE(0);
    const len = buf.readUIntBE(2, 3);
    const ver = buf.readUInt16BE(5);
    if (len > 1 << 20) {
      report.frames.push(`${type}:${len}:${ver}@badlen`);
      buf = Buffer.alloc(0);
      break;
    }
    if (buf.length < 7 + len) break;
    const payload = buf.subarray(7, 7 + len);
    buf = buf.subarray(7 + len);
    report.frames.push({ id: type, len, ver, t: Date.now() - t0, head: payload.subarray(0, 16).toString('hex') });
    if (verbose) console.error(`  <- ${type} len=${len} ver=${ver} t=${Date.now() - t0}`);
    if (type === (config.packetIds.serverHello ?? 20100) && !gotServerHello) {
      gotServerHello = true;
      // Login goes out the instant ServerHello lands.
      socket.write(loginFrame);
      report.sentLoginMs = Date.now() - t0;
      if (verbose) console.error(`  -> login ${loginFrame.length}B at t=${report.sentLoginMs}`);
    } else if (type === (config.packetIds.loginFailed ?? 20103)) {
      finish('LOGIN_FAILED', { code: payload.length >= 4 ? payload.readInt32BE(0) : null });
    } else if (type === (config.packetIds.loginOk ?? 20104)) {
      finish('LOGIN_OK');
    }
  }
});

socket.on('end', () => {
  report.finAfterMs = Date.now() - t0;
  if (!done) finish('FIN');
});
socket.on('close', () => {
  if (!done) finish('FIN');
});
socket.on('error', (e) => finish('ERROR', { error: e.code || e.message }));
socket.on('timeout', () => finish('TIMEOUT'));

const timer = setTimeout(() => finish('TIMEOUT'), timeout);
socket.connect(config.port, config.host, () => {
  socket.write(helloFrame);
  report.sentHelloMs = Date.now() - t0;
  if (verbose) console.error(`  -> hello ${helloFrame.length}B at t=${report.sentHelloMs}`);
});
