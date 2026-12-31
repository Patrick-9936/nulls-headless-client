#!/usr/bin/env node
'use strict';
export {};
// relay-probe.js — проверка того, что сервер ретранслирует другим игрокам.
//
// Атакующая сессия (--attacker) создаёт комнату, жертва (--victim) входит.
// Затем атакующий шлёт заранее собранные пакеты, а жертва записывает всё, что
// до неё дошло (24124 TeamData, 24131 TeamStream, 24129 TeamError).
//
// usage:
//   node tools/relay-probe.js --attacker accounts/a.json --victim accounts/b.json --case premade
//   node tools/relay-probe.js --attacker accounts/a.json --victim accounts/b.json \
//        --send 14369:000000000000 --send 14049:00000002...
//
// --case принимает: premade, longtext, loadout, event, status, mute-chat, short14375.
// Кейсы можно повторять. --send отправляет ровно указанные байты: id:hex[:version].
// Всё, что пришло жертве, пишется в relay-<время>/.

const fs = require('node:fs');
const path = require('node:path');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const ByteStream = require('../DataStream/ByteStream');
const { parse } = require('../lib/Args');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- кейсы ----------------------------------------------------------------
// Каждый кейс — набор вариантов одного пакета. payload собирается ByteStream,
// чтобы VInt/DataRef писались ровно как у клиента.
function cases(name) {
  const v = (fn) => {
    const s = new ByteStream();
    fn(s);
    return s.getBytes();
  };
  if (name === 'premade') {
    // 14369: DataRef(0x90), optional string(0x98), VInt(0xa4), VInt(0xa0), optional VInt(0xa8)
    const out = [];
    for (const id of [0, 1, 2, 5, 100, 65535, 1_000_000, 0x7fffffff]) {
      out.push({
        name: `premade id=${id}, без текста`,
        id: 14369,
        version: 23,
        payload: v((s) => {
          s.writeDataReference(0, 0);
          s.writeBoolean(false);
          s.writeVInt(id);
          s.writeVInt(0);
          s.writeVInt(0);
        }),
      });
      out.push({
        name: `premade id=${id}, текст`,
        id: 14369,
        version: 23,
        payload: v((s) => {
          s.writeDataReference(0, 0);
          s.writeBoolean(true);
          s.writeRequiredString('probe');
          s.writeVInt(id);
          s.writeVInt(0);
          s.writeVInt(0);
        }),
      });
    }
    return out;
  }
  if (name === 'longtext') {
    return [500, 5000, 20000].map((n) => ({
      name: `chat ${n} байт`,
      id: 14049,
      version: 23,
      payload: v((s) => s.writeRequiredString('A'.repeat(n))),
    }));
  }
  if (name === 'loadout') {
    // 14354: DataRef, VInt, DataRef, DataRef, DataRef, VInt, VInt, DataRef
    const out = [];
    for (const skin of [0, 1, 999, 65535, 0x7fffffff]) {
      out.push({
        name: `loadout skin=29:${skin}`,
        id: 14354,
        version: 9,
        payload: v((s) => {
          s.writeDataReference(16, 0); // боец ShotgunGirl
          s.writeVInt(0);
          s.writeDataReference(29, skin); // скин
          s.writeDataReference(29, 0);
          s.writeDataReference(29, 0);
          s.writeVInt(0);
          s.writeVInt(0);
          s.writeDataReference(0, 0);
        }),
      });
    }
    return out;
  }
  if (name === 'event') {
    return [0, 1, 10248817, 999999999, 0x7fffffff].map((e) => ({
      name: `team-event ${e}`,
      id: 14362,
      version: 23,
      payload: v((s) => {
        s.writeVInt(e);
        s.writeVInt(0);
        s.writeVInt(0);
      }),
    }));
  }
  if (name === 'status') {
    return [2, 11, 200, 65535, 0x7fffffff].map((st) => ({
      name: `team-status ${st}`,
      id: 14361,
      version: 23,
      payload: v((s) => s.writeVInt(st)),
    }));
  }
  if (name === 'short14375') {
    // Наблюдение из docs/REQUESTS.md: 5 байт рвут соединение, 8 байт — нет.
    return [
      { name: '14375 короткий (5 B)', id: 14375, version: 23, payload: Buffer.from('008590a10f', 'hex') },
      { name: '14375 полный (8 B)', id: 14375, version: 23, payload: Buffer.from('0000000000f42405', 'hex') },
    ];
  }
  if (name === 'mute-chat') return []; // обрабатывается отдельно
  throw new Error(`неизвестный кейс ${name}`);
}

// ---- обвязка --------------------------------------------------------------
function hook(client, sink) {
  const orig = client._packet.bind(client);
  client._packet = (type, payload) => {
    sink.push({ at: Date.now(), type, hex: payload.toString('hex') });
    return orig(type, payload);
  };
}

