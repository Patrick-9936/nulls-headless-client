const { EventEmitter } = require('node:events'),
  dgram = require('node:dgram'),
  net = require('node:net');
const Protocol = require('./BattleProtocol'),
  Proxy = require('../utils/ProxyConnect');

const MAX_PENDING_INPUTS = 31;

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const r = Math.round(n);
  return r < min ? min : r > max ? max : r;
}
function sanitizeInput(item) {
  if (!item || typeof item !== 'object') return null;
  const type = Number(item.type);
  if (!Number.isInteger(type) || type < 0 || type > 31) return null;
  const entry = {
    ...item,
    type,
    x: clampInt(item.x, 0, -32767, 32767),
    y: clampInt(item.y, 0, -32767, 32767),
    extra: clampInt(item.extra, 0, -32767, 32767),
    tail: clampInt(item.tail, 0, -32767, 32767),
  };
  if (type === 2) {
    entry.moveAngle = clampInt(item.moveAngle, 0, 0, 511);
    entry.stick = clampInt(item.stick, 0, 0, 1023);
  }
  if (type === 0 || type === 1 || type === 18) {
    if (item.skillInstanceId !== undefined && item.skillInstanceId !== null) {
      const skill = clampInt(item.skillInstanceId, -1, 0, 1023);
      if (skill >= 0) entry.skillInstanceId = skill;
      else delete entry.skillInstanceId;
    } else delete entry.skillInstanceId;
  }
  if (item.autoAttack) {
    entry.autoAttack = true;
    if (item.autoAttackTarget !== undefined && item.autoAttackTarget !== null) {
      let target = Number(item.autoAttackTarget);
      if (Number.isFinite(target)) {
        if (target >= 1000000) target -= 1000000;
        entry.autoAttackTarget = clampInt(target, 0, 0, 16383);
      } else delete entry.autoAttackTarget;
    } else delete entry.autoAttackTarget;
  }
  if (type === 9) entry.emoteIndex = clampInt(item.emoteIndex, 0, 0, 31);
  if (type === 15) {
    entry.sprayId = clampInt(item.sprayId, 0, 0, 511);
    entry.sprayId2 = clampInt(item.sprayId2, 0, 0, 511);
  }
  if (type === 11) entry.editValue = clampInt(item.editValue, 0, 0, 255);
  if (type === 16) {
    entry.extra9 = clampInt(item.extra9, 0, 0, 511);
    entry.extra3 = clampInt(item.extra3, 0, 0, 7);
  }
  if (type === 21) entry.cardIndex = clampInt(item.cardIndex ?? item.emoteIndex, 0, 0, 255);
  if (type === 23) entry.extra3 = clampInt(item.extra3, 0, 0, 7);
  return entry;
}

