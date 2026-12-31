const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const Sources = require('../lib/ProxySources');
const Pool = require('../lib/ProxyPool');
const Rotator = require('../lib/ProxyRotator');
const { parse } = require('../lib/Args');

test('ProxySources parses text, JSON, rejects private and credentials by default', () => {
  const text = [
    '1.2.3.4:8080',
    'socks5://5.6.7.8:1080',
    'socks5h://6.7.8.9:1081',
    'socks4://9.9.9.9:1080',
    'http://user:pass@8.8.8.8:3128',
    '10.0.0.1:80',
    '1.1.1.1:80,US',
  ].join('\n');
  const list = Sources.parseText(text, 'socks5', {});
  assert.deepEqual(
    list.sort(),
    [
      'http://8.8.8.8:3128',
      'socks4://9.9.9.9:1080',
      'socks5://1.2.3.4:8080',
      'socks5://1.1.1.1:80',
      'socks5://5.6.7.8:1080',
      'socks5://6.7.8.9:1081',
    ].sort(),
  );
  assert.deepEqual(Sources.parseText('socks5://10.0.0.1:1080', 'socks5', { allowPrivate: true }), ['socks5://10.0.0.1:1080']);
  assert.deepEqual(Sources.parseText('socks5://u:p@1.2.3.4:1080', 'socks5', { auth: true }), ['socks5://u:p@1.2.3.4:1080']);
  const json = JSON.stringify({ data: [{ ip: '9.8.7.6', port: 1080, protocols: ['socks5'] }, { ip: '9.8.7.5', port: 3128, protocols: ['http'] }] });
  assert.deepEqual(Sources.parseText(json, 'socks5', {}).sort(), ['http://9.8.7.5:3128', 'socks5://9.8.7.6:1080']);
  // 61 original socks5/http sources + 18 socks4 sources added for SOCKS4/SOCKS4a support.
  assert.equal(Sources.sources.length, 79);
  assert.ok(
    Sources.sources.every((s) => ['socks5', 'socks4', 'http'].includes(s.protocol) && s.url.startsWith('https://')),
  );
  assert.ok(Sources.sources.some((s) => s.protocol === 'socks4'));
  assert.equal(Sources.normalize('socks4a://9.9.9.9:1080'), 'socks4://9.9.9.9:1080');
});

test('Args maps --proxy-pool to proxyPoolFile and keeps --proxy', () => {
  const { options } = parse(['login', '--account', 'a.json', '--proxy-pool', 'pool.json', '--proxy', 'socks5://1.2.3.4:1080']);
  assert.equal(options.proxyPoolFile, 'pool.json');
  assert.equal(options.proxy, 'socks5://1.2.3.4:1080');
  const inline = parse(['login', '--proxy-pool=pool.json']);
  assert.equal(inline.options.proxyPoolFile, 'pool.json');
});

test('ProxyPool score prefers faster and more reliable proxies', () => {
  const now = Date.now();
  const fast = Pool.computeScore({ latencyMs: 200, successes: 5, failures: 0, lastSeen: now });
  const slow = Pool.computeScore({ latencyMs: 2000, successes: 5, failures: 0, lastSeen: now });
  const flaky = Pool.computeScore({ latencyMs: 200, successes: 3, failures: 3, lastSeen: now });
  const stale = Pool.computeScore({ latencyMs: 200, successes: 5, failures: 0, lastSeen: now - 12 * 3600 * 1000 });
  assert.ok(fast > slow && fast > flaky && fast > stale);
  assert.ok(fast >= 0 && fast <= 100);
});

