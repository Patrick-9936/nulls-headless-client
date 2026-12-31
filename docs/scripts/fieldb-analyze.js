#!/usr/bin/env node
'use strict';
// fieldb-analyze.js — offline decoder/tabulator for 0x544e3713 Nulls licence blocks.
// Decodes field A with the Wildcat script's own NaCl box.open (fn118/116 path),
// then reports field-A metadata and field-B length/entropy statistics.
//
// Usage:
//   node docs/scripts/fieldb-analyze.js FILE_OR_DIR [FILE_OR_DIR ...] [--json]
//
// No network, no external deps. The NaCl implementation and client secret key
// come from lib/resp/fast_vm_sym2.js + lib/resp/script.new.json.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const vm = require(path.join(ROOT, 'lib/resp/fast_vm_sym2.js'));

function loadWildcatNacl() {
  const engine = vm.defaultEngine;
  const mod = engine.createModule();
  const rootCells = mod.rootCells;
  // fn118 initialises the script NaCl module and puts the 32-byte client secret key in root cell 16.
  engine.makeClosure(118, { args: [], locals: [], closure: rootCells })();
  const nacl = rootCells[15].v.default;
  const clientSk = Buffer.from(rootCells[16].v);
  return { nacl, clientSk };
}

function walk(inputs) {
  const files = [];
  for (const p of inputs) {
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        if (!/\.bin$|client-license/.test(name)) continue;
        const fp = path.join(p, name);
        try { if (fs.statSync(fp).isFile()) files.push(fp); } catch {}
      }
    } else if (st.isFile()) files.push(p);
  }
  return files;
}

function parseBlock(buf) {
  if (buf.length < 60 || buf.length > 8192) return null;
  const len1 = buf.readUInt16LE(56);
  if (len1 < 17 || 58 + len1 + 2 > buf.length) return null;
  const len2 = buf.readUInt16LE(58 + len1);
  if (buf.length !== 60 + len1 + len2) return null;
  return {
    header: buf.subarray(0, 56),
    epk: buf.subarray(0, 32),
    nonce: buf.subarray(32, 56),
    len1,
    A: buf.subarray(58, 58 + len1),
    len2,
    B: buf.subarray(60 + len1),
  };
}

// Curve25519 field element check for X25519 public keys (top bit 0, value < 2^255-19).
function isX25519Pub(b) {
  if (b.length !== 32 || (b[31] & 0x80) !== 0) return false;
  const p = (1n << 255n) - 19n;
  let x = 0n;
  for (let i = 31; i >= 0; i--) x = (x << 8n) | BigInt(b[i]);
  return x < p;
}

