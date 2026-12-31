#!/usr/bin/env node
'use strict';
// duo-bot.js — persistent online bot for a Nulls team lobby.
//   node tools/duo-bot.js --account accounts/koch.json --proxy socks5://ip:port \
//        --code XDFWWWQ [--brawler 16:1] [--slot 1] [--ready-ms 2000] [--no-move]
//
// Joins the room, keeps sending ready=true, selects a brawler, and in battle
// sends random movement inputs (ClientInput type 2 = MoveTo) with no shooting.

const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const Protocol = require('../lib/Protocol');
const TagCodec = require('../utils/TagCodec');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const account = arg('account');
const proxy = arg('proxy');
const code = arg('code', 'XDFWWWQ');
const brawler = arg('brawler', null);
const slotArg = Number(arg('slot', 1));
const readyMs = Number(arg('ready-ms', 2000));
const buy = !!arg('buy', false);
const buyFormat = arg('buy-format', 'dataref');
const noMove = !!arg('no-move', false);
const name = path.basename(String(account || 'bot'), '.json');

if (!account) {
  console.error('usage: duo-bot.js --account FILE --proxy URL [--code X] [--brawler 16:N] [--slot N]');
  process.exit(2);
}
if (brawler) {
  // Validate once at startup: an invalid value used to throw inside the setInterval
  // callback as an unhandled rejection, killing the bot (and looping duo-race).
  try {
    Protocol.brawlerIndex(brawler);
  } catch (error) {
    console.error(`duo-bot: --brawler ${JSON.stringify(String(brawler))}: ${error.message}`);
    process.exit(2);
  }
}

const log = (...a) => console.log(`[${name}]`, ...a);
globalThis.Debugger = {
  info: () => {},
  warn: (...a) => console.error(`[${name}] warn`, ...a),
  error: (...a) => console.error(`[${name}] err`, ...a),
};

const client = new Client({
  root: ROOT,
  account,
  proxy: proxy || undefined,
  reconnect: true,
  battleTransport: 'udp',
  proxyRetries: 0,
  idleTimeout: 60000,
  noAccountLock: true,
  proxyPoolFile: path.join(ROOT, '.runtime', 'proxies.json'),
});

let inputIndex = 0;
let moveTimer = null;
let lastX = 1500;
let lastY = 1500;
let battleActive = false;

function stopMove() {
  if (moveTimer) clearInterval(moveTimer);
  moveTimer = null;
}

function startMove(session) {
  if (noMove || moveTimer) return;
  log('BATTLE movement started');
  let nextAt = 0;
  const step = () => {
    const bs = client.battleSession;
    if (!bs) {
      stopMove();
      return;
    }
    // Random target in the central playable area (world units *100).
    const tx = 600 + Math.floor(Math.random() * 4800);
    const ty = 600 + Math.floor(Math.random() * 4800);
    inputIndex = (inputIndex + 1) & 0x7fff;
    const input = { index: inputIndex || 1, type: 2, x: tx, y: ty, autoAttack: false };
    bs.inputs = [input];
    lastX = tx;
    lastY = ty;
  };
  step();
  moveTimer = setInterval(step, 700 + Math.floor(Math.random() * 600));
}

client.on('battle-packet', (p) => {
  if (p.type === 23456) {
    log('BATTLE end');
    battleActive = false;
    stopMove();
    if (client.battleSession) client.battleSession.inputs = [];
  }
});
client.on('battle-vision', () => {
  if (!battleActive) {
    battleActive = true;
    startMove(client.battleSession);
  }
});

client.on('warning', (e) => log('warn', e?.message || e));
let won = false;
client.on('disconnected', () => {
  log('disconnected');
  stopMove();
  battleActive = false;
  if (won) setTimeout(() => { if (client.state !== 'online') process.exit(1); }, 2500);
});
client.on('state', (s) => {
  if (!['online', 'connecting', 'authenticating', 'reconnecting'].includes(s.state))
    log('state', s.state, s.error || '');
  if (won && ['failed', 'blocked'].includes(s.state)) process.exit(1);
});

const own = (client) => {
  const a = client.account || {};
  return (client.team?.members || []).find((m) => m.hi === a.hi && m.lo === a.lo) || null;
};

function logTeam(tag) {
  const me = own(client);
  const list = (client.team?.members || []).map((m) => `${m.name}:${m.status}/${m.ready ? 'R' : '-'}:${m.brawler?.class}:${m.brawler?.index}`);
  log(tag, 'team', client.team?.code || null, list.join(' '));
}

function sendJoin() {
  try {
    const msg = Protocol.encode('join-room', { code });
    client.messaging.send(msg.id, msg.payload, msg.version);
    log('sent join-room presence');
  } catch (e) {
    log('join send error', e.message);
  }
}

