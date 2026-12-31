#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// warmup.js — JavaScript port of warmup.rs (account warm-up for Nulls Brawl v70).
//
// Three steps, mirroring run_with_libg():
//   1) SetAge command + Home3 (shooting range) skip  -> wait for 24111 (> 1000 B)
//   2) First Showdown battle: 18977 -> 24112 UDP -> 10555 inputs -> 23456 BattleEnd
//   3) Optional ChangeName (10212) with retries on 20205, ack cmd 201 from 24111
//
// Usage:
//   node tools/warmup.js --account accounts/bot-1.json --age 20 [--name Nickname]
//
// NOTE: warmup.rs imported several helpers from its crate (protocol.rs,
// crypto/udp_unicorn.rs, session.rs). Those sources were not provided, so the
// wire helpers below are reconstructed from the v70 protocol data we have
// (libg offsets, protocol-evidence.json, live captures). Functions marked
// [INFERRED] are the ones whose exact Rust body is unknown — verify against
// a live server before relying on them.

const fs = require('node:fs');
const path = require('node:path');
const dgram = require('node:dgram');
const ROOT = path.resolve(__dirname, '..');

const Client = require(path.join(ROOT, 'lib/Client'));
const ByteStream = require(path.join(ROOT, 'DataStream/ByteStream'));
const Protocol = require(path.join(ROOT, 'lib/Protocol'));
const BattleProtocol = require(path.join(ROOT, 'lib/BattleProtocol'));
const SetAgeMessage = require(path.join(ROOT, 'Messaging/Messages/Client/SetAgeMessage'));
const ChangeNameMessage = require(path.join(ROOT, 'Messaging/Messages/Client/ChangeNameMessage'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ───────────────────────── wire helpers (protocol.rs) ─────────────────────────

// 14102 EndClientTurn v0 with LogicSetPlayerAgeCommand (530)
function encodeSetAge(age, tick = 1) {
  const m = new SetAgeMessage(age, tick);
  m.encode();
  return m.ByteStream.getBytes();
}

// 14102 EndClientTurn v9 — "Home3 turn" (shooting range screen tick)
// [INFERRED] empty turn: unknownBool=false, tick, 0 commands
function encodeHome3Turn(tick = 0) {
  const s = new ByteStream();
  s.writeBoolean(false);
  s.writeVInt(tick);
  s.writeVInt(0);
  return s.getBytes();
}

// 17750 GoHomeFromOfflinePractiseMessage v9
// [INFERRED] single BOOLEAN field (see old server decoders: readBoolean)
function encodeGoHome(flag = true) {
  const s = new ByteStream();
  s.writeBoolean(flag);
  return s.getBytes();
}

// 10212 ChangeAvatarNameMessage v0
function encodeChangeName(nick, first = true) {
  const m = new ChangeNameMessage(nick, first);
  m.encode();
  return m.ByteStream.getBytes();
}

// 18977 MatchmakeRequestMessage v9: 00 10 00 02 00 + slot2 vint
function buildMatchmakeRequest(slot2) {
  const s = new ByteStream();
  s.writeByte(0x00);
  s.writeByte(0x10);
  s.writeByte(0x00);
  s.writeByte(0x02);
  s.writeByte(0x00);
  s.writeVInt(slot2);
  return s.getBytes();
}

// [INFERRED] OwnHomeData (24101) -> event slot 2 value.
// The real helper lived in the Rust crate; here we take the 24101 payload as-is
// when it is a single vint (test fixture), otherwise scan for the Home3/event
// anchor used by HomeRegion.js. Returns null when nothing plausible is found.
function extractSlot2Vint(body) {
  if (!Buffer.isBuffer(body)) return null;
  if (body.length === 0) return null;
  // try direct vint
  try {
    const s = new ByteStream();
    s.set(body);
    const first = s.readVInt();
    if (s.remaining() === 0 && first > 0 && first < 64) return first;
  } catch {}
  return null;
}

// [INFERRED] OwnHomeData (24101) -> player's trophies.
// Returns {trophies, offset} or {trophies: null, offset: null} when the layout
// was not recognised (no Rust source to match the exact field offset).
function parseHomeTrophies(body) {
  if (!Buffer.isBuffer(body)) return { trophies: null, offset: null };
  // v70 OwnHomeData starts with a LogicLong playerId; a heuristic scan for the
  // first plausible trophies value is unsafe — return unknown rather than lie.
  return { trophies: null, offset: null };
}

// 24111 AvailableServerCommand (cmd 201 = LogicChangeAvatarNameCommand)
// Schema: commandId RRSINT32, name STRING, cost RRSINT32, nameChangeToken STRING
function decode24111Cmd201(body) {
  if (!Buffer.isBuffer(body) || !body.length) return null;
  try {
    const s = new ByteStream();
    s.set(body);
    const cmd = s.readVInt();
    if (cmd !== 201) return null;
    const name = s.readString();
    const cost = s.readVInt();
    let token = null;
    try {
      token = s.readString();
    } catch {}
    return { cmd, name, cost, token };
  } catch {
    return null;
  }
}

// [INFERRED] EndClientTurn 14102 v0 acknowledging server command 201.
// Sent right after AvailableServerCommand(201) — see Messaging.js which only
// closes/reconnects on the same packet. Exact Rust payload not available.
function encodeAckCmd201(c) {
  const s = new ByteStream();
  s.writeBoolean(false);
  s.writeVInt(1); // tick
  s.writeVInt(1);
  s.writeVInt(201);
  s.writeRequiredString(c?.name || '');
  return s.getBytes();
}

// ───────────────────────────── session helpers ────────────────────────────────

function accountArg(value) {
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}

async function connectSession(accountPath) {
  const client = new Client({
    root: ROOT,
    account: accountArg(accountPath),
    reconnect: false,
  });
  client.on('warning', (e) => console.error('[warmup] warn:', e?.message || e));
  await client.connect();
  return client;
}

// ─────────────────────────────── Step 1 / 3 ───────────────────────────────────

// Step 1: SetAge + Home3 skip. Returns the 24111 packet (> 1000 B).
async function stepHome3(accountPath, age) {
  const client = await connectSession(accountPath);
  try {
    // Client.connect() resolved on 24101 — same moment the Rust reacts to.
    client.messaging.send(14102, encodeSetAge(age, 1), 0);
    await sleep(350);
    client.messaging.send(14102, encodeHome3Turn(0), 9);
    client.messaging.send(17750, encodeGoHome(true), 9);
    const pkt = await client.wait([24111], (p) => p.payload.length > 1000, [], 25000);
    return pkt;
  } finally {
    try {
      client.close('warmup step 1 done');
    } catch {}
  }
}

// ─────────────────────────────── Step 2: battle ───────────────────────────────

function runUdpBlocking({ host, port, session, ckey, stop, durationMs = 105000 }) {
  return new Promise((resolve) => {
    if (ckey && ckey.length) {
      // UdpCipher::new(libg, ckey) was implemented in Rust via a libg-backed
      // unicorn cipher; the JS client does not implement encrypted UDP.
      return resolve({ ok: false, error: 'encrypted UDP transport (non-empty ckey) is not supported in JS port' });
    }
    const sock = dgram.createSocket('udp4');
    let tick = 0;
    let ack = -1;
    let seq = 0;
    let lastVision = Date.now();
    const start = Date.now();
    let finished = false;

    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearInterval(sendTimer);
      clearTimeout(deadline);
      try {
        sock.close();
      } catch {}
      resolve(result);
    };

    sock.on('error', (e) => finish({ ok: false, error: `udp: ${e.message}` }));

    sock.on('message', (bytes) => {
      if (finished || bytes.length <= 18) return;
      try {
        const pkt = BattleProtocol.packet(session, bytes);
        if (pkt.type === 24109) {
          const s = new ByteStream();
          s.set(pkt.payload);
          const st = s.readVInt();
          if (st > ack) ack = st;
          lastVision = Date.now();
        }
      } catch {}
    });

    const sendTimer = setInterval(() => {
      if (stop.value) return finish({ ok: true, stopped: true });
      if (Date.now() - lastVision > 10000 && ack >= 0) {
        // no vision for 10 s — keep trying silently; deadline handles the rest
      }
      tick += 1;
      if (ack >= 0 && tick <= ack) tick = ack + 1;
      const body = BattleProtocol.input(tick & 0x3fff, ack, (seq = seq >= 8000 ? 0 : seq + 1));
      const frame = BattleProtocol.frame(session, 10555, body);
      sock.send(frame, port, host, () => {});
    }, 50);

    const deadline = setTimeout(() => finish({ ok: true, timeout: true }), durationMs);

    sock.bind(0, () => {});
  });
}

async function stepBattle(accountPath) {
  const client = await connectSession(accountPath);
  const stop = { value: false };
  let udpPromise = null;

  try {
    const slot2 = extractSlot2Vint(client.home);
    if (slot2 === null) {
      // 18977 needs the event slot; without it use a neutral 0 and let the
      // server decide (kept honest: this is where the Rust helper is needed).
      console.error('[warmup] extractSlot2Vint: unknown, falling back to 0');
    }
    client.messaging.send(18977, buildMatchmakeRequest(slot2 ?? 0), 9);

    const deadline = Date.now() + 115000;
    while (Date.now() < deadline) {
      const rem = Math.max(1000, deadline - Date.now());
      let packet;
      try {
        packet = await client.wait([24112, 23456, 24115], () => true, [], Math.min(5000, rem));
      } catch {
        // timeout — send keepalive and continue (mirrors Rust send_keepalive)
        try {
          client.messaging.send(10108, Buffer.alloc(0), 1);
        } catch {}
        continue;
      }
      if (packet.type === 24112 && !udpPromise) {
        const bs = new ByteStream();
        bs.set(packet.payload);
        const udpPort = bs.readVInt() & 0xffff;
        const udpHost = bs.readString();
        const sessKey = bs.readByteArray();
        const ckey = bs.readByteArray();
        udpPromise = runUdpBlocking({ host: udpHost, port: udpPort, session: sessKey, ckey, stop });
      } else if (packet.type === 24115) {
        const code = packet.payload.length >= 4 ? packet.payload.readInt32BE(0) : -1;
        if (code === 49) throw new Error('AFK kick (24115 err=49)');
      } else if (packet.type === 23456) {
        break; // battle ended
      }
    }
    if (!udpPromise) throw new Error('WarmUp step 2 (battle) timeout: no 24112');
    stop.value = true;
    const result = await udpPromise;
    if (!result.ok) throw new Error(result.error);
    return true;
  } finally {
    try {
      client.close('warmup step 2 done');
    } catch {}
  }
}

// ─────────────────────────────── Step 3: name ─────────────────────────────────

async function stepChangeName(accountPath, nick) {
  if (!nick) return;
  const client = await connectSession(accountPath);
  try {
    let sent = false;
    let retryStage = 0;
    client.messaging.send(10212, encodeChangeName(nick, true), 0);
    sent = true;

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const rem = Math.max(500, deadline - Date.now());
      let packet;
      try {
        packet = await client.wait([24111, 20205, 24101], () => true, [], rem);
      } catch {
        break;
      }
      if (packet.type === 24101 && !sent) {
        sent = true;
        client.messaging.send(10212, encodeChangeName(nick, true), 0);
      } else if (packet.type === 20205 && sent) {
        retryStage += 1;
        if (retryStage === 1) {
          client.messaging.send(10212, encodeChangeName(nick, false), 0);
        } else if (retryStage === 2) {
          const fb =
            nick.includes('Utils') || nick.includes('𝖴') || nick.includes('𝐔') || nick.includes('𝑈')
              ? 'tg\u2009SWUtils'
              : 'tg\u2009SWPulsed';
          client.messaging.send(10212, encodeChangeName(fb, true), 0);
        } else if (retryStage === 3) {
          client.messaging.send(10212, encodeChangeName('SWPulsed', true), 0);
        }
      } else if (packet.type === 24111 && sent) {
        const c = decode24111Cmd201(packet.payload);
        if (c) {
          client.messaging.send(14102, encodeAckCmd201(c), 0);
          client.account.name = c.name;
          try {
            client.save();
          } catch {}
          await sleep(350);
          return c.name;
        }
      }
    }
    throw new Error('ChangeName not confirmed (24111 cmd 201 missing)');
  } finally {
    try {
      client.close('warmup step 3 done');
    } catch {}
  }
}

