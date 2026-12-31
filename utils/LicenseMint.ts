'use strict';
export {};
// LicenseMint — per-client Nulls APK licence minting.
//
// Null's APK Signing Block entry 0x544e3713 is a small self-describing blob:
//   [0 .. 55]              56 opaque bytes (random per APK download)
//   [56 .. 57]             uint16LE len1
//   [58 .. 58+len1-1]      len1 opaque bytes
//   [58+len1 .. 59+len1]   uint16LE len2
//   [60+len1 .. end]       len2 opaque bytes
// total = 60 + len1 + len2 (70.877: len1=195, len2=441, 696 bytes).
//
// bs-apk-mirror and nb-fresh publish the same APK file name, size and build,
// but every download of https://dnull.xyz/latest_bs has a different SHA-256:
// comparing signing blocks of three downloads showed only the two length fields
// are equal — all 692 opaque bytes differ. The server therefore accepts a fresh
// blob with the same layout; minting flips bytes only inside opaque ranges,
// never touching the two length fields, so every client can present its own
// blob instead of the shared one.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const HEADER_LEN = 58;
const MIN_LAYOUT_LEN = 60;
const LICENCE_ID = 0x544e3713;
const SIG_BLOCK_MAGIC = 'APK Sig Block 42';
const MAX_SIGNING_BLOCK = 16 * 1024 * 1024;
const LICENSE_DIR_REL = '.runtime/licenses';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const headHex = (buf) => buf.subarray(0, 8).toString('hex');

function atomicWrite(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, bytes, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw error;
  }
}

// Parses the observed licence layout. Throws on blobs it does not understand
// (minting refuses to guess; callers fall back to the shared licence).
function parseLayout(buf) {
  if (!Buffer.isBuffer(buf)) throw new Error('license must be a Buffer');
  if (buf.length < MIN_LAYOUT_LEN) throw new Error(`license too short (${buf.length} B)`);
  const len1 = buf.readUInt16LE(56);
  const offset1 = HEADER_LEN;
  const offset2 = offset1 + len1;
  if (offset2 + 2 > buf.length) throw new Error('len1 points past the end of the file');
  const len2 = buf.readUInt16LE(offset2);
  const payload2Offset = offset2 + 2;
  const expected = payload2Offset + len2;
  if (expected !== buf.length) {
    throw new Error(`unsupported license layout: len1=${len1} len2=${len2} total=${buf.length} (expected ${expected})`);
  }
  const opaque = [
    { start: 0, end: 56 },
    { start: 58, end: 58 + len1 },
    { start: payload2Offset, end: buf.length },
  ].filter((range) => range.end > range.start);
  const opaqueTotal = opaque.reduce((sum, range) => sum + (range.end - range.start), 0);
  return {
    total: buf.length,
    headerLength: HEADER_LEN,
    len1,
    len2,
    len1Offset: 56,
    len2Offset: offset2,
    payload2Offset,
    opaque,
    opaqueTotal,
  };
}

function isSupported(buf) {
  try {
    parseLayout(buf);
    return true;
  } catch {
    return false;
  }
}

function mapOpaquePosition(layout, index) {
  let rest = index;
  for (const range of layout.opaque) {
    const size = range.end - range.start;
    if (rest < size) return range.start + rest;
    rest -= size;
  }
  throw new Error('opaque position out of range');
}

function seedToKey(seed) {
  const bytes = Buffer.isBuffer(seed) ? seed : Buffer.from(String(seed), 'utf8');
  if (!bytes.length) throw new Error('seed is empty');
  return crypto.createHash('sha256').update(bytes).digest();
}