function sendPing() {
  try {
    const msg = Protocol.encode('join-room', { code });
    client.messaging.send(msg.id, msg.payload, msg.version);
  } catch {}
}
function sendStatus() {
  try {
    const msg = Protocol.encode('team-status', { status: 3 });
    client.messaging.send(msg.id, msg.payload, msg.version);
  } catch (e) {
    log('status send error', e.message);
  }
}

let lastTeamSig = '';
let lastPacketAt = Date.now();
client.on('packet', (p) => {
  lastPacketAt = Date.now();
  if ([24111, 24115, 24101, 24129, 24112].includes(p.type) || (p.type >= 24110 && p.type <= 24130)) {
    log('packet', p.type, 'len', p.payload?.length, p.type === 24129 || p.type === 24111 ? p.payload?.toString('hex').slice(0, 120) : '');
  }
  if (p.type !== 24124) return;
  const me = own(client);
  const sig = (client.team?.members || []).map((m) => `${m.name}:${m.status}:${m.ready}:${m.brawler?.index}`).join('|');
  if (sig !== lastTeamSig) {
    lastTeamSig = sig;
    logTeam('24124');
  }
});

// EndClientTurn 14102 v0: bool(false), tick, count, commandId, 4 base VInts, payload.
let endTurnTick = 1;
function encodeEndTurn(commandId, writePayload) {
  const ByteStream = require('../DataStream/ByteStream');
  const s = new ByteStream();
  s.writeBoolean(false);
  s.writeVInt(endTurnTick++);
  s.writeVInt(1);
  s.writeVInt(commandId);
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeVInt(0);
  writePayload(s);
  s.writeOptionalByteArray(null);
  return s.getBytes();
}

function parseBrawlerIndex(value) {
  const text = String(value || '');
  if (text.includes(':')) return Number(text.split(':')[1]);
  const n = Number(text);
  return n >= 16000000 ? n - 16000000 : n;
}

function sendEndTurnCommand(commandId, writePayload, label) {
  const payload = encodeEndTurn(commandId, writePayload);
  log('send EndClientTurn', label, 'cmd', commandId, payload.toString('hex'));
  client.messaging.send(14102, payload, 9);
}

let buyAttempted = false;
function targetBrawlerIndex() {
  const text = String(brawler || '');
  if (text.includes(':')) return Number(text.split(':')[1]);
  const n = Number(text);
  return n >= 16000000 ? n - 16000000 : n;
}
function ownBrawlerIndex() {
  const me = own(client);
  return me?.brawler?.index ?? null;
}
let slotCycle = 0;
let idCycle = 0;
function sendTeamSelect14375(index, slot = slotArg, useRawId = false) {
  try {
    const bid = useRawId ? index : 16000000 + index;
    const msg = Protocol.encode('team-brawler', { brawler: bid, slot, experimental: true });
    client.messaging.send(msg.id, msg.payload, msg.version);
    log('sent 14375 team-brawler slot', slot, 'id', bid, msg.payload.toString('hex'));
  } catch (e) { log('14375 send error', e.message); }
}
let selectByte = 0;
function sendSelect525(index, byte = selectByte) {
  sendEndTurnCommand(
    525,
    (s) => {
      s.writeVInt(16);
      s.writeVInt(index);
      s.writeByte(byte & 0xff);
    },
    'LogicSelectCharacter 16:' + index + ' byte=' + (byte & 0xff),
  );
}
function sendBuy560(index) {
  buyAttempted = true;
  sendEndTurnCommand(
    560,
    (s) => {
      s.writeVInt(16);
      s.writeVInt(index);
    },
    'LogicPurchaseBrawler 16:' + index,
  );
}
async function buyAndSelectBrawler() {
  if (!brawler) return;
  const index = targetBrawlerIndex();
  if (!Number.isInteger(index) || index < 0) return;
  if (ownBrawlerIndex() === index) {
    log('brawler already selected 16:' + index);
    return;
  }
  // Purchase works in-room too, as long as EndClientTurn carries the trailing optional byte-array null.
  if (buy && !buyAttempted) {
    sendBuy560(index);
    await new Promise((r) => setTimeout(r, 1800));
    if (client.state !== 'online') return;
  }
  // Select the brawler (in room if present; 525 also works on home loadout).
  sendSelect525(index);
  await new Promise((r) => setTimeout(r, 900));
  if (ownBrawlerIndex() === index) { log('brawler selected 16:' + index); return; }
  if (client.state !== 'online') return;
  if (client.team) {
    sendTeamSelect14375(index);
    await new Promise((r) => setTimeout(r, 900));
  }
  if (ownBrawlerIndex() === index) log('brawler selected 16:' + index);
  else log('brawler select pending: own=' + ownBrawlerIndex() + ' target=' + index);
}

