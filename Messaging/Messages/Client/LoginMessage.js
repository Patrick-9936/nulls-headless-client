const ByteStream = require('../../../DataStream/ByteStream');
module.exports = class LoginMessage {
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
    // JS writes 1 here; the native writer/field attribution is unverified.
    this.ByteStream.writeInt(1);
    this.ByteStream.writeInt(c.clientBuild ?? c.build);
    this.ByteStream.writeOptionalString(c.fingerprintHash);
    this.ByteStream.writeOptionalString(a.deviceId ?? null); // candidate native offset +0xe8; unverified
    this.ByteStream.writeDataReference(1, 0);
    this.ByteStream.writeRequiredString(c.locale || 'en-US');
    this.ByteStream.writeOptionalString(a.advertisingId ?? null); // candidate native offset +0x108; unverified
    this.ByteStream.writeBoolean(false);
    this.ByteStream.writeRequiredString(a.deviceModel || 'Android'); // candidate native offset +0x110; unverified
    this.ByteStream.writeRequiredString(a.osVersion || ''); // candidate native offset +0x120; unverified
    this.ByteStream.writeBoolean(true);
    this.ByteStream.writeOptionalString(a.openDeviceId ?? null); // candidate native offset +0x130; unverified
    this.ByteStream.writeInt(c.loginConnectionValue ?? 1448); // candidate +0x13c; value and mapping unverified
    this.ByteStream.writeVInt(c.loginClientSeed ?? 0);
    this.ByteStream.writeRequiredString(`${c.clientMajor ?? c.major}.${c.clientBuild ?? c.build}`); // candidate native offset +0xd0; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x148; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x158; unverified
    this.ByteStream.writeVInt(c.appStore ?? 2); // candidate native offset +0x168; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x178; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x188; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x198; unverified
    // Candidate +0x170 LogicCompressedString mapping; native type/order are unverified.
    this.ByteStream.writeOptionalByteArray(
      a.loginCompressedBytesBase64 ? Buffer.from(a.loginCompressedBytesBase64, 'base64') : null,
    );
    this.ByteStream.writeBoolean(false);
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x1b0; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x1c0; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x1d0; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x1e0; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x1f0; unverified
    this.ByteStream.writeRequiredString(''); // candidate native offset +0x200; unverified
    this.ByteStream.writeRequiredString(''); // candidate base-relative offset +0x90; unverified
    this.ByteStream.writeRequiredString(''); // candidate base-relative offset +0xa0; unverified
  }
};
