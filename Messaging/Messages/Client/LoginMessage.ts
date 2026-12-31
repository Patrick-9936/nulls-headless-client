export {};
const ByteStream = require('../../../DataStream/ByteStream');
module.exports = class LoginMessage {
  ByteStream: any;
  account: any;
  config: any;
  constructor(config, account) {
    this.config = config;
    this.account = account;
    this.ByteStream = new ByteStream(512);
  }
  encode() {
    const c = this.config,
      a = this.account;
    this.ByteStream.writeInt(a.hi || 0);
    this.ByteStream.writeInt(a.lo || 0);
    this.ByteStream.writeOptionalString(a.passToken || a.token || null);
    this.ByteStream.writeInt(c.clientMajor ?? c.major);
    // Brawl Login::encode at RVA 0xf29d44 writes a literal 1 here.
    // This field differs from the zero used in ClientHello.
    this.ByteStream.writeInt(1);
    this.ByteStream.writeInt(c.clientBuild ?? c.build);
    // The hello carries the content SHA1; the login carries the native
    // "files content update" marker instead (RE-BODY §1, field #6).
    this.ByteStream.writeOptionalString(c.loginContentFp ?? c.fingerprintHash);
    this.ByteStream.writeOptionalString(a.deviceId ?? null); // native +0xe8
    // +0x100: runtime cache is empty at login time, so the id is 0 and the
    // instance is not written at all (1 byte on the wire, not 2).
    this.ByteStream.writeDataReference(c.loginDataRefClass ?? 1, c.loginDataRefIndex ?? 17);
    this.ByteStream.writeOptionalString(c.locale || 'ru-KZ');
    this.ByteStream.writeOptionalString(a.advertisingId ?? c.loginAdvert ?? '15'); // +0x108: live value "15"
    // +0x140: Native `Login::encode` writes a literal 1 here (0xbbec20, `mov w1,#1`).
    this.ByteStream.writeBoolean(c.loginFlagA ?? true);
    // +0x110: the native setter always writes the empty literal at 0x1c7b04.
    this.ByteStream.writeRequiredString(c.loginDeviceModel ?? '');
    // +0x120: filled from the JNI getAndroidID() result, never from osVersion.
    this.ByteStream.writeOptionalString(a.androidId ?? c.loginAndroidId ?? '');
    this.ByteStream.writeBoolean(c.loginFlagB ?? false);
    this.ByteStream.writeOptionalString(a.openDeviceId ?? ''); // +0x130: live value empty
    this.ByteStream.writeInt(c.loginConnectionValue ?? 32767); // +0x13c: live value 0x7fff
    // +0x138: live v70 wire value is loginSeed (apkSize ^ 4330295, 5-byte VInt);
    // the fallback 2 reproduces the one-byte Play appStore value.
    this.ByteStream.writeVInt(c.loginSeed ?? 2);
    this.ByteStream.writeOptionalString(c.loginVersionString ?? '15'); // +0xd0: live value "15"
    this.ByteStream.writeRequiredString(''); // +0x148
    this.ByteStream.writeRequiredString(''); // +0x158
    // +0x168: never set by the native filler, so it serializes its default 0.
    this.ByteStream.writeVInt(c.loginAppStore ?? 0);
    // +0x178 (str178): Play Integrity / SafetyNet attestation field. The genuine
    // v70 client's libg fills it with "safetynet or google play integrity api
    // feature not declared" when no integrity feature is declared (253-byte body).
    // The server now gates login on this field and rejects both '' and that error
    // string. Opt-in override, default '' (unchanged wire value):
    //   account.integrityToken > config.loginIntegrity > config.loginStr178 > ''
    const integrityToken = a.integrityToken ?? c.loginIntegrity ?? c.loginStr178 ?? '';
    this.ByteStream.writeRequiredString(String(integrityToken)); // +0x178
    this.ByteStream.writeRequiredString(''); // +0x188
    this.ByteStream.writeRequiredString(''); // +0x198
    // +0x170 is a LogicCompressedString serialized as a nullable byte array.
    // The value lives in config.json in practice; reading only the account made
    // this field permanently null, which is why every earlier arm failed.
    const compressed = a.loginCompressedBytesBase64 ?? c.loginCompressedBytesBase64 ?? null;
    this.ByteStream.writeOptionalByteArray(compressed ? Buffer.from(compressed, 'base64') : null);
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
};
