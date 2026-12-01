'use strict';
// Live sweep of the v70 WildCat login-signature "what is signed" question.
//
// Prereq: the 32-byte gp_key Ed25519 seed (recovered separately). Pass it via
//   SEED=<64hex> node tools/login-signsweep.js
// or set config.loginSign.seedHex. The client sign path (LoginMessage +0x170)
// is driven by config.loginSign; this tool only varies `parts`/`mode` and
// reports which candidate the server accepts (20104 LoginOk) vs silently drops.
//
// Each candidate uses its own connection (ServerHello nonce is per-connection
// and the server closes after a failed login). The login body depends on the
// snonce, so it is built+sealed AFTER ServerHello (timing is not the gate).
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const nacl = require('tweetnacl');
const ROOT = '/data/data/com.termux/files/home/nulls-headless-client';
const Store = require(ROOT + '/lib/Store');
const License = require(ROOT + '/utils/NullsLicense');
const LoginMessage = require(ROOT + '/Messaging/Messages/Client/LoginMessage');
const ClientHello = require(ROOT + '/Messaging/Messages/Client/ModernClientHelloMessage');

const cfg = require(ROOT + '/lib/Config').load(ROOT);
License.apply(cfg, ROOT);
const acct = { ...Store.read(ROOT + '/accounts/bot-1.json') };
acct.deviceId ||= crypto.randomBytes(16).toString('hex');
acct.openDeviceId ||= crypto.randomBytes(16).toString('hex');
acct.androidId ||= cfg.androidId;

// Seeds to try: SEEDS=<hex,hex,...>, or SEEDS_FILE (one "seed=<hex>" per line,
// e.g. wc-decomp/vmprot/seed_candidates.txt), or single SEED, or cfg.loginSign.
const fs = require('node:fs');
function loadSeeds() {
  if (process.env.SEEDS) return process.env.SEEDS.split(',').map((s) => s.trim());
  if (process.env.SEEDS_FILE) {
    return fs
      .readFileSync(process.env.SEEDS_FILE, 'utf8')
      .split('\n')
      .map((l) => (l.match(/seed=([0-9a-fA-F]{64})/) || [])[1])
      .filter(Boolean);
  }
  const one = (process.env.SEED || (cfg.loginSign && cfg.loginSign.seedHex) || '').replace(/\s+/g, '');
  return one ? [one] : [];
}
const SEEDS = loadSeeds().filter((s) => /^[0-9a-fA-F]{64}$/.test(s));
if (!SEEDS.length) {
  console.error('Need seed(s): SEED=<64hex> or SEEDS=<hex,hex> or SEEDS_FILE=<path>');
  process.exit(2);
}
const csk = Buffer.from(cfg.v70CskHex, 'hex');
const cpk = Buffer.from(nacl.scalarMult.base(new Uint8Array(csk))); // standard X25519 cpk

// Focused "what is signed" messages (+ encoding mode). Kept small because the
// seed × message product grows fast; expand once a promising seed is found.
const MESSAGES = process.env.SHAPES
  ? process.env.SHAPES.split(';').map((s) => {
      const [p, mode] = s.split('|');
      return {
        parts: p
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
        mode: mode || 'detached',
      };
    })
  : [
      { parts: ['body'], mode: 'detached' },
      { parts: ['snonce'], mode: 'detached' },
      { parts: ['body', 'snonce'], mode: 'detached' },
      { parts: ['snonce', 'body'], mode: 'detached' },
      { parts: ['cpk'], mode: 'detached' },
      { parts: ['snonce', 'cpk'], mode: 'detached' },
      { parts: ['cpk', 'snonce'], mode: 'detached' },
      { parts: ['body', 'snonce', 'cpk'], mode: 'detached' },
      { parts: ['body'], mode: 'attached' },
      { parts: ['snonce'], mode: 'attached' },
    ];
const CANDIDATES = [];
for (const seed of SEEDS) for (const m of MESSAGES) CANDIDATES.push({ seed, parts: m.parts, mode: m.mode });

function frame(type, payload, ver) {
  const h = Buffer.alloc(7);
  h.writeUInt16BE(type, 0);
  h.writeUIntBE(payload.length, 2, 3);
  h.writeUInt16BE(ver, 5);
  return Buffer.concat([h, payload]);
}

function sealBody(body) {
  const out = execFileSync(
    'python3',
    [
      ROOT + '/tools/v70-engine/engine_cli.py',
      'sealk',
      cfg.v70CskHex,
      cfg.serverPublicKeyHex,
      cfg.v70K,
      body.toString('hex'),
    ],
    { env: { ...process.env, LIBG64_PATH: cfg.libg64Path }, maxBuffer: 1 << 20 },
  );
  return Buffer.from(out.toString().trim().split(/\s+/)[0], 'hex');
}

function runCandidate(cand) {
  return new Promise((resolve) => {
    const tag = `${cand.seed.slice(0, 8)}… ${cand.mode}:${cand.parts.join('+')}`;
    const localCfg = { ...cfg, loginSign: { enabled: true, seedHex: cand.seed, parts: cand.parts, mode: cand.mode } };
    const chm = new ClientHello(localCfg);
    chm.encode();
    const hello = frame(10100, chm.ByteStream.getBytes(), 0);
    const s = new net.Socket();
    s.setNoDelay(true);
    let buf = Buffer.alloc(0);
    let t0 = 0;
    let done = false;
    const finish = (verdict) => {
      if (done) return;
      done = true;
      try {
        s.destroy();
      } catch {}
      console.log(`${verdict === 'OK' ? '*** LOGIN OK ***' : verdict.padEnd(10)}  ${tag}`);
      resolve({ tag, verdict });
    };
    s.connect(localCfg.port, localCfg.host, () => s.write(hello));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 7) {
        const type = buf.readUInt16BE(0);
        const len = buf.readUIntBE(2, 3);
        if (buf.length < 7 + len) break;
        const pl = buf.slice(7, 7 + len);
        buf = buf.slice(7 + len);
        if (type === 20100) {
          const slen = pl.readUInt32BE(0);
          const snonce = pl.subarray(4, 4 + slen); // ServerHello nonce
          const lm = new LoginMessage(localCfg, acct);
          lm.signContext = { snonce, cpk, csk };
          lm.encode();
          const env = sealBody(lm.ByteStream.getBytes());
          t0 = Date.now();
          s.write(frame(10101, env, localCfg.loginHeaderVersion));
        } else if (type === 20104) {
          finish('OK');
        } else if (type === 20103) {
          finish('FAILED(' + pl.toString('hex').slice(0, 24) + ')');
        }
      }
    });
    s.on('close', () => finish(t0 ? `drop+${Date.now() - t0}ms` : 'preDrop'));
    s.on('error', (e) => finish('err:' + e.message));
    setTimeout(() => finish('timeout'), 12000);
  });
}

(async () => {
  console.log(
    `sweeping ${SEEDS.length} seed(s) × ${MESSAGES.length} msgs = ${CANDIDATES.length} tests against ${cfg.host}:${cfg.port}`,
  );
  const wins = [];
  for (const cand of CANDIDATES) {
    const r = await runCandidate(cand);
    if (r.verdict === 'OK') wins.push(r.tag);
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log('\n=== DONE ===');
  console.log(
    wins.length ? 'WINNERS: ' + wins.join(', ') : 'no candidate accepted (seed or field/message shape differs)',
  );
  process.exit(wins.length ? 0 : 1);
})();
