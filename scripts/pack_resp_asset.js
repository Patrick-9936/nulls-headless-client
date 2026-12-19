#!/usr/bin/env node
'use strict';
// Build lib/resp/script.bin from a parsed script JSON (for example lib/resp/script.new.json).
// Dev-only helper: this directory is not included in the release zip or Nulls.js bundle.

const fs = require('node:fs');
const path = require('node:path');
const { loadAsset, encodeAssetBuffer } = require('../lib/resp/asset');
const { hashDecoded } = require('../lib/resp/container');

const ROOT = path.resolve(__dirname, '..');

function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

function main(argv) {
  const source = argv.find((a) => !a.startsWith('--') && argv[argv.indexOf(a) - 1] !== '--out' && argv[argv.indexOf(a) - 1] !== '--raw' && argv[argv.indexOf(a) - 1] !== '--aot' && argv[argv.indexOf(a) - 1] !== '--fast');
  const file = source ? path.resolve(ROOT, source) : null;
  if (!file) {
    console.error('usage: node scripts/pack_resp_asset.js <script.json> [--out lib/resp/script.bin] [--raw decoded.bin] [--aot file.js] [--fast file.js]');
    return 1;
  }
  let current = null;
  try {
    current = loadAsset();
  } catch {
    current = null;
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rawPath = argValue(argv, '--raw');
  let sourceHash = data.sourceHash || null;
  // Never pair a fetched script with the vendored raw container unless it really is that script.
  let raw = rawPath ? fs.readFileSync(path.resolve(ROOT, rawPath)) : current?.raw || null;
  if (!rawPath && raw && sourceHash && hashDecoded(raw) !== sourceHash) raw = null;
  if (!sourceHash && raw) sourceHash = hashDecoded(raw);
  if (!sourceHash && current && raw && current.raw && Buffer.compare(raw, current.raw) === 0) sourceHash = current.sourceHash;
  if (!sourceHash) throw new Error('no sourceHash: pass --raw <decoded container> or include sourceHash in the JSON');
  if (raw && hashDecoded(raw) !== sourceHash) throw new Error('sourceHash does not match --raw');
  const builtin = data.builtin || current?.data?.builtin;
  const opc = data.opc || current?.data?.opc;
  if (!Array.isArray(builtin) || !Array.isArray(opc)) throw new Error('builtin/opc tables missing');
  const explicitAot = argValue(argv, '--aot');
  const explicitFast = argValue(argv, '--fast');
  let aotSource = explicitAot ? fs.readFileSync(path.resolve(ROOT, explicitAot), 'utf8') : null;
  let fastSource = explicitFast ? fs.readFileSync(path.resolve(ROOT, explicitFast), 'utf8') : null;
  let aotHash = aotSource ? sourceHash : null;
  if (!aotSource && current && current.aotSource && current.aotHash === sourceHash) {
    aotSource = current.aotSource;
    aotHash = sourceHash;
  }
  if (!fastSource && current && current.fastSource && current.aotHash === sourceHash) fastSource = current.fastSource;
  const out = argValue(argv, '--out') || 'lib/resp/script.bin';
  const outPath = path.resolve(ROOT, out);
  const encoded = encodeAssetBuffer({
    sourceHash,
    raw,
    data,
    builtin,
    opc,
    aotSource,
    fastSource,
    aotHash,
  });
  fs.writeFileSync(outPath, encoded);
  console.log(
    JSON.stringify({
      out: path.relative(ROOT, outPath),
      bytes: encoded.length,
      sourceHash,
      funcs: data.funcs?.length ?? null,
      raw: !!raw,
      aot: !!aotSource,
      fast: !!fastSource,
    }),
  );
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error('pack_resp_asset: ' + error.message);
  process.exitCode = 1;
}
