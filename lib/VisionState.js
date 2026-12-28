// Standalone vision (24109) world-state tracker for spectating / Brawl TV.
//
// The v70 battle stream is a bit-packed component snapshot. A complete decoder is
// reverse-engineered incrementally; this module owns the per-session state and
// delegates entity decoding to decodeWorld(). When lib/BattleProtocol exports a
// compatible decoder it is used automatically, otherwise the raw frame statistics
// (tick, sizes, byte tail) are still reported honestly with decoded:false.

function create(meta = {}) {
  return {
    meta,
    frames: 0,
    bytesTotal: 0,
    minTick: null,
    maxTick: null,
    last: null,
    firstDataHex: null,
    lastDataHex: null,
  };
}

function externalDecoder() {
  try {
    const P = require('./BattleProtocol');
    for (const name of ['decodeVision', 'decodeWorld', 'visionState', 'decodeVisionData']) {
      if (typeof P[name] === 'function') return P[name];
    }
  } catch {}
  return null;
}

function decodeWorld(data, meta = {}) {
  const external = externalDecoder();
  if (external) {
    try {
      const world = external(data, meta);
      if (world && typeof world === 'object') {
        const entities = Array.isArray(world.entities) ? world.entities : [];
        return { ...world, decoded: world.decoded !== false, entities, entityCount: entities.length };
      }
    } catch (error) {
      return { decoded: false, entityCount: 0, entities: [], error: error.message, bytes: data.length };
    }
  }
  return {
    decoded: false,
    entityCount: 0,
    entities: [],
    bytes: data.length,
    headHex: data.subarray(0, 32).toString('hex'),
    note: '24109 wrapper decoded; world bitstream decoder not available',
  };
}

function apply(state, data, meta = {}) {
  const tick = meta.tick;
  state.frames++;
  state.bytesTotal += data.length;
  if (Number.isInteger(tick)) {
    if (state.minTick === null || tick < state.minTick) state.minTick = tick;
    if (state.maxTick === null || tick > state.maxTick) state.maxTick = tick;
  }
  if (!state.firstDataHex) state.firstDataHex = data.subarray(0, 64).toString('hex');
  state.lastDataHex = data.subarray(0, 64).toString('hex');
  const world = decodeWorld(data, { ...state.meta, ...meta, previous: state.last && state.last.decoded ? state.last : undefined });
  state.last = {
    tick,
    inputAck: meta.inputAck,
    transport: meta.transport || null,
    bytes: data.length,
    ...world,
  };
  return state.last;
}

function snapshot(state) {
  if (!state.last) {
    return {
      tick: null,
      decoded: false,
      entityCount: 0,
      entities: [],
      bytes: 0,
      note: 'vision frames not received',
    };
  }
  return state.last;
}

function frames(state) {
  return state.frames;
}

function ticks(state) {
  return { first: state.minTick, last: state.maxTick, count: state.frames };
}

function firstTick(state) {
  return state.minTick;
}

function lastTick(state) {
  return state.maxTick;
}

module.exports = { create, apply, snapshot, frames, ticks, firstTick, lastTick, decodeWorld };
