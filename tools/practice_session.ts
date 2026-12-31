#!/usr/bin/env node
'use strict';
export {};
// practice_session.js — поднимает соло-практику, ловит 24112 (эндпоинт боя + сессию)
// и держит UDP-сессию живой, чтобы сессия не протухла.
//
// usage:
//   node tools/practice_session.js --account accounts/bot-1.json [--listen 300]
//
// Печатает одну строку:
//   [battle] {"host":"...","port":...,"session":"<20 hex>"}
// и далее статус сессии раз в 10 секунд: sent / received / vision / invalid.
const path = require('node:path');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const Proto = require('../lib/BattleProtocol');
const { parse } = require('../lib/Args');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  const { options } = parse(process.argv.slice(2));
  if (!options.account) {
    console.error('--account accounts/bot-1.json is required');
    process.exit(1);
  }
  const listen = Number(options.listen ?? 300);
  globalThis.Debugger = {
    info: () => {},
    warn: (...a) => console.warn('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const client = new Client({
    root: ROOT,
    account: options.account,
    reconnect: false,
    battleTransport: 'udp',
  });
  client.on('warning', (e) => console.warn('[w]', e?.message || e));

  let battle = null;
  const origPacket = client._packet.bind(client);
  client._packet = (type, payload) => {
    if (type === 24112) {
      try {
        const c = Proto.connection(payload);
        battle = { host: c.host, port: c.port, session: c.session.toString('hex') };
        console.log('[battle] ' + JSON.stringify(battle));
      } catch (e) {
        console.warn('[battle] 24112 parse failed:', e.message);
      }
    }
    return origPacket(type, payload);
  };

  await client.connect();
  console.log('[login] online', client.account?.tag || client.account?.name || '');

  // если бот висит в старой комнате — выходим, иначе сервер не даст создать новую
  try {
    await Actions.execute(client, 'leave-room', {});
    console.log('[room] вышли из прежней команды');
  } catch {
    // не в команде — это нормальный случай
  }

  const r = await Actions.execute(client, 'practice', { experimental: true });
  console.log('[practice] started', JSON.stringify(r).slice(0, 160));

  const report = (tag) => {
    const s = client.battleSession?.status?.() || { state: 'нет сессии' };
    console.log(
      `[session ${tag}] ` +
        (typeof s === 'string'
          ? s
          : `state=${s.state} sent=${s.sent} recv=${s.received} vision=${s.visionUpdates} invalid=${s.invalid}` +
            (s.error ? ` err=${s.error}` : '')),
    );
  };

  await new Promise((res) => setTimeout(res, 6000));
  report('+6s');
  if (!battle) console.warn('[battle] 24112 не пришёл — практика не стартовала');

  const timer = setInterval(() => report('live'), 10000);
  const stop = () => {
    clearInterval(timer);
    try {
      client.close();
    } catch {}
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await new Promise((res) => setTimeout(res, listen * 1000));
  report('final');
  stop();
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});