const ByteStream = require('../../../DataStream/ByteStream');

// Last 70 bytes of the live v70 login body (capture: container frame.bin v118).
// Empty zlib stream plus padding — the per-session WildCat payload does not go
// here on this path; the server-visible gate is the signed field, not this tail.
const V70_TAIL_HEX =
  '0000000000000000000000000000000000000000000000000c00000000789c030000000001000000000000000000000000000000000000000000000000000000000000000000';

// v70 WildCat login signature (the 10101 gate). The game signs each login with
// tweetnacl `nacl.sign` keyed by `fromSeed(gp_key)` (script make_139 "boxFix" =
// crypto_sign + writeByteArray) and puts the 64-byte signature in the +0x170
// nullable byte-array field. The seed (gp_key) is recovered separately; the
// exact signed message is swept live via config.loginSign. Off by default, so
// behaviour is unchanged until a seed is supplied.
//
// config.loginSign = {
//   enabled: bool,
//   seedHex: 64-hex (the 32-byte Ed25519 seed / gp_key),
//   parts:   array selecting what is signed, concatenated in order. Tokens:
//            'body'  = login body bytes written so far (prefix up to +0x170)
//            'snonce'= the 24-byte ServerHello nonce (signContext.snonce)
//            'cpk'   = the 32-byte client X25519 public key
//            'csk'   = the 32-byte client X25519 secret key
//            'token' = account pass token (utf8)  |  'empty' = nothing
//            default ['body']
//   mode:    'detached' (64-byte sig, default) | 'attached' (sig || msg)
//   field:   '0x170' (default, the nullable byte array) | 'clientDataThenSig'
//            (keep clientData at 0x170, this is reserved for future placement)
// }
function loginSignatureBytes(message, bodySoFar) {
  const ls = message.config.loginSign;
  if (!ls || !ls.enabled || !ls.seedHex) return undefined;
  const nacl = require('tweetnacl');
  const seed = Buffer.from(String(ls.seedHex).replace(/\s+/g, ''), 'hex');
  if (seed.length !== 32) throw new Error('config.loginSign.seedHex must be 32 bytes (64 hex)');
  const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(seed));
  const sc = message.signContext || {};
  const a = message.account || {};
  const map = {
    body: bodySoFar,
    snonce: sc.snonce,
    cpk: sc.cpk,
    csk: sc.csk,
    token: a.passToken || a.token ? Buffer.from(String(a.passToken || a.token), 'utf8') : Buffer.alloc(0),
    empty: Buffer.alloc(0),
  };
  const parts = Array.isArray(ls.parts) && ls.parts.length ? ls.parts : ['body'];
  const msg = Buffer.concat(parts.map((p) => (map[p] ? Buffer.from(map[p]) : Buffer.alloc(0))));
  const sig = nacl.sign.detached(new Uint8Array(msg), kp.secretKey); // 64 bytes
  return ls.mode === 'attached' ? Buffer.concat([Buffer.from(sig), msg]) : Buffer.from(sig);
}

