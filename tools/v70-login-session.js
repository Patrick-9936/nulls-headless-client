#!/usr/bin/env node
'use strict';
// Полный сеанс входа: ClientHello -> ServerHello -> Login, с управляемым
// конвертом. В отличие от tools/v70-shbind.js (который был написан, когда
// сервер не отвечал на одиночный hello) здесь нет «прайминга» вторым hello:
// сначала ждём ServerHello, только потом запечатываем логин.
//
// Usage:
//   node tools/v70-login-session.js <account.json> [--nonce static|session]
//        [--ab random|zero|session] [--body account|game] [--timeout ms]
//
// Печатает один JSON: кадры сервера (по типу), время до них и исход.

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

const accountFile = argv.find((a) => !a.startsWith('--'));
if (!accountFile) {
  console.error(
    'usage: node tools/v70-login-session.js <account.json> [--nonce static|session] [--ab random|zero|session] [--body account|game]',
  );
  process.exit(2);
}

const timeout = Number(opt('timeout', 12000));
const nonceMode = opt('nonce', 'static');
const abMode = opt('ab', 'random');
const bodyMode = opt('body', 'account');
const sendDelay = Number(opt('delay', 0));
const host = opt('host', null);
const port = Number(opt('port', 0)) || null;

const config = Config.load(ROOT);
const account = Store.read(path.resolve(accountFile), { hi: 0, lo: 0 });
account.androidId ??= config.androidId || crypto.randomBytes(8).toString('hex');
account.deviceId ??= crypto.randomBytes(16).toString('hex');
account.openDeviceId ??= '';
License.apply(config, ROOT);

const engine = path.join(ROOT, 'tools', 'v70-engine', 'engine_cli.py');
const engineEnv = { ...process.env, LIBG64_PATH: config.libg64Path || process.env.LIBG64_PATH || '' };

function frame(type, payload, version) {
  const header = Buffer.alloc(7);
  header.writeUInt16BE(type, 0);
  header.writeUIntBE(payload.length, 2, 3);
  header.writeUInt16BE(version, 5);
  return Buffer.concat([header, payload]);
}

function bodyBytes() {
  if (bodyMode === 'game') {
    const plain = fs.readFileSync(path.join(__dirname, 'fixtures', 'v70-pcap-2026-11-29', 'login-339.bin'));
    return { body: null, raw: plain.subarray(7) };
  }
  const login = new LoginMessage(config, account);
  return { body: login.encode(), raw: null };
}

function seal(plaintext, nonceHex) {
  const args = nonceHex
    ? ['sealn', config.v70CskHex, config.serverPublicKeyHex, config.v70K, nonceHex, plaintext.toString('hex')]
    : ['sealk', config.v70CskHex, config.serverPublicKeyHex, config.v70K, plaintext.toString('hex')];
  const out = execFileSync('python3', [engine, ...args], { maxBuffer: 1 << 20, env: engineEnv })
    .toString()
    .trim()
    .split('\n')[0];
  return Buffer.from(out, 'hex');
}

const hello = new ModernClientHello(config);
hello.encode();
const helloFrame = frame(config.packetIds?.clientHello ?? 10100, hello.ByteStream.getBytes(), 0);

const socket = net.connect(port || config.port, host || config.host);
socket.setNoDelay(true);
const t0 = Date.now();
const events = [];
let buffer = Buffer.alloc(0);
let sent = false;

function note(line) {
  events.push({ t: Date.now() - t0, line });
}

function finish(extra) {
  const out = { events, ...extra };
  socket.destroy();
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

function sendLogin(shNonce) {
  if (sent) return;
  sent = true;
  const { body, raw } = bodyBytes();
  let a;
  let b;
  if (abMode === 'zero') {
    a = Buffer.alloc(24);
    b = Buffer.alloc(24);
  } else if (abMode === 'session') {
    a = shNonce;
    b = shNonce;
  } else {
    a = crypto.randomBytes(24);
    b = crypto.randomBytes(24);
  }
  let envelope;
  if (bodyMode === 'game') {
    envelope = raw; // подлинный конверт игры: тело уже запечатано, префикс не наш
  } else {
    const plain = Buffer.concat([Buffer.from([0x18]), a, b, body]);
    envelope = seal(plain, nonceMode === 'session' ? shNonce.toString('hex') : null);
  }
  socket.write(frame(config.packetIds?.login ?? 10101, envelope, 10));
  note(`sent Login(${envelope.length}) nonce=${nonceMode} ab=${abMode} body=${bodyMode}`);
}

socket.on('connect', () => {
  note('connected');
  socket.write(helloFrame);
  note(`sent ClientHello(${helloFrame.length})`);
  // Если ServerHello не придёт за 5 с, всё равно пробуем логин: часть
  // серверных конфигураций не отвечает на одиночный hello.
  setTimeout(() => {
    if (!sent && !socket.destroyed) {
      note('no ServerHello in 5s, sending login anyway');
      sendLogin(Buffer.alloc(24));
    }
  }, 5000);
});

socket.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  let offset = 0;
  while (offset + 7 <= buffer.length) {
    const type = buffer.readUInt16BE(offset);
    const len = buffer.readUIntBE(offset + 2, 3);
    if (buffer.length < offset + 7 + len) break;
    const body = buffer.subarray(offset + 7, offset + 7 + len);
    offset += 7 + len;
    note(`<- ${type}(${len})`);
    if (type === 20100 && !sent) {
      const inner = body.readUInt32BE(0);
      const nonce = body.subarray(4, 4 + inner);
      note(`ServerHello nonce ${nonce.toString('hex')}`);
      // Сервер может ждать, пока сессия «дозреет»: живая игра шлёт логин
      // через ~1.1 с после ServerHello.
      if (sendDelay > 0) setTimeout(() => sendLogin(nonce), sendDelay);
      else sendLogin(nonce);
    }
    if (type === 20104) finish({ result: 'LoginOk' });
    if (type === 20103) finish({ result: 'LoginFailed' });
  }
  buffer = buffer.subarray(offset);
});

socket.on('close', () => finish({ result: 'closed' }));
socket.on('error', (e) => finish({ result: 'error', error: e.code }));
setTimeout(() => finish({ result: 'timeout' }), timeout);
