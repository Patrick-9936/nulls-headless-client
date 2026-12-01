#!/usr/bin/env node
'use strict';
// Probe: bind the login envelope to the ServerHello nonce of the *same* TCP
// connection.
//
// Everything in this repo so far sealed the login before the socket existed
// (static nonce blake2b(cpk||spk)), which reproduces the game's captured frame
// byte-for-byte — and the server still drops it. This probe does the opposite:
// it reads the 24-byte ServerHello nonce from the live connection and seals the
// body with it (engine sealn), varying what goes into the A/B prefix of the
// plaintext.
//
// Usage:
//   node tools/v70-shbind.js <account.json> [--variant ab|random|fixture|static]
//        [--body game|account] [--timeout ms] [--json]
//
// Frames the server sends are printed by type/length only — the header is
// plaintext, so LoginOk is visible without any crypto.

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const Store = require('../lib/Store');
const Config = require('../lib/Config');
const LoginMessage = require('../Messaging/Messages/Client/LoginMessage');
const ModernClientHello = require('../Messaging/Messages/Client/ModernClientHelloMessage');
const License = require('../utils/NullsLicense');

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const flag = (name) => argv.includes('--' + name);

const accountFile = argv.find((a) => !a.startsWith('--'));
if (!accountFile) {
  console.error(
    'usage: node tools/v70-shbind.js <account.json> [--variant ab|random|fixture|static] [--body game|account]',
  );
  process.exit(2);
}

const timeout = Number(opt('timeout', 12000));
const variant = opt('variant', 'ab');
const bodySource = opt('body', 'account');

const config = Config.load(ROOT);
const account = Store.read(path.resolve(accountFile), { hi: 0, lo: 0 });
account.androidId ??= config.androidId || crypto.randomBytes(8).toString('hex');
account.deviceId ??= crypto.randomBytes(16).toString('hex');
account.openDeviceId ??= '';
License.apply(config, ROOT);

const engineDir = path.join(ROOT, 'tools', 'v70-engine');
const loginId = config.packetIds?.login ?? 10101;

// --- frames -----------------------------------------------------------------
function frame(type, payload, version) {
  const header = Buffer.alloc(7);
  header.writeUInt16BE(type, 0);
  header.writeUIntBE(payload.length, 2, 3);
  header.writeUInt16BE(version, 5);
  return Buffer.concat([header, payload]);
}
function splitFrames(buf) {
  const out = [];
  let i = 0;
  while (i + 7 <= buf.length) {
    const type = buf.readUInt16BE(i);
    const len = buf.readUIntBE(i + 2, 3);
    if (buf.length < i + 7 + len) break;
    out.push({ type, len, body: buf.subarray(i + 7, i + 7 + len) });
    i += 7 + len;
  }
  return out;
}

// Тело аккаунта строится тем же энкодером, что и в боевом клиенте.
function accountPlaintext() {
  const login = new LoginMessage(config, account);
  const body = login.encode();
  return { body, prefix: Buffer.from([0x18]) };
}

// Тело подлинной игры из фикстуры: 235 байт после 49-байтового префикса.
function gamePlaintext() {
  const plain = fs.readFileSync(path.join(__dirname, 'fixtures', 'v70-live', 'login-plain-284.bin'));
  return { body: plain.subarray(49), prefix: plain.subarray(0, 1), fixture: plain.subarray(1, 49) };
}

function buildPlaintext(shNonce) {
  const { body, fixture } = bodySource === 'game' ? gamePlaintext() : { ...accountPlaintext(), fixture: null };
  let a, b;
  switch (variant) {
    case 'ab':
      a = shNonce;
      b = crypto.randomBytes(24);
      break;
    case 'random':
      a = crypto.randomBytes(24);
      b = crypto.randomBytes(24);
      break;
    case 'fixture':
      if (!fixture) throw new Error('variant=fixture requires --body game');
      a = fixture.subarray(0, 24);
      b = fixture.subarray(24, 48);
      break;
    default:
      a = Buffer.alloc(24);
      b = Buffer.alloc(24);
  }
  return Buffer.concat([Buffer.from([0x18]), a, b, body]);
}

// sealn: K уже посчитан для этого csk, поэтому шаг занимает секунды, а не минуту.
function seal(plaintext, nonce) {
  const out = execFileSync(
    'python3',
    [
      path.join(engineDir, 'engine_cli.py'),
      'sealn',
      config.v70CskHex,
      config.serverPublicKeyHex,
      config.v70K,
      nonce.toString('hex'),
      plaintext.toString('hex'),
    ],
    { maxBuffer: 1 << 20, env: { ...process.env, LIBG64_PATH: config.libg64Path || process.env.LIBG64_PATH || '' } },
  )
    .toString()
    .trim()
    .split('\n')[0];
  return Buffer.from(out, 'hex');
}

// --- connection -------------------------------------------------------------
const hello = new ModernClientHello(config);
hello.encode();

const socket = net.connect(config.port, config.host);
socket.setNoDelay(true);
let buffer = Buffer.alloc(0);
const received = [];
const t0 = Date.now();

function log(line) {
  if (!flag('json')) console.error(`[${Date.now() - t0}ms] ${line}`);
}

function finish(result) {
  socket.destroy();
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const helloFrame = () => frame(config.packetIds?.clientHello ?? 10100, hello.ByteStream.getBytes(), 0);
// Сервер отдаёт ServerHello только после второго кадра в соединении (проверено
// пробами: один hello — тишина 15 с, hello+hello — ServerHello и открытый сокет).
// Поэтому hello отправляется дважды: первый открывает сессию, второй будит ответ.
socket.on('connect', () => {
  log(`connected ${config.host}:${config.port}`);
  socket.write(helloFrame());
  log('sent ClientHello');
  setTimeout(() => {
    if (!socket.destroyed && !received.length) {
      socket.write(helloFrame());
      log('sent ClientHello (prime)');
    }
  }, 150);
});

socket.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (const f of splitFrames(buffer)) {
    received.push(f.type);
    log(`<- ${f.type}(${f.len})`);
    if (f.type === 20100) {
      // 24-байтовый session-значение сервера: len(24) || nonce
      const inner = f.body.readUInt32BE(0);
      const nonce = f.body.subarray(4, 4 + inner);
      log(`ServerHello nonce ${nonce.toString('hex')}`);
      try {
        const plain = buildPlaintext(nonce);
        if (variant === 'static') {
          // контроль: статический nonce blake2b(cpk||spk), как в боевом клиенте
          const out = execFileSync(
            'python3',
            [
              path.join(engineDir, 'engine_cli.py'),
              'sealk',
              config.v70CskHex,
              config.serverPublicKeyHex,
              config.v70K,
              plain.toString('hex'),
            ],
            { maxBuffer: 1 << 20 },
          )
            .toString()
            .trim()
            .split('\n')[0];
          socket.write(frame(loginId, Buffer.from(out, 'hex'), 10));
        } else {
          socket.write(frame(loginId, seal(plain, nonce), 10));
        }
        log(`sent Login variant=${variant} body=${bodySource}`);
      } catch (error) {
        finish({ connected: true, received, error: error.message });
      }
    }
  }
  buffer = splitFrames(buffer).reduce((rest, f) => rest.subarray(7 + f.len), buffer);
});

socket.on('close', () => finish({ connected: true, received, closedAfterMs: Date.now() - t0 }));
socket.on('error', (e) => finish({ connected: false, error: e.code, received }));
setTimeout(() => finish({ connected: true, received, timeout: true }), timeout);