test('ProxyPool checkHello accepts a real 20100 ServerHello and rejects other packets', async (t) => {
  let respond = true;
  const server = net.createServer((socket) => {
    socket.once('data', () => {
      if (!respond) return;
      const payload = Buffer.alloc(32);
      payload.writeUInt32BE(24, 0);
      const head = Buffer.alloc(7);
      head.writeUInt16BE(20100, 0);
      head.writeUIntBE(payload.length, 2, 3);
      socket.write(Buffer.concat([head, payload]));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const config = { host: '127.0.0.1', port: server.address().port, packetIds: { clientHello: 10100, serverHello: 20100 } };
  const helloFrame = Pool.buildHelloFrame({ ...config, protocolVersion: 2, keyVersion: 60, major: 70, minor: 877, build: 23, fingerprintHash: 'abc', deviceType: 2, appStore: 2 });
  const ok = await Pool.checkHello(null, { config, helloFrame, timeoutMs: 1000 });
  assert.equal(ok.ok, true);
  assert.ok(Number.isFinite(ok.latencyMs));
  respond = false;
  const bad = await Pool.checkHello(null, { config, helloFrame, timeoutMs: 1000 });
  assert.equal(bad.ok, false);
});

test('ProxyPool write/read/merge pools by url, score and freshness', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-pool-'));
  const now = Date.now();
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b.json');
  const out = path.join(dir, 'merged.json');
  const entry = (url, latencyMs, lastSeen, successes = 1) => ({
    url,
    protocol: url.startsWith('http') ? 'http' : 'socks5',
    latencyMs,
    lastSeen: new Date(lastSeen).toISOString(),
    successes,
    failures: 0,
    score: Pool.computeScore({ latencyMs, successes, failures: 0, lastSeen }),
  });
  Pool.writePool(a, {
    checkedAt: new Date(now).toISOString(),
    node: 'box-a',
    proxies: [entry('socks5://1.2.3.4:1080', 300, now), entry('http://5.6.7.8:3128', 1500, now)],
  });
  Pool.writePool(b, {
    checkedAt: new Date(now).toISOString(),
    node: 'box-b',
    proxies: [entry('socks5://1.2.3.4:1080', 250, now - 1000, 3), entry('socks5://9.9.9.9:1080', 400, now - 10 * 3600 * 1000)],
  });
  const merged = Pool.mergePools([a, b], { maxAgeMs: 3600 * 1000, now });
  assert.deepEqual(merged.proxies.map((p) => p.url), ['socks5://1.2.3.4:1080', 'http://5.6.7.8:3128']);
  assert.equal(merged.proxies[0].latencyMs, 250);
  assert.equal(merged.inputs.length, 2);
  assert.ok(fs.existsSync(a.replace(/\.json$/, '.txt')));
  void out;
});

test('ProxyRotator is sticky per account, falls back on failure and tracks bad cooldown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-rot-'));
  const poolFile = path.join(dir, 'proxies.json');
  const entries = ['socks5://1.1.1.1:1080', 'socks5://2.2.2.2:1080', 'socks5://3.3.3.3:1080'].map((url, i) => ({
    url,
    protocol: 'socks5',
    host: url.slice(9).split(':')[0],
    port: 1080,
    latencyMs: 100 + i * 100,
    score: 90 - i * 10,
  }));
  Pool.writePool(poolFile, { checkedAt: new Date().toISOString(), proxies: entries });
  const loaded = Rotator.loadPoolEntries(poolFile);
  assert.equal(loaded.length, 3);
  const first = Rotator.chooseProxy(loaded, { accountKey: 'account-1' });
  assert.equal(Rotator.chooseProxy(loaded, { accountKey: 'account-1' }).url, first.url);
  const next = Rotator.chooseProxy(loaded, { accountKey: 'account-1', attempt: 1, tried: new Set([first.url]) });
  assert.notEqual(next.url, first.url);
  Rotator.markBad(poolFile, first.url, { error: 'timeout', cooldownMs: 60000, now: 1000 });
  const afterBad = Rotator.loadPoolEntries(poolFile, { now: 5000 });
  const picked = Rotator.chooseProxy(afterBad, { accountKey: 'account-1', now: 5000 });
  assert.notEqual(picked.url, first.url);
  assert.equal(Rotator.markGood(poolFile, first.url), true);
  assert.equal(Rotator.loadPoolEntries(poolFile, { now: 5000 }).find((e) => e.url === first.url).blockedUntil, 0);
});