// Deterministic positions + XOR masks in opaque ranges. Never returns the same
// position twice, so `bytes` flips always change exactly `bytes` bytes.
function planFlips(layout, key, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error('bytes must be an integer >= 1');
  if (count > layout.opaqueTotal) throw new Error(`bytes must be <= ${layout.opaqueTotal} (opaque payload size)`);
  const used = new Set();
  const flips = [];
  let counter = 0;
  while (flips.length < count) {
    const counterBuf = Buffer.alloc(4);
    counterBuf.writeUInt32BE(counter++ >>> 0, 0);
    const digest = crypto.createHmac('sha256', key).update(counterBuf).digest();
    const position = mapOpaquePosition(layout, digest.readUInt32BE(0) % layout.opaqueTotal);
    if (used.has(position)) continue;
    used.add(position);
    const mask = (digest[4] % 255) + 1;
    flips.push({ position, mask });
  }
  return flips;
}

// Returns a new Buffer with the same layout/length fields and `bytes` opaque
// bytes XORed. Same base + seed + bytes => identical output.
function mint(baseBuf: Buffer, { seed, bytes = 1 }: { seed?: Buffer | string | null; bytes?: number } = {}) {
  const layout = parseLayout(baseBuf);
  const key = seedToKey(seed);
  const out = Buffer.from(baseBuf);
  const flips = planFlips(layout, key, bytes);
  for (const { position, mask } of flips) out[position] ^= mask;
  // Safety: length fields must stay untouched and layout must still parse.
  if (out.readUInt16LE(56) !== baseBuf.readUInt16LE(56)) throw new Error('len1 clobbered while minting');
  if (out.readUInt16LE(layout.len2Offset) !== baseBuf.readUInt16LE(layout.len2Offset))
    throw new Error('len2 clobbered while minting');
  parseLayout(out);
  return { buffer: out, layout, flips };
}

function normalizeBytes(value, layout) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error('bytes must be an integer >= 1');
  if (n > layout.opaqueTotal) throw new Error(`bytes must be <= ${layout.opaqueTotal}`);
  return n;
}

function deterministicSeed(baseBuf) {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(`nulls-license-deterministic-v1|${sha256(baseBuf)}`, 'utf8'))
    .digest();
}

function deriveIndexedSeed(seed, index, count) {
  if (count === 1) return seed;
  const bytes = Buffer.isBuffer(seed) ? seed : Buffer.from(String(seed), 'utf8');
  return crypto
    .createHash('sha256')
    .update(Buffer.concat([bytes, Buffer.from(`|${index}`, 'utf8')]))
    .digest();
}

function accountIdentity(root, accountPath, account) {
  const resolvedRoot = path.resolve(root);
  const resolvedAccount = path.resolve(accountPath);
  const rel = path.relative(resolvedRoot, resolvedAccount).split(path.sep).join('/');
  const a = account || {};
  return [
    rel,
    Number(a.hi) || 0,
    Number(a.lo) || 0,
    typeof a.deviceId === 'string' ? a.deviceId : '',
    typeof a.openDeviceId === 'string' ? a.openDeviceId : '',
    typeof a.androidId === 'string' ? a.androidId : '',
  ].join('|');
}

function accountKeyFor(root, accountPath, account) {
  const identity = accountIdentity(root, accountPath, account);
  return crypto
    .createHash('sha256')
    .update(Buffer.from(`nulls-license-account-v1|${identity}`, 'utf8'))
    .digest('hex')
    .slice(0, 24);
}

function readAccountFile(accountPath) {
  try {
    return JSON.parse(fs.readFileSync(accountPath, 'utf8'));
  } catch {
    return {};
  }
}

function accountSeedHex(accountKey, baseSha256, bytes) {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(`nulls-license-mint-v1|${accountKey}|${baseSha256}|${bytes}`, 'utf8'))
    .digest('hex');
}

