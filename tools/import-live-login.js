#!/usr/bin/env node
'use strict';
// Импорт живой сессии, снятой tools/v70-login-agent.js, в аккаунт и локальный
// конфиг.
//
// Что берётся из login-live.json:
//   passToken -> accounts/<name>.json (поле passToken и token)
//   cskHex    -> config.local.json (v70CskHex) + пересчёт v70K через engine
//
// csk — ключ конкретной установки игры. Если сервер связывает токен с ключом,
// без этой пары headless-логин не пройдёт, поэтому они импортируются вместе.
//
// Usage:
//   node tools/import-live-login.js <login-live.json> <account.json> [--no-derive]
//        [--root .]
//
// --no-derive оставляет v70K как есть (полезно, если K уже посчитан).

const fs = require('node:fs');
const Store = require('../lib/Store');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const Config = require('../lib/Config');

const argv = process.argv.slice(2);
const source = argv[0];
const accountPath = argv[1];
if (!source || !accountPath) {
  console.error('usage: node tools/import-live-login.js <login-live.json> <account.json> [--no-derive]');
  process.exit(2);
}
const derive = !argv.includes('--no-derive');
const rootAt = argv.indexOf('--root');
const root = path.resolve(rootAt >= 0 ? argv[rootAt + 1] : path.join(__dirname, '..'));

const live = JSON.parse(fs.readFileSync(path.resolve(source), 'utf8'));
if (!live.passToken) {
  console.error('login-live.json не содержит passToken — агент не поймал encode');
  process.exit(1);
}

const account = Store.read(path.resolve(accountPath), { hi: 0, lo: 0 });
if (typeof live.accountHi === 'number') account.hi = live.accountHi;
if (typeof live.accountLo === 'number') account.lo = live.accountLo;
account.passToken = live.passToken;
account.token = live.passToken;
Store.write(path.resolve(accountPath), account);

const localPath = path.join(root, Config.LOCAL_FILE);
const local = Store.read(localPath, {});
local.v70CskHex = live.cskHex || local.v70CskHex;
Store.write(localPath, local);

let derived = null;
if (derive && local.v70CskHex) {
  const config = Config.load(root);
  const engine = path.join(root, 'tools', 'v70-engine', 'engine_cli.py');
  const out = execFileSync('python3', [engine, 'derivek', local.v70CskHex, config.serverPublicKeyHex], {
    maxBuffer: 1 << 20,
    env: { ...process.env, LIBG64_PATH: config.libg64Path || process.env.LIBG64_PATH || '' },
    timeout: 600000,
  })
    .toString()
    .trim()
    .split('\n')[0]
    .split(' ');
  derived = { cpk: out[1], nonce: out[2], K: out[3] };
  local.v70K = derived.K;
  Store.write(localPath, local);
}

console.log(
  JSON.stringify(
    {
      account: path.relative(root, path.resolve(accountPath)),
      token: live.passToken.slice(0, 6) + '…',
      accountId: [account.hi, account.lo],
      csk: local.v70CskHex ? local.v70CskHex.slice(0, 8) + '…' : null,
      cpk: derived ? derived.cpk : null,
      k: derived ? derived.K.slice(0, 8) + '…' : null,
      localConfig: path.relative(root, localPath),
    },
    null,
    2,
  ),
);
