export {};
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  net = require('node:net'),
  { EventEmitter } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
const ACCOUNT = { hi: 0, lo: 281202058, passToken: 'tok', deviceId: '25028PC03G' };

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brawltv-login-'));
  fs.copyFileSync(path.join(ROOT, 'config.json'), path.join(root, 'config.json'));
  fs.copyFileSync(path.join(ROOT, 'client-license.bin'), path.join(root, 'client-license.bin'));
  fs.writeFileSync(path.join(root, 'account.json'), JSON.stringify(ACCOUNT));
  return root;
}

test('silent login close writes cooldown, clear diagnosis and blocks immediate relogin', async () => {
  const root = tempRoot();
  let sockets = 0;
  const original = net.Socket;
  class FakeSocket extends EventEmitter {
    setTimeout() {}
    connect(port, host, ready) {
      sockets++;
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
    const logs = [];
    globalThis.Debugger = { info() {}, warn() {}, error: (m) => logs.push(m) };
    const client = new Client({ root, account: 'account.json', noAccountLock: true });
    assert.equal(client.loginCooldownMs, 120000);
    const pending = client.connect();
    await new Promise((r) => setImmediate(r));
    client.messaging.loginSent = true;
    client.socket.emit('close');
    await assert.rejects(pending, (error) => {
      assert.match(error.message, /closed TCP right after Login/);
      assert.match(error.message, /not a Wildcat script error/);
      assert.match(error.message, /do not retry from the same IP/);
      assert.match(error.message, /paused for 120s/);
      assert.equal(error.details.reason, 'login-rejected-silent');
      assert.equal(error.details.cooldownMs, 120000);
      assert.ok(error.details.cooldownUntil);
      return true;
    });
    assert.ok(logs.some((line) => /not a Wildcat script error/.test(line)));
    assert.ok(!logs.some((line) => /possibly Wildcat script changed/.test(line)));
    const rejected = JSON.parse(fs.readFileSync(path.join(root, '.runtime/last-rejected.json'), 'utf8'));
    assert.equal(rejected.reason, 'silent-close');
    assert.equal(rejected.afterLogin, true);
    assert.equal(typeof rejected.elapsedMs, 'number');
    const cooldownMap = JSON.parse(fs.readFileSync(path.join(root, '.runtime/login-cooldowns.json'), 'utf8'));
    const cooldown = cooldownMap[Object.keys(cooldownMap)[0]];
    assert.ok(cooldown.until > Date.now());
    assert.equal(cooldown.reason, 'login-rejected-silent');
    client.close();

    // New default Client fails fast without opening a socket while cooldown is active.
    const blocked = new Client({ root, account: 'account.json', noAccountLock: true });
    const before = sockets;
    await assert.rejects(
      () => blocked.connect(),
      (error) =>
        error.details?.reason === 'login-cooldown' &&
        /paused: \d+s cooldown/.test(error.message) &&
        /--login-cooldown-ms 0/.test(error.message),
    );
    assert.equal(sockets, before);
    assert.equal(blocked.state, 'blocked');
    blocked.close();

    // Explicit override disables the cooldown guard and reaches the socket again.
    const override = new Client({ root, account: 'account.json', noAccountLock: true, loginCooldownMs: 0 });
    assert.equal(override.loginCooldownMs, 0);
    const opened = override.connect();
    opened.catch(() => {});
    await new Promise((r) => setImmediate(r));
    assert.equal(sockets, before + 1);
    override.close();
    await opened.catch(() => {});
  } finally {
    net.Socket = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
