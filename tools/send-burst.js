#!/usr/bin/env node
'use strict';
// True burst: ClientHello and Login leave in the same breath.
// The v70 seal does not depend on the session, so it can be computed BEFORE the
// socket exists. That makes the client behave like the real one — two frames back
// to back with no round trip in between — instead of sealing after ServerHello and
// letting seconds tick away.
//
// Usage: node tools/send-burst.js <account.json> [--timeout ms]
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const Store = require('../lib/Store');
const LoginMessage = require('../Messaging/Messages/Client/LoginMessage');
const ModernClientHello = require('../Messaging/Messages/Client/ModernClientHelloMessage');
const License = require('../utils/NullsLicense');

const argv = process.argv.slice(2);
const accountFile = argv.find((a) => !a.startsWith('--'));
const timeoutArg = argv.indexOf('--timeout');
const timeout = timeoutArg >= 0 ? Number(argv[timeoutArg + 1]) : 12000;

if (!accountFile) {
  console.error('usage: node tools/send-burst.js <account.json> [--timeout ms] [--after]');
  process.exit(2);
}

const config = require('../lib/Config').load(ROOT);
const account = Store.read(path.resolve(accountFile), { hi: 0, lo: 0 });
account.deviceId ??= crypto.randomBytes(16).toString('hex');
account.openDeviceId ??= '';
License.apply(config, ROOT);

// --- frames -----------------------------------------------------------------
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

config.loginBodyProfile = 'v70live';
const login = new LoginMessage(config, account);
const body = login.encode();
if (!Buffer.isBuffer(body)) throw new Error('v70live encoder returned no buffer');

// Same framing the live client uses: [u8 24][24B][24B][body].
const ab = process.env.WC_AB ? Buffer.from(process.env.WC_AB, 'hex') : null;
const plain = Buffer.concat([
  Buffer.from([24]),
  ab ? ab.subarray(0, 24) : crypto.randomBytes(24),
  ab ? ab.subarray(24, 48) : crypto.randomBytes(24),
  body,
]);

const engineDir = config.v70EngineDir || path.join(ROOT, 'tools', 'v70-engine');
const env = { ...process.env };
if (config.libg64Path) env.LIBG64_PATH = config.libg64Path;
const args = config.v70K
  ? ['sealk', config.v70CskHex, config.serverPublicKeyHex, config.v70K, plain.toString('hex')]
  : ['seal', config.v70CskHex, config.serverPublicKeyHex, plain.toString('hex')];
const sealed = Buffer.from(
  execFileSync(config.pythonPath || 'python3', [path.join(engineDir, 'engine_cli.py'), ...args], {
    env,
    maxBuffer: 1 << 20,
    timeout: 180000,
  })
    .toString('utf8')
    .trim()
    .split(/\s+/)[0],
  'hex',
);
const loginFrame = frame(config.packetIds.login ?? 10101, sealed, config.loginHeaderVersion ?? 10);

console.log(`hello ${helloFrame.length}B  login ${loginFrame.length}B  burst`);

// --- transport --------------------------------------------------------------
const afterHello = process.argv.includes('--after');
const socket = new net.Socket();
let got = 0;
const seen = [];
let sentAfter = false;
socket.on('data', (buf) => {
  got += buf.length;
  // Precomputed login fired the instant ServerHello lands: rules out the case
  // where the server closes its session window faster than a 3 s seal.
  if (afterHello && !sentAfter && buf.length >= 2 && buf.readUInt16BE(0) === 20100) {
    sentAfter = true;
    socket.write(loginFrame);
    console.log('sent precomputed login immediately after ServerHello');
  }
  let o = 0;
  while (o + 7 <= buf.length) {
    const type = buf.readUInt16BE(o);
    const len = buf.readUIntBE(o + 2, 3);
    const ver = buf.readUInt16BE(o + 5);
    seen.push(`${type}:${len}:${ver}`);
    if (len === 0 || o + 7 + len > buf.length) break;
    o += 7 + len;
  }
});
socket.on('error', (e) => {
  console.log(`error ${e.code || e.message}`);
  finish('ERR');
});
socket.on('close', () => finish('SILENT'));
socket.on('connect', () => {
  if (afterHello) {
    // Precomputed login, held until ServerHello so it leaves within microseconds
    // of the server opening its window.
    socket.write(helloFrame);
    console.log('sent hello, login held until ServerHello');
    return;
  }
  socket.write(Buffer.concat([helloFrame, loginFrame]));
  console.log('sent hello+login back to back');
});
const timer = setTimeout(() => finish('TIMEOUT'), timeout);
let done = false;
function finish(why) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  console.log(`outcome ${why}  bytes=${got}  frames=[${seen.join(' ')}]`);
  try {
    socket.destroy();
  } catch (e) {}
  process.exit(0);
}
socket.connect(config.port, config.host);
