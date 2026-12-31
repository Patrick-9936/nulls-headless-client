#!/usr/bin/env node
'use strict';
// battle-capture.js — вход в бой (practice / room / matchmake), дамп сырых UDP-кадров
// и разбор внешней обёртки 24109. Служебный инструмент для отладки VisionUpdate.
//
// usage:
//   node tools/battle-capture.js --account accounts/x.json --mode practice --listen 20
//   node tools/battle-capture.js --account accounts/x.json --mode room [--room-type 1] --listen 20
//   node tools/battle-capture.js --account accounts/x.json --mode matchmake --listen 40
//   --out file.bin    сохранить все payload'ы 24109 (длина u32be + payload)
//   --send-input X Y  после первого vision слать input_move(X, Y) (эксперимент)
const fs = require('node:fs');
const path = require('node:path');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const Proto = require('../lib/BattleProtocol');
const { parse } = require('../lib/Args');

const ROOT = path.resolve(__dirname, '..');
const S = require('../DataStream/ByteStream');

function parseVisionWrapper(payload) {
  const s = new S();
  s.set(payload);
  const fields = [];
  for (let i = 0; i < 6; i++) fields.push(s.readVInt());
  const b1 = s.readBoolean();
  const b2 = s.readBoolean();
  const extra1 = b2 ? s.readVInt() : null;
  const b3 = s.readBoolean();
  let extra2 = null;
  let extra3 = null;
  if (b3) {
    extra2 = s.readVInt();
    extra3 = s.readVInt();
  }
  const rest = Buffer.from(payload.subarray(s.offset));
  return { fields, b1, b2, extra1, b3, extra2, extra3, rest };
}

