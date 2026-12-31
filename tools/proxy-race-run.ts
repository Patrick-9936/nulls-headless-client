#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// proxy-race-run.js — race free proxies to run a single-session probe client.
//   node tools/proxy-race-run.js --account accounts/koch.json --script tools/brawler-buy.js \
//        --args "--brawler 16:1 --no-buy" [--proxy-list .runtime/raw-proxies.txt] \
//        [--concurrency 30] [--timeout 12000] [--marker ONLINE] [--log FILE]
// The first child to print the marker is kept alive (all others killed); its full
// output is printed and appended to --log. All connections go through --proxy.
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
const script = arg('script');
const extraArgs = String(arg('args', '')).trim() ? String(arg('args')).trim().split(/\s+/) : [];
const proxyListFile = path.resolve(ROOT, String(arg('proxy-list', '.runtime/raw-proxies.txt')));
const concurrency = Math.max(1, Number(arg('concurrency', 30)));
const timeoutMs = Math.max(3000, Number(arg('timeout', 12000)));
const marker = String(arg('marker', 'ONLINE'));
const logFile = arg('log', null);
const accountName = path.basename(String(account || 'bot'), '.json');
if (!account || !script) {
  console.error('usage: proxy-race-run.js --account FILE --script FILE [--args "..."]');
  process.exit(2);
}
const scriptPath = path.isAbsolute(String(script)) ? String(script) : path.join(ROOT, String(script));
const log = (...a) => console.error(`[race:${accountName}]`, ...a);
function writeLog(text) {
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, text);
  } catch {}
}
function loadProxies() {
  const set = new Set();
  const lists = [proxyListFile];
  for (const f of lists) {
    try {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const u = line.trim();
        if (/^(socks5|socks4|http):\/\/\d+\.\d+\.\d+\.\d+:\d+$/.test(u)) set.add(u);
      }
    } catch {}
  }
  const arr = [...set];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function runOnce(proxies) {
  return await new Promise((resolve) => {
    let next = 0;
    let winner = null;
    let finished = false;
    const active = new Set();
    const kill = (c) => {
      try { c.kill('SIGKILL'); } catch {}
    };
    const done = (res) => {
      if (finished) return;
      finished = true;
      resolve(res);
    };
    const launch = () => {
      if (finished || winner) return;
      while (active.size < concurrency && next < proxies.length) {
        const proxy = proxies[next++];
        const child = spawn(
          process.execPath,
          [scriptPath, '--account', account, '--proxy', proxy, ...extraArgs],
          { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NULLS_PROXY_TIMEOUT_MS: '5000' } },
        );
        active.add(child);
        let out = '';
        let won = false;
        const timer = setTimeout(() => {
          if (won) return;
          active.delete(child);
          kill(child);
          launch();
        }, timeoutMs);
        const feed = (chunk) => {
          const s = chunk.toString();
          if (won) {
            process.stdout.write(s);
            writeLog(s);
            return;
          }
          out += s;
          if (out.length > 160000) out = out.slice(-80000);
          if (out.includes(marker)) {
            won = true;
            winner = child;
            clearTimeout(timer);
            log('WIN', proxy);
            for (const c of active) if (c !== child) kill(c);
            active.clear();
            active.add(child);
            process.stdout.write(out);
            writeLog(out);
          }
        };
        child.stdout.on('data', feed);
        child.stderr.on('data', feed);
        child.on('exit', (code) => {
          clearTimeout(timer);
          if (won) {
            log('winner exited', code);
            done({ winner: true, proxy, code });
            return;
          }
          active.delete(child);
          if (!finished) launch();
        });
      }
      if (!winner && active.size === 0 && next >= proxies.length) done({ winner: false });
    };
    launch();
  });
}

async function main() {
  const proxies = loadProxies();
  log('proxies', proxies.length, 'concurrency', concurrency, 'timeout', timeoutMs, 'marker', marker);
  let rounds = 0;
  while (rounds++ < 20) {
    const res = await runOnce(proxies);
    if (res.winner) {
      log('done via', res.proxy, 'code', res.code);
      process.exit(res.code || 0);
    }
    log('round', rounds, 'no winner, retrying with fresh shuffle');
    const fresh = loadProxies();
    proxies.length = 0;
    proxies.push(...fresh);
  }
  log('FAILED no proxy connected');
  process.exit(1);
}
main().catch((e) => { log('fatal', e?.stack || e?.message || e); process.exit(1); });
