#!/usr/bin/env node
'use strict';
// brawler-setup.js — leave room (14353), buy brawler (560), select it (525), rejoin room.
// All commands in EndClientTurn 14102 v9. Uses only --proxy (no direct).
//   node tools/brawler-setup.js --account accounts/koch.json --proxy URL --brawler 16:1 [--code XDFWWWQ]
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const ByteStream = require('../DataStream/ByteStream');
const Protocol = require('../lib/Protocol');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const account = arg('account');
const proxy = arg('proxy');
const code = arg('code', 'XDFWWWQ');
const brawlerArg = String(arg('brawler', '16:1'));
let idx;
try {
  idx = Protocol.brawlerIndex(brawlerArg);
} catch (error) {
  console.error(`brawler-setup: --brawler ${JSON.stringify(brawlerArg)}: ${error.message}`);
  process.exit(2);
}
const noBuy = !!arg('no-buy', false);
const levelUp = !!arg('level-up', false);
const turnVersion = Number(arg('version', 9));
if (!account || !proxy) {
  console.error('usage: brawler-setup.js --account FILE --proxy URL --brawler 16:N [--code ROOM] [--no-buy]');
  process.exit(2);
}
const name = path.basename(String(account), '.json');
const log = (...a) => console.log(`[${name}]`, ...a);
globalThis.Debugger = { info() {}, warn: (...a) => console.error(`[${name}] warn`, ...a), error: (...a) => console.error(`[${name}] err`, ...a) };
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
function endTurn(commandId, writeBody) {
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
  const payload = s.getBytes();
  client.messaging.send(14102, payload, turnVersion);
  log('sent cmd', commandId, payload.toString('hex'));
}
const own = () => {
  const a = client.account || {};
  return (client.team?.members || []).find((m) => m.hi === a.hi && m.lo === a.lo) || null;
};
let online = false;
client.on('packet', (p) => {
  if (p.type >= 24100 && p.type <= 24140) {
    log('recv', p.type, p.payload?.toString('hex').slice(0, 300));
    if (p.type === 24124) {
      const me = own();
      log('team members', (client.team?.members || []).map((m) => `${m.name}:${m.status}/${m.ready ? 'R' : '-'}:${m.brawler?.class}:${m.brawler?.index}`).join(' | '));
    }
  }
});
client.on('disconnected', () => { log('disconnected'); });
client.on('warning', (e) => log('warn', e?.message || e));
client.on('state', (s) => { if (s.state !== 'online') log('state', s.state, s.error || ''); });

const waitType = async (types, ms) => {
  try {
    const w = client.wait(types, () => true, [], ms);
    return await w.promise;
  } catch { return null; }
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await client.connect();
  online = true;
  log('ONLINE', client.account?.tag || '', 'brawler', brawlerArg);
  // 1) leave room if in one
  if (client.team) {
    log('leaving room...');
    // 14353 has version 23 in v70.877 (docs/protocol-evidence.json); version 0 was ignored by the server.
    const leave = Protocol.encode('leave-room', {});
    client.messaging.send(leave.id, leave.payload, leave.version);
    const left = await waitType([24125, 24124], 3000);
    log('leave result', left ? left.type : 'timeout', 'team=', client.team?.code || null);
    await pause(300);
  }
  // 2) buy brawler 560
  if (!noBuy) {
    endTurn(560, (s) => { s.writeVInt(16); s.writeVInt(idx); });
    await pause(1800);
    log('after buy, connected=', client.state);
  }
  // 2b) optional level-up 520 (DataReference(16,idx) + bool flag=false)
  if (levelUp) {
    endTurn(520, (s) => { s.writeVInt(16); s.writeVInt(idx); s.writeBoolean(false); });
    await pause(1200);
    log('after level-up, connected=', client.state);
  }
  // 3) select character 525 (DataRef + int8 0)
  endTurn(525, (s) => { s.writeVInt(16); s.writeVInt(idx); s.writeByte(0); });
  await pause(1200);
  log('after select own=', JSON.stringify(own()?.brawler || null), 'connected=', client.state);
  // 4) rejoin room
  if (code && !client.team) {
    await pause(300);
    try {
      await Actions.execute(client, 'join-room', { code, timeout: 8000 });
      log('rejoined', client.team?.code, 'own=', JSON.stringify(own()?.brawler || null));
    } catch (e) { log('rejoin failed', e.message); }
  }
  if (online) log('DONE', 'own=', JSON.stringify(own()?.brawler || null));
  try { client.close(); } catch {}
  process.exit(0);
}
main().catch((e) => { log('FATAL', e?.message || e); try { client.close(); } catch {} process.exit(1); });
