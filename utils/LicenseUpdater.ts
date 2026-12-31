// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// LicenseUpdater — download/extract the Nulls APK license block
// (APK Signing Block entry 0x544e3713) with HTTP Range requests, keep a small
// metadata cache in .runtime/license-meta.json and write client-license.bin
// atomically. Used by tools/update-license.js and by CLI login auto-refresh.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_MIRROR =
  'https://raw.githubusercontent.com/Patrick-9936/bs-apk-mirror/main/latest.json';
const LICENCE_ID = 0x544e3713;
const DEFAULT_TIMEOUT_MS = 15000;
const META_REL = '.runtime/license-meta.json';
const SCHEMA = 1;
const MIN_LICENCE_BYTES = 58;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const headHex = (buf) => buf.subarray(0, 8).toString('hex');
const nowIso = () => new Date().toISOString();

// Returns true when the block could be sent as a Nulls hello extra: at least
// 58 bytes and the uint16 at +56 declares a tail that fits into the file.
function validLicence(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MIN_LICENCE_BYTES) return false;
  const declared = buf.readUInt16LE(56);
  return declared <= buf.length - MIN_LICENCE_BYTES;
}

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

function parseMetaText(text) {
  try {
    const meta = JSON.parse(text);
    if (!meta || typeof meta !== 'object' || meta.schema !== SCHEMA) return null;
    if (!meta.licence || typeof meta.licence.sha256 !== 'string') return null;
    return meta;
  } catch {
    return null;
  }
}

