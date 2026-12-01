const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Hello = require('../Messaging/Messages/Client/ModernClientHelloMessage');
const Login = require('../Messaging/Messages/Client/LoginMessage');
const base = require('../config.json');
const root = path.resolve(__dirname, '..');
// Лицензионный блок берётся из того файла, который реально указан в конфиге:
// config.json переключён на client-license.bin.v70real, и Hello обязан нести именно его.
const license = fs.readFileSync(path.join(root, base.clientLicensePath || 'client-license.bin'));
const config = () => require('../utils/NullsLicense').apply({ ...base }, root);
function readHello(c) {
  const h = new Hello(c);
  h.encode();
  const s = h.ByteStream;
  s.set(s.getBytes());
  return s;
}
test('Nulls Hello includes the APK version, authentic license and current metadata', () => {
  const s = readHello(config());
  assert.deepEqual(
    Array.from({ length: 5 }, () => s.readInt()),
    [2, base.keyVersion, base.clientMajor, base.clientMinor, base.clientBuild],
  );
  assert.equal(s.readOptionalString(), base.fingerprintHash);
  assert.equal(s.readInt(), 2);
  assert.equal(s.readInt(), 2);
  const n = s.readInt(),
    extra = Buffer.from(s.payload.subarray(s.offset, s.offset + n));
  assert.equal(extra.length, n);
  assert.deepEqual(extra.subarray(0, license.length), license);
  assert.equal(extra.at(-1), 0);
  const m = JSON.parse(extra.subarray(license.length, -1).toString());
  assert.deepEqual(m.features, [base.memoryClass || 'low_memory']);
  assert.deepEqual(m.modificationIds, []);
  assert.equal(m.connection, 'Keep-Alive');
  assert.ok(Math.abs(Date.now() - m.timestamp) < 10000);
  assert.equal(s.offset + n, s.payload.length);
});
test('Downloadable content updates preserve the Hello APK tuple', () => {
  const s = readHello({ ...config(), major: 70, minor: 999, build: 1 });
  s.readInt();
  s.readInt();
  assert.deepEqual([s.readInt(), s.readInt(), s.readInt()], [base.clientMajor, base.clientMinor, base.clientBuild]);
});
test('Nulls Login preserves the saved token and includes the APK size seed', () => {
  // Живой профиль v70live: раскладка тела зафиксирована в docs/V70-HANDOFF.md §2.
  // Раньше тест читал native19-порядок полей и не совпадал с текущим энкодером
  // ни по длине accountId, ни по contentFp, ни по позиции data reference.
  const c = config(),
    l = new Login(c, { passToken: 'test-token' });
  const body = l.encode();
  const s = l.ByteStream;
  s.set(body);
  assert.equal(s.readInt(), 0); // accountId hi
  assert.equal(s.readInt(), 0); // accountId lo
  assert.equal(s.readOptionalString(), 'test-token');
  assert.deepEqual([s.readInt(), s.readInt(), s.readInt()], [base.clientMajor, 1, base.clientBuild]);
  // 40-hex фингерпринт контента, а не маркер "files content update".
  assert.equal(s.readOptionalString(), c.loginContentFpLive ?? c.fingerprintHash);
  assert.equal(s.readOptionalString(), ''); // deviceModel
  assert.equal(s.readByte(), 1);
  assert.equal(s.readVInt(), c.loginHelloTag ?? 17);
  assert.equal(s.readString(), 'ru-RU'); // locale из config.json
  assert.equal(s.readString(), c.loginBuildTag ?? '13');
  assert.equal(s.readByte(), 1);
  assert.equal(s.readInt(), c.loginDataRefClass ?? 0);
  // Пустой аккаунт -> пустая строка: Client подставляет config.androidId при логине.
  assert.equal(s.readString(), '');
  assert.equal(s.readByte(), 0);
  assert.equal(s.readString(), ''); // openDeviceId
  assert.equal(s.readInt(), c.loginConnectionValue ?? 1388);
  // Seed = apkSize ^ 4330295 (NullsLicense.loginClientSeed); сверено с живым
  // кадром tools/fixtures/v70-live/login-plain-284.bin: 1364747686.
  assert.equal(s.readVInt(), c.loginClientSeed);
  assert.equal(s.readString(), `${base.clientMajor}.${base.clientBuild}`);
  // Тело живой игры — 165 байт полей + 70-байтовый хвост = 235.
  assert.equal(body.length - s.offset, 70);
});
test('Login frame uses version 10 and Hello uses version 0', () => {
  const Messaging = require('../Messaging/Messaging'),
    chunks = [];
  const m = new Messaging({ write: (b) => chunks.push(Buffer.from(b)) }, null, { config: config(), account: {} });
  m.crypto = { encrypt: (_id, b) => b };
  const old = global.Debugger;
  global.Debugger = { info() {}, error: (msg) => assert.fail(msg) };
  try {
    m.send(base.packetIds.login, Buffer.from([0]));
    assert.equal(chunks[0].readUInt16BE(5), 10);
    m.send(base.packetIds.clientHello, Buffer.from([0]));
    assert.equal(chunks[2].readUInt16BE(5), 0);
  } finally {
    global.Debugger = old;
  }
});
