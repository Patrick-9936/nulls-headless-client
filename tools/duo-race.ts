#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// duo-race.js — keep one account persistently online via a raced free proxy.
// Spawns N duo-bot.js attempts in parallel through fresh ProxyScrape proxies;
// the first that prints DUO_WIN stays alive, the rest are killed. If the winner
// exits, the race starts again with a new list.
//
//   node tools/duo-race.js --account accounts/koch.json --code XDFWWWQ \
//        [--brawler 16:0] [--slot 0] [--concurrency 8] [--timeout 15000]

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const account = arg('account');
const proxyListFile = arg('proxy-list', path.join(ROOT, '.runtime', 'duo-proxies.txt'));
const concurrency = Math.max(1, Number(arg('concurrency', 8)));
const timeoutMs = Math.max(5000, Number(arg('timeout', 15000)));
const name = path.basename(String(account || 'bot'), '.json');
const logFile = path.join(ROOT, '.runtime', `duo-${name}.log`);

if (!account) {
  console.error('usage: duo-race.js --account FILE [--code X] [--brawler 16:N] [--slot N]');
  process.exit(2);
}

const passArgs = [];
for (const key of ['code', 'brawler', 'slot', 'ready-ms']) {
  const v = arg(key, undefined);
  if (v !== undefined) passArgs.push('--' + key, String(v));
}
if (arg('no-move', false)) passArgs.push('--no-move');
if (arg('buy', false)) passArgs.push('--buy');
if (arg('buy-format', undefined) !== undefined) passArgs.push('--buy-format', String(arg('buy-format')));

function log(...a) {
  const line = `[${new Date().toISOString()}] [${name}] ${a.join(' ')}`;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, line + '\n');
  } catch {}
}

const verifiedOnly = !!arg('verified-only', false);

function readVerified() {
  try {
    const cached = JSON.parse(fs.readFileSync(path.join(ROOT, '.runtime', 'proxies.json'), 'utf8'));
    const entries = (cached.proxies || []).filter((e) => e && typeof e.url === 'string');
    // Prefer SOCKS5 (needed for UDP battle relay); known UDP-capable relay first.
    const preferred = 'socks5://195.36.19.23:1080';
    entries.sort((a, b) => {
      if (a.url === preferred) return -1;
      if (b.url === preferred) return 1;
      const as = a.protocol === 'socks5' ? 0 : 1;
      const bs = b.protocol === 'socks5' ? 0 : 1;
      if (as !== bs) return as - bs;
      return (a.latencyMs || 99999) - (b.latencyMs || 99999);
    });
    return entries.map((e) => e.url);
  } catch {
    return [];
  }
}

async function refreshPool() {
  const { spawnSync } = require('node:child_process');
  log('refreshing proxy pool (proxyscrape only, no direct)...');
  spawnSync(
    process.execPath,
    [path.join(ROOT, 'tools/proxy-pool.js'), 'once', '--budget-ms', '90000', '--candidates', '4000', '--concurrency', '250', '--game-concurrency', '100'],
    { cwd: ROOT, env: { ...process.env, NULLS_NO_DIRECT: '1' }, stdio: 'ignore', timeout: 120000 },
  );
}

