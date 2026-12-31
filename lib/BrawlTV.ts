// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const Decode = require('./Decode'),
  Protocol = require('./Protocol');

function input(bytes) {
  if (bytes.length > 65536) throw new Error('Слишком большой ответ Brawl TV');
  return Decode.stream(bytes);
}
function end(s) {
  if (s.remaining()) throw new Error('Неизвестный хвост Brawl TV');
}
function channels(bytes) {
  const s = input(bytes),
    length = s.readVInt();
  if (length < 0 || length > 128) throw new Error('Неверное число каналов Brawl TV');
  const items = Array.from({ length }, () => ({
    id: s.readVInt(),
    title: s.readString(),
    description: s.readString(),
  }));
  end(s);
  if (items.some((item) => item.id < 0) || new Set(items.map((item) => item.id)).size !== length)
    throw new Error('Неверные ID каналов Brawl TV');
  return items;
}
function nextUp(bytes) {
  const s = input(bytes),
    result = { channel: s.readVInt(), marker: s.readVInt(), live: s.readBoolean() };
  if (result.channel < 0) throw new Error('Неверный ID канала Brawl TV');
  if (result.live) {
    result.player = s.readLong();
    result.available =
      (result.player.hi !== 0 || result.player.lo !== 0) &&
      !(result.player.hi === 0xffffffff && result.player.lo === 0xffffffff);
    if (result.available)
      result.player.tag = require('../utils/TagCodec').logicLongToTag(result.player.hi, result.player.lo);
  } else {
    result.stream = s.readString();
    result.available = !!result.stream;
  }
  end(s);
  return result;
}
// The server pushes a 20108 Wildcat challenge right after HomeData. A TV query
// sent before the 10321 reply is silently ignored (same reply never comes back),
// which looked like a 24700/24701 timeout. If the challenge chain changed during
// the wait, await it and resend the idempotent TV query once.
async function requestTv(client, command, args, options) {
  const send = () => client.request(command, args, options);
  const chainBefore = client.messaging?._challengeChain;
  try {
    return await send();
  } catch (error) {
    const chain = client.messaging?._challengeChain;
    if (error?.code !== 'TIMEOUT' || !chain || chain === chainBefore) throw error;
    try {
      await chain;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
    return send();
  }
}
async function getChannels(client, args: Record<string, any> = {}) {
  let decoded;
  const result = await requestTv(client, 'brawl-tv-channels', args, {
    types: [24700],
    timeout: args.timeout,
    check: (p) => {
      decoded = channels(p.payload);
      return true;
    },
  });
  return { ...result, channels: decoded };
}
async function getNext(client, args: Record<string, any> = {}) {
  const channel = Protocol.integer(args.channel, 'channel');
  let decoded;
  const result = await requestTv(
    client,
    'brawl-tv-next',
    { ...args, channel },
    {
      types: [24701],
      timeout: args.timeout,
      check: (p) => {
        const value = nextUp(p.payload);
        if (value.channel !== channel) return false;
        decoded = value;
        return true;
      },
    },
  );
  return { ...result, broadcast: decoded };
}
// Brawl TV watching: resolve channel -> live player (or explicit --tag) and run the
// full 14104 -> 20559/24112 -> UDP 24109 flow via Spectate.run().
async function start(client, args: Record<string, any> = {}) {
  const Spectate = require('./Spectate');
  return Spectate.run(client, { ...args, brawlTv: true, mode: 'brawl-tv' });
}
module.exports = { channels, nextUp, getChannels, getNext, start };
