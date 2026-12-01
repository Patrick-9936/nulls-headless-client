'use strict';
const net = require('node:net'),
  path = require('node:path');
const ROOT = '/data/data/com.termux/files/home/nulls-headless-client';
const Store = require(ROOT + '/lib/Store');
const License = require(ROOT + '/utils/NullsLicense');
const LoginMessage = require(ROOT + '/Messaging/Messages/Client/LoginMessage');
const ClientHello = require(ROOT + '/Messaging/Messages/Client/ModernClientHelloMessage');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const cfg = require(ROOT + '/lib/Config').load(ROOT);
License.apply(cfg, ROOT);
const acct = { ...Store.read(ROOT + '/accounts/bot-1.json') };
acct.deviceId ||= crypto.randomBytes(16).toString('hex');
acct.openDeviceId ||= crypto.randomBytes(16).toString('hex');
acct.androidId ||= cfg.androidId;
console.log('account hi/lo', acct.hi, acct.lo);
// build login body
const lm = new LoginMessage(cfg, acct);
lm.encode();
const body = lm.ByteStream.getBytes();
// PRE-SEAL raw envelope (offline, before connect)
const engDir = ROOT + '/tools/v70-engine';
const env = { ...process.env, LIBG64_PATH: cfg.libg64Path };
const out = execFileSync(
  'python3',
  [engDir + '/engine_cli.py', 'sealk', cfg.v70CskHex, cfg.serverPublicKeyHex, cfg.v70K, body.toString('hex')],
  { env, maxBuffer: 1 << 20 },
);
const envelope = Buffer.from(out.toString().trim().split(/\s+/)[0], 'hex');
console.log('pre-sealed envelope', envelope.length, 'B (body', body.length, ')');
// frames
function frame(type, payload, ver) {
  const h = Buffer.alloc(7);
  h.writeUInt16BE(type, 0);
  h.writeUIntBE(payload.length, 2, 3);
  h.writeUInt16BE(ver, 5);
  return Buffer.concat([h, payload]);
}
const chm = new ClientHello(cfg);
chm.encode();
const helloPayload = chm.ByteStream.getBytes();
const hello = frame(10100, helloPayload, 0);
console.log('hello payload', helloPayload.length, 'B');
const login = frame(10101, envelope, cfg.loginHeaderVersion);
const s = new net.Socket();
let t0;
s.setNoDelay(true);
s.connect(cfg.port, cfg.host, () => {
  console.log('connected');
  s.write(hello);
});
let buf = Buffer.alloc(0);
s.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  // parse frames
  while (buf.length >= 7) {
    const type = buf.readUInt16BE(0);
    const len = buf.readUIntBE(2, 3);
    if (buf.length < 7 + len) break;
    const pl = buf.slice(7, 7 + len);
    buf = buf.slice(7 + len);
    console.log('RECV type', type, 'len', len, t0 ? '+' + (Date.now() - t0) + 'ms' : '');
    if (type === 20100) {
      t0 = Date.now();
      s.write(login);
      console.log('sent login INSTANTLY');
    }
    if (type === 20103) {
      console.log('LoginFailed payload:', pl.toString('hex').slice(0, 80));
    }
    if (type === 20104) {
      console.log('*** LOGIN OK ***');
    }
  }
});
s.on('close', () => {
  console.log('closed', t0 ? 'login->close ' + (Date.now() - t0) + 'ms' : '(before login)');
  process.exit(0);
});
s.on('error', (e) => console.log('err', e.message));
setTimeout(() => {
  console.log('timeout');
  s.destroy();
}, 15000);