function readMeta(metaPath) {
  try {
    return parseMetaText(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

// Local view of client-license.bin + cached metadata (never throws on missing/corrupt files).
function inspectLocal({ root = ROOT, out = 'client-license.bin', meta = META_REL } = {}) {
  const resolvedRoot = path.resolve(root);
  const outPath = path.resolve(resolvedRoot, out);
  const metaPath = path.resolve(resolvedRoot, meta);
  const relOut = path.relative(resolvedRoot, outPath).split(path.sep).join('/');
  let bytes = null;
  try {
    bytes = fs.readFileSync(outPath);
  } catch {}
  const metaObj = readMeta(metaPath);
  const digest = bytes ? sha256(bytes) : null;
  const matchesMeta = !!(
    bytes &&
    metaObj &&
    metaObj.licence.sha256 === digest &&
    metaObj.licence.size === bytes.length &&
    (!metaObj.licence.file || metaObj.licence.file === relOut)
  );
  return {
    root: resolvedRoot,
    outPath,
    metaPath,
    relOut,
    metaRel: path.relative(resolvedRoot, metaPath).split(path.sep).join('/'),
    exists: !!bytes,
    size: bytes ? bytes.length : 0,
    sha256: digest,
    head: bytes ? headHex(bytes) : null,
    valid: bytes ? validLicence(bytes) : false,
    meta: metaObj,
    matchesMeta,
  };
}

// Cached metadata describes exactly the block that is currently on disk.
function cachedFresh({ root = ROOT, out = 'client-license.bin' } = {}) {
  const local = inspectLocal({ root, out });
  return !!(local.valid && local.matchesMeta);
}

function timeoutError(timeoutMs, url) {
  const error = new Error(`timeout after ${timeoutMs} ms: ${url}`);
  error.code = 'ETIMEDOUT';
  return error;
}

async function request(url, init, { timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('fetch is not available');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    return await doFetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw timeoutError(timeoutMs, url);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// Follows 3xx manually so redirects from raw GitHub / release assets work the
// same with the built-in fetch and with a simple test mock.
async function fetchFollow(url, init, opts, maxRedirects = 5) {
  let current = String(url);
  for (let i = 0; i <= maxRedirects; i++) {
    const res = await request(current, { ...init, redirect: 'manual' }, opts);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location');
      if (!loc) return { res, url: current };
      try {
        await res.body?.cancel?.();
      } catch {}
      current = new URL(loc, current).toString();
      continue;
    }
    return { res, url: current };
  }
  throw new Error(`too many redirects: ${url}`);
}

async function rangeGet(url, start, end, opts) {
  const { res, url: finalUrl } = await fetchFollow(
    url,
    { headers: { Range: `bytes=${start}-${end}`, 'User-Agent': 'nulls-headless-client' } },
    opts,
  );
  if (res.status !== 206)
    throw new Error(`range request failed: HTTP ${res.status} (${finalUrl})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const expected = end - start + 1;
  if (buf.length !== expected) throw new Error(`short range read: ${buf.length}/${expected}`);
  return buf;
}

async function probeSize(url, opts) {
  try {
    const { res } = await fetchFollow(url, { method: 'HEAD' }, opts);
    const len = Number(res.headers?.get?.('content-length'));
    if (res.ok && Number.isFinite(len) && len > 0) return len;
  } catch {}
  const { res } = await fetchFollow(url, { headers: { Range: 'bytes=0-0' } }, opts);
  if (res.status !== 206) throw new Error(`size probe failed: HTTP ${res.status}`);
  const contentRange = res.headers?.get?.('content-range') || '';
  const match = /\/(\d+)\s*$/.exec(contentRange);
  try {
    await res.arrayBuffer?.();
  } catch {}
  if (!match) throw new Error('no content-length/content-range in APK response');
  return Number(match[1]);
}

function parseEocd(tail) {
  const eo = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (eo < 0) throw new Error('EOCD not found');
  const cdOff = tail.readUInt32LE(eo + 16);
  const cdSize = tail.readUInt32LE(eo + 12);
  return { cdOff, cdSize };
}

function parseLicence(blk) {
  const magic = blk.indexOf(Buffer.from('APK Sig Block 42', 'latin1'));
  if (magic < 0) throw new Error('APK Signing Block not found');
  if (magic < 8) throw new Error('APK Signing Block header truncated');
  const szLo = blk.readUInt32LE(magic - 8);
  const szHi = blk.readUInt32LE(magic - 4);
  const blockSize = szLo + szHi * 0x100000000;
  const pairsStart = magic + 16 - blockSize; // first pair (empirically verified)
  if (!Number.isSafeInteger(pairsStart) || pairsStart < 0 || pairsStart > magic) {
    throw new Error('APK Signing Block size out of range');
  }
  let pos = pairsStart;
  while (pos + 12 <= magic - 8) {
    const len = blk.readUInt32LE(pos) + blk.readUInt32LE(pos + 4) * 0x100000000;
    if (!(len >= 4) || pos + 8 + len > blk.length) break;
    const id = blk.readUInt32LE(pos + 8);
    if (id === LICENCE_ID) return Buffer.from(blk.subarray(pos + 12, pos + 8 + len));
    pos += 8 + len;
  }
  throw new Error('0x544e3713 licence entry not found in signing block');
}

async function fetchLicence(apkUrl, knownSize = null, opts: Record<string, any> = {}) {
  let size = Number(knownSize);
  if (!Number.isFinite(size) || size <= 0) size = await probeSize(apkUrl, opts);
  const tailLen = Math.min(size, 65536);
  let tail;
  try {
    tail = await rangeGet(apkUrl, size - tailLen, size - 1, opts);
  } catch (error) {
    // Mirror metadata may be stale; re-probe the real length once.
    if (!knownSize) throw error;
    size = await probeSize(apkUrl, opts);
    tail = await rangeGet(apkUrl, size - Math.min(size, 65536), size - 1, opts);
  }
  const { cdOff } = parseEocd(tail);
  if (!Number.isFinite(cdOff) || cdOff <= 16) throw new Error(`invalid central directory offset: ${cdOff}`);
  let lastError = null;
  // Signing block sits right before the central directory and is wrapped by the
  // footer (size + magic). 16 KB covers usual padding; grow if parse fails.
  for (const spanLimit of [16384, 65536, 262144]) {
    const span = Math.min(cdOff, spanLimit);
    try {
      const blk = await rangeGet(apkUrl, cdOff - span + 4, cdOff + 4, opts);
      return { licence: parseLicence(blk), size, cdOff, span };
    } catch (error) {
      lastError = error;
      if (spanLimit >= cdOff) break;
    }
  }
  throw lastError;
}

async function resolveMirror(mirrorUrl, opts) {
  const { res, url } = await fetchFollow(mirrorUrl, {}, opts);
  if (!res.ok) throw new Error(`mirror ${mirrorUrl}: HTTP ${res.status}`);
  let meta;
  try {
    meta = await res.json();
  } catch (error) {
    throw new Error(`mirror ${mirrorUrl}: invalid JSON (${error.message})`);
  }
  if (!meta || typeof meta !== 'object') throw new Error(`mirror ${mirrorUrl}: unexpected payload`);
  const canonical = meta.file
    ? `https://github.com/Patrick-9936/bs-apk-mirror/releases/download/v${meta.version}/${meta.file}`
    : null;
  const primary = meta.release_url || meta.apk_url || canonical;
  if (!primary) throw new Error(`mirror ${url}: no release_url/file in latest.json`);
  return {
    version: meta.version ?? null,
    build: meta.build ?? null,
    sha256: typeof meta.sha256 === 'string' ? meta.sha256.toLowerCase() : null,
    size: Number(meta.size) > 0 ? Number(meta.size) : null,
    file: meta.file ?? null,
    url: primary,
    fallbackUrl: canonical && canonical !== primary ? canonical : null,
    licenseUrl: typeof meta.license_url === 'string' && /^https?:\/\//.test(meta.license_url)
      ? meta.license_url
      : null,
    licenseSha256:
      typeof meta.license_sha256 === 'string' ? meta.license_sha256.toLowerCase() : null,
    licenseSize: Number(meta.license_size) > 0 ? Number(meta.license_size) : null,
    mirrorUrl: url,
  };
}

function metaDescription(meta) {
  return meta ? [meta.version, meta.build].filter(Boolean).join('/') || 'mirror' : 'url';
}

// Main entry point. Returns a report object; network/extract errors are returned
// as { ok: false, status: 'offline' | 'error', error } instead of thrown.
async function update(options: Record<string, any> = {}) {
  const root = path.resolve(options.root || ROOT);
  const out = options.out || 'client-license.bin';
  const timeoutMs =
    Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const opts = { timeoutMs, fetchImpl: options.fetchImpl };
  const startedAt = Date.now();
  const local = inspectLocal({ root, out });
  const base = {
    root,
    file: local.relOut,
    metaFile: local.metaRel,
    previous: { exists: local.exists, size: local.size, head: local.head, sha256: local.sha256, valid: local.valid },
    cached: !!local.matchesMeta,
  };

  let mirror = null;
  let apkUrl = options.apkUrl || null;
  const source = apkUrl ? 'url' : 'mirror';
  if (!apkUrl) {
    const mirrorUrl = options.mirror || DEFAULT_MIRROR;
    try {
      mirror = await resolveMirror(mirrorUrl, opts);
      apkUrl = mirror.url;
    } catch (error) {
      return {
        ...base,
        ok: false,
        status: 'offline',
        reason: 'mirror-unreachable',
        error: error.message,
        stale: local.valid ? !local.matchesMeta : true,
        cachedFresh: !!(local.valid && local.matchesMeta),
        changed: false,
        wrote: false,
        mirror: null,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  const mirrorInfo = mirror
    ? {
        version: mirror.version,
        build: mirror.build,
        sha256: mirror.sha256,
        size: mirror.size,
        url: mirror.mirrorUrl,
      }
    : null;

  // Fast path: latest.json sha equals the cached APK sha and client-license.bin
  // still matches the cached licence hash -> no APK range requests at all.
  const cacheFresh = !!(
    mirror &&
    local.valid &&
    local.matchesMeta &&
    mirror.sha256 &&
    local.meta.apk &&
    local.meta.apk.sha256 === mirror.sha256 &&
    (!mirror.size || !local.meta.apk.size || Number(local.meta.apk.size) === mirror.size)
  );
  if (cacheFresh && !options.force) {
    const result = {
      ...base,
      ok: true,
      status: 'fresh',
      source,
      stale: false,
      changed: false,
      wrote: false,
      skippedNetwork: true,
      cached: true,
      mirror: mirrorInfo,
      apk: apkUrl,
      licence_size: local.size,
      licence_head: local.head,
      licence_sha256: local.sha256,
      durationMs: Date.now() - startedAt,
    };
    if (options.write || options.touchMeta) {
      result.metaWritten = touchCheckedAt(local, mirrorInfo, apkUrl, result);
    }
    return result;
  }

  let extracted;
  // Preferred cheap path: mirror publishes the extracted 696-byte licence
  // sidecar (raw GitHub). 696 bytes instead of a range read of the 1.36 GB APK.
  if (!options.apkUrl && mirror?.licenseUrl) {
    try {
      const { res } = await fetchFollow(
        mirror.licenseUrl,
        { headers: { 'User-Agent': 'nulls-headless-client' } },
        opts,
      );
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        const maxSidecar = mirror.licenseSize && mirror.licenseSize > 0 ? mirror.licenseSize : 8192;
        const digestOk = !mirror.licenseSha256 || mirror.licenseSha256 === sha256(buf);
        if (validLicence(buf) && buf.length <= maxSidecar && digestOk)
          extracted = { licence: buf, size: mirror.size, cdOff: null, sidecar: true };
      }
    } catch {}
  }
  if (!extracted) {
    try {
      const candidates = [apkUrl];
      if (mirror?.fallbackUrl) candidates.push(mirror.fallbackUrl);
      let lastError = null;
      for (const candidate of candidates) {
        try {
          extracted = await fetchLicence(candidate, mirror?.size ?? null, opts);
          apkUrl = candidate;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!extracted) throw lastError;
    } catch (error) {
      return {
        ...base,
        ok: false,
        status: 'error',
        reason: 'apk-fetch-failed',
        error: error.message,
        stale: local.valid ? !local.matchesMeta : true,
        changed: false,
        wrote: false,
        mirror: mirrorInfo,
        apk: apkUrl,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  const licence = extracted.licence;
  if (!validLicence(licence)) {
    return {
      ...base,
      ok: false,
      status: 'error',
      reason: 'licence-invalid',
      error: `extracted licence block is invalid (${licence.length} B)`,
      stale: local.valid ? !local.matchesMeta : true,
      changed: false,
      wrote: false,
      mirror: mirrorInfo,
      apk: apkUrl,
      durationMs: Date.now() - startedAt,
    };
  }

  const digest = sha256(licence);
  const head = headHex(licence);
  const changed = !local.exists || local.sha256 !== digest || local.size !== licence.length;
  const shouldWrite = !!options.write && changed;
  if (shouldWrite) {
    try {
      atomicWrite(local.outPath, licence);
    } catch (error) {
      return {
        ...base,
        ok: false,
        status: 'error',
        reason: 'write-failed',
        error: error.message,
        stale: true,
        changed: true,
        wrote: false,
        mirror: mirrorInfo,
        apk: apkUrl,
        licence_size: licence.length,
        licence_head: head,
        licence_sha256: digest,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  const result = {
    ...base,
    ok: true,
    status: changed ? (shouldWrite ? 'updated' : 'available') : 'fresh',
    source,
    stale: changed,
    changed,
    wrote: shouldWrite,
    skippedNetwork: false,
    cached: false,
    mirror: mirrorInfo,
    apk: apkUrl,
    apk_size: extracted.size,
    cd_offset: extracted.cdOff,
    licence_size: licence.length,
    licence_head: head,
    licence_sha256: digest,
    durationMs: Date.now() - startedAt,
  };

  // Record metadata only when disk matches the extracted block (after write or
  // when it was already identical). Dry runs that found a new block leave the
  // old cache untouched so the next --if-stale call still knows we are stale.
  if (!changed || shouldWrite) {
    const previousMeta = local.matchesMeta ? local.meta : null;
    const meta = {
      schema: SCHEMA,
      updatedAt: changed && shouldWrite ? nowIso() : previousMeta?.updatedAt || nowIso(),
      checkedAt: nowIso(),
      mirror: mirror
        ? {
            url: mirror.mirrorUrl,
            version: mirror.version,
            build: mirror.build,
            sha256: mirror.sha256,
            size: mirror.size,
          }
        : null,
      apk: {
        url: apkUrl,
        size: extracted.size,
        version: mirror?.version ?? null,
        build: mirror?.build ?? null,
        sha256: mirror?.sha256 ?? (typeof options.sha256 === 'string' ? options.sha256.toLowerCase() : null),
      },
      licence: { file: local.relOut, size: licence.length, head, sha256: digest },
    };
    try {
      const text = JSON.stringify(meta, null, 2) + '\n';
      const oldText = fs.existsSync(local.metaPath) ? fs.readFileSync(local.metaPath, 'utf8') : null;
      if (oldText !== text) atomicWrite(local.metaPath, text);
      result.metaWritten = oldText !== text;
    } catch (error) {
      result.metaWritten = false;
      result.metaError = error.message;
    }
  }
  result.durationMs = Date.now() - startedAt;
  return result;
}

// Refreshes checkedAt in an existing fresh cache without counting as a write of client-license.bin.
function touchCheckedAt(local, mirrorInfo, apkUrl, result) {
  if (!local.meta) return false;
  const meta = {
    ...local.meta,
    checkedAt: nowIso(),
    mirror: mirrorInfo
      ? {
          url: mirrorInfo.url,
          version: mirrorInfo.version,
          build: mirrorInfo.build,
          sha256: mirrorInfo.sha256,
          size: mirrorInfo.size,
        }
      : local.meta.mirror || null,
    apk: { ...(local.meta.apk || {}), url: apkUrl },
  };
  try {
    const text = JSON.stringify(meta, null, 2) + '\n';
    const oldText = fs.existsSync(local.metaPath) ? fs.readFileSync(local.metaPath, 'utf8') : null;
    if (oldText === text) return false;
    atomicWrite(local.metaPath, text);
    result.metaWritten = true;
    return true;
  } catch (error) {
    result.metaError = error.message;
    return false;
  }
}

module.exports = {
  ROOT,
  DEFAULT_MIRROR,
  LICENCE_ID,
  META_REL,
  DEFAULT_TIMEOUT_MS,
  sha256,
  validLicence,
  atomicWrite,
  inspectLocal,
  cachedFresh,
  parseMetaText,
  parseEocd,
  parseLicence,
  fetchLicence,
  resolveMirror,
  update,
  metaDescription,
};
