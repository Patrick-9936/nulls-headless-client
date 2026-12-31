const S = require('../DataStream/ByteStream'),
  net = require('node:net'),
  { timingSafeEqual, randomBytes } = require('node:crypto'),
  nacl = require('tweetnacl');

function readArray(s, maximum) {
  const n = s.readInt();
  if (n === -1) return null;
  if (n < 0 || n > maximum || n > s.remaining()) throw Error('Invalid battle byte-array length');
  const b = Buffer.from(s.payload.subarray(s.offset, s.offset + n));
  s.offset += n;
  return b;
}

// UDP battle transport cipher (laserjs UdpCipher, MIT):
// 80-byte key material = 32-byte XSalsa20-Poly1305 key + 24-byte inbound nonce + 24-byte outbound nonce.
// Datagram after the 10-byte session header: [4-byte LE counter tag][Poly1305 tag 4..8 + ciphertext] = secretbox with
// the 12 leading zeros stripped. The 4-byte tag is XORed into the 24-byte base nonce.
class UdpCipher {
  constructor(material) {
    if (!Buffer.isBuffer(material) || material.length !== 80)
      throw new Error('UDP encryption requires 80 bytes of key material');
    this.key = Buffer.from(material.subarray(0, 32));
    this.inboundNonce = Buffer.from(material.subarray(32, 56));
    this.outboundNonce = Buffer.from(material.subarray(56, 80));
    this.counter = randomBytes(4).readUInt32LE(0);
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
    const stream = Buffer.alloc(32 + ciphertext.length),
      mac = Buffer.alloc(16);
    nacl.lowlevel.crypto_stream(stream, 0, stream.length, nonce, this.key);
    nacl.lowlevel.crypto_onetimeauth(mac, 0, ciphertext, 0, ciphertext.length, stream.subarray(0, 32));
    if (!timingSafeEqual(mac.subarray(12), wire.subarray(4, 8))) return null;
    const plain = stream.subarray(32);
    for (let i = 0; i < plain.length; i++) plain[i] ^= ciphertext[i];
    return plain;
  }
  close() {
    this.closed = true;
    this.key.fill(0);
    this.inboundNonce.fill(0);
    this.outboundNonce.fill(0);
    this.sent = 0x100000000;
  }
}

function connection(payload) {
  if (!Buffer.isBuffer(payload) || payload.length > 4096) throw Error('Invalid battle connection payload');
  const s = new S();
  s.set(payload);
  const port = s.readVInt(),
    host = s.readString(),
    session = readArray(s, 10),
    key = readArray(s, 128);
  if (port < 1 || port > 65535 || net.isIP(host) !== 4 || session?.length !== 10 || s.remaining())
    throw Error('Invalid battle connection fields');
  if (key?.length && key.length !== 80) throw Error('Invalid battle connection key length');
  if (key?.length) return { host, port, session, key };
  return { host, port, session };
}

// Bit writer in LSB-first order (native BitStream::writeBits).
function bitWriter() {
  const bytes = [];
  let bit = 0;
  const push = (value, width) => {
    for (let i = 0; i < width; i++) {
      if (bit === 0) bytes.push(0);
      if ((value >>> i) & 1) bytes[bytes.length - 1] |= 1 << bit;
      bit = (bit + 1) & 7;
    }
  };
  return { push, bytes };
}
function writePositive(bitWriter, value, width) {
  bitWriter.push(value & ((1 << width) - 1), width);
}
function writeSigned(bitWriter, value, width) {
  if (value >= 0) {
    bitWriter.push(1, 1);
    bitWriter.push(value, width);
  } else {
    bitWriter.push(0, 1);
    bitWriter.push(-value, width);
  }
}
function writePositiveVInt(bitWriter, value, lenBits) {
  const v = Math.max(0, value >>> 0);
  let len = 1;
  while (len < 32 && v >>> len) len++;
  // len-1 must fit in lenBits; otherwise the length prefix is truncated and every
  // following bit in the packet shifts (e.g. editValue/cardIndex >= 256 with 3 bits).
  if (len - 1 > (1 << lenBits) - 1) throw Error(`PositiveVInt ${value} does not fit in ${lenBits}-bit length`);
  bitWriter.push(len - 1, lenBits);
  if (len > 1) bitWriter.push(v & ((len >= 32 ? 0xffffffff : (1 << len) - 1) >>> 0), len);
  else bitWriter.push(v & 1, 1);
}

