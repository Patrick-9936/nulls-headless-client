#!/usr/bin/env node
'use strict';
export {};
// battle-room.js — открыть бой без матчмейкинга: дружеская комната type=1,
// пустые слоты заполняются серверными ботами, ready → 20559 + 24112.
//
// usage:
//   node tools/battle-room.js --account accounts/p1.json --create [--listen 60]
//   node tools/battle-room.js --account accounts/p1.json --code ABC123
//
// Флаги:
//   --create            создать комнату (type=1 по умолчанию)
//   --code CODE         войти в существующую комнату
//   --type N            тип комнаты при --create (по умолчанию 1)
//   --listen SEC        сколько секунд держать бой (по умолчанию 60)
//   --listen-only       не слать 10555 после старта, только принимать 24109
//   --json              итог одной JSON-строкой
//
// Скрипт не завершает бой и не отправляет команд: он входит в бой, принимает
// VisionUpdate и печатает статистику. Выход — закрытие сокета.

const path = require('node:path');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const Proto = require('../lib/BattleProtocol');
const { parse } = require('../lib/Args');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  const { options } = parse(process.argv.slice(2));
  if (!options.account) throw new Error('--account accounts/… обязателен');
  if (!options.create && !options.code) throw new Error('нужен --create или --code');

  const listen = Number(options.listen ?? 60);
  const quiet = !!options.json;
  globalThis.Debugger = {
    info: (...a) => !quiet && console.log('[i]', ...a),
    warn: (...a) => !quiet && console.warn('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const client = new Client({
    root: ROOT,
    account: options.account,
    reconnect: false,
    battleTransport: 'udp',
  });
  client.on('warning', (e) => !quiet && console.warn('[w]', e?.message || e));

  let endpoint = null;
  const origPacket = client._packet.bind(client);
  client._packet = (type, payload) => {
    if (type === 24112) {
      try {
        endpoint = Proto.connection(payload);
      } catch (e) {
        console.warn('[battle] 24112 не разобрался:', e.message);
      }
    }
    return origPacket(type, payload);
  };
  await client.connect();
  if (!quiet) console.log('[login]', client.account?.tag, client.account?.name || '');

  if (options.create) {
    const r = await Actions.execute(client, 'create-room', { type: Number(options.type ?? 1) });
    if (!quiet) console.log('[room] создана', r.team?.code || '');
  } else {
    const r = await Actions.execute(client, 'join-room', { code: options.code });
    if (!quiet) console.log('[room] вход', client.team?.code || r.team?.code || '');
  }

  // Заполняем пустые слоты ботами: без этого комната из одного человека не стартует.
  const team = client.team;
  if (team) {
    const max = team.maxMembers || 6;
    for (let slot = 0; slot < max; slot++) {
      if (team.members?.some((m) => m.slot === slot)) continue;
      try {
        await Actions.execute(client, 'team-bot', { slot, disabled: false, timeout: 4000 });
        if (!quiet) console.log(`[bot] слот ${slot}`);
      } catch (e) {
        if (!quiet) console.log(`[bot] слот ${slot}: ${e.message}`);
      }
    }
  }

  try {
    await Actions.execute(client, 'ready', { timeout: 8000 });
  } catch (e) {
    if (!quiet) console.log('[ready]', e.message);
  }

  // Ждём боевой endpoint.
  const deadline = Date.now() + 20000;
  while (!endpoint && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  if (!endpoint) throw new Error('сервер не прислал 24112 — комната не стартовала');

  if (!quiet)
    console.log(
      '[battle]',
      JSON.stringify({ host: endpoint.host, port: endpoint.port, session: endpoint.session.toString('hex') }),
    );

  // BattleSession сам шлёт 10555 раз в 50 мс — это штатное поведение клиента.
  // --listen-only гасит отправку и оставляет только приём 24109.
  const session = client.battleSession;
  if (!session) throw new Error('боевая UDP-сессия не открылась');
  if (options.listenOnly) {
    clearInterval(session.timer);
    session.send = () => {};
  }

  let firstTick = null;
  let lastTick = null;
  let acks = 0;
  session.on('vision', (v) => {
    if (firstTick === null) firstTick = v.tick;
    lastTick = v.tick;
    if (v.inputAck >= 0) acks++;
  });

  await new Promise((r) => setTimeout(r, listen * 1000));

  const report = {
    host: endpoint.host,
    port: endpoint.port,
    session: endpoint.session.toString('hex'),
    firstTick,
    lastTick,
    visionUpdates: session.visionUpdates,
    inputAcks: acks,
    state: session.state,
  };
  if (options.json) console.log(JSON.stringify(report));
  else console.log('[done]', JSON.stringify(report));
  client.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});