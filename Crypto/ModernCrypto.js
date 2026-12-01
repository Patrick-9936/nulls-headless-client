const crypto = require('crypto');
const path = require('path');
const { execFileSync } = require('child_process');
const V3 = require('./NaClV3');
const Native19 = require('./NativeCryptoPrimitives');

// Seal the v70 login box with the native-primitive engine (tools/v70-engine).
// The v70 box uses three custom primitives that only exist inside libg64.so, so
// this shells out to the Python+Unicorn engine. Returns cpk || mac || ct.
function sealWithV70Engine(config, csk, serverPk, body, nonce) {
  const engineDir = config.v70EngineDir || path.resolve(__dirname, '..', 'tools', 'v70-engine');
  const py = config.pythonPath || process.env.PYTHON || 'python3';
  const env = { ...process.env };
  if (config.libg64Path) env.LIBG64_PATH = config.libg64Path;
  // Fast path: a precomputed beforenm key K (config.v70K) lets us run the
  // stream+MAC seal only (~3s) instead of deriving K inline (~60s), which would
  // block past the server's ServerHello session window. K is valid only for the
  // matching fixed csk (config.v70CskHex).
  const nonceHex = nonce && nonce.length === 24 ? nonce.toString('hex') : null;
  let argv;
  if (config.v70K && nonceHex) {
    argv = [
      path.join(engineDir, 'engine_cli.py'),
      'sealn',
      csk.toString('hex'),
      serverPk.toString('hex'),
      config.v70K,
      nonceHex,
      body.toString('hex'),
    ];
  } else if (config.v70K) {
    argv = [
      path.join(engineDir, 'engine_cli.py'),
      'sealk',
      csk.toString('hex'),
      serverPk.toString('hex'),
      config.v70K,
      body.toString('hex'),
    ];
  } else if (nonceHex) {
    argv = [
      path.join(engineDir, 'engine_cli.py'),
      'seal',
      csk.toString('hex'),
      serverPk.toString('hex'),
      body.toString('hex'),
      nonceHex,
    ];
  } else {
    argv = [
      path.join(engineDir, 'engine_cli.py'),
      'seal',
      csk.toString('hex'),
      serverPk.toString('hex'),
      body.toString('hex'),
    ];
  }
  const out = execFileSync(py, argv, {
    env,
    maxBuffer: 1 << 20,
    timeout: config.v70EngineTimeoutMs || 120000,
  });
  const hex = out.toString('utf8').trim().split(/\s+/)[0];
  if (!/^[0-9a-fA-F]+$/.test(hex))
    throw new Error(`v70 engine returned no envelope: ${out.toString('utf8').slice(0, 120)}`);
  return Buffer.from(hex, 'hex');
}

