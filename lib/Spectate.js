const { AppError, codes } = require('./Errors');
const Protocol = require('./Protocol');
const Udp = require('./SpectateUdp');
const VisionState = require('./VisionState');

const SPECTATE_FAILED_REASONS = {
  0: 'игрок не в бою или наблюдение недоступно',
  1: 'наблюдение запрещено',
  2: 'бой уже завершён',
};

function targetOf(client, tag) {
  return Protocol.target(tag);
}

function spectateFailedError(packet) {
  const code = packet.payload.length >= 4 ? packet.payload.readInt32BE(0) : null;
  const reason = code !== null ? SPECTATE_FAILED_REASONS[code] || `код ${code}` : 'без кода';
  return new AppError(codes.STATE_ERROR, `Сервер отклонил наблюдение (24105): ${reason}`, {
    kind: 'server',
    details: { packet: 24105, serverCode: code, reason },
  });
}

function parseSeconds(value) {
  if (value === undefined || value === null || value === '') return 10;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 300)
    throw new AppError(codes.INVALID_ARGUMENT, '--seconds: число 0–300 (0 = до конца боя, максимум 120 с)', {
      details: { argument: 'seconds' },
    });
  return n;
}

async function run(client, args = {}) {
  const brawlTv = !!(args.brawlTv ?? args.afterDeath);
  const command = args.mode || (brawlTv ? 'brawl-tv' : 'spectate');
  const count = args.count === undefined ? 1 : Number(args.count);
  if (!Number.isInteger(count) || count < 1 || count > 16)
    throw new AppError(codes.INVALID_ARGUMENT, '--count: целое 1–16', { details: { argument: 'count' } });
  if (count > 1)
    throw new AppError(codes.INVALID_ARGUMENT, '--count > 1 не поддерживается: один зритель на аккаунт', {
      details: { argument: 'count' },
    });

  let player = null;
  let broadcast = null;
  let channel = args.channel !== undefined ? Protocol.integer(args.channel, 'channel') : undefined;
  if (args.tag) player = targetOf(client, args.tag);
  else if (brawlTv) {
    const TV = require('./BrawlTV');
    if (channel === undefined) {
      const list = (await TV.getChannels(client, args)).channels;
      if (!list.length)
        throw new AppError(codes.STATE_ERROR, 'Сервер не сообщил доступных каналов Brawl TV', {
          details: { command },
        });
      // No --channel: pick the first channel that is actually live; keep the
      // first available external stream as a fallback if no live channel exists.
      let externalFallback = null;
      for (const item of list) {
        const next = (await TV.getNext(client, { ...args, channel: item.id })).broadcast;
        if (next.available && next.live) {
          channel = item.id;
          broadcast = next;
          break;
        }
        if (next.available && !externalFallback) externalFallback = { channel: item.id, broadcast: next };
      }
      if (!broadcast) {
        if (externalFallback) {
          channel = externalFallback.channel;
          broadcast = externalFallback.broadcast;
        } else {
          channel = list[0].id;
          broadcast = (await TV.getNext(client, { ...args, channel })).broadcast;
        }
      }
    } else {
      broadcast = (await TV.getNext(client, { ...args, channel })).broadcast;
    }
    if (!broadcast.available)
      throw new AppError(codes.STATE_ERROR, 'В выбранном канале Brawl TV сейчас нет трансляции', {
        details: { channel, command },
      });
    if (!broadcast.live) {
      return {
        command,
        confirmed: false,
        stage: 'external-stream',
        broadcast,
        channel,
        note: 'Сервер вернул URL внешнего потока; headless-клиент видео не воспроизводит',
      };
    }
    player = broadcast.player;
  } else {
    throw new AppError(codes.INVALID_ARGUMENT, 'spectate: нужен --tag #TAG (или --channel N с --brawl-tv)', {
      details: { argument: 'tag', command },
    });
  }

  const seconds = parseSeconds(args.seconds);
  const hardLimitMs = seconds === 0 ? 120000 : seconds * 1000;
  const requestTimeout = Math.max(3000, Math.min(Number(args.timeout) || 15000, 60000));
  const startedAt = Date.now();

  // Send 14104 v9: LogicLong targetId + Boolean brawlTv + nullable byte array (v70, null).
  const message = Protocol.encode('spectate', { tag: player, brawlTv, spectateData: args.spectateData });
  if (!client.messaging || client.state !== 'online')
    throw new AppError(codes.STATE_ERROR, `Бот не готов: ${client.state}`, { details: { state: client.state } });

  const visionState = VisionState.create({ brawlTv, player });

  let loading = null;
  let udpSession = null;
  let tcpInputTimer = null;
  let tcpVision = 0;
  let tcpAck = -1;
  let tcpTick = 0;
  let tcpSent = 0;
  let battleEnd = null;
  let stopReason = null;
  let closeError = null;
  let resolveDone;
  const done = new Promise((resolve) => (resolveDone = resolve));
  const timeline = [];
  let lastTimelineAt = 0;
  let lastPacketAt = Date.now();

  const pushTimeline = (entry, force = false) => {
    const now = Date.now();
    if (!force && now - lastTimelineAt < 1000) return;
    lastTimelineAt = now;
    timeline.push({ atMs: now - startedAt, ...entry });
    if (timeline.length > 120) timeline.shift();
  };

  const applyVision = (update, transport) => {
    lastPacketAt = Date.now();
    const snapshot = VisionState.apply(visionState, update.data, {
      tick: update.tick,
      inputAck: update.inputAck,
      fields: update.fields,
      flags: update.flags,
      extras: update.extras,
      transport,
    });
    pushTimeline({
      tick: update.tick,
      transport,
      bytes: update.data.length,
      decoded: snapshot.decoded,
      entityCount: snapshot.entityCount,
      entities: args.verbose ? snapshot.entities : undefined,
    });
    return snapshot;
  };

  const sendTcpInput = () => {
    if (!client.messaging || client.state !== 'online' || stopReason) return;
    try {
      const body = require('./BattleProtocol').input(
        tcpTick++ & 16383,
        tcpAck,
        (tcpSent % 8000) + 1,
        [],
      );
      client.messaging.send(10555, body, 0);
      tcpSent++;
    } catch {}
  };

  const startTcpInput = () => {
    if (tcpInputTimer) return;
    sendTcpInput();
    tcpInputTimer = setInterval(sendTcpInput, 50);
  };

  const finish = (reason, error) => {
    if (stopReason) return;
    stopReason = reason;
    closeError = error || null;
    resolveDone();
  };

  const onPacket = (packet) => {
    lastPacketAt = Date.now();
    if (packet.type === 20108) return;
    if (packet.type === 20559) {
      loading = {
        packet: 20559,
        bytes: packet.payload.length,
        headerHex: packet.payload.subarray(0, 32).toString('hex'),
      };
      return;
    }
    if (packet.type === 24112 && !udpSession) {
      let info;
      try {
        info = Udp.connection(packet.payload);
      } catch (error) {
        finish('failed', error);
        return;
      }
      const session = (udpSession = new Udp.SpectateUdpSession(info, {}));
      session.on('vision', (update) => {
        applyVision(update, 'udp');
        if (stopReason) return;
      });
      session.on('packet', (p) => {
        lastPacketAt = Date.now();
        if (p.type === 23456) {
          battleEnd = { packet: 23456, bytes: p.payload.length, transport: 'udp' };
          finish('battle-end');
        }
      });
      session.on('warning', (error) => {
        if (!session.visionUpdates) finish('failed', error);
        else if (!stopReason) {
          // A transient UDP failure after frames were received: keep TCP vision as fallback.
          startTcpInput();
        }
      });
      session.start().catch((error) => finish('failed', error));
      return;
    }
    if (packet.type === 24109) {
      tcpVision++;
      try {
        const update = Udp.vision(packet.payload);
        tcpAck = Math.max(tcpAck, update.tick);
        startTcpInput();
        applyVision(update, 'tcp');
      } catch (error) {
        closeError = error;
      }
      return;
    }
    if (packet.type === 23456) {
      battleEnd = { packet: 23456, bytes: packet.payload.length, transport: 'tcp' };
      finish('battle-end');
      return;
    }
    if (packet.type === 24106) return; // Client._packet already answered 14105 HomeLogicStopped
  };

  client.on('packet', onPacket);
  let tcpClosed = false;
  const onDisconnect = () => {
    // Brawl TV / spectating moves the session to UDP; the server may close the home
    // TCP socket right after 24112, before the first UDP 24109 arrives (state is
    // 'connecting'/'awaiting-vision'). Keep watching as long as the UDP session is
    // alive, not only when it is already 'active'.
    if (
      udpSession &&
      !udpSession.closed &&
      !['failed', 'stopped'].includes(udpSession.state)
    ) {
      tcpClosed = true;
      return;
    }
    finish('disconnected', new Error('Соединение закрыто сервером во время наблюдения'));
  };
  client.on('disconnected', onDisconnect);

  try {
    client.messaging.send(message.id, message.payload, message.version);
  } catch (error) {
    client.off('packet', onPacket);
    client.off('disconnected', onDisconnect);
    throw error;
  }

  // Wait for the first of 24112 / 24105 / 24109 / 23456 (20559 is informational).
  const first = await new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      client.off('packet', check);
      client.off('disconnected', onDisc);
      clearTimeout(timer);
    };
    const finishFirst = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const check = (packet) => {
      if (packet.type === 24105) return finishFirst(reject, spectateFailedError(packet));
      if (packet.type === 24112 || packet.type === 24109 || packet.type === 23456) return finishFirst(resolve, packet);
    };
    const onDisc = () => finishFirst(reject, new Error('Соединение закрыто до подтверждения наблюдения'));
    const timer = setTimeout(() => {
      finishFirst(
        reject,
        new AppError(codes.TIMEOUT, 'Сервер не ответил на 14104 (нет 20559/24112/24105)', {
          details: { expected: [20559, 24112, 24105], timeoutMs: requestTimeout },
        }),
      );
    }, requestTimeout);
    client.on('packet', check);
    client.once('disconnected', onDisc);
  }).catch((error) => {
    client.off('packet', onPacket);
    client.off('disconnected', onDisconnect);
    throw error;
  });

  if (first.type === 23456) {
    finish('battle-end');
    battleEnd = { packet: 23456, bytes: first.payload.length, transport: 'tcp' };
  }

  // The main onPacket listener registered before first already processed 24112/24109.
  // Wait for first vision if a UDP session is still pending, or until the deadline.
  const deadline = startedAt + hardLimitMs;
  if (!stopReason) {
    if (udpSession && udpSession.state !== 'active') {
      try {
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('Нет первого VisionUpdate 24109')), requestTimeout);
          const onVision = () => {
            clearTimeout(t);
            udpSession.off('warning', onWarn);
            resolve();
          };
          const onWarn = (e) => {
            clearTimeout(t);
            udpSession.off('vision', onVision);
            reject(e);
          };
          // Early exits must clear the timer and both listeners, otherwise the timer
          // keeps the event loop alive for up to requestTimeout and rejects later.
          if (udpSession.state === 'active' || stopReason) {
            clearTimeout(t);
            resolve();
            return;
          }
          udpSession.once('vision', onVision);
          udpSession.once('warning', onWarn);
          if (udpSession.state === 'active' || stopReason) {
            clearTimeout(t);
            udpSession.off('vision', onVision);
            udpSession.off('warning', onWarn);
            resolve();
          }
        });
      } catch (error) {
        if (!stopReason) finish('failed', error);
      }
    }
  }

  if (!stopReason) {
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, remaining);
        done.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    } else if (!stopReason) finish('seconds');
  }
  if (!stopReason) finish('seconds');

  clearInterval(tcpInputTimer);
  client.off('packet', onPacket);
  client.off('disconnected', onDisconnect);

  const udpStatus = udpSession ? udpSession.status() : null;
  udpSession?.close();
  // Leave the spectator session cleanly; ignore refusal if the battle already ended.
  try {
    const stop = Protocol.encode('stop-spectate', {});
    client.messaging?.send(stop.id, stop.payload, stop.version);
  } catch {}

  const world = VisionState.snapshot(visionState);
  const result = {
    command,
    confirmed: true,
    mode: brawlTv ? 'brawl-tv' : 'spectate',
    stage: 'watching',
    player: { hi: player.hi, lo: player.lo, tag: require('../utils/TagCodec').logicLongToTag(player.hi, player.lo) },
    broadcast: broadcast || undefined,
    brawlTv,
    seconds,
    stopped: stopReason,
    tcpClosed: tcpClosed || undefined,
    loading: loading || null,
    udp: udpSession
      ? {
          host: udpSession.info.host,
          port: udpSession.info.port,
          session: udpSession.info.session.toString('hex'),
          encrypted: !!udpSession.info.key,
          ...udpStatus,
        }
      : null,
    tcpVision,
    battleEnd: battleEnd || undefined,
    vision: {
      frames: VisionState.frames(visionState),
      ticks: VisionState.ticks(visionState),
      firstTick: VisionState.firstTick(visionState),
      lastTick: VisionState.lastTick(visionState),
      entityCount: world.entityCount,
      decoded: world.decoded,
      world,
      timeline,
    },
  };
  if (closeError) result.warning = closeError.message;
  if (stopReason === 'failed') {
    const error = new AppError(codes.NETWORK_ERROR, closeError?.message || 'Наблюдение не удалось', {
      details: { packet: 'stream', reason: closeError?.message || 'no vision' },
    });
    error.result = result;
    throw error;
  }
  return result;
}

module.exports = { run, spectateFailedError, parseSeconds };
