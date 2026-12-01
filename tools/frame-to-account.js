#!/usr/bin/env node
'use strict';
// Turn a captured login body (container frame.bin, v70) into an account file
// the probe can use. The body is the only authoritative source of the current
// passToken, device ids and locale — Null's rotates the token every session,
// so a stale account file is the usual reason a replay lands on LoginFailed.
//
// Usage: node tools/frame-to-account.js frame.bin [accounts/out.json]
const fs = require('node:fs');
const path = require('node:path');

function readInt(buf, offset) {
  if (offset + 4 > buf.length) throw new Error(`truncated int32 at ${offset}`);
  return buf.readInt32BE(offset);
}

function readString(buf, offset) {
  const length = readInt(buf, offset);
  const start = offset + 4;
  if (length < 0 || start + length > buf.length) {
    throw new Error(`bad string length ${length} at ${offset}`);
  }
  return { value: buf.toString('latin1', start, start + length), next: start + length };
}

// Field order verified against a live 235-byte capture; the parser must consume
// the whole buffer or the frame is not the login body we expect.
function parseLoginBody(buf) {
  let o = 0;
  const account = {};
  account.hi = readInt(buf, o);
  o += 4;
  account.lo = readInt(buf, o);
  o += 4;
  const token = readString(buf, o);
  o = token.next;
  account.passToken = token.value || null;
  const major = readInt(buf, o);
  o += 4;
  o += 4; // literal 1
  const build = readInt(buf, o);
  o += 4;
  const fp = readString(buf, o);
  o = fp.next;
  const model = readString(buf, o);
  o = model.next;
  account.deviceModel = model.value || null;
  o += 1; // flag
  o += 1; // vint 17
  const locale = readString(buf, o);
  o = locale.next;
  account.locale = locale.value || null;
  const tag = readString(buf, o);
  o = tag.next;
  o += 1; // flag
  o += 4; // data reference class
  const androidId = readString(buf, o);
  o = androidId.next;
  account.androidId = androidId.value || null;
  o += 1; // flag
  const openDeviceId = readString(buf, o);
  o = openDeviceId.next;
  account.openDeviceId = openDeviceId.value || '';
  const connection = readInt(buf, o);
  o += 4;

  return {
    account,
    meta: {
      major,
      build,
      contentFp: fp.value,
      buildTag: tag.value,
      connection,
      consumed: o,
      total: buf.length,
      payload: `${major}.${build}`,
    },
  };
}

function main() {
  const input = process.argv[2];
  if (!input) {
    console.error('usage: node tools/frame-to-account.js <frame.bin> [out.json]');
    process.exit(2);
  }
  const base = path.basename(input);
  const output = process.argv[3] || path.join('accounts', `frame-${Date.now()}.json`);
  const buf = fs.readFileSync(input);
  const { account, meta } = parseLoginBody(buf);

  if (meta.consumed !== meta.total) {
    console.error(`warning: parsed ${meta.consumed} of ${meta.total} bytes — frame likely includes a tail block`);
  }

  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(account, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ source: base, output, account, meta }, null, 2));
}

main();
