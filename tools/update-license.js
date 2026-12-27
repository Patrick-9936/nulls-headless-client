#!/usr/bin/env node
'use strict';
// update-license.js — refresh client-license.bin from the latest Nulls Brawl APK
// without downloading the whole 1.36 GB file.
//
// The licence is a custom APK Signing Block entry (id 0x544e3713) stored right
// before the ZIP central directory. We read only the ZIP tail (EOCD) and a small
// window around the central-directory offset with HTTP Range requests, parse the
// signing block and pull the entry out.
//
// Usage:
//   node tools/update-license.js                 # check mirror, report, no write
//   node tools/update-license.js --write         # write client-license.bin
//   node tools/update-license.js --url URL       # direct APK URL
//   node tools/update-license.js --json          # machine-readable output

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_MIRROR =
  'https://raw.githubusercontent.com/Patrick-9936/bs-apk-mirror/main/latest.json';
const LICENCE_ID = 0x544e3713;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
const hasFlag = (name) => process.argv.includes(name);

async function directUrl(url) {
  let cur = url;
  for (let i = 0; i < 5; i++) {
    const res = await fetch(cur, { method: 'HEAD', redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) break;
      cur = new URL(loc, cur).toString();
      continue;
    }
    break;
  }
  return cur;
}

async function rangeGet(url, start, end) {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (res.status !== 206) throw new Error(`range request failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const expected = end - start + 1;
  if (buf.length !== expected) throw new Error(`short range read: ${buf.length}/${expected}`);
  return buf;
}

async function headSize(url) {
  const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
  if (!res.ok) throw new Error(`HEAD failed: HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length'));
  if (!Number.isFinite(len) || len <= 0) throw new Error('no content-length');
  return len;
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
  const szLo = blk.readUInt32LE(magic - 8);
  const szHi = blk.readUInt32LE(magic - 4);
  const blockSize = szLo + szHi * 0x100000000;
  const pairsStart = magic + 16 - blockSize; // first pair (empirically verified)
  let pos = pairsStart;
  while (pos + 12 <= magic + 16 - 24) {
    const len = blk.readUInt32LE(pos) + blk.readUInt32LE(pos + 4) * 0x100000000;
    if (!(len >= 4) || pos + 8 + len > blk.length) break;
    const id = blk.readUInt32LE(pos + 8);
    if (id === LICENCE_ID) return Buffer.from(blk.subarray(pos + 12, pos + 8 + len));
    pos += 8 + len;
  }
  throw new Error('0x544e3713 licence entry not found in signing block');
}

async function resolveApk(urlOverride) {
  if (urlOverride) return { url: urlOverride, source: 'arg' };
  const mirror = arg('--mirror', DEFAULT_MIRROR);
  const res = await fetch(mirror);
  if (!res.ok) throw new Error(`mirror ${mirror}: HTTP ${res.status}`);
  const meta = await res.json();
  const url =
    meta.release_url ||
    `https://github.com/Patrick-9936/bs-apk-mirror/releases/download/v${meta.version}/${meta.file}`;
  return { url, meta };
}

async function fetchLicence(apkUrl, knownSize = null) {
  apkUrl = await directUrl(apkUrl);
  let size = null;
  try {
    size = await headSize(apkUrl);
  } catch (e) {
    if (!knownSize) throw e;
    size = Number(knownSize);
  }
  const tailLen = Math.min(size, 65536);
  const tail = await rangeGet(apkUrl, size - tailLen, size - 1);
  const { cdOff } = parseEocd(tail);
  // Signing block sits right before the central directory and is wrapped by the
  // footer (size + magic). 8 KB covers the usual padding; grow if needed.
  const span = Math.min(cdOff, 16384);
  const blk = await rangeGet(apkUrl, cdOff - span + 4, cdOff + 4);
  return { licence: parseLicence(blk), size, cdOff };
}

(async () => {
  const { url, meta } = await resolveApk(arg('--url'));
  const { licence, size, cdOff } = await fetchLicence(url, meta && meta.size);
  const outPath = path.resolve(ROOT, arg('--out', 'client-license.bin'));
  const head = licence.subarray(0, 8).toString('hex');
  const prev = fs.existsSync(outPath) ? fs.readFileSync(outPath) : null;
  const changed = !prev || !prev.equals(licence);
  if (hasFlag('--write') && changed) fs.writeFileSync(outPath, licence);
  const result = {
    ok: true,
    meta: meta ? { version: meta.version, build: meta.build, sha256: meta.sha256 } : null,
    apk: url,
    apk_size: size,
    cd_offset: cdOff,
    licence_size: licence.length,
    licence_head: head,
    changed,
    wrote: hasFlag('--write') && changed,
    file: changed ? path.relative(ROOT, outPath) : null,
  };
  if (hasFlag('--json')) console.log(JSON.stringify(result));
  else {
    console.log(`apk: ${url}`);
    console.log(`licence: ${licence.length} B  head=${head}  changed=${changed}`);
    if (result.wrote) console.log(`written: ${path.relative(ROOT, outPath)}`);
    else if (!hasFlag('--write')) console.log('dry run (pass --write to save)');
  }
})().catch((e) => {
  if (hasFlag('--json')) console.log(JSON.stringify({ ok: false, error: e.message }));
  else console.error('update-license: ' + e.message);
  process.exitCode = 1;
});
