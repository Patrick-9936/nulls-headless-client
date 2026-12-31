export {};
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { EventEmitter } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const ACCOUNT = { hi: 0, lo: 281202058, passToken: 'tok', deviceId: '25028PC03G' };
const ERROR_STRING = 'safetynet or google play integrity api feature not declared';

function encodeLogin(config, account) {
  const LoginMessage = require('../Messaging/Messages/Client/LoginMessage');
  const m = new LoginMessage({ ...CONFIG, ...config }, { ...ACCOUNT, ...account });
  m.encode();
  return Buffer.from(m.ByteStream.getBytes());
}

test('Login +0x178 defaults to empty string and honours integrity overrides', () => {
  const base = encodeLogin({}, {});
  assert.equal(base.includes(Buffer.from('AAA')), false);
  assert.equal(encodeLogin({ loginIntegrity: 'AAA' }, {}).includes(Buffer.from('AAA')), true);
  assert.equal(encodeLogin({ loginStr178: 'BBB' }, {}).includes(Buffer.from('BBB')), true);
  assert.equal(encodeLogin({ loginIntegrity: 'AAA' }, { integrityToken: 'CCC' }).includes(Buffer.from('CCC')), true);
  const error = encodeLogin({ loginStr178: ERROR_STRING }, {});
  assert.equal(error.length - base.length, ERROR_STRING.length);
  assert.equal(error.includes(Buffer.from(ERROR_STRING)), true);
});

test('Client stops after one silent-close login rejection unless loginRetry allows more', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-integrity-'));
  fs.copyFileSync(path.join(ROOT, 'config.json'), path.join(root, 'config.json'));
  fs.copyFileSync(path.join(ROOT, 'client-license.bin'), path.join(root, 'client-license.bin'));
  fs.writeFileSync(path.join(root, 'account.json'), JSON.stringify(ACCOUNT));
  let lastSocket;
  const original = net.Socket;
  class FakeSocket extends EventEmitter {
    setTimeout() {}
    connect(port, host, ready) {
      lastSocket = this;
      setImmediate(ready);
    }
    write(chunk, cb) {
      if (typeof cb === 'function') cb();
      return true;
    }
    destroy(error) {
      if (error) this.emit('error', error);
      this.emit('close');
    }
    resume() {}
    pause() {}
  }
  net.Socket = FakeSocket;
  try {
    delete require.cache[require.resolve('../lib/Client')];
    const Client = require('../lib/Client');
    const options = { root, account: 'account.json', noAccountLock: true, reconnect: true };
    const c = new Client(options);
    assert.equal(c.loginRetry, 0);
    const pending = c.connect();
    await new Promise((r) => setImmediate(r));
    c.messaging.loginSent = true;
    lastSocket.emit('close');
    await assert.rejects(pending, /do not retry from the same IP/);
    assert.equal(c.state, 'blocked');
    assert.equal(c.reconnectTimer, undefined);
    c.close();

    const d = new Client({ ...options, loginRetry: 1 });
    assert.equal(d.loginRetry, 1);
    const retry = d.connect();
    await new Promise((r) => setImmediate(r));
    d.messaging.loginSent = true;
    lastSocket.emit('close');
    await new Promise((r) => setImmediate(r));
    assert.equal(d.loginRejections, 1);
    assert.ok(d.reconnectTimer, 'explicit loginRetry allows the first retry');
    clearTimeout(d.reconnectTimer);
    d.reconnectTimer = null;
    d._open();
    await new Promise((r) => setImmediate(r));
    d.messaging.loginSent = true;
    lastSocket.emit('close');
    await assert.rejects(retry, /do not retry from the same IP/);
    assert.equal(d.loginRejections, 2);
    d.close();
  } finally {
    net.Socket = original;
  }
});
