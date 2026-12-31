#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// brawler-buy.js — купить бойца (LogicPurchaseBrawlerCommand 560) и выбрать его
// в лобби (LogicSelectCharacterCommand 525) для Nulls Brawl v70.877.
//
// Формат восстановлен из data/libg.so (v70.877):
//   14102 EndClientTurn v9 (type getter 0x10730a0, encode 0x107276c, decode 0x107283c,
//                            version getter 0x10730a8 -> 9):
//     bool false, VInt tick, VInt count, [ VInt commandId, base 4 x VInt, body... ]
//   Base Command encode 0xec001c: 4 x VInt ([+0x10], [+0xc], [+0x14], [+0x18]) = 0,0,0,0.
//   560 LogicPurchaseBrawlerCommand:
//     vptr 0x142aa78, type getter 0xeda6e0, encode 0xeda680, decode 0xeda6ac.
//     body = DataReference: VInt(class) VInt(index) = 16, index  (0x11023e4)
//     (глобальный id = class*1_000_000 + index; DataReference пишет id/1e6 и id%1e6).
//   525 LogicSelectCharacterCommand:
//     vptr 0x142b568, type getter 0xee2de8, encode 0xee2df0, decode 0xee2e30.
//     body = DataReference 16,index + int8 slot/loadoutIndex (vtable stream slot 0x58
//     = 0x621c5c writeByte/int8; decode 0x621edc readInt8). Обычно slot = 0.
//   14375 (team-сообщение, vptr 0x1437950, encode 0x105692c, ver 23):
//     body = int32 slot + int32 (16000000 + index). Живьём сервер его игнорировал;
//     оставлен только как опциональная проверка (--team-select).
//
// Запуск (ТОЛЬКО через прокси, direct запрещён):
//   node tools/brawler-buy.js --account accounts/koch.json --proxy socks5://ip:port \
//        --brawler 16:5 [--buy] [--code XDFWWWQ] [--team-select] [--slot 0]
//        [--buy-select 1] [--turn-version 9]
//
// Только статический анализ; живой прогон — шаг основного агента.

const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const ByteStream = require('../DataStream/ByteStream');
const Protocol = require('../lib/Protocol');
const brawlers = require('../data/brawlers.json');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const account = arg('account');
const proxy = arg('proxy');
const brawlerArg = arg('brawler');
const code = arg('code', null);
const slot = Number(arg('slot', 0));
const turnVersion = Number(arg('turn-version', 9));
const doBuy = !!arg('buy', false);
const doSelect = !arg('no-select', false);
const doTeamSelect = !!arg('team-select', false);
const waitAfterBuy = Number(arg('wait-buy', 3500));
const waitAfterSelect = Number(arg('wait-select', 4000));
const buySlot = Number(arg('buy-select', 0)); // int8 field 525 ([+0x28])
const noMove = true;

if (!account || !proxy || !brawlerArg) {
  console.error(
    'usage: brawler-buy.js --account FILE --proxy URL --brawler 16:N|NAME|1600000N ' +
      '[--buy] [--code ROOM] [--no-select] [--team-select] [--slot N] [--buy-select 0] ' +
      '[--turn-version 9] [--wait-buy 3500] [--wait-select 4000]',
  );
  process.exit(2);
}
if (!/^(socks5|socks4|http):\/\//i.test(String(proxy))) {
  console.error('proxy обязателен (socks5://, socks4:// или http://); direct запрещён');
  process.exit(2);
}

function parseBrawlerIndex(value) {
  const text = String(value ?? '').trim();
  const ref = /^16:(\d+)$/.exec(text);
  if (ref) return Number(ref[1]);
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n >= 16000000 ? n - 16000000 : n;
  }
  const found = brawlers.find((b) => b.name.toLowerCase() === text.toLowerCase());
  if (!found) throw new Error(`неизвестный боец: ${value}`);
  return found.index;
}