// Deterministically derives a per-account licence from the base blob and stores
// it in .runtime/licenses/<account-key>.bin. Reuses the file when the expected
// bytes are already on disk; regenerates when the base blob or bytes change.
function mintForAccount({
  root = ROOT,
  basePath = 'client-license.bin',
  accountPath,
  account = null,
  bytes = 1,
  dryRun = false,
}: {
  root?: string;
  basePath?: string;
  accountPath?: string;
  account?: any;
  bytes?: number;
  dryRun?: boolean;
} = {}) {
  if (!accountPath) throw new Error('accountPath is required');
  const resolvedRoot = path.resolve(root);
  const baseFile = path.isAbsolute(basePath) ? basePath : path.resolve(resolvedRoot, basePath);
  const base = fs.readFileSync(baseFile);
  const layout = parseLayout(base);
  const count = normalizeBytes(bytes, layout);
  const accountObj = account || readAccountFile(accountPath);
  const accountKey = accountKeyFor(resolvedRoot, accountPath, accountObj);
  const baseDigest = sha256(base);
  const seedHex = accountSeedHex(accountKey, baseDigest, count);
  const minted = mint(base, { seed: Buffer.from(seedHex, 'hex'), bytes: count });
  const relFile = `${LICENSE_DIR_REL}/${accountKey}.bin`;
  const outFile = path.join(resolvedRoot, relFile);
  let existing = null;
  try {
    existing = fs.readFileSync(outFile);
  } catch {}
  const reused = !!existing && existing.equals(minted.buffer);
  const wrote = !reused && !dryRun;
  if (wrote) atomicWrite(outFile, minted.buffer);
  return {
    ok: true,
    file: outFile,
    rel: relFile.split(path.sep).join('/'),
    account: path.relative(resolvedRoot, path.resolve(accountPath)).split(path.sep).join('/'),
    accountKey,
    bytes: count,
    seed: seedHex,
    layout: {
      total: layout.total,
      len1: layout.len1,
      len2: layout.len2,
      opaqueTotal: layout.opaqueTotal,
    },
    base: {
      file: baseFile,
      size: base.length,
      head: headHex(base),
      sha256: baseDigest,
    },
    minted: {
      size: minted.buffer.length,
      head: headHex(minted.buffer),
      sha256: sha256(minted.buffer),
    },
    reused,
    wrote,
    dryRun: !!dryRun,
  };
}

// --- APK signing block support ------------------------------------------------

