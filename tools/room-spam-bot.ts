#!/usr/bin/env node
'use strict';
export {};
// room-spam-bot.js — join a lobby by code and spam random team chat messages.
// Uses a local/proxy socks5 endpoint (never direct).
//   node tools/room-spam-bot.js --account accounts/spam1.json --code XDSNMKK --proxy socks5://127.0.0.1:10839
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const Protocol = require('../lib/Protocol');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const account = arg('account', 'accounts/spam1.json');
const code = String(arg('code', 'XDSNMKK')).toUpperCase();
const proxyList = String(arg('proxy', 'socks5://127.0.0.1:10838')).split(',').map((v) => v.trim()).filter(Boolean);
let proxyIndex = 0;
const intervalMs = Number(arg('interval-ms', 1200));
const log = (...a) => console.log(`[${new Date().toISOString()}] [spam]`, ...a);
globalThis.Debugger = { info() {}, warn: (...a) => console.error('[spam] warn', ...a), error: (...a) => console.error('[spam] err', ...a) };

const words = ['привет', 'хаха', 'лол', 'го играть', 'кто тут', 'что делаете', 'давай в бой', 'я спамлю', 'рандом', 'тест', 'оп', 'ахах', 'круто', 'ну давай', 'кто лидер', 'готов', 'не стреляю', 'пошли', 'го', 'XDSNMKK'];
function randomText() {
  const n = 1 + Math.floor(Math.random() * 3);
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(words[Math.floor(Math.random() * words.length)]);
  return parts.join(' ') + ' ' + Math.floor(Math.random() * 1000);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runOnce() {
  const proxy = proxyList[proxyIndex % proxyList.length];
  proxyIndex = (proxyIndex + 1) % proxyList.length;
  const client = new Client({
    root: ROOT,
    account,
    proxy,
    reconnect: false,
    battleTransport: 'none',
    proxyRetries: 0,
    idleTimeout: 60000,
    noAccountLock: true,
  });
  let closed = false;
  client.on('warning', (e) => log('warn', e?.message || e));
  client.on('disconnected', () => { closed = true; log('disconnected'); });
  try {
    await client.connect();
    log('ONLINE', client.account?.tag || '', 'team', client.team?.code || null);
    if (!client.team || String(client.team.code).toUpperCase() !== code) {
      for (let a = 0; a < 3 && !closed; a++) {
        try {
          await Actions.execute(client, 'join-room', { code, timeout: 6000 });
          if (client.team && String(client.team.code).toUpperCase() === code) break;
        } catch (e) { log('join fail', e.message); }
      }
    }
    log('IN ROOM', client.team?.code || null);
    while (!closed && client.state === 'online') {
      await sleep(intervalMs);
      if (closed || client.state !== 'online') break;
      try {
        const text = randomText();
        const msg = Protocol.encode('chat', { text });
        client.messaging.send(msg.id, msg.payload, msg.version);
        log('chat', JSON.stringify(text));
      } catch (e) { log('chat err', e.message); }
    }
  } catch (e) {
    log('fatal', e?.message || e);
  } finally {
    try { client.close(); } catch {}
  }
}

(async () => {
  while (true) {
    await runOnce();
    await sleep(500);
  }
})();