async function fetchProxies() {
  if (verifiedOnly) {
    let list = readVerified();
    if (!list.length) {
      await refreshPool();
      list = readVerified();
    }
    return list;
  }
  try {
    const list = [];
    const urls = [
      'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=socks5&proxy_format=ipport&format=text',
      'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=socks4&proxy_format=ipport&format=text',
      'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http&proxy_format=ipport&format=text',
    ];
    for (let ui = 0; ui < urls.length; ui++) {
      const proto = ['socks5', 'socks4', 'http'][ui];
      try {
        const r = await fetch(urls[ui], { signal: AbortSignal.timeout(12000) });
        const t = await r.text();
        for (const line of t.split('\n')) {
          const m = line.trim().match(/^(\d+\.\d+\.\d+\.\d+):(\d+)$/);
          if (m) list.push(`${proto}://${m[1]}:${m[2]}`);
        }
      } catch {}
    }
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    // Put previously verified game-handshake proxies (socks5) at the front.
    try {
      const cached = JSON.parse(fs.readFileSync(path.join(ROOT, '.runtime', 'proxies.json'), 'utf8'));
      const good = (cached.proxies || [])
        .filter((e) => e && typeof e.url === 'string' && /^(socks5|socks4|http):\/\//.test(e.url))
        .sort((a, b) => (b.score || 0) - (a.score || 0))
        .map((e) => e.url);
      // Known live proxies from our earlier tests
      for (const extra of ['socks5://111.119.162.248:10989', 'socks5://167.99.3.26:5461', 'socks5://111.119.162.248:10954'])
        if (!good.includes(extra)) good.unshift(extra);
      const seen = new Set();
      const merged = [];
      for (const u of [...good, ...list]) if (!seen.has(u)) { seen.add(u); merged.push(u); }
      list.length = 0;
      list.push(...merged);
    } catch {}
    try {
      fs.mkdirSync(path.dirname(proxyListFile), { recursive: true });
      fs.writeFileSync(proxyListFile, list.join('\n'));
    } catch {}
    return list;
  } catch (e) {
    log('proxy fetch failed:', e.message);
    try {
      return fs.readFileSync(proxyListFile, 'utf8').split('\n').filter(Boolean);
    } catch {
      return [];
    }
  }
}

function cleanupChild(child) {
  try {
    child.kill('SIGKILL');
  } catch {}
}

async function raceOnce(proxies) {
  return await new Promise((resolve) => {
    let next = 0;
    let winner = null;
    let finished = false;
    const active = new Set();

    const finish = (code) => {
      if (finished) return;
      finished = true;
      for (const c of active) if (c !== winner) cleanupChild(c);
      active.clear();
      if (winner) {
        // wait for winner to exit; winner's stdout continues to be logged
        winner.on('exit', (exitCode) => resolve({ winner: true, code: exitCode }));
      } else resolve({ winner: false, code });
    };

    const launch = () => {
      if (finished || winner) return;
      while (active.size < concurrency && next < proxies.length) {
        const proxy = proxies[next++];
        const child = spawn(
          process.execPath,
          [path.join(__dirname, 'duo-bot.js'), '--account', account, '--proxy', proxy, ...passArgs],
          { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NULLS_PROXY_TIMEOUT_MS: '4000' } },
        );
        active.add(child);
        let out = '';
        const timer = setTimeout(() => {
          if (winner === child) return;
          active.delete(child);
          cleanupChild(child);
          launch();
        }, timeoutMs);
        const onData = (d) => {
          out += d.toString();
          if (out.length > 200000) out = out.slice(-100000);
          if (winner) {
            fs.appendFileSync(logFile, d.toString());
            return;
          }
          if (/DUO_WIN /.test(out)) {
            clearTimeout(timer);
            winner = child;
            lastGood = proxy;
            log('WIN', proxy);
            fs.appendFileSync(logFile, d.toString());
            // keep streaming winner's output
            child.stdout.removeListener('data', onData);
            child.stderr.removeListener('data', onData);
            child.stdout.on('data', (x) => fs.appendFileSync(logFile, x.toString()));
            child.stderr.on('data', (x) => fs.appendFileSync(logFile, x.toString()));
            for (const c of active) if (c !== child) cleanupChild(c);
            active.clear();
            active.add(child);
            finish(0);
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', () => {
          clearTimeout(timer);
          if (winner === child) return;
          active.delete(child);
          if (!finished) launch();
        });
      }
      if (!winner && active.size === 0 && next >= proxies.length) finish(1);
    };
    launch();
  });
}

let lastGood = null;

async function main() {
  log('race started', { concurrency, timeoutMs, account });
  let delay = 1000;
  while (true) {
    let proxies = await fetchProxies();
    if (lastGood) {
      const idx = proxies.indexOf(lastGood);
      if (idx > 0 || idx < 0) {
        if (idx >= 0) proxies.splice(idx, 1);
        proxies.unshift(lastGood);
      }
    }
    if (verifiedOnly) proxies = proxies.slice(0, 3);
    if (!proxies.length) {
      log('no proxies, retry in', delay);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30000);
      continue;
    }
    log('have', proxies.length, 'proxies');
    const res = await raceOnce(proxies);
    if (res.winner) {
      log('winner exited code', res.code, '— restarting race');
      await new Promise((r) => setTimeout(r, 1500));
    } else {
      log('no winner in this batch, retrying');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

main().catch((e) => {
  log('fatal', e?.stack || e?.message || e);
  process.exit(1);
});
