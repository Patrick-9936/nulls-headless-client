#!/usr/bin/env node
'use strict';
export {};
// room_session.js — bot joins a friendly room, readies up, and prints the battle
// endpoint + session from message 24112.
//
// usage:
//   node tools/room_session.js --account accounts/bot-1.json --code ABC123 [--listen 90]
//   node tools/room_session.js --account accounts/bot-1.json --create --type 1 [--listen 90]
//
// It only logs in, joins/creates a room, presses ready and waits. It does not send
// any traffic to the battle endpoint beyond the normal client battle session.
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
  const listen = Number(options.listen ?? 90);
  globalThis.Debugger = {
    info: (...a) => console.log('[i]', ...a),
    warn: (...a) => console.warn('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const client = new Client({
    root: ROOT,
    account: options.account,
    name: options.name,
    reconnect: false,
    battleTransport: 'udp',
  });
  client.on('warning', (e) => console.warn('[w]', e?.message || e));

  // capture the 24112 battle state message before the client opens its UDP session
  const origPacket = client._packet.bind(client);
  client._packet = (type, payload) => {
    if (type === 24112) {
      try {
        const c = Proto.connection(payload);
        console.log(
          '[battle] ' +
            JSON.stringify({
              host: c.host,
              port: c.port,
              session: c.session.toString('hex'),
            }),
        );
      } catch (e) {
        console.warn('[battle] 24112 parse failed:', e.message);
      }
    }
    return origPacket(type, payload);
  };

  await client.connect();
  console.log('[login] online', client.account?.tag || client.account?.name || '');

  if (options.create) {
    const r = await Actions.execute(client, 'create-room', { type: Number(options.type ?? 1) });
    console.log('[room] created', JSON.stringify(r.team?.code ? { code: r.team.code } : r));
  } else if (options.code) {
    const r = await Actions.execute(client, 'join-room', { code: options.code });
    console.log('[room] joined', JSON.stringify(r.team?.code ? { code: r.team.code } : r));
  } else {
    throw new Error('pass --code <ROOM CODE> or --create');
  }

  const ready = await Actions.execute(client, 'ready', {});
  console.log('[ready] confirmed=' + ready.confirmed);

  await new Promise((resolve) => setTimeout(resolve, listen * 1000));
  client.close();
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});
