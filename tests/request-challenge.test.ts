export {};
const test = require('node:test'),
  assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Client = require('../lib/Client');

// Фейковый клиент без сокета: настоящие request/wait/_packet и учёт 20108-эпохи,
// Messaging.send подменён — как в tests/rtt.test.js.
function fakeClient(onSend) {
  const client = Object.create(Client.prototype);
  EventEmitter.call(client);
  client.state = 'online';
  client.config = { packetIds: { loginFailed: -1 } };
  client.pending = new Set();
  client.rttWindow = [];
  client.rttTotalMs = 0;
  client.rttMs = null;
  client.rttSamples = 0;
  client.challengeEpoch = 0;
  client.challengeActive = 0;
  client.sends = 0;
  client.messaging = {
    send(type, payload, version) {
      client.sends++;
      onSend?.(client, { type, payload, version }, client.sends);
    },
  };
  return client;
}

const reply = (client, type, delay = 0) => setTimeout(() => client._packet(type, Buffer.alloc(0)), delay);

// Челлендж 20108: приход → обработка → отправка 10321 синхронизируются эпохой.
const challenge = (client, delay = 5, duration = 20) => {
  setTimeout(() => {
    client._noteChallengeStart();
    setTimeout(() => client._noteChallengeDone(), duration);
  }, delay);
};

test('first request on a fresh connection waits for the post-login 20108 window', async () => {
  const events = [];
  const client = fakeClient((c) => {
    events.push('send');
    reply(c, 9010, 5);
  });
  client.challengeWatch = true;
  client.challengeSeen = false;
  setTimeout(() => {
    client.challengeSeen = true;
    events.push('challenge-start');
    client._noteChallengeStart();
    setTimeout(() => {
      events.push('challenge-done');
      client._noteChallengeDone();
    }, 20);
  }, 30);
  const result = await client.request('friends', {}, { types: [9010], timeout: 500, challengeGraceMs: 300 });
  assert.equal(result.confirmed, true);
  assert.equal(client.sends, 1);
  assert.deepEqual(events, ['challenge-start', 'challenge-done', 'send']);
});

test('request waits for an active 20108 challenge before sending', async () => {
  const events = [];
  const client = fakeClient((c) => {
    events.push('send');
    reply(c, 9001, 5);
  });
  client._noteChallengeStart();
  setTimeout(() => {
    events.push('challenge-done');
    client._noteChallengeDone();
  }, 40);
  const result = await client.request('friends', {}, { types: [9001], timeout: 500 });
  assert.equal(result.confirmed, true);
  assert.equal(client.sends, 1);
  assert.deepEqual(events, ['challenge-done', 'send']);
  assert.equal(client.pending.size, 0);
});

test('request resends after a 20108 arrives during wait and keeps the full timeout', async () => {
  const client = fakeClient((c, _msg, attempt) => {
    if (attempt === 1) challenge(c, 5, 20);
    else reply(c, 9002, 30);
  });
  const started = Date.now();
  const result = await client.request('friends', {}, { types: [9002], timeout: 1000 });
  assert.equal(result.confirmed, true);
  assert.equal(result.response, 9002);
  assert.equal(client.sends, 2);
  assert.equal(client.pending.size, 0, 'waiter первой попытки должен быть снят');
  assert.equal(client.rttSamples, 1, 'отменённое ожидание не пишет RTT');
  assert.ok(Date.now() - started >= 100, 'повтор не должен обрываться сразу после 10321');
});

test('request survives several consecutive 20108 rounds before the answer', async () => {
  const client = fakeClient((c, _msg, attempt) => {
    if (attempt <= 2) challenge(c, 5, 15);
    else reply(c, 9003, 10);
  });
  const result = await client.request('friends', {}, { types: [9003], timeout: 1000 });
  assert.equal(result.confirmed, true);
  assert.equal(client.sends, 3);
  assert.equal(client.pending.size, 0);
});

test('request gives up after challengeRetries+1 attempts instead of hanging forever', async () => {
  const client = fakeClient((c) => challenge(c, 3, 10));
  await assert.rejects(
    () => client.request('friends', {}, { types: [9004], timeout: 200, challengeRetries: 2 }),
    (error) => error.code === 'TIMEOUT' && /челлендж 20108/.test(error.message) && error.details.challengeRetries === 2,
  );
  assert.equal(client.sends, 3);
  assert.equal(client.pending.size, 0);
});

test('request without challenge keeps timeout error and single send', async () => {
  const client = fakeClient(() => {});
  await assert.rejects(
    () => client.request('friends', {}, { types: [9005], timeout: 30 }),
    (error) => error.code === 'TIMEOUT' && /Нет подтверждения/.test(error.message),
  );
  assert.equal(client.sends, 1);
  assert.equal(client.pending.size, 0);
});

test('challenge loop does not retry a server rejection', async () => {
  const client = fakeClient((c, _msg, attempt) => {
    if (attempt === 1) reply(c, 9006, 10);
  });
  await assert.rejects(
    () => client.request('friends', {}, { types: [9007], errors: [9006], timeout: 500 }),
    (error) => error.code === 'STATE_ERROR' && /Сервер отклонил действие/.test(error.message),
  );
  assert.equal(client.sends, 1);
  assert.equal(client.pending.size, 0);
});

test('challenge epoch bumps on start and completion and active counter returns to zero', () => {
  const client = fakeClient(() => {});
  const before = client.challengeEpoch || 0;
  client._noteChallengeStart();
  assert.equal(client.challengeActive, 1);
  client._noteChallengeDone();
  assert.equal(client.challengeActive, 0);
  assert.equal(client.challengeEpoch, before + 2);
});
