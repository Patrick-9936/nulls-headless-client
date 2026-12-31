// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const path = require('node:path');
const Client = require('./Client');
const Actions = require('./Actions');
const Protocol = require('./Protocol');
const Store = require('./Store');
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
function sessionHex(endpoint) {
  return endpoint && Buffer.isBuffer(endpoint.session) ? endpoint.session.toString('hex') : null;
}

async function run({ root, options, logger, ClientClass = Client, actions = Actions }) {
  if (!options.account && !options.name)
    throw Error('play: укажите --account accounts/bot.json (или --name для нового гостя)');
  const accountPath = path.resolve(root, options.account || 'account.json');
  const seconds = numberOption(options.seconds, 20);
  globalThis.Debugger = {
    info: () => {},
    warn: (...a) => !options.quiet && console.error('[w]', ...a),
    error: (...a) => console.error('[e]', ...a),
  };

  const clientConfig = { ...Store.read(path.join(root, 'config.json'), {}), ...(options.config || {}) };
  let licenseInfo = { source: 'local', path: clientConfig.clientLicensePath || 'client-license.bin', pooled: false };
  const poolState = { enabled: false, lease: null, cfg: null };
  const CLI = require('./CLI');
  const explicitLicense = CLI.resolveExplicitLicense(options, clientConfig, root);
  if (explicitLicense && explicitLicense.kind === 'dir') {
    options = { ...options, licensePool: true, licensePoolPath: explicitLicense.path };
  }
  if (explicitLicense && explicitLicense.kind !== 'dir') {
    clientConfig.clientLicensePath = explicitLicense.path;
    licenseInfo = {
      source: explicitLicense.kind,
      path: explicitLicense.path,
      sha256: explicitLicense.sha256,
      bytes: explicitLicense.size,
      pooled: false,
    };
  } else {
    const poolEnabled = CLI.licensePoolEnabled(options, clientConfig);
    poolState.enabled = poolEnabled;
    if (poolEnabled) {
      await CLI.preparePoolLease({ ...options, root }, clientConfig, accountPath, poolState);
      if (poolState.lease) {
        clientConfig.clientLicensePath = poolState.lease.rel;
        licenseInfo = {
          source: 'pool',
          pooled: true,
          sha256: poolState.lease.sha256,
          bytes: poolState.lease.size,
          reused: !!poolState.lease.reused,
          rotated: !!poolState.lease.rotated,
        };
      }
    }
  }

  const makeClient = (name) => {
    const cfg = poolState.lease
      ? { ...clientConfig, clientLicensePath: poolState.lease.rel }
      : clientConfig;
    return new ClientClass({
      root,
      ...options,
      account: accountPath,
      name: name ?? options.name,
      reconnect: false,
      battleTransport: 'udp',
      config: cfg,
      persistLanguage: options.persistLanguage === true || (options.lang !== undefined && options.lang !== null && options.lang !== ''),
    });
  };

  let endpoint = null;
  let loading20559 = 0,
    queued20405 = 0;
  const endpointEvents = [];
  let decodedFrames = 0,
    visionFrames = 0,
    lastWorld = null,
    firstOwn = null,
    lastAck = null,
    worldError = null,
    worldsWithAck = 0;
  let controller = null;
  let mode = 'room';
  let rereadyTimer = null;
  let battleEnds = 0,
    reready = 0,
    rereadyErrors = 0;
  let detachMetrics = null;
  let onBattleEnd = () => {};
  const instrument = (target) => {
    if (target.__playInstrumented) return;
    target.__playInstrumented = true;
    target.on('warning', (e) => !options.quiet && console.error('[warn]', e?.message || e));
    target.on('battle-packet', (p) => {
      if (p && p.type === 23456) onBattleEnd();
    });
    const orig = target._packet.bind(target);
    target._packet = (type, payload) => {
      if (type === 20405) queued20405++;
      if (type === 20559) loading20559++;
      if (type === 23456) onBattleEnd();
      if (type === 24112) {
        try {
          const parsed = require('./BattleProtocol').connection(payload);
          endpoint = parsed;
          endpointEvents.push({ endpoint: parsed, at: Date.now() });
        } catch (e) {
          if (!options.quiet) console.error('[24112]', e.message);
        }
      }
      return orig(type, payload);
    };
  };
  let client = makeClient();
  instrument(client);
  try {
    const CLI = require('./CLI');
    const connected = await CLI.connectWithRecovery(client, {
      // Same guest recreation path as `login`: if the server deleted the account
      // (LoginFailed 3), play recreates a fresh guest under the same nick and goes on.
      command: 'login',
      options: { ...options, root },
      config: clientConfig,
      accountPath,
      autoLicense: false,
      poolState,
      makeClient,
    });
    if (connected !== client) {
      client = connected;
      instrument(client);
    }
    if (poolState.lease && licenseInfo.pooled) {
      licenseInfo = {
        ...licenseInfo,
        sha256: poolState.lease.sha256,
        bytes: poolState.lease.size,
        reused: !!poolState.lease.reused,
        rotated: !!poolState.lease.rotated,
      };
    }
    if (options.region !== undefined && options.region !== null && options.region !== '') {
      const regionResult = await actions.execute(client, 'account-region', {
        region: options.region,
        timeout: 15000,
        verify: true,
      });
      if (!regionResult.countryVerified && regionResult.homeCountry === null)
        throw new Error(`play: регион ${options.region} не подтверждён в Home`);
    }
    const loginSession = client.battleSession || null;
    if (!options.quiet) {
      if (licenseInfo.pooled)
        console.error(`[play] online ${client.account?.name || ''} (pool ${String(licenseInfo.sha256).slice(0, 12)}…)`);
      else console.error('[play] online', client.account?.name || '');
    }
    try {
      await actions.execute(client, 'leave-room', { timeout: 8000 });
    } catch {}
    // Let any leftover 24112 from login arrive before we mark the baseline.
    await new Promise((r) => setTimeout(r, 120));

    let baselineIds = new Set(),
      beforeBattleSession = null,
      modeStartAt = 0;
    const arm = () => {
      baselineIds = new Set(endpointEvents.map((e) => sessionHex(e.endpoint)).filter(Boolean));
      for (const base of [loginSession, client.battleSession]) {
        const id = sessionHex(base?.connection);
        if (id) baselineIds.add(id);
      }
      beforeBattleSession = client.battleSession || null;
      modeStartAt = Date.now();
    };
    const freshEndpoint = () => {
      let found = null;
      for (const item of endpointEvents) {
        if (item.at < modeStartAt) continue;
        const id = sessionHex(item.endpoint);
        if (!id || baselineIds.has(id)) continue;
        found = item.endpoint;
      }
      return found;
    };
    const sendReady = () => {
      const ready = Protocol.encode('ready', {});
      client.messaging.send(ready.id, ready.payload, ready.version);
    };

    if (options.code) {
      mode = 'join-room';
      await actions.execute(client, 'join-room', { code: options.code, timeout: 8000 });
      await new Promise((r) => setTimeout(r, 100));
      arm();
      await actions.execute(client, 'ready', { timeout: 8000 }).catch(sendReady);
    } else if (options.practice) {
      mode = 'practice';
      arm();
      await actions.execute(client, 'practice', { experimental: true, timeout: 8000 }).catch(() => {});
    } else if (options.matchmake) {
      mode = 'matchmake';
      // Solo matchmaking requires a type 0 room first; the server may send a
      // leftover 24112 while it is created, so arm only right before ready.
      if (!client.team?.members?.length) {
        try {
          await actions.execute(client, 'create-room', { type: Number(options.roomType ?? 0), timeout: 8000 });
        } catch (e) {
          const msg = String((e && e.message) || e);
          // A stale team on the server (left over after a previous crash/timeout)
          // or a response lost behind the 20108 challenge: leave and retry once.
          if (/already in a team|24124|Нет подтверждения/i.test(msg)) {
            if (!options.quiet) console.error('[play] create-room:', msg, '— clearing room and retrying');
            try {
              await actions.execute(client, 'leave-room', { timeout: 8000 });
            } catch {}
            await new Promise((r) => setTimeout(r, 150));
            try {
              await actions.execute(client, 'create-room', { type: Number(options.roomType ?? 0), timeout: 8000 });
            } catch (e2) {
              if (!options.quiet) console.error('[play] create-room retry failed:', (e2 && e2.message) || e2);
            }
          } else {
            throw e;
          }
        }
      }
      await new Promise((r) => setTimeout(r, 150));
      arm();
      sendReady();
    } else {
      await actions.execute(client, 'create-room', { type: Number(options.roomType ?? 1), timeout: 8000 });
      const team = client.team;
      if (team) {
        const max = team.maxMembers || team.members?.length || 2;
        for (let slot = 0; slot < max; slot++) {
          if (team.members?.some((m) => m.slot === slot && !m.bot)) continue;
          try {
            await actions.execute(client, 'team-bot', { slot, disabled: false, timeout: 4000 });
          } catch {}
        }
      }
      await new Promise((r) => setTimeout(r, 100));
      arm();
      await actions.execute(client, 'ready', { timeout: 8000 }).catch(sendReady);
    }

    const deadline = Date.now() + numberOption(options.battleWait, 12) * 1000;
    while (!freshEndpoint() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    let battleStarted = false;
    let boundEndpoint = null;
    let boundSession = null;
    let bindings = 0;
    onBattleEnd = () => {
      battleEnds++;
      if (controller) {
        controller.stop();
        controller = null;
      }
      if (detachMetrics) {
        detachMetrics();
        detachMetrics = null;
      }
      if (rereadyTimer || client.closed) return;
      rereadyTimer = setTimeout(() => {
        rereadyTimer = null;
        if (client.closed) return;
        try {
          const ready = Protocol.encode('ready', {});
          client.messaging.send(ready.id, ready.payload, ready.version);
          reready++;
        } catch (e) {
          rereadyErrors++;
          if (!options.quiet) console.error('[reready]', e.message);
        }
      }, 500);
    };
    const onSessionVision = (v) => {
      visionFrames++;
      if (Number.isInteger(v.inputAck)) {
        lastAck = v.inputAck;
        worldsWithAck++;
      }
      if (v.world && v.world.decoded && v.world.own) {
        decodedFrames++;
        lastWorld = v.world;
        if (!firstOwn) firstOwn = { x: v.world.own.x, y: v.world.own.y };
      } else if (v.decodeError) worldError = v.decodeError;
      else if (v.world && v.world.decoded) worldError = 'world decoded without own character';
    };
    const attach = () => {
      const fresh = freshEndpoint();
      if (!fresh) return;
      const session = client.battleSession;
      if (!session || session === beforeBattleSession || session === loginSession) return;
      const boundId = sessionHex(session.connection || fresh);
      if (boundId && boundId !== sessionHex(fresh)) return;
      if (controller && boundSession === session) return;
      // A later 24112 supersedes an earlier one (stale login/room load race):
      // rebind controller and metrics to the newest fresh UDP session.
      if (controller) {
        controller.stop();
        controller = null;
      }
      if (detachMetrics) detachMetrics();
      visionFrames = 0;
      decodedFrames = 0;
      lastWorld = null;
      firstOwn = null;
      lastAck = null;
      worldError = null;
      worldsWithAck = 0;
      boundSession = session;
      boundEndpoint = fresh;
      battleStarted = true;
      bindings++;
      session.on('vision', onSessionVision);
      detachMetrics = () => session.off('vision', onSessionVision);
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
        forceSuper: !!options.forceSuper,
      }).start();
      if (session.lastWorld) controller.onWorld(session.lastWorld);
    };
    attach();
    const attachTimer = setInterval(attach, 50);
    const startedAt = Date.now();
    await new Promise((r) => setTimeout(r, Math.max(1, seconds) * 1000));
    clearInterval(attachTimer);
    clearTimeout(rereadyTimer);
    attach();
    if (detachMetrics) detachMetrics();
    const status = (boundSession || client.battleSession)?.status?.() || null;
    const own = lastWorld?.own || null;
    const report = {
      command: 'play',
      account: client.account?.name || null,
      mode,
      license: licenseInfo,
      battleStarted,
      seconds: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
      loading20559,
      queued20405,
      bindings,
      battleEnds,
      reready,
      rereadyErrors,
      endpoint: boundEndpoint
        ? {
            host: boundEndpoint.host,
            port: boundEndpoint.port,
            session: sessionHex(boundEndpoint),
            encrypted: !!boundEndpoint.key,
          }
        : null,
      visionFrames,
      decodedFrames,
      worldDecoded: !!lastWorld,
      worldError: worldError || null,
      own: own
        ? {
            id: own.id,
            x: own.x,
            y: own.y,
            hp: own.hp,
            maxHp: own.maxHp ?? null,
            alive: own.alive,
            team: own.team ?? null,
            ownerIndex: own.ownerIndex ?? null,
          }
        : null,
      ownStart: firstOwn,
      ownMoved: !!(firstOwn && own && (firstOwn.x !== own.x || firstOwn.y !== own.y)),
      entities: lastWorld ? lastWorld.entities.length : 0,
      characters: lastWorld?.characters?.length ?? lastWorld?.entities?.filter((e) => e.kind === 'character').length ?? 0,
      projectiles: lastWorld?.projectiles?.length ?? 0,
      areaEffects: lastWorld?.areaEffects?.length ?? 0,
      inputAck: lastAck,
      framesWithAck: worldsWithAck,
      controller: controller ? controller.stats : null,
      udp: status,
    };
    if (logger && typeof logger.result === 'function') logger.result(report);
    else console.log(JSON.stringify(report, null, 2));
    controller?.stop();
    client.close();
    return report;
  } catch (e) {
    clearTimeout(rereadyTimer);
    controller?.stop();
    client.close();
    throw e;
  }
}
module.exports = { run };
