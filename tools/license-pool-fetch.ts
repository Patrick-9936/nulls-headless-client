#!/usr/bin/env node
'use strict';
export {};
// license-pool-fetch.js — inspect / lease blocks from the private licence pool
// (GitHub private repo API, generic HTTP pool URL, or local directory).
//
// Token is read from the environment only (LICENSE_POOL_TOKEN, or config
// licensePoolToken / GITHUB_TOKEN); it is never printed and never returned in JSON.
//
// Usage:
//   LICENSE_POOL_TOKEN=... node tools/license-pool-fetch.js list [--json]
//   LICENSE_POOL_TOKEN=... node tools/license-pool-fetch.js lease --account accounts/bot.json [--rotate] [--json]
//   node tools/license-pool-fetch.js burn --sha <sha256> [--reason TEXT] [--root DIR] [--json]
// Sources:
//   default                    GitHub API repo Patrick-9936/nb-fresh, dir licenses, ref main
//   --repo OWNER/NAME --dir D --ref R --format raw|base64
//   --url URL                  generic HTTP pool (JSON listing or direct block bytes)
//   --path DIR                 local directory (or file:// URL, or LICENSE_POOL_PATH)
// Options: --timeout MS, --rotation SEC, --root DIR, --json, -h/--help.

const path = require('node:path');
const P = require('../utils/LicensePoolClient');

const ROOT = path.resolve(__dirname, '..');
const HELP = `Usage: node tools/license-pool-fetch.js <list|lease|burn> [options]

Commands:
  list                         list blocks available in the pool (default)
  lease --account FILE         deterministically lease/reuse a block for the account
  burn --sha SHA256            mark a block burned in <root>/.runtime/license-pool-burned.json

Options:
  --repo OWNER/NAME            GitHub repo (default ${P.DEFAULT_REPO}, env LICENSE_POOL_REPO)
  --dir NAME                   directory inside the repo (default ${P.DEFAULT_DIR}, env LICENSE_POOL_DIR)
  --ref REF                    git ref (default ${P.DEFAULT_REF}, env LICENSE_POOL_REF)
  --format raw|base64          GitHub contents API format (default raw; env LICENSE_POOL_FORMAT)
  --url URL                    generic HTTP pool (env LICENSE_POOL_URL)
  --path DIR                   local pool directory (env LICENSE_POOL_PATH)
  --rotate                     with lease: ignore cache and pick the next block
  --account FILE               account JSON file for lease
  --sha SHA256                 block digest for burn
  --reason TEXT                stored with burn
  --timeout MS                 network timeout (env LICENSE_POOL_TIMEOUT_MS, default ${P.DEFAULT_TIMEOUT_MS})
  --rotation SEC               lease rotation age in seconds (env LICENSE_POOL_ROTATION)
  --root DIR                   client root for .runtime state (default repository root)
  --json                       print one JSON object
  -h, --help                   show this help

Token: LICENSE_POOL_TOKEN (preferred), config.json licensePoolToken, or GITHUB_TOKEN.`;

const VALUE_FLAGS = {
  '--repo': 'licensePoolRepo',
  '--dir': 'licensePoolDir',
  '--ref': 'licensePoolRef',
  '--format': 'licensePoolFormat',
  '--url': 'licensePoolUrl',
  '--path': 'licensePoolPath',
  '--account': 'account',
  '--sha': 'sha',
  '--reason': 'reason',
  '--timeout': 'licensePoolTimeout',
  '--rotation': 'licensePoolRotation',
  '--root': 'root',
};

function parseArgs(argv) {
  const opts = { json: false, help: false, rotate: false };
  let command = null;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      opts.help = true;
      continue;
    }
    if (raw === '--json') {
      opts.json = true;
      continue;
    }
    if (raw === '--rotate') {
      opts.rotate = true;
      continue;
    }
    const eq = raw.indexOf('=');
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    if (VALUE_FLAGS[flag]) {
      const value = eq >= 0 ? raw.slice(eq + 1) : argv[++i];
      if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) throw new Error(`missing value for ${flag}`);
      opts[VALUE_FLAGS[flag]] = value;
      continue;
    }
    if (flag.startsWith('-')) throw new Error(`unknown option: ${raw}`);
    if (command === null) {
      command = raw;
      continue;
    }
    throw new Error(`unexpected argument: ${raw}`);
  }
  return { command: command || 'list', opts };
}