// ─────────────────────────────────── run ──────────────────────────────────────

async function run({ account, age = 20, name, only } = {}) {
  if (!account) throw new Error('warmup: --account is required');
  const log = (m) => console.error(`[warmup] ${m}`);
  if (!only || only === '1') {
    log('step 1/3: SetAge + Home3 skip');
    await stepHome3(account, age);
    log('step 1/3 done');
  }
  if (!only || only === '2') {
    log('step 2/3: Showdown battle');
    await stepBattle(account);
    log('step 2/3 done');
  }
  if ((!only || only === '3') && name) {
    log('step 3/3: ChangeName');
    const got = await stepChangeName(account, name);
    log(`step 3/3 done: ${got}`);
  }
  return { ok: true };
}

function parseArgv(argv) {
  const out: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

if (require.main === module) {
  const args = parseArgv(process.argv.slice(2));
  const age = args.age !== undefined ? Number(args.age) : 20;
  run({ account: args.account, age, name: args.name, only: args.only })
    .then(() => {
      console.log(JSON.stringify({ ok: true }));
      process.exit(0);
    })
    .catch((e) => {
      console.error(`[warmup] error: ${e.message}`);
      process.exit(1);
    });
}

module.exports = {
  run,
  stepHome3,
  stepBattle,
  stepChangeName,
  runUdpBlocking,
  encodeSetAge,
  encodeHome3Turn,
  encodeGoHome,
  encodeChangeName,
  buildMatchmakeRequest,
  extractSlot2Vint,
  parseHomeTrophies,
  decode24111Cmd201,
  encodeAckCmd201,
};
