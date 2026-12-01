#!/usr/bin/env node
'use strict';
// Fetch the per-client_pk wildcat script over HTTP (the server generates it for
// the cpk in the query). Proven reachable: http://wildcat-api.royalegame.win.
// Usage: node tools/wildcat-fetch.js <cpk_hex> [out.bin]
//   cpk defaults to the cpk of config.v70CskHex; version/pkg from config.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Store = require('../lib/Store');
const nacl = (() => {
  try {
    return require('tweetnacl');
  } catch {
    return null;
  }
})();

const cfg = require('../lib/Config').load(path.resolve(__dirname, '..'));
let cpk = process.argv[2];
if (!cpk && cfg.v70CskHex && nacl) {
  cpk = Buffer.from(nacl.scalarMult.base(Buffer.from(cfg.v70CskHex, 'hex'))).toString('hex');
}
if (!cpk) {
  console.error('cpk required (or set v70CskHex + install tweetnacl)');
  process.exit(2);
}
const out = process.argv[3] || `wildcat_${cpk.slice(0, 8)}.bin`;
const pkg = cfg.appPackage || 'daniillnull.nulls.brawlstars';
const ver = `${cfg.clientMajor}.${cfg.clientBuild}`;
const url = `http://wildcat-api.royalegame.win/v2/script/${pkg}/${ver}/release?client_pk=${cpk.toUpperCase()}`;
console.error('GET', url);
http
  .get(url, (res) => {
    const chunks = [];
    res.on('data', (d) => chunks.push(d));
    res.on('end', () => {
      const buf = Buffer.concat(chunks);
      console.error(`HTTP ${res.statusCode}  ${buf.length} bytes  magic=${buf.slice(0, 4).toString('hex')}`);
      if (res.statusCode === 200) {
        fs.writeFileSync(out, buf);
        console.error('saved', out);
      } else process.exitCode = 1;
    });
  })
  .on('error', (e) => {
    console.error('error', e.message);
    process.exit(1);
  });
