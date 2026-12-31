// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const { EventEmitter } = require('node:events');
const dgram = require('node:dgram');
const net = require('node:net');
const { timingSafeEqual } = require('node:crypto');
const nacl = require('tweetnacl');
const ByteStream = require('../DataStream/ByteStream');
const Protocol = require('./BattleProtocol');

// Spectator UDP transport (Brawl TV / ordinary spectating).
// Datagram: [10-byte session][VInt 10555 ClientInput] every 50 ms; server sends
// [10-byte session][VInt 24109][VInt length][VisionUpdateMessage].
// v70.877 24112 carries a nullable 80-byte key (-1/absent = plaintext, confirmed live 28.12.2026).
class UdpCipher {
  counter: any;
  inboundNonce: any;
  key: any;
  outboundNonce: any;
  sent: any;
  constructor(material) {
    if (!Buffer.isBuffer(material) || material.length !== 80)
      throw new Error('UDP encryption requires 80 bytes of key material');
    this.key = Buffer.from(material.subarray(0, 32));
    this.inboundNonce = Buffer.from(material.subarray(32, 56));
    this.outboundNonce = Buffer.from(material.subarray(56, 80));
    this.counter = require('node:crypto').randomBytes(4).readUInt32LE(0);
    this.sent = 0;
    this.closed = false;
  }
  nonce(base, tag) {
    const nonce = Buffer.from(base);
    for (let i = 0; i < nonce.length; i++) nonce[i] ^= tag[i & 3];
    return nonce;
  }
  seal(plain) {
    if (this.closed || this.sent >= 0x100000000) throw new Error('UDP nonce exhausted');
    const tag = Buffer.allocUnsafe(4);
    tag.writeUInt32LE((this.counter + this.sent++) >>> 0);
    const sealed = Buffer.from(nacl.secretbox(plain, this.nonce(this.outboundNonce, tag), this.key));
    return Buffer.concat([tag, sealed.subarray(12)]);
  }
  open(wire) {
    if (this.closed || wire.length < 8) return null;
    const nonce = this.nonce(this.inboundNonce, wire.subarray(0, 4));
    const ciphertext = wire.subarray(8);
    const stream = Buffer.alloc(32 + ciphertext.length);
    const mac = Buffer.alloc(16);
    nacl.lowlevel.crypto_stream(stream, 0, stream.length, nonce, this.key);
    nacl.lowlevel.crypto_onetimeauth(mac, 0, ciphertext, 0, ciphertext.length, stream.subarray(0, 32));
    if (!timingSafeEqual(mac.subarray(12), wire.subarray(4, 8))) return null;
    const plain = stream.subarray(32);
    for (let i = 0; i < plain.length; i++) plain[i] ^= ciphertext[i];
    return plain;
  }
  close() {
    this.closed = true;
    this.sent = 0x100000000;
  }
}

function connection(payload) {
  if (!Buffer.isBuffer(payload) || payload.length > 4096) throw new Error('Неверный ответ 24112');
  const s = new ByteStream();
  s.set(payload);
  const port = s.readVInt();
  const host = s.readString();
  const sessionLength = s.readInt();
  if (!net.isIP(host) || port < 1 || port > 65535 || sessionLength !== 10)
    throw new Error('Неверные поля подключения 24112');
  const session = Buffer.from(s.readBytes(sessionLength));
  const keyLength = s.readInt();
  let key = null;
  if (keyLength >= 0) {
    if (keyLength !== 80) throw new Error(`Неподдерживаемая длина ключа UDP: ${keyLength}`);
    key = Buffer.from(s.readBytes(keyLength));
  }
  if (s.remaining()) throw new Error('Лишние байты в 24112');
  return { host, port, session, key };
}

