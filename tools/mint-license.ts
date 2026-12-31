#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// mint-license.js — mint a unique Nulls APK licence blob (or patch the licence
// entry inside an APK signing block) without downloading the 1.36 GB APK.
//
// Node port of ~/bin/nb-mint.py with the client-side licence layout:
// only opaque payload bytes are flipped; the two uint16 length fields at +56
// and +58+len1 are preserved, so the structure stays valid for the server.
//
// Usage:
//   node tools/mint-license.js                       # mint client-license.bin -> .runtime/minted-client-license-<sha>.bin
//   node tools/mint-license.js --in base.bin --out unique.bin --bytes 2 --seed 0011.. --json --verify
//   node tools/mint-license.js --count 5 --json      # five unique blobs
//   node tools/mint-license.js --per-account accounts/bot-1.json   # deterministic .runtime/licenses/<key>.bin
//   node tools/mint-license.js --apk base.apk --bytes 1            # patching APK signing block in place

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../utils/LicenseMint');
const NullsLicense = require('../utils/NullsLicense');

const ROOT = path.resolve(__dirname, '..');

const HELP = `Usage: node tools/mint-license.js [options]

Blob mode (default):
  --in FILE            source licence blob (default <root>/client-license.bin)
  --out FILE           output blob (default .runtime/minted-client-license-<sha8>.bin under --root)
  --count N            mint N distinct blobs (default 1; with --out>1 names get -<i> suffix)
  --bytes N            opaque bytes to flip per blob (default 1)
  --seed HEX           deterministic seed (hex string); same input+seed => same blob
  --deterministic      derive the seed from the input blob sha256 (repeatable without --seed)
  --per-account FILE   derive a deterministic per-account blob from the account JSON
                       (stored in .runtime/licenses/<account-key>.bin, reused when fresh)
  --apk FILE           patch the licence entry 0x544e3713 inside an APK signing block in place
  --sha256             with --apk: also hash the whole APK after patching
  --root DIR           project root for defaults and .runtime paths (default: repository root)
  --verify             offline validation via utils/NullsLicense (apply/validateLicenseBuffer)
  --dry-run            compute only, write nothing
  --json               print one JSON object
  -h, --help           show this help`;