function parseKey(hex) {
  const clean = String(hex || '').replace(/\s+/g, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error('serverPublicKeyHex must be 64 hex chars');
  return Buffer.from(clean, 'hex');
}

// Brawl's VInt, used for the length prefix of the login plaintext.
function writeVInt(value) {
  let v = value | 0;
  const first = ((v >> 25) & 0x40) | (v & 0x3f);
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
  constructor(bytes) {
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
  static writeVInt = writeVInt;
  constructor(config) {
    this.config = config;
    this.primitives =
      config.cryptoMode === 'nulls-blake2b'
        ? require('./NullsBlake2bPrimitives')(config)
        : config.cryptoMode === 'native19'
          ? Native19
          : V3;
    this.serverPublicKey = parseKey(config.serverPublicKeyHex);
    // A fixed ephemeral csk lets us reuse a precomputed beforenm key K so the
    // ~60s derive runs offline instead of blocking the login send. The server
    // only needs the matching cpk inside the envelope, so a pinned csk is fine.
    this.clientPrivateKey = config.v70CskHex ? Buffer.from(config.v70CskHex, 'hex') : crypto.randomBytes(32);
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
    global.Debugger &&
      global.Debugger.info(`serverHello raw=${p.toString('hex')} sessionKey=${this.sessionKey.toString('hex')}`);
    if (!this.sessionKey.length) throw new Error('ServerHello has empty session key');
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
      // Nonce for the login box. The replay test proved the login depends on
      // the per-connection ServerHello nonce (this.sessionKey, 24 bytes), so
      // it must feed the nonce. Source selectable via config.b2b.nonce:
      //   server              — the raw 24-byte ServerHello nonce
      //   blake_server_cpk_spk— blake2b24(serverNonce, cpk, spk)
      //   blake_cpk_spk_server— blake2b24(cpk, spk, serverNonce)
      //   blake_cpk_spk       — blake2b24(cpk, spk)   (old behaviour, no server nonce)
      const sv = this.sessionKey;
      const ns = (this.config.b2b && this.config.b2b.nonce) || 'blake_cpk_spk';
      let tempNonce;
      if (ns === 'server' && sv && sv.length === 24) tempNonce = Buffer.from(sv);
      else if (ns === 'blake_server_cpk_spk' && sv)
        tempNonce = this.primitives.blake2b24(sv, this.clientPublicKey, this.serverPublicKey);
      else if (ns === 'blake_cpk_spk_server' && sv)
        tempNonce = this.primitives.blake2b24(this.clientPublicKey, this.serverPublicKey, sv);
      else tempNonce = this.primitives.blake2b24(this.clientPublicKey, this.serverPublicKey);
      // `loginLayout` selects the plaintext the native client seals:
      //   native — [VInt len(body)][body][clientNonce 24]   (RE-SEAL / RE-CONTAINER,
      //            captured from libg70 itself: 65-byte plaintext for a 40-byte body)
      //   hello  — [u8 len(ServerHello)][ServerHello][clientNonce][body]  (v69 shape)
      // v70 native-primitive engine: seal the real custom box (cpk||mac||ct).
      // The plaintext shape is selectable via config.v70Plaintext:
      //   'raw'    — the Login body exactly as encoded (default; matches the
      //              raw plaintext observed going into the real seal)
      //   'native' — [VInt len(body)][body][clientNonce 24]
      //   'hello'  — [ServerHello][clientNonce][body]
      if (this.config.cryptoMode === 'v70-engine' || this.config.useV70Engine) {
        const shape = this.config.v70Plaintext || 'raw';
        const snonce = this.sessionKey || Buffer.alloc(0); // 24-byte ServerHello nonce
        // 32-byte client session key for the Pepper session (crypto_secretbox key
        // for subsequent messages). Pinned when v70SessionKeyHex is set so a run
        // is reproducible; otherwise random.
        this.clientSessionKey = this.config.v70SessionKeyHex
          ? Buffer.from(this.config.v70SessionKeyHex, 'hex')
          : crypto.randomBytes(32);
        let plain;
        if (shape === 'native') plain = Buffer.concat([writeVInt(body.length), body, this.sendNonce.bytes()]);
        else if (shape === 'hello') plain = Buffer.concat([snonce, this.sendNonce.bytes(), body]);
        else if (shape === 'snonce') plain = Buffer.concat([snonce, body]);
        else if (shape === 'snonce_sk32') plain = Buffer.concat([snonce, this.clientSessionKey, body]);
        else if (shape === 'sk32') plain = Buffer.concat([this.clientSessionKey, body]);
        else if (shape === 'rnonce') plain = Buffer.concat([this.sendNonce.bytes(), body]);
        // Live capture arithmetic: the game's sealed plaintext is 284 bytes for a
        // 235-byte body, i.e. 1 + 24 + 24 + 235. That is a length byte, the
        // ServerHello nonce and a 24-byte client nonce ahead of the body.
        else if (shape === 'hello24') plain = Buffer.concat([Buffer.from([24]), snonce, crypto.randomBytes(24), body]);
        else if (shape === 'nonce24') plain = Buffer.concat([snonce, crypto.randomBytes(24), body]);
        // Same 24-byte value in the prefix and in the seal: the engine streams on
        // nonce[16:24], so a mismatched prefix nonce cannot be re-derived by the
        // server even when the envelope decrypts.
        else if (shape === 'snonce2') plain = Buffer.concat([Buffer.from([24]), snonce, snonce, body]);
        // Recovered from the real login frame by decrypting it with the session
        // key: plaintext = [0x18][24B][24B][body], body at offset 49. The second
        // 24-byte value is the per-connection client nonce and must be the same
        // value the seal uses.
        // Both prefix nonces are client-generated (two live sessions decrypt to
        // two different pairs), so the burst path can build them without waiting
        // for ServerHello.
        else if (shape === 'snonce_last') {
          plain = Buffer.concat([Buffer.from([24]), crypto.randomBytes(24), snonce, body]);
        } else if (shape === 'fixedab') {
          // Reuse the exact prefix nonces recovered from a live game session: tests
          // whether the server cares about their content at all.
          const ab = Buffer.from(process.env.WC_AB || '', 'hex');
          plain = Buffer.concat([Buffer.from([24]), ab.subarray(0, 24), ab.subarray(24, 48), body]);
        } else if (shape === 'twononce') {
          plain = Buffer.concat([Buffer.from([24]), crypto.randomBytes(24), crypto.randomBytes(24), body]);
        } else if (shape === 'game') {
          this.clientNonceOverride = crypto.randomBytes(24);
          plain = Buffer.concat([Buffer.from([24]), snonce, this.clientNonceOverride, body]);
        } else plain = body;
        // The server binds the login envelope to the ServerHello nonce, so seal
        // against it when the session nonce is available (proven by replay: an
        // envelope built without it is dropped in silence).
        // Decrypting the game's own frame proved the envelope uses the static
        // blake2b(cpk||server_pk) nonce, not the session nonce: 'session' would
        // make the keystream diverge from what the server computes.
        let sealNonce = null;
        if (this.config.v70SealNonce === 'session' && snonce && snonce.length === 24) sealNonce = snonce;
        if (this.clientNonceOverride && this.config.v70SealNonce === 'client') sealNonce = this.clientNonceOverride;
        const envelope = sealWithV70Engine(this.config, this.clientPrivateKey, this.serverPublicKey, plain, sealNonce);
        // envelope already includes cpk; nothing to prepend.
        return envelope;
      }
      const layout = this.config.loginLayout === 'hello' ? 'hello' : 'native';
      let padded;
      if (layout === 'native') {
        padded = Buffer.concat([writeVInt(body.length), body, this.sendNonce.bytes()]);
      } else {
        const response = this.config.cryptoMode === 'native19' ? this.challengeResponse : this.sessionKey;
        if (!response) throw new Error('Native SDK challenge response has not been prepared');
        const prefix = this.config.cryptoMode === 'native19' ? Buffer.from([response.length]) : Buffer.alloc(0);
        padded = Buffer.concat([
          prefix,
          response,
          this.sendNonce.bytes(),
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
