#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};

// tools/check-accounts.js — параллельно проверить вход по пулу аккаунтов (read-only для источника).
// Копирует выбранные accounts/bot-N.json в рабочий каталог, логинится через Client (опционально
// через пул прокси) и пишет отчёт: ok / account-not-found (LoginFailed 3) / rate-limited (1) /
// proxy / other. Живые аккаунты можно сразу скопировать в другой каталог (--copy-alive).
//
//   node tools/check-accounts.js --accounts-dir ~/nulls/accounts --sample 100 \
//     --proxy-pool ~/nb-fleet/proxies.json --work-dir /tmp/check-work \
//     --report-file ~/nb-fleet/check-report.json --copy-alive ~/nb-fleet/accounts --copy-start 1001

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const Client = require('../lib/Client');
const Store = require('../lib/Store');
const HomeRegion = require('../lib/HomeRegion');

const BOOLEAN_FLAGS = new Set(['help', 'all', 'verbose']);
const DEFAULTS = {
  accountsDir: 'accounts',
  prefix: 'bot',
  sample: 20,
  concurrency: 6,
  proxyRetries: 2,
  connectTimeoutMs: 45000,
  workDir: '',
  reportFile: '',
  copyAlive: '',
  copyStart: 1,
  region: 'mix',
};

function parseArgs(argv) {
  const options: Record<string, any> = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--')) {
      positional.push(item);
      continue;
    }
    const [raw, ...inline] = item.slice(2).split('=');
    const key = raw.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (BOOLEAN_FLAGS.has(raw)) {
      options[key] = inline.length ? !['false', '0', 'no'].includes(inline.join('=')) : true;
      continue;
    }
    const value = inline.length ? inline.join('=') : argv[++i];
    if (value === undefined || (inline.length === 0 && value.startsWith('--')))
      throw new Error(`Для --${raw} нужно значение`);
    options[key] = value;
  }
  return { options, positional };
}

function num(value, fallback, name, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed)))
    throw new Error(`--${name}: нужно число ${integer ? 'целое ' : ''}в диапазоне ${min}..${max}, получено ${value}`);
  return parsed;
}

function isRegistered(account) {
  return !!(account && account.passToken && (account.hi || account.lo));
}

