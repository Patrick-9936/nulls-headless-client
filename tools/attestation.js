'use strict';

// Port of nexus.protocol.NexusAttestation / protocol.a from the supplied aaa.zip.
// The APK transforms four 64-bit values in a 32-byte buffer.
const { createHmac, randomBytes } = require('node:crypto');
const ASSET_IDENTITY = Buffer.from(
    'f9e4fcc1433e0696443544f0a12919f30461f91a42730de9a1d982a033e95154', 'hex');
const MULTIPLIER = 1027n;
const signed = value => BigInt.asIntN(64, value);

function normalizeChallenge(challenge) {
    if (!Buffer.isBuffer(challenge) && !(challenge instanceof Uint8Array))
        throw new TypeError('Attestation challenge must be a Buffer or Uint8Array');
    const bytes = Buffer.from(challenge);
    if (bytes.length === 32) return bytes;
    if (bytes.length === 64) {
        const hex = bytes.toString('ascii');
        // Validate original bytes too: ASCII conversion masks the high bit.
        if ([...bytes].every(b => b < 128) && /^[0-9a-fA-F]{64}$/.test(hex))
            return Buffer.from(hex, 'hex');
    }
    throw new RangeError('Attestation requires 32 raw bytes or 64 ASCII hexadecimal bytes');
}

function encodeResponse(challenge, options = {}) {
    const request = normalizeChallenge(challenge);
    const nonce = options.nonce === undefined ? randomBytes(8) : Buffer.from(options.nonce);
    const identity = options.assetIdentity === undefined ? ASSET_IDENTITY : Buffer.from(options.assetIdentity);
    const timestamp = options.timestamp === undefined ? BigInt(Math.floor(Date.now() / 1000)) : BigInt(options.timestamp);
    if (nonce.length !== 8 || identity.length !== 32)
        throw new RangeError('Attestation nonce must be 8 bytes and asset identity 32 bytes');
    if (timestamp < 0n || timestamp > 0x7fffffffffffffffn)
        throw new RangeError('Attestation timestamp must fit a nonnegative signed 64-bit integer');

    const transformed = Buffer.alloc(32);
    let previous = 0n;
    for (let offset = 0; offset < 32; offset += 8) {
        const current = request.readBigInt64LE(offset);
        transformed.writeBigInt64LE(signed(current - previous * MULTIPLIER), offset);
        previous = current;
    }
    const mac = createHmac('sha256', transformed).update(identity).digest();
    const payload = Buffer.alloc(72);
    payload.writeBigInt64LE(timestamp, 0);
    transformed.copy(payload, 8);
    mac.copy(payload, 40);

    const response = Buffer.alloc(80);
    nonce.copy(response);
    previous = nonce.readBigInt64LE();
    for (let offset = 0; offset < payload.length; offset += 8) {
        previous = signed(previous * MULTIPLIER + payload.readBigInt64LE(offset));
        response.writeBigInt64LE(previous, offset + 8);
    }
    return response;
}

function prepareLogin(client, challenge) {
    if (!client || typeof client.sendLogin !== 'function')
        throw new TypeError('Attestation requires a client with sendLogin()');
    return client.sendLogin(challenge, encodeResponse(challenge), 'nexus-apk-port');
}

module.exports = { prepareLogin, encodeResponse, normalizeChallenge };
