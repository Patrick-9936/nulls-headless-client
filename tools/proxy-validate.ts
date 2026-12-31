#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// Fast game-handshake validation (ClientHello -> ServerHello) of a proxy list.
// node tools/proxy-validate.js --list .runtime/raw-proxies.txt --out .runtime/good.txt [--concurrency 150] [--timeout 5000]
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const Pool = require('../lib/ProxyPool');
function arg(n, f) { const i = process.argv.indexOf('--'+n); if (i<0) return f; const v = process.argv[i+1]; return v===undefined||v.startsWith('--')?true:v; }
const listFile = path.resolve(ROOT, arg('list', '.runtime/raw-proxies.txt'));
const outFile = path.resolve(ROOT, arg('out', '.runtime/good-proxies.txt'));
const concurrency = Number(arg('concurrency', 150));
const timeoutMs = Number(arg('timeout', 5000));
const max = Number(arg('max', 0));
let list = [...new Set(fs.readFileSync(listFile,'utf8').split('\n').map(s=>s.trim()).filter(Boolean))];
// interleave protocols
const buckets = { socks5: [], socks4: [], http: [] };
for (const u of list) { const m = u.match(/^(socks5|socks4|http):/); if (m) buckets[m[1]].push(u); }
const mixed = [];
const keys = ['socks5','socks4','http'];
for (let i = 0; mixed.length < list.length; i++) { for (const k of keys) if (buckets[k][i]) mixed.push(buckets[k][i]); }
list = mixed;
if (max > 0) list = list.slice(0, max);
const { config, helloFrame } = Pool.loadGameConfig(ROOT);
(async () => {
  const t0 = Date.now();
  const good = [];
  let next = 0, done = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      const u = list[i];
      const r = await Pool.checkHello(u, { config, helloFrame, timeoutMs });
      done++;
      if (r.ok) {
        good.push({ url: u, latencyMs: r.latencyMs, tunnelMs: r.tunnelMs });
        console.log('GOOD', u, r.latencyMs + 'ms');
      }
      if (done % 200 === 0) console.error(`[validate] ${done}/${list.length} good=${good.length} ${((Date.now()-t0)/1000).toFixed(0)}s`);
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, list.length)}, worker));
  // sort by socks5 first? keep by latency, but keep protocol mix
  good.sort((a,b)=>a.latencyMs-b.latencyMs);
  fs.writeFileSync(outFile + '.json', JSON.stringify(good, null, 2));
  fs.writeFileSync(outFile, good.map(g=>g.url).join('\n'));
  console.error(`[validate] DONE total=${list.length} good=${good.length} in ${((Date.now()-t0)/1000).toFixed(0)}s -> ${outFile}`);
  process.exit(good.length ? 0 : 1);
})();
