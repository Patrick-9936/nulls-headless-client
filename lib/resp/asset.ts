'use strict';
export {};

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const ASSET_FILE = path.join(__dirname, 'script.bin');
const DYNAMIC_ASSET_FILE = path.join(__dirname, 'script.dynamic.bin');
const MAGIC = Buffer.from([0x4e, 0x52, 0x58, 0x31]);
const HEADER_SIZE = 16;
let cached = null;

function decodeAssetBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER_SIZE + 2) throw new Error('asset too short');
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('bad asset magic');
  if (buf[4] !== 1) throw new Error(`unsupported asset version ${buf[4]}`);
  if (buf[5] !== 1) throw new Error(`unsupported asset compression ${buf[5]}`);
  const declared = buf.readUInt32BE(8);
  const check = buf.subarray(12, 16);
  const inflated = zlib.inflateSync(buf.subarray(HEADER_SIZE));
  if (inflated.length !== declared) throw new Error('asset length mismatch');
  const digest = crypto.createHash('sha256').update(inflated).digest();
  if (!digest.subarray(0, 4).equals(check)) throw new Error('asset checksum mismatch');
  const dat = JSON.parse(inflated.toString('utf8'));
  const data = dat.d;
  if (!data || typeof data !== 'object') throw new Error('asset data missing');
  data.builtin = dat.b;
  data.opc = dat.o;
  return {
    sourceHash: dat.h,
    raw: dat.r ? Buffer.from(dat.r, 'base64') : null,
    data,
    aotSource: dat.a || null,
    fastSource: dat.f || null,
    aotHash: dat.ah || null,
  };
}

function loadAsset(file = ASSET_FILE) {
  if (file === ASSET_FILE && cached) return cached;
  const asset = decodeAssetBuffer(fs.readFileSync(file));
  if (file === ASSET_FILE) cached = asset;
  return asset;
}

// Load a rebuilt asset (script.dynamic.bin) only when it carries an AOT source for expectedHash.
// Returns null when the file is absent or belongs to a different script.
function loadDynamicAsset(expectedHash = null, file = DYNAMIC_ASSET_FILE) {
  if (typeof expectedHash === 'object' && expectedHash !== null) {
    file = expectedHash.file || DYNAMIC_ASSET_FILE;
    expectedHash = expectedHash.hash || null;
  }
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  const asset = decodeAssetBuffer(buf);
  if (!asset.aotSource || asset.aotHash !== asset.sourceHash) return null;
  if (expectedHash && asset.sourceHash !== expectedHash) return null;
  return asset;
}

function encodeAssetBuffer({
  sourceHash,
  raw = null,
  data,
  builtin,
  opc,
  aotSource = null,
  fastSource = null,
  aotHash = null,
}) {
  if (!/^[0-9a-f]{64}$/.test(String(sourceHash || ''))) throw new Error('sourceHash must be 64 hex chars');
  const storedData: Record<string, any> = {};
  for (const key of Object.keys(data)) {
    if (key === 'builtin' || key === 'opc' || key === 'sourceHash') continue;
    storedData[key] = data[key];
  }
  const dat = {
    v: 1,
    h: sourceHash,
    r: raw ? Buffer.from(raw).toString('base64') : null,
    d: storedData,
    b: builtin,
    o: opc,
    a: aotSource,
    f: fastSource,
    ah: aotHash,
  };
  const inflated = Buffer.from(JSON.stringify(dat), 'utf8');
  const compressed = zlib.deflateSync(inflated, { level: 9 });
  const header = Buffer.alloc(HEADER_SIZE);
  MAGIC.copy(header, 0);
  header[4] = 1;
  header[5] = 1;
  header.writeUInt32BE(inflated.length, 8);
  crypto.createHash('sha256').update(inflated).digest().copy(header, 12, 0, 4);
  return Buffer.concat([header, compressed]);
}

module.exports = { ASSET_FILE, DYNAMIC_ASSET_FILE, loadAsset, loadDynamicAsset, decodeAssetBuffer, encodeAssetBuffer };