// Login (10101) body encoder, 34 fields.
//
// Field *types* are identical to the v69 build whose login was live-verified
// against this server; only a handful of field *values* were changed for v70
// under the native-disassembly reading (see docs/V70-STATUS.md, RE-BODY).
// Because the v70 login is still rejected and only those values differ, they
// are grouped under `config.loginBodyProfile` so both readings can be tried
// without editing code:
//   "native70" (default) — the values recovered from Login::encode in libg70.
//   "legacy69"            — the exact values the live-verified v69 build sent,
//                           carried over unchanged except for the version/
//                           fingerprint fields, which are always v70.
// Individual fields stay overridable through their own config keys for sweeps
// (see tools/login-probe.js).
module.exports = class LoginMessage {
  constructor(config, account) {
    this.config = config;
    this.account = account;
    this.ByteStream = new ByteStream(512);
  }
  encode() {
    const c = this.config,
      a = this.account;
    if (c.loginBodyProfile === 'v70wire') return this.encodeV70Wire();
    if (c.loginBodyProfile === 'v70live') return this.encodeV70Live();
    if (c.loginBodyProfile === 'libwire') return this.encodeLibWire();
    const legacy = c.loginBodyProfile === 'legacy69';

    // field #1 +0xb8 is a LogicLong (accountId) serialized by its own encode
    // (RVA 0x5a6a7c): writeVInt(high) then writeVInt(low) — NOT two fixed
    // Int32s. Writing Int32s here emitted 8 bytes where the server decodes 2
    // VInts, shifting every following field and desyncing the whole body.
    this.ByteStream.writeVInt(a.hi || 0);
    this.ByteStream.writeVInt(a.lo || 0);
    this.ByteStream.writeOptionalString(a.passToken || a.token || null);
    this.ByteStream.writeInt(c.clientMajor ?? c.major);
    // Brawl Login::encode at RVA 0xf29d44 writes a literal 1 here.
    // This field differs from the zero used in ClientHello.
    this.ByteStream.writeInt(1);
    this.ByteStream.writeInt(c.clientBuild ?? c.build);
    // field #6: native19 build sends the "files content update" marker here;
    // the v69 build sent the content SHA1 (fingerprintHash).
    this.ByteStream.writeOptionalString(legacy ? c.fingerprintHash : (c.loginContentFp ?? c.fingerprintHash));
    this.ByteStream.writeOptionalString(a.deviceId ?? null); // native +0xe8
    // +0x100 data reference. native19: empty cache -> (0,0), one byte on the
    // wire; v69: (1,0). Overridable via loginDataRefClass / loginDataRefId.
    this.ByteStream.writeDataReference(c.loginDataRefClass ?? (legacy ? 1 : 0), c.loginDataRefId ?? 0);
    this.ByteStream.writeRequiredString(c.locale || 'en-US');
    this.ByteStream.writeOptionalString(a.advertisingId ?? null); // +0x108
    // +0x140: native writes a literal 1 (0xbbec20, `mov w1,#1`); v69 sent false.
    this.ByteStream.writeBoolean(legacy ? false : (c.loginFlagA ?? true));
    // +0x110: native setter writes the empty literal (0x1c7b04); v69 sent the
    // device model.
    this.ByteStream.writeRequiredString(legacy ? a.deviceModel || 'Android' : (c.loginDeviceModel ?? ''));
    // +0x120: native fills this from JNI getAndroidID(); v69 sent osVersion.
    this.ByteStream.writeRequiredString(legacy ? a.osVersion || '' : (a.androidId ?? c.loginAndroidId ?? ''));
    this.ByteStream.writeBoolean(true);
    this.ByteStream.writeOptionalString(a.openDeviceId ?? null); // +0x130
    this.ByteStream.writeInt(c.loginConnectionValue ?? 1448); // +0x13c: not yet recovered
    // +0x138 seed: written as a VInt (RVA 0x622418). Wildcat patches this field
    // to `apkSize ^ 4330295` (v69 make_139: obj+0x138 = apkSize^4330295); the
    // server recomputes it as an integrity check, so it must be the real value,
    // not the placeholder 2.
    this.ByteStream.writeVInt(c.loginClientSeed ?? ((c.apkSize ^ 4330295) | 0));
    this.ByteStream.writeRequiredString(`${c.clientMajor ?? c.major}.${c.clientBuild ?? c.build}`); // +0xd0
    this.ByteStream.writeRequiredString(''); // +0x148
    this.ByteStream.writeRequiredString(''); // +0x158
    // +0x168 app store: native leaves the default 0; v69 sent 2.
    this.ByteStream.writeVInt(legacy ? (c.appStore ?? 2) : (c.loginAppStore ?? 0));
    this.ByteStream.writeRequiredString(''); // +0x178
    this.ByteStream.writeRequiredString(''); // +0x188
    this.ByteStream.writeRequiredString(''); // +0x198
    // +0x170 nullable byte array = the wildcat `clientData` token (field #25,
    // writeBytes 0x664080). This is the gate: the real client puts the
    // script-produced clientData here; sending null is why 10101 is dropped.
    // clientData is STATIC per version (derived by nacl.box.open of the static
    // 599B license blob with the hardcoded v70 secret key — see
    // docs/V70-WILDCAT-FINDING.md), so once obtained it is a fixed config value.
    // When a gp_key seed is configured, this field carries the per-session
    // Ed25519 signature (the real 10101 gate); otherwise the static clientData.
    const bodySoFar = Buffer.from(this.ByteStream.payload.subarray(0, this.ByteStream.offset));
    const signature = loginSignatureBytes(this, bodySoFar);
    if (signature !== undefined) {
      this.ByteStream.writeOptionalByteArray(signature);
    } else {
      const clientData =
        c.loginClientDataBase64 ?? a.loginClientDataBase64 ?? a.loginCompressedBytesBase64 ?? null;
      this.ByteStream.writeOptionalByteArray(clientData ? Buffer.from(clientData, 'base64') : null);
    }
    this.ByteStream.writeBoolean(false);
    this.ByteStream.writeRequiredString(''); // +0x1b0
    this.ByteStream.writeRequiredString(''); // +0x1c0
    this.ByteStream.writeRequiredString(''); // +0x1d0
    this.ByteStream.writeRequiredString(''); // +0x1e0
    this.ByteStream.writeRequiredString(''); // +0x1f0
    this.ByteStream.writeRequiredString(''); // +0x200
    this.ByteStream.writeRequiredString(''); // base +0x90
    this.ByteStream.writeRequiredString(''); // base +0xa0
  }

  // Byte-exact reconstruction of the body the live game actually sends.
  // Source: 235-byte capture from the container (frame.bin, v118 agent) at
  // TitanLoginMessage::encode exit. Differences from native70 that the capture
  // proved: accountId is two fixed Int32s, contentFp is the 40-hex content
  // fingerprint, a "13" build tag follows the locale, there is no advertising
  // id, the connection value is 1388, and the body ends with a 70-byte tail
  // (empty zlib block + padding) instead of a null clientData.
  encodeV70Live() {
    const c = this.config,
      a = this.account,
      s = this.ByteStream;
    s.writeInt(a.hi || 0);
    s.writeInt(a.lo || 0);
    s.writeOptionalString(a.passToken || a.token || null);
    s.writeInt(c.clientMajor ?? c.major);
    s.writeInt(1);
    s.writeInt(c.clientBuild ?? c.build);
    s.writeOptionalString(c.loginContentFpLive ?? c.fingerprintHash);
    s.writeOptionalString(a.deviceModel ?? c.loginDeviceModel ?? '');
    s.writeByte(1);
    s.writeVInt(c.loginHelloTag ?? 17);
    s.writeRequiredString(a.locale || c.locale || 'en-US');
    s.writeRequiredString(c.loginBuildTag ?? '13');
    s.writeByte(1);
    s.writeInt(c.loginDataRefClass ?? 0);
    s.writeRequiredString(a.androidId ?? c.loginAndroidId ?? '');
    s.writeByte(0);
    s.writeRequiredString(a.openDeviceId ?? '');
    s.writeInt(c.loginConnectionValue ?? 1388);
    s.writeVInt(c.loginClientSeed ?? ((c.apkSize ^ 4330295) | 0));
    s.writeRequiredString(`${c.clientMajor ?? c.major}.${c.clientBuild ?? c.build}`);
    const tail = Buffer.from(
      c.loginTailV70Base64 || V70_TAIL_HEX,
      c.loginTailV70Base64 ? 'base64' : 'hex',
    );
    // The live frame is 284 bytes of plaintext for a 235-byte body: 49 bytes are
    // appended by the send layer. loginTailRandom tells us whether the server
    // parses that tail (reply) or rejects the envelope outright (silence).
    const pad = c.loginTailRandom
      ? require('node:crypto').randomBytes(c.loginTailPad ?? 0)
      : Buffer.alloc(c.loginTailPad ?? 0);
    return Buffer.concat([Buffer.from(s.payload.subarray(0, s.offset)), tail, pad]);
  }

  // Exact v70 field order recovered from TitanLoginMessage::encode (libg 0x104befc):
  //   0xb8 LogicLong | 0xc0 str | 0xc8 int32 major | literal 1 | 0xcc int32 minor
  //   0xe0 str | 0xe8 str | 0x100 data-ref | 0xf0 str | 0x108 str | 0x140 VInt
  //   then zlib block preceded by int32 BE length.
  encodeV70Wire() {
    const c = this.config,
      a = this.account,
      s = this.ByteStream,
      zlib = require('node:zlib');
    s.writeVInt(a.hi || 0);
    s.writeVInt(a.lo || 0);
    s.writeOptionalString(null); // +0xc0
    s.writeInt(c.clientMajor ?? c.major); // +0xc8
    s.writeInt(1); // literal
    s.writeInt(c.clientMinor ?? c.minor); // +0xcc
    s.writeRequiredString(c.loginClientTag ?? 'TID_WANT'); // +0xe0
    s.writeRequiredString(c.loginDeviceModel ?? a.deviceModel ?? 'Android'); // +0xe8
    s.writeDataReference(c.loginDataRefClass ?? 0, c.loginDataRefId ?? 0); // +0x100
    s.writeRequiredString(c.loginExtra ?? ''); // +0xf0
    s.writeRequiredString(c.loginBuildTag ?? '13'); // +0x108
    s.writeVInt(c.loginFlagValue ?? 0xff000001); // +0x140
    // Tail block is opaque: the live capture shows a 248-byte payload that is
    // not zlib. Write it verbatim with its int32 BE length.
    const packed = Buffer.from(c.loginTrailerBase64 || '', 'base64');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(packed.length, 0);
    return Buffer.concat([s.getBytes(), len, packed]);
  }

  // Byte-for-byte reconstruction of the real Login::encode recovered from
  // libg.so (RVA 0xe464e8) — see docs/V70-LOGIN-RE.md. Field ORDER and TYPES
  // are taken straight from the disassembly; values of the first fields
  // (accountId, token, version, build, fingerprint, device ids) are mapped with
  // confidence, the trailing strings are best-effort (empty) pending the
  // populate-function reversal. The decisive structural difference from the
  // native70 profile: accountId is a LogicLong written as two VInts, not two
  // fixed Int32s.
  encodeLibWire() {
    const c = this.config,
      a = this.account;
    const s = this.ByteStream;
    // 1  +0x80  LogicLong accountId (VInt hi, VInt lo)
    s.writeVInt(a.hi || 0);
    s.writeVInt(a.lo || 0);
    // 2  +0x84  OptionalString passToken
    s.writeOptionalString(a.passToken || a.token || null);
    // 3  +0x88  Int32 clientMajor
    s.writeInt(c.clientMajor ?? c.major);
    // 4         Int32 literal 1
    s.writeInt(1);
    // 5  +0x8c  Int32 clientBuild
    s.writeInt(c.clientBuild ?? c.build);
    // 6  +0xa0  OptionalString masterHash / content fingerprint
    s.writeOptionalString(c.loginContentFp ?? c.fingerprintHash);
    // 7  +0xa4  OptionalString deviceId
    s.writeOptionalString(a.deviceId ?? null);
    // 8  +0xb8  nullable reference (DataReference-like) — empty
    s.writeDataReference(0, 0);
    // 9  +0xa8  OptionalString openDeviceId
    s.writeOptionalString(a.openDeviceId ?? null);
    // 10 +0xbc  OptionalString advertisingId
    s.writeOptionalString(a.advertisingId ?? null);
    // 11 +0xec  Boolean
    s.writeBoolean(c.loginFlagA ?? false);
    // 12 +0xc0  RequiredString deviceModel
    s.writeRequiredString(c.loginDeviceModel ?? a.deviceModel ?? '');
    // 13 +0xd0  RequiredString androidId
    s.writeRequiredString(a.androidId ?? c.loginAndroidId ?? '');
    // 14 +0xed  Boolean
    s.writeBoolean(true);
    // 15 +0xe0  OptionalString
    s.writeOptionalString(null);
    // 16 +0xe8  Int32 connection value (+0x13c in the arm64 notes)
    s.writeInt(c.loginConnectionValue ?? 0);
    // 17 +0xe4  VInt seed
    s.writeVInt(c.loginSeed ?? 0);
    // 18 +0x90  RequiredString client version string
    s.writeRequiredString(`${c.clientMajor ?? c.major}.${c.clientBuild ?? c.build}`);
    // 19 +0xf0  RequiredString
    s.writeRequiredString('');
    // 20 +0x100 RequiredString
    s.writeRequiredString('');
    // 21 +0x110 VInt appStore
    s.writeVInt(c.loginAppStore ?? 0);
    // 22 +0x118 RequiredString
    s.writeRequiredString('');
    // 23 +0x128 RequiredString
    s.writeRequiredString('');
    // 24 +0x138 RequiredString
    s.writeRequiredString('');
    // 25 +0x114 LogicLong / 64-bit — empty
    s.writeVInt(0);
    s.writeVInt(0);
    // 26 +0x148 Boolean
    s.writeBoolean(false);
    // 27..34  +0x14c/+0x15c/+0x16c/+0x17c/+0x18c/+0x19c/+0x5c/+0x6c RequiredString
    for (let i = 0; i < 8; i++) s.writeRequiredString('');
  }
};