async function main() {
  const { options, positional } = parse(process.argv.slice(2));
  if (!options.account) throw new Error('--account обязателен');
  // --send-input X Y: Args.parse takes X as the flag value and Y as the next positional.
  let sendInput = null;
  if (options.sendInput !== undefined && options.sendInput !== true) {
    const x = Number(options.sendInput);
    const y = Number(positional[0]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      console.error('--send-input X Y: нужны два числа, например --send-input 100 200');
      process.exit(2);
    }
    sendInput = { x: Math.round(x), y: Math.round(y) };
  }
  const mode = options.mode || 'practice';
  const listen = Number(options.listen ?? 20);
  const quiet = !!options.quiet;
  globalThis.Debugger = {
    info: () => {},
    warn: (...a) => !quiet && console.warn('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const client = new Client({
    root: ROOT,
    account: options.account,
    name: options.name,
    reconnect: false,
    battleTransport: 'udp',
  });
  client.on('warning', (e) => !quiet && console.warn('[w]', e?.message || e));

  let endpoint = null;
  for (const t of [20559, 24112, 23456, 20558, 24109, 24110, 24111, 24114, 24118, 24123]) {
    // логируем только факт прихода TCP-пакетов через _packet
  }
  const origPacket = client._packet.bind(client);
  client._packet = (type, payload) => {
    if ([20559, 24112, 23456, 20558].includes(type)) {
      let info = '';
      if (type === 24112) {
        try {
          const c = Proto.connection(payload);
          endpoint = c;
          info = JSON.stringify({ host: c.host, port: c.port, session: c.session.toString('hex') });
        } catch (e) {
          info = '24112 parse failed: ' + e.message;
        }
      } else if (type === 20559) {
        info = 'len=' + payload.length + ' hex=' + payload.subarray(0, 32).toString('hex');
      } else if (type === 23456) {
        info = 'len=' + payload.length + ' hex=' + payload.subarray(0, 32).toString('hex');
      }
      if (!quiet) console.log(`[tcp] <- ${type} ${info}`);
    }
    return origPacket(type, payload);
  };

  await client.connect();
  if (!quiet) console.log('[login]', client.account?.tag, client.account?.name || '');

  // clean stale room
  try {
    await Actions.execute(client, 'leave-room', { timeout: 4000 });
    if (!quiet) console.log('[room] left stale room');
  } catch {}

  if (mode === 'practice') {
    const r = await Actions.execute(client, 'practice', { experimental: true, timeout: 12000 });
    if (!quiet) console.log('[practice]', JSON.stringify(r).slice(0, 200));
  } else if (mode === 'room') {
    const r = await Actions.execute(client, 'create-room', { type: Number(options.roomType ?? 1), timeout: 8000 });
    if (!quiet) console.log('[room] created', r.team?.code || '');
    const team = client.team;
    if (team) {
      const members = team.members || [];
      const max = team.maxMembers || members.length || 2;
      // fill every empty slot (and the other slot in 1v1), then enable bots
      for (let slot = 0; slot < max; slot++) {
        if (!members.some((m) => m.slot === slot && !m.bot)) {
          try {
            await Actions.execute(client, 'team-bot', { slot, disabled: false, timeout: 4000 });
            if (!quiet) console.log(`[bot] slot ${slot} enabled`);
          } catch (e) {
            if (!quiet) console.log(`[bot] slot ${slot}: ${e.message}`);
          }
        }
      }
    }
    try {
      const rd = await Actions.execute(client, 'ready', { timeout: 6000 });
      if (!quiet) console.log('[ready]', rd.confirmed);
    } catch (e) {
      if (!quiet) console.log('[ready]', e.message);
    }
  } else if (mode === 'matchmake') {
    const r = await Actions.execute(client, 'matchmake', { timeout: Number(options.timeout ?? 60000) });
    if (!quiet) console.log('[matchmake]', JSON.stringify(r).slice(0, 200));
  } else if (mode === 'none') {
    // just listen for whatever comes
  }

  const deadline = Date.now() + Number(options.wait ?? 15000);
  while (!endpoint && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  if (!endpoint) {
    console.log('[result] no 24112 received');
    const st = client.battleSession?.status?.();
    if (st) console.log('[udp]', JSON.stringify(st));
    client.close();
    process.exit(2);
  }

  const session = client.battleSession;
  if (!session) throw new Error('нет battleSession');
  if (!quiet) console.log('[udp] session started');

  const outFile = options.out ? path.resolve(options.out) : null;
  const chunks = [];
  let saved = 0;
  let firstShown = 0;
  const packetTypes = new Map();
  session.on('packet', () => {});
  client.on('battle-packet', (p) => {
    packetTypes.set(p.type, (packetTypes.get(p.type) || 0) + 1);
    if (p.type !== 24109) {
      if (!quiet && (packetTypes.get(p.type) || 0) <= 5)
        console.log(`[udp] <- type=${p.type} len=${p.payload.length} hex=${p.payload.subarray(0, 40).toString('hex')}`);
      return;
    }
    try {
      const v = parseVisionWrapper(p.payload);
      saved++;
      if (sendInput && saved === 1) {
        const index = client.battleSession?.queueInput({ type: 2, x: sendInput.x, y: sendInput.y });
        console.log(`[input] move ${sendInput.x},${sendInput.y} queued index=${index}`);
      }
      if (outFile) {
        const h = Buffer.alloc(4);
        h.writeUInt32BE(p.payload.length, 0);
        chunks.push(h, p.payload);
      }
      if (firstShown < 3) {
        firstShown++;
        console.log(
          `[vision#${saved}] ${JSON.stringify({ fields: v.fields, b1: v.b1, b2: v.b2, extra1: v.extra1, b3: v.b3, extra2: v.extra2, extra3: v.extra3, restLen: v.rest.length })}`,
        );
        console.log('[vision] rest hex:', v.rest.subarray(0, 160).toString('hex'));
      }
      if (saved % 20 === 0 && !quiet) {
        const cur = client.battleSession?.status?.() || {};
        console.log(`[vision] n=${saved} tick=${v.fields[0]} ack=${v.fields[1]} restLen=${v.rest.length} udp=${cur.state} sent=${cur.sent} recv=${cur.received}`);
      }
    } catch (e) {
      console.log('[vision] parse error', e.message, p.payload.subarray(0, 32).toString('hex'));
    }
  });

  await new Promise((r) => setTimeout(r, listen * 1000));

  if (outFile && chunks.length) {
    fs.writeFileSync(outFile, Buffer.concat(chunks));
    console.log(`[saved] ${saved} vision payloads -> ${outFile}`);
  }
  const st = client.battleSession?.status?.();
  console.log(
    '[summary] ' +
      JSON.stringify({
        endpoint: { host: endpoint.host, port: endpoint.port, session: endpoint.session.toString('hex') },
        visionSaved: saved,
        packetTypes: Object.fromEntries(packetTypes),
        udp: st,
      }),
  );
  client.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});