function byteStats(bufs) {
  const hist = new Array(256).fill(0);
  let total = 0, ones = 0, bits = 0;
  for (const b of bufs) {
    for (const v of b) {
      total++; hist[v]++;
      for (let k = 0; k < 8; k++) { ones += (v >> k) & 1; bits++; }
    }
  }
  if (!total) return null;
  let H = 0;
  for (const c of hist) if (c) { const p = c / total; H -= p * Math.log2(p); }
  let chi = 0;
  const e = total / 256;
  for (const c of hist) chi += (c - e) * (c - e) / e;
  let eq = 0, pairs = 0;
  for (let i = 0; i < bufs.length; i++) for (let j = i + 1; j < bufs.length; j++) {
    const m = Math.min(bufs[i].length, bufs[j].length);
    for (let k = 0; k < m; k++) { pairs++; if (bufs[i][k] === bufs[j][k]) eq++; }
  }
  return {
    bytes: total,
    entropy_bits_per_byte: Number(H.toFixed(3)),
    chi2_df255: Number(chi.toFixed(1)),
    ones_fraction: Number((ones / bits).toFixed(4)),
    pairwise_equal_fraction: pairs ? Number((eq / pairs).toFixed(4)) : null,
  };
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const inputs = args.filter(a => a !== '--json');
  if (!inputs.length) {
    console.error('usage: node docs/scripts/fieldb-analyze.js FILE_OR_DIR [...] [--json]');
    process.exit(2);
  }
  const { nacl, clientSk } = loadWildcatNacl();
  const seen = new Map();
  for (const file of walk(inputs)) {
    let buf;
    try { buf = fs.readFileSync(file); } catch { continue; }
    const blk = parseBlock(buf);
    if (!blk) continue;
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (!seen.has(sha)) seen.set(sha, { sha, file, buf, blk });
  }
  const rows = [];
  for (const { sha, file, buf, blk } of seen.values()) {
    let plain = null, json = null, error = null;
    try {
      plain = Buffer.from(nacl.box.open(blk.A, blk.nonce, blk.epk, clientSk));
      json = JSON.parse(plain.toString('utf8'));
    } catch (err) { error = err.message; }
    const spk = json && typeof json.serverPublicKey === 'string' && /^[0-9a-f]{64}$/.test(json.serverPublicKey)
      ? Buffer.from(json.serverPublicKey, 'hex') : null;
    rows.push({
      sha,
      file,
      size: buf.length,
      len1: blk.len1,
      len2: blk.len2,
      json_len: plain ? plain.length : null,
      issue_time_ms: json ? json.licenseIssueTime : null,
      issue_time_utc: json && Number.isFinite(json.licenseIssueTime)
        ? new Date(json.licenseIssueTime).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : null,
      issuer: json ? json.licenseIssuer : null,
      accept_language: json ? json.acceptLanguage : null,
      allow_unsigned_mods: json ? json.allowUnsignedMods === true : null,
      server_public_key: json ? json.serverPublicKey : null,
      epk_is_x25519: isX25519Pub(blk.epk),
      server_pk_is_x25519: spk ? isX25519Pub(spk) : null,
      B_len: blk.B.length,
      B_len_minus_16: blk.B.length - 16,
      B_sha256: crypto.createHash('sha256').update(blk.B).digest('hex'),
      error,
      _B: blk.B,
      _epk: blk.epk,
      _spk: spk,
      _nonce: blk.nonce,
    });
  }
  rows.sort((a, b) => (a.issue_time_ms || 0) - (b.issue_time_ms || 0));
  if (asJson) {
    const out = rows.map(r => { const { _B, _epk, _spk, _nonce, ...rest } = r; return rest; });
    console.log(JSON.stringify({ count: out.length, rows: out }, null, 2));
    return;
  }
  console.log('| SHA-256 | size | len1 / JSON | len2 / B | B-16 | issueTime (UTC) | acceptLanguage | flags | serverPublicKey |');
  console.log('| --- | ---: | --- | --- | ---: | --- | --- | --- | --- |');
  for (const r of rows) {
    const lang = r.accept_language === null ? 'null' : JSON.stringify(r.accept_language);
    const flags = r.allow_unsigned_mods ? 'allowUnsignedMods' : '-';
    const spk = r.server_public_key ? '`' + r.server_public_key + '`' : (r.error || '-');
    console.log(`| \`${r.sha}\` | ${r.size} | ${r.len1} / ${r.json_len ?? '-'} | ${r.len2} / ${r.B_len} | ${r.B_len_minus_16} | ${r.issue_time_utc ?? '-'} | ${lang} | ${flags} | ${spk} |`);
  }
  const cur = rows.filter(r => r.size >= 695 && r.size <= 696);
  const bStats = cur.length ? byteStats(cur.map(r => r._B)) : null;
  console.log('\nSummary:');
  console.log('- blocks:', rows.length, '| 695/696-era:', cur.length, '| distinct epk:', new Set(rows.map(r => r._epk.toString('hex'))).size,
    '| distinct nonces:', new Set(rows.map(r => r._nonce.toString('hex'))).size,
    '| distinct serverPublicKey:', new Set(rows.map(r => r._spk && r._spk.toString('hex')).filter(Boolean)).size);
  console.log('- X25519-shaped epk:', rows.filter(r => r.epk_is_x25519).length + '/' + rows.length,
    '| X25519-shaped serverPublicKey:', rows.filter(r => r.server_pk_is_x25519).length + '/' + rows.length);
  if (bStats) console.log('- field B (695/696-era):', JSON.stringify(bStats));
  const bad = rows.filter(r => r.error);
  if (bad.length) console.log('- failed field-A decode:', bad.length);
}

main();