async function main() {
  const { options } = parse(process.argv.slice(2));
  // --list-cases печатает готовые payload'ы без сети: так можно проверить
  // кодировку VInt/DataRef локально, не тратя попытки входа.
  if (options.listCases) {
    for (const name of [].concat(options.listCases === true ? ['premade', 'longtext', 'event', 'status'] : options.listCases))
      for (const c of cases(name))
        console.log(`${name}\t${c.id}\tv${c.version}\t${c.payload.toString('hex')}\t${c.name}`);
    return;
  }
  if (!options.attacker) throw new Error('--attacker accounts/… обязателен');
  const quiet = !!options.json;
  globalThis.Debugger = {
    info: (...a) => !quiet && console.log('[i]', ...a),
    warn: (...a) => !quiet && console.warn('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const attacker = new Client({ root: ROOT, account: options.attacker, reconnect: false });
  const victim = options.victim
    ? new Client({ root: ROOT, account: options.victim, reconnect: false })
    : null;
  const attackLog = [];
  const victimLog = [];
  hook(attacker, attackLog);
  if (victim) hook(victim, victimLog);

  await attacker.connect();
  if (victim) await victim.connect();

  // Комната: атакующий создаёт, жертва входит.
  await Actions.execute(attacker, 'create-room', { type: 1 });
  const code = attacker.team?.code;
  if (!code) throw new Error('комната не создана');
  if (victim) {
    await Actions.execute(victim, 'join-room', { code });
    const deadline = Date.now() + 8000;
    while ((victim.team?.members?.length || 0) < 2 && Date.now() < deadline) await sleep(200);
  }
  if (!quiet) console.log(`[room] ${code}, участников у жертвы: ${victim?.team?.members?.length ?? 0}`);

  // Кейсы
  let list = [];
  for (const name of [].concat(options.case ?? [])) list = list.concat(cases(name));
  for (const raw of [].concat(options.send ?? [])) {
    const [idText, hex, version] = String(raw).split(':');
    const id = Number(idText);
    if (!Number.isInteger(id) || !/^[0-9a-f]*$/i.test(hex || ''))
      throw new Error(`--send ${raw}: нужен id:hex[:version]`);
    list.push({ name: `raw ${id}`, id, version: Number(version ?? 0), payload: Buffer.from(hex || '', 'hex') });
  }
  if (!list.length && !options.case) throw new Error('нужен --case … или --send id:hex');

  // Отдельный сценарий: жертва заглушает чат, атакующий пишет.
  if ([].concat(options.case ?? []).includes('mute-chat') && victim) {
    await victim.messaging.send(14778, Buffer.from([1]), 0);
    await sleep(500);
    list.push({
      name: 'chat при mute у жертвы',
      id: 14049,
      version: 23,
      payload: (() => {
        const s = new ByteStream();
        s.writeRequiredString('muted probe');
        return s.getBytes();
      })(),
    });
  }

  const dir = path.join(ROOT, `relay-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const results = [];
  for (const c of list) {
    const attackBefore = attackLog.length;
    const victimBefore = victimLog.length;
    attacker.messaging.send(c.id, c.payload, c.version);
    await sleep(1200);
    const gotAttacker = attackLog.slice(attackBefore);
    const gotVictim = victimLog.slice(victimBefore);
    for (const p of gotVictim) {
      fs.writeFileSync(path.join(dir, `${c.id}-${p.type}-${results.length}.bin`), Buffer.from(p.hex, 'hex'));
    }
    results.push({
      case: c.name,
      id: c.id,
      sent: c.payload.toString('hex'),
      attackerAnswered: gotAttacker.map((p) => ({ type: p.type, hex: p.hex.slice(0, 120) })),
      victimReceived: gotVictim.map((p) => ({ type: p.type, len: p.hex.length / 2, hex: p.hex.slice(0, 200) })),
      attackerAlive: attacker.state === 'online',
    });
    if (attacker.state !== 'online') {
      if (!quiet) console.log('[attacker] соединение закрыто, остальные кейсы пропущены');
      break;
    }
  }

  const report = { room: code, dir, results };
  if (options.json) console.log(JSON.stringify(report));
  else {
    for (const r of results) {
      console.log(`\n[${r.id}] ${r.case}`);
      console.log(`  отправлено: ${r.sent.slice(0, 80)}${r.sent.length > 80 ? '…' : ''}`);
      console.log(
        `  ответ атакующему: ${r.attackerAnswered.length ? JSON.stringify(r.attackerAnswered) : 'нет'}`,
      );
      console.log(
        `  дошло жертве: ${r.victimReceived.length ? JSON.stringify(r.victimReceived) : 'нет'}`,
      );
      if (!r.attackerAlive) console.log('  соединение атакующего закрыто сервером');
    }
    console.log(`\n[файлы] ${dir}`);
  }
  attacker.close();
  victim?.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});