function encodeInputItem(bw, item) {
  if (!item || typeof item !== 'object') throw Error('Invalid ClientInput item');
  const index = item.index,
    type = item.type;
  if (!Number.isInteger(index) || index < 0 || index > 32767) throw Error('Invalid ClientInput index');
  if (!Number.isInteger(type) || type < 0 || type > 31) throw Error('Invalid ClientInput type');
  const x = item.x ?? 0,
    y = item.y ?? 0,
    extra = item.extra ?? 0,
    tail = item.tail ?? 0;
  for (const [name, v] of [
    ['x', x],
    ['y', y],
    ['extra', extra],
    ['tail', tail],
  ])
    if (!Number.isInteger(v) || v < -32767 || v > 32767) throw Error(`Invalid ClientInput ${name}`);
  writePositive(bw, index, 15); // Input index (monotonic, server ignores <= handled)
  writePositive(bw, type, 5); // ClientInputType
  writeSigned(bw, x, 15); // X / aim vector or target coordinate
  writeSigned(bw, y, 15); // Y
  writeSigned(bw, extra, 15); // third signed 15-bit (default 0)
  bw.push(item.flag1 ? 1 : 0, 1);
  bw.push(item.autoAttack ? 1 : 0, 1);
  bw.push(item.flag3 ? 1 : 0, 1);
  switch (type) {
    case 0: // Attack
    case 1: // Ulti (super)
    case 18: // carryable / extra attack
      if (item.skillInstanceId !== undefined && item.skillInstanceId >= 0) {
        bw.push(1, 1);
        writePositive(bw, item.skillInstanceId, 10);
      } else bw.push(0, 1);
      break;
    case 2: // Movement
      writePositive(bw, item.moveAngle ?? 0, 9); // 0..511 (0..359 degrees used by client)
      writePositive(bw, item.stick ?? 0, 10); // joystick magnitude, 0 stops
      break;
    case 9: // Emote / pin
      writePositive(bw, item.emoteIndex ?? 0, 5);
      break;
    case 11: // ToggleEditing
      writePositiveVInt(bw, item.editValue ?? 0, 3);
      break;
    case 15: // Spray
      writePositive(bw, item.sprayId ?? 0, 9);
      writePositive(bw, item.sprayId2 ?? 0, 9);
      break;
    case 16: // hold skill / other
      writePositive(bw, item.extra9 ?? 0, 9);
      writePositive(bw, item.extra3 ?? 0, 3);
      break;
    case 21: // Roguelite card pick
      writePositiveVInt(bw, item.cardIndex ?? item.emoteIndex ?? 0, 3);
      break;
    case 23:
      writePositive(bw, item.extra3 ?? 0, 3);
      break;
    default:
      // types 3,4,5,6,8,12,13,14,17,... have no type-specific tail in v70
      break;
  }
  if (item.autoAttack) {
    if (item.autoAttackTarget !== undefined && item.autoAttackTarget !== null) {
      bw.push(1, 1);
      let target = item.autoAttackTarget;
      // Accept a global id (class 1 = character, 1000000 + instance) or raw instance id.
      if (target >= 1000000) target -= 1000000;
      writePositive(bw, target, 14);
    } else bw.push(0, 1);
  }
  writeSigned(bw, tail, 15); // trailing field_38
}

