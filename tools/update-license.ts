#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// update-license.js — refresh client-license.bin from the latest Nulls Brawl APK
// without downloading the whole 1.36 GB file.
//
// The licence is a custom APK Signing Block entry (id 0x544e3713) stored right
// before the ZIP central directory. We read only the ZIP tail (EOCD) and a small
// window around the central-directory offset with HTTP Range requests, parse the
// signing block and pull the entry out. Metadata is cached in
// .runtime/license-meta.json so repeated checks skip APK range reads.
//
// Usage:
//   node tools/update-license.js                  # check mirror, report, no write
//   node tools/update-license.js --write          # write client-license.bin
//   node tools/update-license.js --write --if-stale   # cron/autorefresh friendly
//   node tools/update-license.js --check          # exit 1 if stale, 2 on error
//   node tools/update-license.js --json           # machine-readable output
//   node tools/update-license.js --url URL        # direct APK URL
//   node tools/update-license.js --mirror URL     # another latest.json
//   node tools/update-license.js --timeout 15000  # per-request timeout, ms

const path = require('node:path');
const L = require('../utils/LicenseUpdater');

const ROOT = L.ROOT;
const HELP = `Usage: node tools/update-license.js [options]

Options:
  --write          save client-license.bin (atomic tmp+rename)
  --if-stale       auto mode: skip APK reads when cache matches, exit 0 when mirror is unreachable
  --check          check only (no write); exit 0 fresh, 1 stale, 2 error
  --json           print one JSON object
  --force          ignore the metadata cache and re-read the APK signing block
  --timeout MS     per-request timeout in milliseconds (default ${L.DEFAULT_TIMEOUT_MS})
  --mirror URL     latest.json URL (default $NULLS_LICENSE_MIRROR or bs-apk-mirror raw)
  --url URL        direct APK URL instead of the mirror
  --out FILE       output licence path relative to the root (default client-license.bin)
  --root DIR       project root for --out/.runtime (default: repository root)
  -h, --help       show this help`;

function parseArgs(argv) {
  const opts = { write: false, ifStale: false, check: false, json: false, force: false, help: false };
  const valueFlags = {
    '--mirror': 'mirror',
    '--url': 'url',
    '--out': 'out',
    '--timeout': 'timeout',
    '--sha256': 'sha256',
    '--root': 'root',
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h') {
      opts.help = true;
      continue;
    }
    const eq = raw.indexOf('=');
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 ? raw.slice(eq + 1) : null;
    if (['--write', '--if-stale', '--check', '--json', '--force', '--help'].includes(flag)) {
      if (inline !== null) {
        const value = !['false', '0', 'no'].includes(inline.toLowerCase());
        if (flag === '--help') opts.help = true;
        else opts[flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
      } else if (flag === '--help') opts.help = true;
      else opts[flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true;
      continue;
    }
    const key = valueFlags[flag];
    if (!key) throw new Error(`unknown option: ${raw}`);
    const value = inline !== null ? inline : argv[++i];
    if (value === undefined || value === '' || (inline === null && value.startsWith('--')))
      throw new Error(`missing value for ${flag}`);
    opts[key] = value;
  }
  if (opts.timeout !== undefined) {
    const ms = Number(opts.timeout);
    if (!Number.isFinite(ms) || ms < 100 || ms > 120000)
      throw new Error('--timeout must be 100–120000 milliseconds');
    opts.timeout = ms;
  }
  return opts;
}

function describeMirror(meta) {
  if (!meta) return 'mirror';
  return [meta.version, meta.build].filter(Boolean).join('/') || 'mirror';
}

function printHuman(result, opts) {
  if (!result.ok) {
    if (result.status === 'offline' && result.cachedFresh) {
      console.error(
        `[license] mirror unreachable: ${result.error} — keeping cached ${result.previous.size} B (sha ${result.previous.head})`,
      );
      return;
    }
    console.error(`[license] update failed: ${result.error}`);
    if (opts.ifStale && result.status === 'offline')
      console.error(`[license] skipped (mirror offline); keeping existing ${result.previous.size} B licence`);
    return;
  }
  const source = result.source === 'url' ? 'url' : 'mirror';
  const version = describeMirror(result.mirror);
  if (result.wrote) {
    console.log(
      `[license] updated ${result.licence_size} B (sha ${result.licence_head}) from ${source} ${version} -> ${result.file}`,
    );
  } else if (result.changed) {
    console.log(
      `[license] update available: ${result.licence_size} B (sha ${result.licence_head}) from ${source} ${version} (dry run, pass --write)`,
    );
  } else {
    console.log(
      `[license] up to date: ${result.licence_size} B (sha ${result.licence_head}) mirror ${version}${result.skippedNetwork ? ' (cached)' : ''}`,
    );
  }
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (argv.includes('--json'))
      console.log(JSON.stringify({ ok: false, status: 'error', reason: 'bad-arguments', error: error.message }));
    else console.error(`[license] update failed: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const write = !!opts.write && !opts.check;
  const result = await L.update({
    root: opts.root ? path.resolve(opts.root) : ROOT,
    out: opts.out || 'client-license.bin',
    mirror: opts.mirror || process.env.NULLS_LICENSE_MIRROR || undefined,
    apkUrl: opts.url,
    timeoutMs: opts.timeout,
    write,
    force: !!opts.force,
    sha256: opts.sha256,
    touchMeta: write || !!opts.ifStale,
  });
  result.checked = true;
  result.check = !!opts.check;
  result.ifStale = !!opts.ifStale;

  if (opts.json) console.log(JSON.stringify(result));
  else printHuman(result, opts);

  if (!result.ok) {
    if (result.status === 'offline' && opts.ifStale) process.exitCode = 0;
    else process.exitCode = opts.check ? 2 : 1;
    return;
  }
  if (opts.check) process.exitCode = result.stale ? 1 : 0;
}

if (require.main === module) {
  main().catch((error) => {
    const json = process.argv.includes('--json');
    if (json) console.log(JSON.stringify({ ok: false, status: 'error', error: error.message }));
    else console.error('[license] update failed: ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs, printHuman, ROOT };