function sendReady() {
  try {
    const msg = Protocol.encode('ready', {});
    client.messaging.send(msg.id, msg.payload, msg.version);
  } catch (e) {
    log('ready send error', e.message);
  }
}

let joining = false;
async function ensureRoom() {
  if (joining) return false;
  joining = true;
  try {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (client.team && String(client.team.code).toUpperCase() === String(code).toUpperCase()) return true;
    if (client.team && String(client.team.code).toUpperCase() !== String(code).toUpperCase()) {
      try {
        log('leaving old room', client.team.code, '->', code);
        client.messaging.send(14353, Buffer.alloc(0), 23);
        await new Promise((r) => setTimeout(r, 1200));
      } catch (e) { log('leave failed', e.message); }
    }
    try {
      log('joining room', code, 'attempt', attempt + 1);
      await Actions.execute(client, 'join-room', { code, timeout: 8000 });
      if (client.team && String(client.team.code).toUpperCase() === String(code).toUpperCase()) {
        log('joined', client.team?.code);
        return true;
      }
    } catch (e) {
      log('join attempt failed:', e.message);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return !!(client.team && String(client.team.code).toUpperCase() === String(code).toUpperCase());
  } finally { joining = false; }
}

async function ensureBrawler() {
  if (!brawler) return;
  const index = targetBrawlerIndex();
  if (ownBrawlerIndex() === index) return;
  if (!buyAttempted && buy) {
    sendBuy560(index);
    await new Promise((r) => setTimeout(r, 1000));
    if (client.state !== 'online') return;
  }
  sendSelect525(index, selectByte);
  selectByte = (selectByte + 1) % 3;
  await new Promise((r) => setTimeout(r, 500));
  if (ownBrawlerIndex() !== index && client.state === 'online') {
    sendTeamSelect14375(index, slotCycle, idCycle > 0);
    if (idCycle > 0) { slotCycle = (slotCycle + 1) % 3; if (slotCycle === 0) idCycle = 0; }
    else idCycle = 1;
  }
}

async function main() {
  await client.connect();
  lastPacketAt = Date.now();
  won = true;
  console.log('DUO_WIN ' + JSON.stringify({ name, tag: client.account?.tag, team: client.team?.code }));
  log('ONLINE', client.account?.tag || '', client.account?.name || '', 'team', client.team?.code || null);

  // Buy & select on a fresh account before joining any team (560 in an active room kicks the connection).
  if (brawler && buy && !buyAttempted && !client.team) {
    const idx = targetBrawlerIndex();
    sendBuy560(idx);
    await new Promise((r) => setTimeout(r, 1800));
    if (client.state === 'online') sendSelect525(idx);
    await new Promise((r) => setTimeout(r, 900));
    log('pre-room buy/select done: own=' + ownBrawlerIndex() + ' target=' + idx);
  }
  await ensureRoom();
  logTeam('after-connect');
  sendStatus();
  if (brawler && ownBrawlerIndex() !== targetBrawlerIndex()) await buyAndSelectBrawler();

  let lastReady = 0;
  let dupeWarned = false;
  let lastBrawlerTry = 0;
  let lastHeartbeat = Date.now();
  setInterval(async () => {
    try {
      if (client.state !== 'online') return;
      if (Date.now() - lastHeartbeat > 5000) {
        lastHeartbeat = Date.now();
        sendStatus();
      }
      if (!client.team || String(client.team.code).toUpperCase() !== String(code).toUpperCase()) {
        await ensureRoom();
        return;
      }
      const me = own(client);
      if (me && me.status !== 3) sendStatus();
      const fighters = (client.team.members || []).map((m) => m.brawler?.index).filter((n) => n !== undefined);
      const targetIdx = brawler ? targetBrawlerIndex() : null;
      const myIdx = me?.brawler?.index;
      if (targetIdx !== null && myIdx !== targetIdx) {
        if (Date.now() - lastBrawlerTry > 5000) {
          lastBrawlerTry = Date.now();
          await ensureBrawler();
        }
        return;
      }
      const distinct = new Set(fighters).size === fighters.length;
      if (!distinct) {
        if (!dupeWarned) {
          dupeWarned = true;
          log('ready paused: duplicate brawlers', fighters.join(','));
        }
        return;
      }
      if (!me || !me.ready || Date.now() - lastReady > 15000) {
        sendReady();
        lastReady = Date.now();
      }
      if (brawler && (!me || !me.brawler || String(me.brawler.index) !== String(Protocol.brawlerIndex(brawler)))) {
        await ensureBrawler();
      }
    } catch (error) {
      log('tick error:', error?.message || error);
    }
  }, readyMs);
}

process.on('SIGTERM', () => {
  stopMove();
  try {
    client.close();
  } catch {}
  process.exit(0);
});

main().catch((e) => {
  log('fatal', e?.message || e);
  process.exit(1);
});