function input(tick, ack = -1, sequence = 1, inputs = []) {
  if (
    !Number.isInteger(tick) ||
    tick < 0 ||
    tick > 16383 ||
    !Number.isInteger(ack) ||
    ack < -1 ||
    ack > 16382 ||
    !Number.isInteger(sequence) ||
    sequence < 0 ||
    sequence > 8000
  )
    throw Error('Invalid battle input counters');
  if (!Array.isArray(inputs) || inputs.length > 31) throw Error('Invalid battle input list');
  const bw = bitWriter();
  const header = [tick, ack + 1, 0, sequence, 0, 0, 0, 0],
    widths = [14, 14, 10, 13, 10, 10, 10, 10];
  for (let i = 0; i < header.length; i++) writePositive(bw, header[i], widths[i]);
  writePositive(bw, inputs.length, 5);
  for (const item of inputs) encodeInputItem(bw, item);
  return Buffer.from(bw.bytes);
}

function frame(session, type, payload) {
  const s = new S();
  s.writeVInt(type);
  s.writeVInt(payload.length);
  return Buffer.concat([session, s.getBytes(), payload]);
}

function parseInner(bytes) {
  const s = new S();
  s.set(bytes);
  const type = s.readVInt(),
    n = s.readVInt();
  if (n < 0 || n !== s.remaining()) throw Error('Invalid UDP battle frame length');
  return { type, payload: Buffer.from(s.payload.subarray(s.offset)) };
}

function packet(session, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length <= 10 || bytes.length > 1400 || !bytes.subarray(0, 10).equals(session))
    throw Error('Invalid UDP battle session');
  return parseInner(bytes.subarray(10));
}

// 24109 VisionUpdateMessage v70 wrapper:
// tick VInt, baseFrame VInt (-1 = full snapshot), handledInputs VInt, unknown VInt, viewers VInt, hash VInt,
// bool flags (bit-packed): flag1, isFragment, flag3; if isFragment VInt descriptor; if flag3 two VInts;
// byte array (int32 BE length + payload).
function vision(payload) {
  const s = new S();
  s.set(payload);
  const fields = Array.from({ length: 6 }, () => s.readVInt());
  const flag1 = s.readBoolean(),
    isFragment = s.readBoolean();
  let fragmentDescriptor = null;
  if (isFragment) fragmentDescriptor = s.readVInt();
  const flag3 = s.readBoolean();
  let extraA = null,
    extraB = null;
  if (flag3) {
    extraA = s.readVInt();
    extraB = s.readVInt();
  }
  const data = readArray(s, 900000);
  if (!data || s.remaining() || fields[0] < 0 || fields[0] > 16382 || fields[1] < -1 || fields[1] > 16382)
    throw Error('Invalid vision update');
  return {
    tick: fields[0],
    baseFrame: fields[1],
    inputAck: fields[2],
    viewers: fields[4],
    hash: fields[5],
    flags: { flag1, isFragment, flag3 },
    fragmentDescriptor,
    extras: [extraA, extraB],
    data,
    bytes: data.length,
  };
}

function socksFrame(host, port, payload) {
  const h = Buffer.alloc(10);
  h[3] = 1;
  Buffer.from(host.split('.').map(Number)).copy(h, 4);
  h.writeUInt16BE(port, 8);
  return Buffer.concat([h, payload]);
}
function socksPacket(host, port, bytes) {
  if (
    bytes.length < 10 ||
    bytes[0] ||
    bytes[1] ||
    bytes[2] ||
    bytes[3] !== 1 ||
    [...bytes.subarray(4, 8)].join('.') !== host ||
    bytes.readUInt16BE(8) !== port
  )
    throw Error('Invalid SOCKS5 UDP datagram');
  return bytes.subarray(10);
}

// World state decoder hooks (lib/BattleVision.js). Keep lazy so the protocol module has no cycle.
function decodeVisionData(data, meta) {
  return require('./BattleVision').decode(data, meta);
}
function decodeWorld(data, meta) {
  return decodeVisionData(data, meta);
}
// 24109 vision data <-> world state
function decodeVision(payload, meta) {
  const update = Buffer.isBuffer(payload) && payload[0] !== undefined ? payload : payload;
  return decodeVisionData(update, meta);
}

module.exports = {
  UdpCipher,
  connection,
  input,
  frame,
  packet,
  parseInner,
  vision,
  socksFrame,
  socksPacket,
  decodeVisionData,
  decodeWorld,
  decodeVision,
};
