#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// Run one client CLI command through fresh ProxyScrape proxies, one by one,
// until it succeeds. No pre-validation: a proxy is tried "on the fly" and the
// next one is taken if the attempt fails.
//
//   node tools/live-proxy-run.js --account accounts/x.json join-room --code XDFWWWQ
//   node tools/live-proxy-run.js --account accounts/x.json --max 40 --timeout 20000 login
//
// The proxy list is pulled from ProxyScrape v4 (socks5 + socks4 + http) and
// cached in .runtime/live-proxies.txt for --cache-ttl seconds.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const CACHE = path.join(ROOT, '.runtime', 'live-proxies.txt');

async function fetchProxies() {
  const out = [];
  for (const proto of ['socks5', 'socks4', 'http']) {
    const r = await fetch(
      `https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=${proto}&proxy_format=ipport&format=text`,
      { signal: AbortSignal.timeout(15000) },
    );
    const t = await r.text();
    for (const line of t.split('\n')) {
      const m = line.trim().match(/^(\d+\.\d+\.\d+\.\d+):(\d+)$/);
      if (m) out.push(`${proto}://${m[1]}:${m[2]}`);
    }
  }
  // shuffle
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, out.join('\n'));
  return out;
}

function loadCached(maxAgeMs) {
  try {
    const st = fs.statSync(CACHE);
    if (Date.now() - st.mtimeMs < maxAgeMs) {
      return fs.readFileSync(CACHE, 'utf8').split('\n').filter(Boolean);
    }
  } catch {}
  return null;
}

function runOnce(args, env, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'Program.js'), ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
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
      resolve({ ok: false, timeout: true, out });
    }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, out });
    });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  let max = 40;
  let timeout = 20000;
  let proxy = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--max') {
      max = Number(argv[++i]);
      continue;
    }
    if (argv[i] === '--timeout') {
      timeout = Number(argv[++i]);
      continue;
    }
    if (argv[i] === '--live-proxy') {
      proxy = { live: true };
      continue;
    }
    rest.push(argv[i]);
  }
  const list = (await fetchProxies()).filter((u) => u.startsWith('socks5://'));
  console.error(`[live-proxy-run] fetched ${list.length} socks5 proxies`);
  const succeeded = [];
  for (let n = 0; n < Math.min(max, list.length); n++) {
    const url = list[n];
    const { out } = await runOnce([...rest, '--proxy', url], {}, timeout);
    const ok = /"confirmed":\s*true/.test(out) || /state":\s*"online"/.test(out);
    console.error(`[live-proxy-run] try ${n + 1}/${max} ${url} -> ${ok ? 'OK' : 'fail'}`);
    if (ok) {
      succeeded.push(url);
      console.log(out);
      process.exit(0);
    }
    if (succeeded.length) break;
  }
  console.error('[live-proxy-run] no proxy worked');
  process.exit(1);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