function parseArgs(argv) {
  const opts = { json: false, dryRun: false, verify: false, deterministic: false, sha256: false, help: false };
  const valueFlags = {
    '--in': 'in',
    '--out': 'out',
    '--count': 'count',
    '--bytes': 'bytes',
    '--seed': 'seed',
    '--per-account': 'perAccount',
    '--apk': 'apk',
    '--root': 'root',
  };
  const boolFlags = new Set(['--json', '--dry-run', '--verify', '--deterministic', '--sha256', '--help']);
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h') {
      opts.help = true;
      continue;
    }
    const eq = raw.indexOf('=');
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 ? raw.slice(eq + 1) : null;
    if (boolFlags.has(flag)) {
      let value = true;
      if (inline !== null) value = !['false', '0', 'no'].includes(inline.toLowerCase());
      const key = flag === '--help' ? 'help' : flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      opts[key] = value;
      continue;
    }
    const key = valueFlags[flag];
    if (!key) throw new Error(`unknown option: ${raw}`);
    const value = inline !== null ? inline : argv[++i];
    if (value === undefined || value === '' || (inline === null && value.startsWith('--')))
      throw new Error(`missing value for ${flag}`);
    opts[key] = value;
  }
  for (const key of ['count', 'bytes']) {
    if (opts[key] === undefined) continue;
    const n = Number(opts[key]);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${key} must be an integer >= 1`);
    opts[key] = n;
  }
  if (opts.count !== undefined && opts.count > 256) throw new Error('--count must be <= 256');
  if (opts.seed !== undefined) {
    const hex = String(opts.seed).replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0)
      throw new Error('--seed must be an even-length hex string');
    opts.seed = hex.toLowerCase();
  }
  if (opts.perAccount && (opts.out !== undefined || opts.apk !== undefined || opts.count !== undefined))
    throw new Error('--per-account cannot be combined with --out, --apk or --count');
  if (opts.apk && (opts.in !== undefined || opts.out !== undefined))
    throw new Error('--apk cannot be combined with --in or --out');
  return opts;
}

function seedBufferFor(base, opts) {
  if (opts.seed !== undefined) return Buffer.from(opts.seed, 'hex');
  if (opts.deterministic) return L.deterministicSeed(base);
  return crypto.randomBytes(16);
}

function suffixOut(outPath, index, count) {
  if (count === 1) return outPath;
  const ext = path.extname(outPath);
  return path.join(path.dirname(outPath), `${path.basename(outPath, ext)}-${index}${ext}`);
}

function verifyBuffer(buffer, file, root) {
  NullsLicense.validateLicenseBuffer(buffer, file);
  const config = { clientLicensePath: file, apkSize: 1 };
  const built = NullsLicense.apply(config, root);
  const extra = built.createHelloExtra();
  if (!Buffer.isBuffer(extra) || extra.length < buffer.length || !extra.subarray(0, buffer.length).equals(buffer))
    throw new Error('hello extra does not start with the minted licence');
  return true;
}

function mintBlob(opts) {
  const root = opts.root ? path.resolve(opts.root) : ROOT;
  const inPath = opts.in ? path.resolve(opts.in) : path.join(root, 'client-license.bin');
  const base = fs.readFileSync(inPath);
  const layout = L.parseLayout(base);
  const bytes = opts.bytes !== undefined ? opts.bytes : 1;
  if (bytes > layout.opaqueTotal) throw new Error(`--bytes must be <= ${layout.opaqueTotal}`);
  const count = opts.count !== undefined ? opts.count : 1;
  const seedBase = seedBufferFor(base, opts);
  const items = [];
  for (let i = 0; i < count; i++) {
    const seed = L.deriveIndexedSeed(seedBase, i, count);
    const { buffer } = L.mint(base, { seed, bytes });
    const digest = L.sha256(buffer);
    const defaultOut = path.join(root, '.runtime', `minted-client-license-${digest.slice(0, 8)}.bin`);
    const outPath = suffixOut(opts.out ? path.resolve(opts.out) : defaultOut, i, count);
    const wrote = !opts.dryRun;
    if (wrote) L.atomicWrite(outPath, buffer);
    let verified = false;
    if (opts.verify) {
      if (wrote) verified = verifyBuffer(buffer, outPath, root);
      else {
        NullsLicense.validateLicenseBuffer(buffer, outPath);
        verified = true;
      }
    }
    items.push({
      index: i,
      in: inPath,
      out: outPath,
      outRel: path.relative(root, outPath).split(path.sep).join('/'),
      bytes,
      changedBytes: bytes,
      seed: seed.toString('hex'),
      base: { size: base.length, head: L.headHex(base), sha256: L.sha256(base), len1: layout.len1, len2: layout.len2 },
      minted: { size: buffer.length, head: L.headHex(buffer), sha256: digest },
      layout: {
        total: layout.total,
        len1: layout.len1,
        len2: layout.len2,
        opaqueTotal: layout.opaqueTotal,
      },
      wrote,
      dryRun: !!opts.dryRun,
      verified,
    });
  }
  if (count === 1) return { ok: true, mode: 'blob', ...items[0] };
  return { ok: true, mode: 'blob', count, items };
}

function mintPerAccount(opts) {
  const root = opts.root ? path.resolve(opts.root) : ROOT;
  const accountPath = path.resolve(opts.perAccount);
  const basePath = opts.in ? path.resolve(opts.in) : 'client-license.bin';
  const result = L.mintForAccount({ root, basePath, accountPath, bytes: opts.bytes !== undefined ? opts.bytes : 1, dryRun: !!opts.dryRun });
  let verified = false;
  if (opts.verify) {
    let buffer;
    if (!opts.dryRun) buffer = fs.readFileSync(result.file);
    else {
      const base = fs.readFileSync(path.resolve(root, basePath));
      buffer = L.mint(base, { seed: Buffer.from(result.seed, 'hex'), bytes: result.bytes }).buffer;
    }
    NullsLicense.validateLicenseBuffer(buffer, result.file);
    if (!opts.dryRun) verified = verifyBuffer(buffer, result.file, root);
    else verified = true;
  }
  return { ok: true, mode: 'per-account', ...result, dryRun: !!opts.dryRun, verified };
}

function mintApkMode(opts) {
  const seed = opts.seed !== undefined ? Buffer.from(opts.seed, 'hex') : opts.deterministic ? undefined : null;
  const result = L.mintApk({
    apkPath: opts.apk,
    bytes: opts.bytes !== undefined ? opts.bytes : 1,
    seed: seed === undefined ? null : seed,
    deterministic: !!opts.deterministic && opts.seed === undefined,
    dryRun: !!opts.dryRun,
    sha256: !!opts.sha256,
  });
  let verified = false;
  if (opts.verify) {
    const found = L.locateLicenceInApk(path.resolve(opts.apk));
    // Dry run still holds the original entry; after a write it holds the minted one.
    try {
      NullsLicense.validateLicenseBuffer(found.value, opts.apk);
      L.parseLayout(found.value);
      verified = true;
    } finally {
      fs.closeSync(found.fd);
    }
  }
  return { ok: true, mode: 'apk', ...result, verified };
}

function printHuman(result) {
  const items = result.items || [result];
  for (const item of items) {
    if (result.mode === 'apk') {
      console.log(
        `[license] ${item.written ? 'minted APK signing block' : 'dry run'}: licence ${item.licence.size} B ` +
          `${item.licence.before.head} -> ${item.licence.after.head} (${item.bytes} byte${item.bytes === 1 ? '' : 's'}, seed ${item.seed}) -> ${item.apk}`,
      );
      continue;
    }
    if (result.mode === 'per-account') {
      console.log(
        `[license] ${item.reused ? 'reused' : item.wrote ? 'minted' : 'dry run'} per-account licence ${item.minted.size} B ` +
          `(sha ${item.minted.head}) for ${item.account} -> ${item.rel} (base ${item.base.head}, ${item.bytes} byte${item.bytes === 1 ? '' : 's'})`,
      );
      continue;
    }
    console.log(
      `[license] ${item.wrote ? 'minted' : 'dry run'} ${item.minted.size} B (sha ${item.minted.head}) ` +
        `from ${item.base.head} with ${item.bytes} byte${item.bytes === 1 ? '' : 's'} (seed ${item.seed}) -> ${item.out}`,
    );
  }
  if (result.verified || result.items?.some((item) => item.verified)) console.log('[license] verify: ok');
}

function main(argv = process.argv.slice(2), { print = console.log, error = console.error } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (argv.includes('--json'))
      print(JSON.stringify({ ok: false, tool: 'mint-license', status: 'error', reason: 'bad-arguments', error: err.message }));
    else error(`[license] mint failed: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    print(HELP);
    return;
  }
  let result;
  try {
    if (opts.apk) result = mintApkMode(opts);
    else if (opts.perAccount) result = mintPerAccount(opts);
    else result = mintBlob(opts);
  } catch (err) {
    if (opts.json)
      print(JSON.stringify({ ok: false, tool: 'mint-license', status: 'error', reason: 'mint-failed', error: err.message }));
    else error(`[license] mint failed: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  result.tool = 'mint-license';
  if (opts.json) print(JSON.stringify(result));
  else printHuman(result);
}

if (require.main === module) main();

module.exports = { main, parseArgs, mintBlob, mintPerAccount, mintApkMode, HELP };