function vision(payload) {
  const s = new ByteStream();
  s.set(payload);
  const fields = Array.from({ length: 6 }, () => s.readVInt());
  const flag1 = s.readBoolean();
  const flag2 = s.readBoolean();
  const extra2 = flag2 ? s.readVInt() : null;
  const flag3 = s.readBoolean();
  let extra3a = null;
  let extra3b = null;
  if (flag3) {
    extra3a = s.readVInt();
    extra3b = s.readVInt();
  }
  const length = s.readInt();
  if (length < 0 || length > 4096 || length > s.remaining()) throw new Error('Неверная длина данных 24109');
  const data = Buffer.from(s.readBytes(length));
  if (s.remaining()) throw new Error('Лишние байты в 24109');
  if (fields[0] < 0 || fields[0] > 16382 || fields[1] < -1 || fields[1] > 16382) throw new Error('Неверный тик 24109');
  return {
    tick: fields[0],
    inputAck: fields[1],
    fields,
    flags: { flag1, flag2, flag3 },
    extras: [extra2, extra3a, extra3b],
    data,
  };
}

class SpectateUdpSession extends EventEmitter {
  constructor(info, options: Record<string, any> = {}) {
    super();
    this.info = info;
    this.options = options;
    this.state = 'stopped';
    this.tick = 0;
    this.ack = -1;
    this.sequence = 0;
    this.sent = 0;
    this.received = 0;
    this.visionUpdates = 0;
    this.invalid = 0;
    this.closed = false;
    this.cipher = info.key ? new UdpCipher(info.key) : null;
  }
  async start() {
    this.state = 'connecting';
    try {
      const socket = (this.socket = dgram.createSocket(net.isIP(this.info.host) === 6 ? 'udp6' : 'udp4'));
      socket.on('error', (e) => this.fail(e));
      socket.on('message', (bytes) => this.receive(bytes));
      await new Promise((resolve, reject) => {
        socket.once('error', reject);
        socket.connect(this.info.port, this.info.host, () => {
          socket.off('error', reject);
          resolve();
        });
      });
      if (this.closed) return;
      this.state = 'awaiting-vision';
      this.send();
      this.timer = setInterval(() => this.send(), 50);
      this.timeout = setTimeout(() => {
        if (!this.visionUpdates) this.fail(new Error('Нет VisionUpdate 24109 по UDP за 5 секунд'));
      }, this.options.firstVisionTimeoutMs || 5000);
    } catch (e) {
      this.fail(e);
    }
  }
  send() {
    if (this.closed) return;
    if (this.lastVisionAt && Date.now() - this.lastVisionAt > 10000)
      return this.fail(new Error('VisionUpdate 24109 не приходит по UDP 10 секунд'));
    if (this.tick > 16383) return this.fail(new Error('Лимит тиков ClientInput достигнут'));
    const body = Protocol.input(
      this.tick++,
      this.ack,
      (this.sequence = this.sequence >= 8000 ? 0 : this.sequence + 1),
      [],
    );
    let bytes = Protocol.frame(this.info.session, 10555, body);
    if (this.cipher) bytes = Buffer.concat([this.info.session, this.cipher.seal(bytes.subarray(10))]);
    this.socket.send(bytes, (e) => {
      if (e) this.fail(e);
      else this.sent++;
    });
  }
  receive(bytes) {
    if (this.closed) return;
    try {
      if (bytes.length < 12 || !bytes.subarray(0, 10).equals(this.info.session)) return;
      let body = bytes.subarray(10);
      if (this.cipher) {
        const plain = this.cipher.open(body);
        if (!plain) {
          this.invalid++;
          return;
        }
        body = plain;
      }
      const s = new ByteStream();
      s.set(body);
      const type = s.readVInt();
      const length = s.readVInt();
      if (type < 0 || type > 32767 || length < 0 || length > 1400 || length !== s.remaining()) {
        this.invalid++;
        return;
      }
      const payload = Buffer.from(s.payload.subarray(s.offset));
      this.received++;
      const packet = { type, payload };
      this.emit('packet', packet);
      if (type !== 24109) return;
      const update = vision(payload);
      this.visionUpdates++;
      this.ack = Math.max(this.ack, update.tick);
      this.inputAck = update.inputAck;
      this.lastVisionAt = Date.now();
      this.state = 'active';
      clearTimeout(this.timeout);
      this.emit('vision', update);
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
      lastVisionAt: this.lastVisionAt ? new Date(this.lastVisionAt).toISOString() : null,
      encrypted: !!this.cipher,
      error: this.error || null,
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.timeout);
    try {
      this.socket?.close();
    } catch {}
    this.cipher?.close();
    this.state = 'stopped';
    this.emit('close');
  }
}

module.exports = { SpectateUdpSession, UdpCipher, connection, vision };