function helpText() {
  return `tools/check-accounts.js — проверка входа по пулу аккаунтов

  --accounts-dir DIR       исходный каталог (${DEFAULTS.accountsDir})
  --prefix NAME            префикс файлов ${DEFAULTS.prefix}-N.json
  --all                    проверить все зарегистрированные
  --sample N               равномерная выборка N аккаунтов (${DEFAULTS.sample})
  --start N --count N      диапазон индексов вместо выборки
  --concurrency N          параллельных проверок (${DEFAULTS.concurrency})
  --proxy-pool FILE        пул прокси для Client
  --proxy-retries N        смен прокси на вход (${DEFAULTS.proxyRetries})
  --connect-timeout-ms MS  таймаут входа (${DEFAULTS.connectTimeoutMs})
  --work-dir DIR           рабочий каталог для копий (по умолчанию <root>/.runtime/check-work)
  --report-file FILE       JSON-отчёт
  --copy-alive DIR         копировать живые аккаунты в DIR как bot-<copy-start+N>.json
  --copy-start N           первый индекс для --copy-alive (${DEFAULTS.copyStart})
  --region MODE            какой регион ожидать (mix|RU|KZ); влияет только на отчёт (${DEFAULTS.region})
  --verbose
  --help
`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkOne(file, name, opts, index) {
  const workFile = path.join(opts.workDir, `bot-${index}.json`);
  fs.copyFileSync(file, workFile);
  const client = new Client({
    root: ROOT,
    account: workFile,
    reconnect: false,
    idleTimeout: 30000,
    connectTimeout: opts.connectTimeoutMs,
    proxyPoolFile: opts.proxyPool || undefined,
    proxyRetries: opts.proxyRetries,
    accountKey: path.basename(file),
  });
  let guard = null;
  try {
    const guardPromise = new Promise((_, reject) => {
      guard = setTimeout(() => {
        try {
          client.close();
        } catch {}
        reject(Object.assign(new Error('check timeout'), { code: 'TIMEOUT' }));
      }, opts.connectTimeoutMs + 5000);
      guard.unref?.();
    });
    await Promise.race([client.connect(), guardPromise]);
    let home = null;
    try {
      home = HomeRegion(client.home);
    } catch {}
    return {
      index,
      name: client.account?.name || null,
      ok: true,
      serverCode: null,
      reason: null,
      error: null,
      region: home?.country || null,
      homeHost: home?.host || null,
      account: client.account,
    };
  } catch (error) {
    return {
      index,
      name,
      ok: false,
      serverCode: error?.details?.serverCode ?? null,
      reason: error?.details?.reason ?? null,
      error: error?.message || String(error),
      code: error?.code || null,
    };
  } finally {
    clearTimeout(guard);
    try {
      client.close();
    } catch {}
    await sleep(80);
  }
}

async function main() {
  const { options } = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  const opts = {
    accountsDir: path.resolve(ROOT, String(options.accountsDir ?? DEFAULTS.accountsDir)),
    prefix: String(options.prefix ?? DEFAULTS.prefix),
    all: !!options.all,
    sample: num(options.sample, DEFAULTS.sample, 'sample', { min: 1, max: 100000, integer: true }),
    start: num(options.start, 0, 'start', { min: 0, max: 1000000, integer: true }),
    count: num(options.count, 0, 'count', { min: 0, max: 100000, integer: true }),
    concurrency: num(options.concurrency, DEFAULTS.concurrency, 'concurrency', { min: 1, max: 100, integer: true }),
    proxyPool: options.proxyPool ? path.resolve(ROOT, String(options.proxyPool)) : '',
    proxyRetries: num(options.proxyRetries, DEFAULTS.proxyRetries, 'proxy-retries', { min: 0, max: 20, integer: true }),
    connectTimeoutMs: num(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs, 'connect-timeout-ms', {
      min: 5000,
      max: 300000,
    }),
    workDir: path.resolve(ROOT, String(options.workDir || path.join('.runtime', 'check-work'))),
    reportFile: options.reportFile ? path.resolve(ROOT, String(options.reportFile)) : '',
    copyAlive: options.copyAlive ? path.resolve(ROOT, String(options.copyAlive)) : '',
    copyStart: num(options.copyStart, DEFAULTS.copyStart, 'copy-start', { min: 1, max: 10000000, integer: true }),
    region: String(options.region ?? DEFAULTS.region),
    verbose: !!options.verbose,
  };

  global.Debugger = {
    info: () => {},
    warn: (...args) => {
      if (opts.verbose) console.error('WARN', ...args);
    },
    error: (...args) => {
      if (opts.verbose) console.error('ERROR', ...args);
    },
  };

  const pattern = new RegExp(`^${opts.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.json$`);
  const all = [];
  for (const name of fs.readdirSync(opts.accountsDir)) {
    const match = pattern.exec(name);
    if (!match) continue;
    const index = Number(match[1]);
    const file = path.join(opts.accountsDir, name);
    let account;
    try {
      account = Store.read(file, {});
    } catch {
      continue;
    }
    if (!isRegistered(account)) continue;
    all.push({ index, file, name: account.name || null, account });
  }
  all.sort((a, b) => a.index - b.index);

  let selected;
  if (opts.all) selected = all;
  else if (opts.count > 0) selected = all.filter((x) => x.index >= opts.start && x.index < opts.start + opts.count);
  else {
    const step = Math.max(1, Math.floor(all.length / Math.max(1, opts.sample)));
    selected = [];
    for (let i = 0; i < all.length && selected.length < opts.sample; i += step) selected.push(all[i]);
  }

  fs.mkdirSync(opts.workDir, { recursive: true });
  if (opts.copyAlive) fs.mkdirSync(opts.copyAlive, { recursive: true });

  console.log(
    `проверка: всего зарегистрировано ${all.length}, выбрано ${selected.length}, concurrency=${opts.concurrency}, ` +
      `proxy=${opts.proxyPool || 'direct'}`,
  );
  const results = [];
  let next = 0;
  let copyIndex = opts.copyStart;
  const startedAt = Date.now();
  const worker = async () => {
    while (next < selected.length) {
      const item = selected[next++];
      const result = await checkOne(item.file, item.name, opts, item.index);
      result.sourceFile = path.basename(item.file);
      if (result.ok && opts.copyAlive) {
        const target = path.join(opts.copyAlive, `bot-${copyIndex++}.json`);
        const account = result.account || {};
        delete result.account;
        Store.write(target, account);
        result.copiedTo = path.basename(target);
      } else {
        delete result.account;
      }
      results.push(result);
      const marker = result.ok
        ? `OK ${result.region || '?'} ${result.copiedTo ? '-> ' + result.copiedTo : ''}`
        : result.serverCode === 3
          ? 'DELETED (3)'
          : result.serverCode === 1
            ? 'RATE (1)'
            : `FAIL ${result.code || ''}`;
      console.log(
        `#${item.index} ${item.name || '?'} ${marker}` +
          (!result.ok && result.serverCode !== 3 ? ` ${result.error || ''}` : ''),
      );
      if (opts.reportFile && results.length % 5 === 0) writeReport();
    }
  };
  const writeReport = () => {
    const summary = { total: results.length, ok: 0, deleted: 0, rate: 0, proxy: 0, other: 0 };
    for (const r of results) {
      if (r.ok) summary.ok++;
      else if (r.serverCode === 3 || r.reason === 'account-not-found') summary.deleted++;
      else if (r.serverCode === 1) summary.rate++;
      else if (r.code === 'PROXY_FAILED' || /proxy|прокси/i.test(r.error || '')) summary.proxy++;
      else summary.other++;
    }
    const report = {
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: results.length >= selected.length ? new Date().toISOString() : null,
      accountsDir: opts.accountsDir,
      proxyPool: opts.proxyPool || null,
      selected: selected.length,
      done: results.length,
      summary,
      results,
    };
    if (opts.reportFile) Store.write(opts.reportFile, report);
    return report;
  };

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, selected.length) }, worker));
  const report = writeReport();
  console.log(
    `итог: проверено ${report.done}/${report.selected}: ok=${report.summary.ok}, deleted=${report.summary.deleted}, ` +
      `rate=${report.summary.rate}, proxy=${report.summary.proxy}, other=${report.summary.other}, ` +
      `время ${Math.round((Date.now() - startedAt) / 1000)} с`,
  );
  try {
    fs.rmSync(opts.workDir, { recursive: true, force: true });
  } catch {}
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, checkOne };
