#!/usr/bin/env node
'use strict';
export {};
// club-relay-test.js — доходят ли сообщения клубного чата от одного нашего
// аккаунта до другого. Проверяет рассылку 24312 между двумя сессиями.
//
// usage:
//   node tools/club-relay-test.js --a accounts/a.json --b accounts/b.json --club-tag "#GLUPVRJJP"

const path = require('node:path');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const ByteStream = require('../DataStream/ByteStream');
const { parse } = require('../lib/Args');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { options } = parse(process.argv.slice(2));
  if (!options.a || !options.b) throw new Error('--a и --b обязательны');
  const clubTag = options.clubTag || '#GLUPVRJJP';
  const quiet = !!options.json;
  globalThis.Debugger = {
    info: (...a) => !quiet && console.log('[i]', ...a),
    warn: (...a) => !quiet && console.warn('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const mk = (account) => new Client({ root: ROOT, account, reconnect: false });
  const A = mk(options.a);
  const B = mk(options.b);
  await Promise.all([A.connect(), B.connect()]);

  for (const [name, c] of [['A', A], ['B', B]]) {
    if (c.club) {
      if (!quiet) console.log(`[${name}] уже в клубе ${c.club.name}`);
      continue;
    }
    try {
      await Actions.execute(c, 'join-club', { clubTag, timeout: 12000 });
      if (!quiet) console.log(`[${name}] вступил в ${clubTag}`);
    } catch (e) {
      if (!quiet) console.log(`[${name}] вступление: ${e.message}`);
    }
  }

  const stamp = Date.now().toString(36);
  const textA = `тест-А ${stamp}`;
  const textB = `тест-Б ${stamp}`;

  const send = (client, text) => {
    const s = new ByteStream();
    s.writeRequiredString(text);
    client.messaging.send(14315, s.getBytes(), 11);
  };
  const has = (client, text) => (client.clubStream || []).some((e) => e.type === 2 && e.text === text);

  send(A, textA);
  await sleep(2500);
  const bGotA = has(B, textA);

  send(B, textB);
  await sleep(2500);
  const aGotB = has(A, textB);

  const report = {
    stamp,
    bReceivedA: bGotA,
    aReceivedB: aGotB,
    aClub: !!A.club,
    bClub: !!B.club,
  };
  if (options.json) console.log(JSON.stringify(report));
  else console.log(JSON.stringify(report, null, 2));
  A.close();
  B.close();
  setTimeout(() => process.exit(0), 300);
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});