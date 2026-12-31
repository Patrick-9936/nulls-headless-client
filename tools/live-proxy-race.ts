#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// Race a client CLI command through many fresh ProxyScrape proxies in PARALLEL.
// First attempt that prints "confirmed": true / state: "online" wins; the rest
// are killed. No pre-validation — proxies are tried on the fly.
//
//   node tools/live-proxy-race.js --account accounts/bratan.json join-room --code XDFWWWQ

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const CACHE = path.join(ROOT, '.runtime', 'live-proxies.txt');

async function fetchProxies() {
  const out = [];
  for (const proto of ['socks5', 'socks4', 'http']) {
    try {
      const r = await fetch(
        `https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=${proto}&proxy_format=ipport&format=text`,
        { signal: AbortSignal.timeout(15000) },
      );
      const t = await r.text();
      for (const line of t.split('\n')) {
        const m = line.trim().match(/^(\d+\.\d+\.\d+\.\d+):(\d+)$/);
        if (m) out.push(`${proto}://${m[1]}:${m[2]}`);
      }
    } catch {}
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, out.join('\n'));
  return out;
}

function attempt(args, proxy, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'Program.js'), ...args, '--proxy', proxy], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const onData = (d) => (out += d.toString());
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve({ ok: false, timeout: true, out, child });
    }, timeoutMs);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve({ ok: /"confirmed":\s*true|state":\s*"online"/.test(out), out, child });
    });
    child._timer = timer;
  });
}

async function main() {
  const argv = process.argv.slice(2);
  let concurrency = 24;
  let timeout = 18000;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--concurrency') {
      concurrency = Number(argv[++i]);
      continue;
    }
    if (argv[i] === '--timeout') {
      timeout = Number(argv[++i]);
      continue;
    }
    rest.push(argv[i]);
  }
  const list = await fetchProxies();
  const socks5 = list.filter((u) => u.startsWith('socks5://'));
  console.error(`[race] ${list.length} proxies (${socks5.length} socks5), concurrency ${concurrency}`);
  let next = 0;
  let done = false;
  let active = new Set();
  let tries = 0;

  await new Promise((resolveAll) => {
    const launch = () => {
      if (done) return;
      while (active.size < concurrency && next < socks5.length) {
        if (next >= socks5.length) break;
        const proxy = socks5[next++];
        tries++;
        const p = attempt(rest, proxy, timeout).then((r) => {
          active.delete(p);
          if (r.ok && !done) {
            done = true;
            console.log(`[race] WIN ${proxy} after ${tries} tries`);
            console.log(r.out);
            for (const c of active) {
              try {
                c.kill('SIGKILL');
              } catch {}
            }
            resolveAll();
            return;
          }
          launch();
        });
        active.add(p);
      }
      if (active.size === 0 && (next >= socks5.length || done)) resolveAll();
    };
    launch();
  });

  if (!done) {
    console.error('[race] no proxy worked');
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