class BattleSession extends EventEmitter {
  constructor(connection, options = {}) {
    super();
    this.connection = connection;
    this.options = options;
    this.state = 'stopped';
    this.tick = 0;
    this.ack = -1;
    this.sequence = 0;
    this.inputIndex = 0;
    this.inputs = [];
    this.queue = [];
    this.sent = 0;
    this.received = 0;
    this.visionUpdates = 0;
    this.invalid = 0;
    this.closed = false;
    this.lastWorld = null;
    this.battleEnded = false;
    this.key = options.key || connection.key || null;
    this.cipher = this.key ? new Protocol.UdpCipher(this.key) : null;
  }
  async start() {
    this.state = 'connecting';
    let endpoint = this.connection;
    try {
      if (this.options.proxy) {
        this.association = await Proxy.associateUdp(this.options.proxy);
        if (this.closed) {
          this.association.socket.destroy();
          return;
        }
        endpoint = this.association.relay;
        this.association.socket.on('close', () => this.fail(Error('SOCKS5 UDP association closed')));
      }
      if (this.closed) return;
      const socket = (this.socket = dgram.createSocket(net.isIP(endpoint.host) === 6 ? 'udp6' : 'udp4'));
      socket.on('error', (e) => this.fail(e));
      socket.on('message', (bytes) => this.receive(bytes));
      await new Promise((resolve, reject) => {
        let settled = false;
        const onError = (error) => {
          if (settled) return;
          settled = true;
          this._abortConnect = null;
          reject(error);
        };
        // close() during a pending connect may never fire the connect callback;
        // abort the wait explicitly instead of hanging start() forever.
        this._abortConnect = () => onError(Error('Battle session closed'));
        socket.once('error', onError);
        socket.connect(endpoint.port, endpoint.host, () => {
          if (settled) return;
          settled = true;
          this._abortConnect = null;
          socket.off('error', onError);
          resolve();
        });
      });
      if (this.closed) return;
      this.state = 'awaiting-vision';
      this.send();
      this.timer = setInterval(() => this.send(), 50);
      this.timeout = setTimeout(() => {
        if (!this.visionUpdates) this.fail(Error('No UDP vision update confirmed within 5 seconds'));
      }, 5000);
    } catch (e) {
      this.fail(e);
    }
  }
  encodeWire(type, payload) {
    let wire = Protocol.frame(this.connection.session, type, payload);
    if (this.cipher) wire = Buffer.concat([this.connection.session, this.cipher.seal(wire.subarray(10))]);
    return wire;
  }
  send() {
    if (this.closed) return;
    if (this.lastVisionAt && Date.now() - Date.parse(this.lastVisionAt) > 10000)
      return this.fail(Error('UDP vision updates stopped for 10 seconds'));
    // Tick is 14-bit on the wire; wrap it (like Spectate input does) instead of killing
    // the session after 16384 packets (~13.6 min at 50 ms) in long friendly matches.
    const tick = this.tick & 0x3fff;
    this.tick = (tick + 1) & 0x3fff;
    // Pending controller inputs are re-sent until the server acknowledges their index
    // through VisionUpdate.handledInputs. Legacy callers that assign session.inputs
    // directly still work when no controller helpers were used: fill the missing
    // monotonic index and clamp fields to the wire widths so one raw item cannot
    // throw inside Protocol.input and fail() the whole session.
    const raw = this.queue.length ? this.queue : this.inputs;
    const list = [];
    for (let i = 0; i < raw.length && list.length < MAX_PENDING_INPUTS; i++) {
      const item = raw[i];
      if (!item || typeof item !== 'object') continue;
      const clean = sanitizeInput(item);
      if (!clean) continue;
      let index = Number.isInteger(item.index) ? item.index : i;
      if (index < 0 || index > 32767) index = i;
      list.push({ ...clean, index });
    }
    const body = Protocol.input(
      tick,
      this.ack,
      (this.sequence = this.sequence >= 8000 ? 0 : this.sequence + 1),
      list,
    );
    let bytes;
    try {
      bytes = this.encodeWire(10555, body);
      if (this.options.proxy) bytes = Protocol.socksFrame(this.connection.host, this.connection.port, bytes);
    } catch (e) {
      this.fail(e);
      return;
    }
    try {
      this.socket.send(bytes, (e) => {
        if (e) this.fail(e);
        else this.sent++;
      });
    } catch (e) {
      this.fail(e);
    }
  }
  receive(bytes) {
    if (this.closed) return;
    try {
      if (this.options.proxy) bytes = Protocol.socksPacket(this.connection.host, this.connection.port, bytes);
      if (!Buffer.isBuffer(bytes) || bytes.length <= 10 || !bytes.subarray(0, 10).equals(this.connection.session))
        throw Error('Invalid UDP battle session');
      let p;
      if (this.cipher) {
        const inner = this.cipher.open(bytes.subarray(10));
        if (!inner) throw Error('UDP battle authentication failed');
        p = Protocol.parseInner(inner);
      } else {
        if (bytes.length > 1400) throw Error('Invalid UDP battle datagram');
        p = Protocol.parseInner(bytes.subarray(10));
      }
      this.received++;
      this.emit('packet', p);
      if (p.type === 23456) {
        this.battleEnded = true;
        this.emit('end', p);
        return;
      }
      if (p.type !== 24109) return;
      const update = Protocol.vision(p.payload);
      this.visionUpdates++;
      this.ack = Math.max(this.ack, update.tick);
      this.inputAck = update.inputAck;
      if (update.inputAck >= 0) this.queue = this.queue.filter((item) => item.index > update.inputAck);
      let world = null;
      try {
        world = Protocol.decodeVisionData(update.data, {
          tick: update.tick,
          baseFrame: update.baseFrame,
          inputAck: update.inputAck,
          viewerId: this.options.viewerId,
          playerCount: this.options.playerCount,
          variation: this.options.variation,
          previous: this.lastWorld || undefined,
        });
        update.world = world;
        if (world && world.decoded) this.lastWorld = world;
      } catch (e) {
        update.decodeError = e.message;
      }
      this.lastVisionAt = new Date().toISOString();
      this.state = 'active';
      clearTimeout(this.timeout);
      this.emit('vision', update);
      if (world && world.decoded) this.emit('world', world);
    } catch {
      this.invalid++;
    }
  }
  fail(e) {
    if (this.closed) return;
    this.error = e.message;
    this.close();
    this.state = 'failed';
    this.emit('warning', e);
  }
  status() {
    return {
      state: this.state,
      sent: this.sent,
      received: this.received,
      visionUpdates: this.visionUpdates,
      invalid: this.invalid,
      serverTick: this.ack,
      inputAck: this.inputAck ?? null,
      lastVisionAt: this.lastVisionAt || null,
      encrypted: !!this.cipher,
      pendingInputs: this.queue.length,
      battleEnded: !!this.battleEnded,
      error: this.error || null,
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.timeout);
    // Unblock start() if close() races with a pending socket.connect().
    try {
      this._abortConnect?.();
    } catch {}
    this._abortConnect = null;
    try {
      this.socket?.close();
    } catch {}
    try {
      this.cipher?.close();
    } catch {}
    this.association?.socket.destroy();
    this.state = 'stopped';
    this.emit('close');
  }

