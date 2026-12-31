export {};
const crypto = require('crypto');
const V3 = require('./NaClV3');
const Native19 = require('./NativeCryptoPrimitives');

function parseKey(hex) {
  const clean = String(hex || '').replace(/\s+/g, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error('serverPublicKeyHex must be 64 hex chars');
  return Buffer.from(clean, 'hex');
}

// Brawl's VInt, used for the length prefix of the login plaintext.
function writeVInt(value) {
  let v = value | 0;
  let first = ((v >> 25) & 0x40) | (v & 0x3f);
  let rest = (v ^ (v >> 31)) >> 6;
  v >>= 6;
  if (rest === 0) return Buffer.from([first]);
  const out = [first | 0x80];
  rest >>= 7;
  let more = rest > 0 ? 0x80 : 0;
  out.push((v & 0x7f) | more);
  v >>= 7;
  while (rest !== 0) {
    rest >>= 7;
    more = rest > 0 ? 0x80 : 0;
    out.push((v & 0x7f) | more);
    v >>= 7;
  }
  return Buffer.from(out);
}

class CounterNonce {
  buf: any;
  constructor(bytes = null) {
    if (bytes) this.buf = Buffer.from(bytes);
    else {
      this.buf = crypto.randomBytes(24);
      this.buf[0] &= 0xfe;
    }
    if (this.buf.length !== 24) throw new Error('nonce must be 24 bytes');
  }
  increment(add = 2) {
    let carry = add;
    for (let i = 0; i < 24; i++) {
      const sum = this.buf[i] + carry;
      this.buf[i] = sum & 0xff;
      carry = sum >>> 8;
      if (!carry) return;
    }
    throw new Error('nonce overflow');
  }
  bytes() {
    return this.buf;
  }
}

module.exports = class ModernCrypto {
  clientPrivateKey: any;
  challengeResponse: any;
  clientPublicKey: any;
  config: any;
  established: any;
  loginNonce: any;
  primitives: any;
  receiveNonce: any;
  sendNonce: any;
  serverPublicKey: any;
  sessionKey: any;
  sharedKey: any;
  static writeVInt = writeVInt;
  constructor(config) {
    this.config = config;
    this.primitives = config.cryptoMode === 'native19' ? Native19 : V3;
    this.serverPublicKey = parseKey(config.serverPublicKeyHex);
    // A fixed keypair is required when the server binds the pre-login wildcat
    // fetch to the same client public key that later seals the login.
    this.clientPrivateKey = this.config.clientPrivateKeyHex
      ? Buffer.from(this.config.clientPrivateKeyHex, 'hex')
      : crypto.randomBytes(32);
    this.clientPublicKey = this.primitives.scalarMultBase(this.clientPrivateKey);
    this.established = false;
  }

  isPlaintextOutbound(type) {
    return type === this.config.packetIds.clientHello;
  }
  isPlaintextInbound(type) {
    // ServerHello is always plaintext. The server can also reject ClientHello
    // immediately with a plaintext LoginFailed before any session key exists.
    if (type === this.config.packetIds.serverHello) return true;
    if (type === this.config.packetIds.loginFailed && !this.sessionKey && !this.sendNonce) return true;
    return false;
  }

  _readServerHello(payload) {
    const p = Buffer.from(payload);
    if (p.length < 4) throw new Error('ServerHello too short');
    const len = p.readUInt32BE(0);
    if (len > p.length - 4) throw new Error(`ServerHello session key length ${len} > payload`);
    this.sessionKey = p.subarray(4, 4 + len);
    if (!this.sessionKey.length) throw new Error('ServerHello has empty session key');
    // The ServerHello carries 32 bytes: u32 24 | 24 bytes | ffffffff. That value may
    // be the server's ephemeral public key rather than a static one in config.
    if (this.config.serverKeyFromHello === 'full32') {
      this.serverPublicKey = Buffer.from(p.subarray(0, 32));
    } else if (this.config.serverKeyFromHello === 'pad24') {
      this.serverPublicKey = Buffer.concat([this.sessionKey, Buffer.alloc(8)]);
    }
  }

  setChallengeResponse(response) {
    const bytes = Buffer.from(response);
    if (!bytes.length || bytes.length > 255) throw new Error('Challenge response must fit the native one-byte length');
    this.challengeResponse = bytes;
  }

  encrypt(type, payload) {
    const body = Buffer.from(payload);
    if (this.isPlaintextOutbound(type)) return body;

    if (type === this.config.packetIds.login && !this.established) {
      if (!this.sessionKey) throw new Error('No session key from ServerHello');
      this.sendNonce = new CounterNonce();
      // `loginNonceSalt` selects the extra input hashed into the box nonce:
      //   none        — blake2b-192(clientPub || SERVER_PK)  (v69/v70 default, RE-SEAL §3)
      //   hello24     — + the 24-byte ServerHello session key  (session-binding hypothesis b)
      //   hello32     — + the whole 32-byte ServerHello payload
      let tempNonce;
      if (this.config.loginNonceSalt === 'hello24')
        tempNonce = this.primitives.blake2b24(this.clientPublicKey, this.serverPublicKey, this.sessionKey);
      else if (this.config.loginNonceSalt === 'hello32') {
        const hello = Buffer.alloc(32);
        hello.writeUInt32BE(this.sessionKey.length, 0);
        this.sessionKey.copy(hello, 4);
        hello.writeUInt32BE(0xffffffff, 28);
        tempNonce = this.primitives.blake2b24(this.clientPublicKey, this.serverPublicKey, hello);
      } else tempNonce = this.primitives.blake2b24(this.clientPublicKey, this.serverPublicKey);
      // `loginLayout` selects the plaintext the native client seals:
      //   native — [VInt len(body)][body][clientNonce 24]   (RE-SEAL / RE-CONTAINER,
      //            captured from libg70 itself: 65-byte plaintext for a 40-byte body)
      //   hello  — [u8 len(ServerHello)][ServerHello][clientNonce][body]  (v69 shape)
      const layout = this.config.loginLayout === 'hello' ? 'hello' : 'native';
      let padded;
      if (layout === 'native') {
        padded = Buffer.concat([writeVInt(body.length), body, this.sendNonce.bytes()]);
      } else {
        const response = this.config.cryptoMode === 'native19' ? this.challengeResponse : this.sessionKey;
        if (!response) throw new Error('Native SDK challenge response has not been prepared');
        const prefix = this.config.cryptoMode === 'native19' ? Buffer.from([response.length]) : Buffer.alloc(0);
        // The reference client's login plaintext is
        // [u8 len(hello)][hello value][24-byte client nonce][body] and that nonce
        // is fresh per attempt (a zero nonce is a synthetic-client tell).
        const loginNonce = this.config.loginNonceRandom === false
          ? this.sendNonce.bytes()
          : this.primitives.randomBytes
            ? this.primitives.randomBytes(24)
            : require('node:crypto').randomBytes(24);
        this.loginNonce = Buffer.from(loginNonce);
        padded = Buffer.concat([
          prefix,
          response,
          this.loginNonce,
          body,
          Buffer.alloc(this.config.promonPadSize ?? 508),
        ]);
      }
      const encrypted = this.primitives.box(padded, tempNonce, this.serverPublicKey, this.clientPrivateKey);
      return Buffer.concat([this.clientPublicKey, encrypted]);
    }

    if (!this.established || !this.sharedKey || !this.sendNonce)
      throw new Error(`Crypto session is not established for outbound ${type}`);
    this.sendNonce.increment();
    return this.primitives.secretBox(body, this.sendNonce.bytes(), this.sharedKey);
  }

  decrypt(type, payload) {
    const body = Buffer.from(payload);
    if (this.isPlaintextInbound(type)) {
      if (type === this.config.packetIds.serverHello) this._readServerHello(body);
      return body;
    }

    if (!this.established) {
      if (!this.sendNonce) throw new Error(`Encrypted handshake response ${type} arrived before Login was sent`);
      const nonce = this.primitives.blake2b24(this.sendNonce.bytes(), this.clientPublicKey, this.serverPublicKey);
      const plain = this.primitives.boxOpen(body, nonce, this.serverPublicKey, this.clientPrivateKey);
      if (!plain || plain.length < 56) return null;
      this.receiveNonce = new CounterNonce(plain.subarray(0, 24));
      this.sharedKey = Buffer.from(plain.subarray(24, 56));
      this.established = true;
      return Buffer.from(plain.subarray(56));
    }

    if (!this.receiveNonce) throw new Error('Receive nonce not initialized');
    this.receiveNonce.increment();
    return this.primitives.secretBoxOpen(body, this.receiveNonce.bytes(), this.sharedKey);
  }
};