function loadConfig(root) {
  const Store = require('../lib/Store');
  return Store.read(path.join(root, 'config.json'), {});
}

async function main(argv = process.argv.slice(2), { print = console.log, error = console.error } = {}) {
  let command;
  let opts;
  try {
    ({ command, opts } = parseArgs(argv));
    if (opts.help) {
      print(HELP);
      return 0;
    }
    if (!['list', 'lease', 'burn'].includes(command)) throw new Error(`unknown command: ${command}`);
    if (command === 'lease' && !opts.account) throw new Error('lease requires --account FILE');
    if (command === 'burn' && !opts.sha) throw new Error('burn requires --sha SHA256');
  } catch (err) {
    if (argv.includes('--json')) print(JSON.stringify({ ok: false, tool: 'license-pool-fetch', reason: 'bad-arguments', error: err.message }));
    else error(`[license-pool-fetch] failed: ${err.message}`);
    process.exitCode = 2;
    return 2;
  }
  const root = path.resolve(opts.root || ROOT);
  try {
    if (command === 'burn') {
      const res = await P.burnBlock({ root, sha256: opts.sha, reason: opts.reason || null });
      const out = { ok: true, tool: 'license-pool-fetch', command, ...res };
      if (opts.json) print(JSON.stringify(out));
      else print(`[license-pool-fetch] ${res.sha256.slice(0, 12)} ${res.already ? 'already burned' : 'marked burned'}`);
      return 0;
    }
    const config = loadConfig(root);
    const cfg = { ...P.resolveConfig(opts, config, process.env), root };
    if (command === 'list') {
      const listing = await P.listPool(cfg);
      const out = {
        ok: listing.ok,
        tool: 'license-pool-fetch',
        command,
        source: listing.source,
        label: listing.label || null,
        count: listing.entries ? listing.entries.length : 0,
        entries: listing.entries || [],
        error: listing.ok ? undefined : listing.error,
        reason: listing.ok ? undefined : listing.reason,
        config: P.describeConfig(cfg),
      };
      if (opts.json) print(JSON.stringify(out));
      else if (!listing.ok) error(`[license-pool-fetch] ${listing.error}`);
      else {
        print(`[license-pool-fetch] ${listing.entries.length} block(s) in ${listing.label}`);
        for (const entry of listing.entries) print(`[license-pool-fetch] ${entry.sha256} ${entry.size || '?'} B`);
      }
      if (!listing.ok) process.exitCode = 1;
      return listing.ok ? 0 : 1;
    }
    const accountPath = path.resolve(root, opts.account);
    const lease = await P.leaseBlock({ root, accountPath, cfg, rotate: opts.rotate });
    const out = { tool: 'license-pool-fetch', command, config: P.describeConfig(cfg), ...lease };
    if (opts.json) print(JSON.stringify(out));
    else if (!lease.ok) error(`[license-pool-fetch] lease failed: ${lease.error || lease.reason}`);
    else {
      print(
        `[license-pool-fetch] ${lease.reused ? 'reused' : 'leased'} ${lease.sha256} (${lease.size} B, ${lease.source}) ` +
          `account ${lease.accountKey} -> ${lease.rel}`,
      );
    }
    if (!lease.ok) process.exitCode = 1;
    return lease.ok ? 0 : 1;
  } catch (err) {
    const message = P.scrub(err.message, P.resolveConfig({}, {}, process.env).token);
    if (opts.json) print(JSON.stringify({ ok: false, tool: 'license-pool-fetch', command, error: message }));
    else error(`[license-pool-fetch] ${command} failed: ${message}`);
    process.exitCode = 1;
    return 1;
  }
}

module.exports = { HELP, parseArgs, main };

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`[license-pool-fetch] failed: ${error.message}`);
      process.exitCode = 1;
    },
  );
}