let brawlerIndex;
try {
  brawlerIndex = parseBrawlerIndex(brawlerArg);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const brawlerId = 16000000 + brawlerIndex;
const name = path.basename(String(account), '.json');
const log = (...a) => console.log(`[${new Date().toISOString()}] [${name}]`, ...a);

globalThis.Debugger = {
  info: () => {},
  warn: (...a) => console.error(`[${name}] warn`, ...a),
  error: (...a) => console.error(`[${name}] err`, ...a),
};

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

let tick = 1;

// 14102 EndClientTurn: bool(false), VInt tick, VInt count=1, VInt cmdId, 4 x VInt base, body.
function encodeEndTurn(commandId, writeBody) {
  const s = new ByteStream();
  s.writeBoolean(false);
  s.writeVInt(tick++);
  s.writeVInt(1);
  s.writeVInt(commandId);
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeVInt(0);
  writeBody(s);
  s.writeOptionalByteArray(null);
  return s.getBytes();
}

function sendEndTurn(commandId, writeBody, label) {
  const payload = encodeEndTurn(commandId, writeBody);
  log(`send 14102 v${turnVersion}`, label, 'cmd', commandId, 'payload', payload.toString('hex'));
  client.messaging.send(14102, payload, turnVersion);
}

function encodePurchaseBrawler(index) {
  return encodeEndTurn(560, (s) => {
    // DataReference(16, index) — 0x11023e4: VInt(id / 1e6), VInt(id % 1e6)
    s.writeVInt(16);
    s.writeVInt(index);
  });
}

function encodeSelectCharacter(index, slotIndex = 0) {
  return encodeEndTurn(525, (s) => {
    // DataReference(16, index) + int8 (+0x28), stream slot 0x58 = 0x621c5c
    s.writeVInt(16);
    s.writeVInt(index);
    s.writeByte(slotIndex & 0xff);
  });
}

function decodeTeamError(payload) {
  try {
    const s = new ByteStream();
    s.set(payload);
    const flag = s.readVInt();
    const errorCode = s.readVInt();
    const ints = [];
    const n1 = s.readVInt();
    for (let i = 0; i < n1 && i < 100; i++) ints.push(s.readVInt());
    const refs = [];
    const n2 = s.readVInt();
    for (let i = 0; i < n2 && i < 100; i++) refs.push(Protocol.readReference(s));
    return { flag, errorCode, ints, refs };
  } catch (e) {
    return { parseError: e.message };
  }
}

function ownMember() {
  const a = client.account || {};
  return (client.team?.members || []).find((m) => m.hi === a.hi && m.lo === a.lo) || null;
}

function teamSummary() {
  const me = ownMember();
  const list = (client.team?.members || []).map(
    (m) => `${m.name}:${m.status}/${m.ready ? 'R' : '-'}:brawler=${m.brawler ? `${m.brawler.class}:${m.brawler.index}` : 'none'}`,
  );
  return `team=${client.team?.code || null} members=[${list.join(' | ')}] own=${me?.brawler ? `${me.brawler.class}:${me.brawler.index}` : 'none'}`;
}

client.on('packet', (p) => {
  const hex = p.payload ? p.payload.toString('hex') : '';
  log(`recv ${p.type} len=${p.payload?.length || 0} hex=${hex.slice(0, 400)}${hex.length > 400 ? '…' : ''}`);
  if (p.type === 24129) log('24129 decoded', JSON.stringify(decodeTeamError(p.payload)));
  if (p.type === 24124) log('24124', teamSummary());
});

client.on('warning', (e) => log('warning', e?.message || e));
client.on('disconnected', () => log('disconnected'));
client.on('state', (s) => {
  if (s.state !== 'online') log('state', s.state, s.error || '');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  log(`target brawler: 16:${brawlerIndex} (numeric ${brawlerId})`);
  await client.connect();
  log('ONLINE', client.account?.tag || '', client.account?.name || '', 'proxy', proxy);

  if (code) {
    log('join room', code);
    await Actions.execute(client, 'join-room', { code, timeout: 10000 });
    log('joined', teamSummary());
  }

  // 1) Покупка бойца: Home-команда 560. Лучше выполнять до входа в лобби/комнату.
  if (doBuy) {
    sendEndTurn(560, (s) => {
      s.writeVInt(16);
      s.writeVInt(brawlerIndex);
    }, `LogicPurchaseBrawler 16:${brawlerIndex}`);
    await sleep(waitAfterBuy);
    log('after buy', teamSummary());
  }

  // 2) Выбор бойца в лобби: 525 с DataReference + int8(0).
  if (doSelect) {
    sendEndTurn(525, (s) => {
      s.writeVInt(16);
      s.writeVInt(brawlerIndex);
      s.writeByte(buySlot & 0xff);
    }, `LogicSelectCharacter 16:${brawlerIndex} slot=${buySlot}`);
    await sleep(waitAfterSelect);
    const me = ownMember();
    if (client.team && me?.brawler) {
      log(
        me.brawler.class === 16 && me.brawler.index === brawlerIndex
          ? `SELECT CONFIRMED: own brawler = 16:${me.brawler.index}`
          : `SELECT NOT CONFIRMED: own brawler = ${me.brawler.class}:${me.brawler.index}`,
      );
    } else {
      log('after select', client.team ? teamSummary() : 'not in team (525 applied to home loadout only)');
    }
  }

  // 3) Опционально: team-сообщение 14375 (int32 slot + int32 numeric id).
  if (doTeamSelect) {
    const msg = Protocol.encode('team-brawler', { brawler: brawlerId, slot, experimental: true });
    log('send 14375 v' + msg.version, 'team-brawler', msg.payload.toString('hex'));
    client.messaging.send(msg.id, msg.payload, msg.version);
    await sleep(waitAfterSelect);
    log('after 14375', client.team ? teamSummary() : 'not in team');
  }

  await sleep(500);
  try { client.close(); } catch {}
  process.exit(0);
}

process.on('SIGINT', () => {
  try { client.close(); } catch {}
  process.exit(130);
});

main().catch((e) => {
  log('FATAL', e?.stack || e?.message || e);
  try { client.close(); } catch {}
  process.exit(1);
});