  // ---- ClientInput helpers (v70 wire layout) ---------------------------------
  queueInput(item) {
    if (this.closed) return null;
    const clean = sanitizeInput(item);
    if (!clean) return null;
    this.inputIndex = this.inputIndex >= 32767 ? 1 : this.inputIndex + 1;
    const entry = { ...clean, index: this.inputIndex };
    this.queue.push(entry);
    while (this.queue.length > MAX_PENDING_INPUTS) this.queue.shift();
    return entry.index;
  }
  ownPosition() {
    const own = this.lastWorld?.own;
    return own && Number.isFinite(own.x) && Number.isFinite(own.y) ? own : null;
  }
  move(x, y, options = {}) {
    const tx = clampInt(x, 0, -32767, 32767),
      ty = clampInt(y, 0, -32767, 32767);
    const own = this.ownPosition();
    const dx = tx - (own?.x ?? tx),
      dy = ty - (own?.y ?? ty);
    let angle = options.angle;
    if (angle === undefined || angle === null || !Number.isFinite(Number(angle))) {
      angle = dx || dy ? (Math.atan2(dy, dx) * 180) / Math.PI : 0;
      if (angle < 0) angle += 360;
    }
    return this.queueInput({
      type: 2,
      x: tx,
      y: ty,
      moveAngle: clampInt(angle, 0, 0, 511),
      stick: options.stick === undefined ? 1000 : options.stick,
      autoAttack: false,
    });
  }
  moveBy(dx, dy, options = {}) {
    const own = this.ownPosition();
    if (!own) return null;
    return this.move(own.x + dx, own.y + dy, options);
  }
  stop() {
    return this.queueInput({ type: 3, x: 0, y: 0, autoAttack: false });
  }
  attack(dx, dy, options = {}) {
    return this.queueInput({
      type: 0,
      x: clampInt(dx, 0, -32767, 32767),
      y: clampInt(dy, 0, -32767, 32767),
      autoAttack: !!options.autoAttack,
      autoAttackTarget: options.autoAttackTarget,
      skillInstanceId: options.skillInstanceId,
    });
  }
  attackAngle(angle, options = {}) {
    const rad = (angle * Math.PI) / 180;
    return this.attack(Math.round(Math.cos(rad) * 1000), Math.round(Math.sin(rad) * 1000), options);
  }
  super(dx, dy, options = {}) {
    return this.queueInput({
      type: 1,
      x: clampInt(dx, 0, -32767, 32767),
      y: clampInt(dy, 0, -32767, 32767),
      autoAttack: !!options.autoAttack,
      autoAttackTarget: options.autoAttackTarget,
      skillInstanceId: options.skillInstanceId,
    });
  }
  superAngle(angle, options = {}) {
    const rad = (angle * Math.PI) / 180;
    return this.super(Math.round(Math.cos(rad) * 1000), Math.round(Math.sin(rad) * 1000), options);
  }
  gadget(dx = 0, dy = 0) {
    return this.queueInput({
      type: 8,
      x: clampInt(dx, 0, -32767, 32767),
      y: clampInt(dy, 0, -32767, 32767),
      autoAttack: false,
    });
  }
  emote(pin = 0) {
    return this.queueInput({ type: 9, x: 0, y: 0, emoteIndex: Math.max(0, Math.min(31, Number(pin) | 0)) });
  }
  spray(sprayId = 0, sprayId2 = 0) {
    return this.queueInput({ type: 15, x: 0, y: 0, sprayId, sprayId2 });
  }
  hypercharge() {
    return this.queueInput({ type: 17, x: 0, y: 0, autoAttack: false });
  }
  overcharge() {
    return this.hypercharge();
  }
  startSuperAim() {
    return this.queueInput({ type: 5, x: 0, y: 0 });
  }
  stopSuperAim() {
    return this.queueInput({ type: 6, x: 0, y: 0 });
  }
  rpc(dx = 0, dy = 0) {
    return this.queueInput({
      type: 13,
      x: clampInt(dx, 0, -32767, 32767),
      y: clampInt(dy, 0, -32767, 32767),
    });
  }
  // Legacy-compatible explicit setter.
  setInputs(list) {
    this.inputs = Array.isArray(list) ? list : [];
    return this.inputs;
  }
}
module.exports = BattleSession;
