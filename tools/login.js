#!/usr/bin/env node
'use strict';
// Single entry point for the v70 login attempt, wired with everything that was
// measured against the live client:
//   * body:      v70live profile (235 B, byte-identical to the game's frame)
//   * framing:   [u8 24][24B][24B][body]  (recovered by decrypting a live login)
//   * envelope:  v70 engine seal, nonce = blake2b(cpk || server_pk)
//   * handshake: hello → ServerHello → login (the order the real client uses)
//
// Usage: node tools/login.js <account.json> [--burst] [--timeout ms] [--json]
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

// The messaging layer logs through a global shim; keep it quiet unless --verbose.
global.Debugger = process.argv.includes('--verbose')
  ? { info: (...a) => console.error('  [i]', ...a), warn: (...a) => console.error('  [w]', ...a), error: (...a) => console.error('  [e]', ...a) }
  : { info() {}, warn() {}, error() {} };
const Store = require('../lib/Store');
const Queue = require('../DataStream/Queue');
const Messaging = require('../Messaging/Messaging');
const License = require('../utils/NullsLicense');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes('--' + name);
const opt = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const accountFile = argv.find((a) => !a.startsWith('--'));
const timeout = Number(opt('timeout', 15000));
const burst = flag('burst');
const asJson = flag('json');

if (!accountFile) {
  console.error('usage: node tools/login.js <account.json> [--burst] [--timeout ms] [--json]');
  process.exit(2);
}

const config = { ...Store.read(path.join(ROOT, 'config.json')) };
// Everything below is the measured configuration, not a sweep.
config.loginBodyProfile = 'v70live';
config.v70Plaintext = 'twononce';
config.loginEncoder = 'legacy';
config.loginLayout = 'native';
licenseGuard(config);

function licenseGuard(cfg) {
  try { License.apply(cfg, ROOT); } catch (e) { console.error('license:', e.message); }
}

const account = Store.read(path.resolve(accountFile), { hi: 0, lo: 0 });
account.deviceId ??= crypto.randomBytes(16).toString('hex');
account.openDeviceId ??= '';
account.idForVendor ??= account.deviceId;
account.androidId ??= config.androidId || crypto.randomBytes(8).toString('hex');

const result = { outcome: null, gotHello: false, frames: [], ms: null, error: null };

function frameType(buf, off) {
  return { type: buf.readUInt16BE(off), len: buf.readUIntBE(off + 2, 3), ver: buf.readUInt16BE(off + 5) };
}

const socket = new net.Socket();
const queue = new Queue();
const started = Date.now();
let settled = false;
let timer = null;

function finish(outcome) {
  if (settled) return;
  settled = true;
  result.outcome = outcome;
  result.ms = Date.now() - started;
  if (timer) clearTimeout(timer);
  try { socket.destroy(); } catch (e) {}
  if (asJson) console.log(JSON.stringify(result, null, 2));
  else {
    const frames = result.frames.length ? ` frames=[${result.frames.join(' ')}]` : '';
    console.log(`${outcome.padEnd(9)} ${String(result.ms).padStart(6)} ms${frames}${result.error ? '  ' + result.error : ''}`);
  }
  process.exit(result.outcome === 'OK' ? 0 : 1);
}

const messaging = new Messaging(socket, queue, {
  config,
  account,
  action: { mode: 'login', once: false },
  root: ROOT,
  reconnect: () => {},
});
messaging.saveAccount = () => {};
messaging.saveConfig = () => {};
messaging.onPacket = (type, payload) => {
  const ids = config.packetIds;
  if (type === ids.serverHello) { result.gotHello = true; return; }
  if (type === ids.loginFailed) {
    result.replyType = type;
    result.code = payload.length >= 4 ? payload.readInt32BE(0) : null;
    finish('FAILED');
    return;
  }
  const okIds = [ids.loginOk, ...(ids.loginOkCandidates || [])];
  if (okIds.includes(type)) { result.replyType = type; finish('OK'); }
};

// Log frames by their plaintext 7-byte header; the payload is ciphertext.
let raw = Buffer.alloc(0);
socket.on('data', (chunk) => {
  raw = Buffer.concat([raw, chunk]);
  while (raw.length >= 7) {
    const f = frameType(raw, 0);
    if (f.type === 0) break;
    if (raw.length < 7 + f.len) break;
    result.frames.push(`${f.type}:${f.len}`);
    // ServerHello is plaintext-header only, so the flow can continue from the raw
    // wire without waiting for the decrypt path.
    if (f.type === (config.packetIds.serverHello ?? 20100) && !result.gotHello) {
      result.gotHello = true;
      if (!burst) {
        try { messaging.sendPepperLogin(); } catch (e) { result.error = e.message; }
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => finish('TIMEOUT'), timeout);
      }
    }
    raw = raw.subarray(7 + f.len);
  }
});

socket.on('connect', () => {
  try {
    messaging.sendPepperAuthentication();
    if (burst) messaging.sendPepperLogin();
    if (burst && !result.gotHello) {
      // The login leaves with the hello, so the reply timer starts now.
      timer = setTimeout(() => finish(result.gotHello ? 'TIMEOUT' : 'NOHELLO'), timeout);
    }
  } catch (e) {
    result.error = e.message;
    finish('ERROR');
  }
});
socket.on('error', (e) => { result.error = e.code || e.message; finish(result.gotHello ? 'SILENT' : 'CONNFAIL'); });
socket.on('close', () => finish(result.gotHello ? 'SILENT' : 'NOHELLO'));
socket.on('timeout', () => finish(result.gotHello ? 'TIMEOUT' : 'NOHELLO'));

timer = setTimeout(() => finish('NOHELLO'), timeout);
socket.connect(config.port, config.host);