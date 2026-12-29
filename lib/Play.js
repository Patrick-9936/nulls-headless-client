const path = require('node:path');
const Client = require('./Client');
const Actions = require('./Actions');
const Protocol = require('./Protocol');
const BattleController = require('./BattleController');

function numberOption(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function parseWaypoint(value) {
  if (!value) return null;
  const parts = String(value)
    .split(',')
    .map((v) => Number(v.trim()));
  if (parts.length !== 2 || !parts.every(Number.isFinite)) throw Error('--waypoint expects x,y');
  return { x: Math.round(parts[0]), y: Math.round(parts[1]) };
}

async function run({ root, options, logger }) {
  if (!options.account && !options.name)
    throw Error('play: укажите --account accounts/bot.json (или --name для нового гостя)');
  const accountPath = path.resolve(root, options.account || 'account.json');
  const seconds = numberOption(options.seconds, 20);
  globalThis.Debugger = {
    info: () => {},
    warn: (...a) => !options.quiet && console.error('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };
  const client = new Client({
    root,
    ...options,
    account: accountPath,
    reconnect: false,
    battleTransport: 'udp',
  });
  client.on('warning', (e) => !options.quiet && console.error('[warn]', e?.message || e));
  let endpoint = null;
  let decodedFrames = 0,
    visionFrames = 0,
    lastWorld = null,
    lastAck = null,
    worldError = null;
  let controller = null;
  const orig = client._packet.bind(client);
  client._packet = (type, payload) => {
    if (type === 24112) {
      try {
        endpoint = require('./BattleProtocol').connection(payload);
      } catch (e) {
        console.error('[24112]', e.message);
      }
    }
    return orig(type, payload);
  };
  client.on('battle-vision', (v) => {
    visionFrames++;
    if (Number.isInteger(v.inputAck)) lastAck = v.inputAck;
    if (v.world && v.world.decoded && v.world.own) {
      decodedFrames++;
      lastWorld = v.world;
    } else if (v.decodeError) worldError = v.decodeError;
    else if (v.world && v.world.decoded) worldError = 'world decoded without own character';
  });
  try {
    await client.connect();
    const loginSession = client.battleSession || null;
    if (!options.quiet) console.error('[play] online', client.account?.name || '');
    try {
      await Actions.execute(client, 'leave-room', { timeout: 4000 });
    } catch {}
    let mode = 'room';
    if (options.code) {
      mode = 'join-room';
      await Actions.execute(client, 'join-room', { code: options.code, timeout: 8000 });
    } else if (options.practice) {
      mode = 'practice';
      await Actions.execute(client, 'practice', { experimental: true, timeout: 8000 }).catch(() => {});
    } else if (options.matchmake) {
      mode = 'matchmake';
      if (!client.team?.members?.length) await Actions.execute(client, 'create-room', { type: 0, timeout: 8000 });
      const msg = Protocol.encode('matchmake', {});
      client.messaging.send(msg.id, msg.payload, msg.version);
    } else {
      await Actions.execute(client, 'create-room', { type: Number(options.roomType ?? 1), timeout: 8000 });
      const team = client.team;
      if (team) {
        const max = team.maxMembers || team.members?.length || 2;
        for (let slot = 0; slot < max; slot++) {
          if (team.members?.some((m) => m.slot === slot && !m.bot)) continue;
          try {
            await Actions.execute(client, 'team-bot', { slot, disabled: false, timeout: 4000 });
          } catch {}
        }
      }
    }
    // Ignore any 24112 left over from a previous battle received at login; wait
    // for the fresh battle endpoint produced by this room/ready.
    endpoint = null;
    const staleSession = client.battleSession || null;
    if (mode === 'room' || mode === 'join-room') {
      const ready = Protocol.encode('ready', {});
      client.messaging.send(ready.id, ready.payload, ready.version);
    }
    const deadline = Date.now() + numberOption(options.battleWait, 12) * 1000;
    while (!endpoint && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    let battleStarted = false;
    const attach = () => {
      const session = client.battleSession;
      if (!session || session === staleSession || session === loginSession || controller) return;
      battleStarted = true;
      controller = new BattleController(session, {
        waypoint: parseWaypoint(options.waypoint),
        attack: !options.noAttack,
        attackIntervalMs: numberOption(options.attackInterval, 250),
        controlIntervalMs: numberOption(options.controlInterval, 100),
        autoSuper: !options.noSuper,
        gadget: !!options.gadget,
        emote: options.emote !== undefined ? Number(options.emote) : null,
        hypercharge: !!options.hypercharge,
        spray: options.spray !== undefined ? Number(options.spray) : null,
        blind: !!options.blind,
      }).start();
    };
    attach();
    const attachTimer = setInterval(attach, 50);
    const startedAt = Date.now();
    await new Promise((r) => setTimeout(r, Math.max(1, seconds) * 1000));
    clearInterval(attachTimer);
    const status = client.battleSession?.status?.() || null;
    const report = {
      command: 'play',
      account: client.account?.name || null,
      mode,
      battleStarted,
      seconds: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
      visionFrames,
      decodedFrames,
      worldDecoded: !!lastWorld,
      worldError: worldError || null,
      own: lastWorld?.own
        ? { id: lastWorld.own.id, x: lastWorld.own.x, y: lastWorld.own.y, hp: lastWorld.own.hp, alive: lastWorld.own.alive }
        : null,
      entities: lastWorld ? lastWorld.entities.length : 0,
      inputAck: lastAck,
      controller: controller ? controller.stats : null,
      udp: status,
    };
    if (logger && typeof logger.result === 'function') logger.result(report);
    else console.log(JSON.stringify(report, null, 2));
    controller?.stop();
    client.close();
    return report;
  } catch (e) {
    controller?.stop();
    client.close();
    throw e;
  }
}
module.exports = { run };
