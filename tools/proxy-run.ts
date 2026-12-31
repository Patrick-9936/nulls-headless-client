#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// proxy-run.js — race any tool script through free proxies, on the fly (no pre-validation).
// Usage:
//   node tools/proxy-run.js --account accounts/bratan.json --list .runtime/raw-proxies.txt \
//        --concurrency 16 --timeout 25000 --marker "ONLINE" -- <script.js> [args...] [--proxy <url>]
// Spawns <script.js> ... --proxy URL for each proxy; first that prints --marker wins,
// others are killed; winner keeps running and its exit code is returned.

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
const listFile = arg('list', path.join(ROOT, '.runtime', 'raw-proxies.txt'));
const concurrency = Math.max(1, Number(arg('concurrency', 16)));
const timeoutMs = Math.max(5000, Number(arg('timeout', 25000)));
const marker = new RegExp(arg('marker', 'ONLINE'));
const sep = process.argv.indexOf('--');
const cmdArgs = sep >= 0 ? process.argv.slice(sep + 1) : [];
const script = cmdArgs.shift();
if (!script) {
  console.error('usage: proxy-run.js --account FILE --marker RE -- script.js [args...]');
  process.exit(2);
}
const name = path.basename(String(account || 'run'), '.json');
const logFile = path.join(ROOT, '.runtime', `proxy-run-${name}.log`);

let proxies = [];
try {
  proxies = fs.readFileSync(listFile, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
} catch (e) {
  console.error('cannot read list', listFile, e.message);
  process.exit(2);
}
// Shuffle so attempts don't all hit the same subnet block.
for (let i = proxies.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1));
  [proxies[i], proxies[j]] = [proxies[j], proxies[i]];
}
// Prefer a mix: take first ~1/3 socks5, rest random (already shuffled).
console.error(`[proxy-run] ${proxies.length} proxies, concurrency ${concurrency}, marker ${marker}`);

function spawnOne(proxy) {
  const args = [path.join(ROOT, script), ...(account ? ['--account', account] : []), ...cmdArgs, '--proxy', proxy];
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NULLS_PROXY_TIMEOUT_MS: process.env.NULLS_PROXY_TIMEOUT_MS || '5000' },
  });
  return child;
}

let next = 0;
let tries = 0;
let winner = null;
let finished = false;
const active = new Set();

function lineOut(proxy, tag, text) {
  const line = `[${new Date().toISOString()}] [${tag}] [${proxy}] ${text}`;
  try { fs.appendFileSync(logFile, line + '\n'); } catch {}
  process.stdout.write(line + '\n');
}

async function main() {
  while (!finished) {
    if (!winner && next < proxies.length) {
      while (active.size < concurrency && next < proxies.length && !winner) {
        const proxy = proxies[next++];
        tries++;
        const child = spawnOne(proxy);
        active.add(child);
        let out = '';
        let won = false;
        const timer = setTimeout(() => {
          if (child === winner) return;
          active.delete(child);
          try { child.kill('SIGKILL'); } catch {}
        }, timeoutMs);
        const onData = (d) => {
          const s = d.toString();
          out += s;
          if (!won && !winner) {
            const m = marker.exec(out);
            if (m) {
              won = true;
              winner = child;
              clearTimeout(timer);
              console.error(`[proxy-run] WIN proxy=${proxy} tries=${tries}`);
              for (const c of active) {
                if (c !== child) {
                  active.delete(c);
                  try { c.kill('SIGKILL'); } catch {}
                }
              }
              active.clear();
              active.add(child);
              lineOut(proxy, 'out', out.trim());
              out = '';
            }
          } else if (child === winner) {
            process.stdout.write(s);
            try { fs.appendFileSync(logFile, s); } catch {}
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', (code) => {
          clearTimeout(timer);
          if (child === winner) {
            finished = true;
            const tail = out.trim();
            if (tail) {
              process.stdout.write(tail + '\n');
              try { fs.appendFileSync(logFile, tail + '\n'); } catch {}
            }
            console.error(`[proxy-run] winner exited code=${code}`);
            process.exit(code || 0);
          }
          active.delete(child);
          if (!finished) launch();
        });
      }
    }
    if (!winner && active.size === 0 && next >= proxies.length) {
      console.error('[proxy-run] no proxy worked');
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}
function launch() {
  while (!winner && active.size < concurrency && next < proxies.length) {
    const proxy = proxies[next++];
    tries++;
    const child = spawnOne(proxy);
    active.add(child);
    let won = false;
    let out = '';
    child._timer = setTimeout(() => {
      if (child === winner) return;
      active.delete(child);
      try { child.kill('SIGKILL'); } catch {}
      launch();
    }, timeoutMs);
    const onData = (d) => {
      const s = d.toString();
      out += s;
      if (!won && !winner) {
        if (marker.test(out)) {
          won = true;
          winner = child;
          clearTimeout(child._timer);
          console.error(`[proxy-run] WIN proxy=${proxy} tries=${tries}`);
          for (const c of active) {
            if (c !== child) {
              active.delete(c);
              try { c.kill('SIGKILL'); } catch {}
            }
          }
          active.clear();
          active.add(child);
          lineOut(proxy, 'WINLOG', out.trim());
          out = '';
        }
      } else if (child === winner) {
        process.stdout.write(s);
        try { fs.appendFileSync(logFile, s); } catch {}
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(child._timer);
      if (child === winner) {
        if (out.trim()) process.stdout.write(out.trim() + '\n');
        console.error(`[proxy-run] winner exited code=${code}`);
        process.exit(code || 0);
      }
      active.delete(child);
      if (!finished) launch();
    });
  }
}
main();