function locateLicenceInApk(file, { writable = false } = {}) {
  const fd = fs.openSync(file, writable ? 'r+' : 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    const eo = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (eo < 0 || eo + 22 > tail.length) throw new Error('APK EOCD not found');
    let cdOff = tail.readUInt32LE(eo + 16);
    if (cdOff === 0xffffffff) {
      const z = tail.lastIndexOf(Buffer.from('PK\x06\x06', 'latin1'));
      if (z < 0 || z + 56 > tail.length) throw new Error('zip64 EOCD not found');
      const lo = tail.readUInt32LE(z + 48);
      const hi = tail.readUInt32LE(z + 52);
      cdOff = lo + hi * 0x100000000;
    }
    if (!Number.isFinite(cdOff) || cdOff < 24 || cdOff > size) throw new Error('APK central directory offset invalid');
    const footer = Buffer.alloc(24);
    fs.readSync(fd, footer, 0, 24, cdOff - 24);
    if (footer.subarray(8, 24).toString('latin1') !== SIG_BLOCK_MAGIC) throw new Error('APK signing block not found');
    const blockSize = Number(footer.readBigUInt64LE(0));
    if (!Number.isSafeInteger(blockSize) || blockSize < 24 || blockSize > MAX_SIGNING_BLOCK)
      throw new Error('APK signing block size out of range');
    const start = cdOff - blockSize - 8;
    if (start < 0) throw new Error('APK signing block starts before file');
    const block = Buffer.alloc(blockSize + 8);
    fs.readSync(fd, block, 0, block.length, start);
    if (block.readBigUInt64LE(0) !== BigInt(blockSize)) throw new Error('APK signing block header sizes differ');
    let off = 8;
    const end = block.length - 24;
    while (off + 8 <= end) {
      const pairLen = Number(block.readBigUInt64LE(off));
      off += 8;
      if (pairLen < 4 || pairLen > end - off) throw new Error('APK signing block entry size invalid');
      const id = block.readUInt32LE(off);
      if (id === LICENCE_ID) {
        const valueStart = off + 4;
        const valueLen = pairLen - 4;
        return {
          fd,
          size,
          cdOff,
          blockStart: start,
          blockSize,
          valueOffset: start + valueStart,
          value: Buffer.from(block.subarray(valueStart, valueStart + valueLen)),
        };
      }
      off += pairLen;
    }
    throw new Error('Nulls licence entry 0x544e3713 not found in APK signing block');
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

// Mutates the licence opaque bytes inside an APK signing block in place.
// Only the signing block window is read/written; the 1+ GB APK is not hashed
// unless sha256: true is requested.
function mintApk({ apkPath, bytes = 1, seed = null, deterministic = false, dryRun = false, sha256: wantSha = false }: Record<string, any> = {}) {
  if (!apkPath) throw new Error('apkPath is required');
  const resolved = path.resolve(apkPath);
  const found = locateLicenceInApk(resolved, { writable: !dryRun });
  try {
    const base = found.value;
    const layout = parseLayout(base);
    const count = normalizeBytes(bytes, layout);
    const baseDigest = sha256(base);
    let seedBytes;
    let seedHex;
    if (seed !== null && seed !== undefined) {
      seedBytes = Buffer.isBuffer(seed) ? seed : Buffer.from(String(seed), 'hex');
      if (!seedBytes.length) throw new Error('seed is empty');
      seedHex = Buffer.from(seedBytes).toString('hex');
    } else if (deterministic) {
      seedBytes = deterministicSeed(base);
      seedHex = seedBytes.toString('hex');
    } else {
      seedBytes = crypto.randomBytes(16);
      seedHex = seedBytes.toString('hex');
    }
    const minted = mint(base, { seed: seedBytes, bytes: count });
    const changed = [];
    for (let i = 0; i < base.length; i++) if (base[i] !== minted.buffer[i]) changed.push(i);
    if (!dryRun && changed.length) {
      for (const i of changed) fs.writeSync(found.fd, minted.buffer, i, 1, found.valueOffset + i);
    }
    let apkSha256 = null;
    if (wantSha) {
      const hash = crypto.createHash('sha256');
      const chunk = Buffer.alloc(1 << 20);
      const readFd = fs.openSync(resolved, 'r');
      try {
        let pos = 0;
        while (pos < found.size) {
          const n = fs.readSync(readFd, chunk, 0, Math.min(chunk.length, found.size - pos), pos);
          if (!n) break;
          hash.update(chunk.subarray(0, n));
          pos += n;
        }
      } finally {
        fs.closeSync(readFd);
      }
      apkSha256 = hash.digest('hex');
    }
    return {
      ok: true,
      apk: resolved,
      apkSize: found.size,
      apkSha256,
      dryRun: !!dryRun,
      written: !dryRun && changed.length > 0,
      bytes: count,
      changedBytes: changed.length,
      seed: seedHex,
      block: { offset: found.blockStart, size: found.blockSize + 8, cdOffset: found.cdOff },
      licence: {
        offset: found.valueOffset,
        size: base.length,
        len1: layout.len1,
        len2: layout.len2,
        before: { head: headHex(base), sha256: baseDigest },
        after: { head: headHex(minted.buffer), sha256: sha256(minted.buffer) },
      },
    };
  } finally {
    fs.closeSync(found.fd);
  }
}

module.exports = {
  ROOT,
  HEADER_LEN,
  MIN_LAYOUT_LEN,
  LICENCE_ID,
  LICENSE_DIR_REL,
  sha256,
  headHex,
  atomicWrite,
  parseLayout,
  isSupported,
  planFlips,
  mint,
  deterministicSeed,
  deriveIndexedSeed,
  accountIdentity,
  accountKeyFor,
  accountSeedHex,
  mintForAccount,
  locateLicenceInApk,
  mintApk,
};
