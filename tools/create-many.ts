#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};

// tools/create-many.js — sequential guest account creation for a bot fleet.
// Uses the same Client + Actions.create-account flow as `Program.js create-account`,
// but keeps one process alive (no per-account Node startup) and handles server limits:
//   LoginFailed 1  -> wait (rate limit), exponential 10..30 min
//   LoginFailed 3  -> account deleted / not found: reset identity, recreate
//   nickname rejected -> generate another nick from lib/Nick.js
//
// Example:
//   node tools/create-many.js --count 10 --start 1 --accounts-dir ../accounts

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const Store = require('../lib/Store');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const Accounts = require('../lib/Accounts');
const TagCodec = require('../utils/TagCodec');

let Nick = null;
try {
  Nick = require('../lib/Nick');
} catch {
  Nick = null;
}

const BOOLEAN_FLAGS = new Set(['verbose', 'dry-run', 'help', 'force']);
const DEFAULTS = {
  count: 10,
  start: '1',
  prefix: 'bot',
  region: 'mix',
  accountsDir: 'accounts',
  proxyPool: '',
  proxyRetries: 3,
  minDelayMs: 5000,
  maxDelayMs: 15000,
  maxAttempts: 4,
  connectTimeoutMs: 60000,
  rateLimitWaitMs: 600000,
  maxRateLimitWaitMs: 1800000,
  maxRateLimitWaits: 2,
  errorBackoffMs: 15000,
  errorBackoffMaxMs: 120000,
  errorPauseMs: 30000,
  maxConsecutiveFailures: 3,
  logMaxBytes: 512 * 1024,
  logKeep: 1,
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const randomBetween = (min, max) => Math.round(min + Math.random() * Math.max(0, max - min));
const maskName = (name) => (typeof name === 'string' && name ? name : '?');

function isRegistered(account) {
  return !!(account && account.passToken && (account.hi || account.lo));
}

// Region per bot: odd index -> RU, even index -> KZ (50/50 mix), or a fixed RU/KZ.
function desiredRegionFor(index, mode = 'mix') {
  if (mode === 'RU' || mode === 'KZ') return mode;
  return index % 2 === 1 ? 'RU' : 'KZ';
}

function normalizeRegionMode(value) {
  const text = String(value ?? 'mix').trim();
  if (/^mix$/i.test(text)) return 'mix';
  const upper = text.toUpperCase();
  if (upper === 'RU' || upper === 'KZ') return upper;
  throw new Error('--region: допустимо mix, RU или KZ');
}

function freshAccount(name) {
  // No deviceId / idForVendor: Client generates a new identity on the next connect.
  return {
    hi: 0,
    lo: 0,
    name,
    passToken: null,
    token: null,
    openDeviceId: '',
    androidId: '',
  };
}

function safeRead(file) {
  try {
    return Store.read(file, {});
  } catch {
    return {};
  }
}

function tagOf(account) {
  try {
    return account.lo ? TagCodec.logicLongToTag(account.hi, account.lo) : null;
  } catch {
    return null;
  }
}

function collectUsedNames(accountsDir) {
  const used = new Set();
  let names = [];
  try {
    names = fs.readdirSync(accountsDir);
  } catch {
    return used;
  }
  for (const name of names) {
    if (!name.endsWith('.json') || name === 'index.json') continue;
    const account = safeRead(path.join(accountsDir, name));
    if (typeof account.name === 'string' && account.name) used.add(account.name.toLowerCase());
  }
  return used;
}

function fallbackName() {
  const words = ['Shadow', 'Blaze', 'Frost', 'Storm', 'Night', 'Ghost', 'Void', 'Neon', 'Steel', 'Nova', 'Pulse', 'Echo'];
  const word = words[Math.floor(Math.random() * words.length)];
  return word + Math.random().toString(36).slice(2, 7);
}

function generateName(used) {
  for (let i = 0; i < 60; i++) {
    const name = Nick ? Nick.makeName(used) : fallbackName();
    const key = String(name).toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    return name;
  }
  const name = 'gx' + Date.now().toString(36).slice(-6);
  used.add(name.toLowerCase());
  return name;
}

function rotate(file, { maxBytes, keep }) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return;
  }
  if (!stat.isFile() || stat.size < maxBytes) return;
  try {
    fs.rmSync(`${file}.${keep}`, { force: true });
  } catch {}
  for (let i = keep - 1; i >= 1; i--) {
    try {
      fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    } catch {}
  }
  try {
    fs.renameSync(file, `${file}.1`);
  } catch {}
}

function makeLogger(file, { maxBytes = DEFAULTS.logMaxBytes, keep = DEFAULTS.logKeep } = {}) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {}
  return function log(message) {
    const line = `${new Date().toISOString()} ${message}`;
    console.log(line);
    try {
      rotate(file, { maxBytes, keep });
      fs.appendFileSync(file, line + '\n', { mode: 0o600 });
    } catch {}
  };
}

function timestamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

let activeClient = null;
let stopping = false;

async function attemptCreate({ file, name, index, regionMode, connectTimeoutMs, verbose, log, proxyPool, proxyRetries }) {
  const client = new Client({
    root: ROOT,
    account: file,
    name,
    reconnect: false,
    connectTimeout: connectTimeoutMs,
    idleTimeout: 30000,
    proxyPoolFile: proxyPool || undefined,
    proxyRetries,
    accountKey: path.basename(file),
  });
  activeClient = client;
  client.on('warning', (error) => {
    if (verbose) log(`#${index} warning: ${error.message}`);
  });
  let guard = null;
  let created = false;
  try {
    const guardPromise = new Promise((_, reject) => {
      guard = setTimeout(() => {
        try {
          client.close();
        } catch {}
        reject(Object.assign(new Error(`таймаут входа ${Math.round(connectTimeoutMs / 1000)} с`), { code: 'TIMEOUT' }));
      }, connectTimeoutMs + 5000);
    });
    guard.unref?.();
    await Promise.race([client.connect(), guardPromise]);
    if (client.state !== 'online') throw new Error(`Клиент не онлайн: ${client.state}`);
    let account = client.account || {};
    if (!isRegistered(account))
      throw new Error('LoginOk не вернул passToken/hi/lo — аккаунт не зарегистрирован');
    created = true;
    Store.write(file, account);
    const result = await Actions.execute(client, 'create-account', {});

    // Region: RU/KZ (mix alternates by index), verified against HomeData (24101).
    const desired = desiredRegionFor(index, regionMode);
    const readHome = () => {
      try {
        return require('../lib/HomeRegion')(client.home);
      } catch {
        return null;
      }
    };
    let home = readHome();
    let regionResult = null;
    if (home?.country !== desired) {
      regionResult = await Actions.execute(client, 'account-region', {
        region: desired,
        timeout: 15000,
        verify: true,
      });
      home = readHome();
    }
    if (home?.country !== desired)
      throw new Error(`регион ${desired} не подтверждён в Home (сейчас ${home?.country || 'неизвестно'})`);
    account = client.account || account;
    account.botRegion = {
      country: desired,
      reference: regionResult?.region || null,
      homeCountry: home.country,
      host: home.host || null,
      verified: true,
      confirmedAt: new Date().toISOString(),
    };
    Store.write(file, account);
    return { ok: true, account, result, region: desired, homeCountry: home.country };
  } catch (error) {
    return { ok: false, error, created };
  } finally {
    clearTimeout(guard);
    try {
      client.close();
    } catch {}
    activeClient = null;
    // Let socket close handlers / AccountLock release settle before the next account.
    await sleep(150);
  }
}

function helpText() {
  return `tools/create-many.js — последовательное создание гостевых аккаунтов

  --count N                 сколько индексов обработать (по умолчанию ${DEFAULTS.count})
  --start N|auto            первый индекс (${DEFAULTS.start}); auto = max существующего + 1
  --prefix NAME             имя файла: <prefix>-N.json (${DEFAULTS.prefix})
  --region MODE             регион: mix (нечётные RU, чётные KZ), RU или KZ (${DEFAULTS.region})
  --accounts-dir DIR        каталог аккаунтов (${DEFAULTS.accountsDir} относительно корня клиента)
  --proxy-pool FILE         JSON-пул прокси (Client proxyPoolFile + ротация)
  --proxy-retries N         попыток смены прокси на вход (${DEFAULTS.proxyRetries})
  --min-delay MS            минимальная пауза между успешными аккаунтами (${DEFAULTS.minDelayMs})
  --max-delay MS            максимальная пауза (${DEFAULTS.maxDelayMs})
  --max-attempts N          попыток на аккаунт (${DEFAULTS.maxAttempts})
  --connect-timeout-ms MS   таймаут входа (${DEFAULTS.connectTimeoutMs})
  --rate-limit-wait MS      пауза при LoginFailed 1, растёт x2 (${DEFAULTS.rateLimitWaitMs})
  --max-rate-limit-wait MS  предел паузы (${DEFAULTS.maxRateLimitWaitMs})
  --max-rate-limit-waits N  сколько раз ждать лимит на один аккаунт (${DEFAULTS.maxRateLimitWaits})
  --error-backoff-ms MS     пауза после ошибки, растёт x2 (${DEFAULTS.errorBackoffMs})
  --error-backoff-max-ms MS предел паузы ошибки (${DEFAULTS.errorBackoffMaxMs})
  --error-pause-ms MS       пауза после полностью проваленного аккаунта (${DEFAULTS.errorPauseMs})
  --max-consecutive-failures N  остановиться после N провалов подряд (${DEFAULTS.maxConsecutiveFailures})
  --log-file FILE           лог (по умолчанию <accounts-dir>/create-many.log)
  --report-file FILE        отчёт (по умолчанию <accounts-dir>/create-report.json)
  --dry-run                 показать план без сети
  --verbose                 писать предупреждения клиента
  --help
`;
}

async function main() {
  const { options } = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  const opts = {
    count: num(options.count, DEFAULTS.count, 'count', { min: 1, max: 10000, integer: true }),
    start: options.start ?? DEFAULTS.start,
    prefix: String(options.prefix ?? DEFAULTS.prefix),
    region: normalizeRegionMode(options.region ?? DEFAULTS.region),
    accountsDir: String(options.accountsDir ?? DEFAULTS.accountsDir),
    proxyPool: options.proxyPool ? path.resolve(ROOT, String(options.proxyPool)) : '',
    proxyRetries: num(options.proxyRetries, DEFAULTS.proxyRetries, 'proxy-retries', { min: 0, max: 20, integer: true }),
    minDelayMs: num(options.minDelayMs, DEFAULTS.minDelayMs, 'min-delay', { min: 0 }),
    maxDelayMs: num(options.maxDelayMs, DEFAULTS.maxDelayMs, 'max-delay', { min: 0 }),
    maxAttempts: num(options.maxAttempts, DEFAULTS.maxAttempts, 'max-attempts', { min: 1, max: 50, integer: true }),
    connectTimeoutMs: num(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs, 'connect-timeout-ms', {
      min: 5000,
      max: 300000,
    }),
    rateLimitWaitMs: num(options.rateLimitWaitMs, DEFAULTS.rateLimitWaitMs, 'rate-limit-wait', { min: 0 }),
    maxRateLimitWaitMs: num(options.maxRateLimitWaitMs, DEFAULTS.maxRateLimitWaitMs, 'max-rate-limit-wait', { min: 0 }),
    maxRateLimitWaits: num(options.maxRateLimitWaits, DEFAULTS.maxRateLimitWaits, 'max-rate-limit-waits', {
      min: 0,
      max: 20,
      integer: true,
    }),
    errorBackoffMs: num(options.errorBackoffMs, DEFAULTS.errorBackoffMs, 'error-backoff-ms', { min: 0 }),
    errorBackoffMaxMs: num(options.errorBackoffMaxMs, DEFAULTS.errorBackoffMaxMs, 'error-backoff-max-ms', { min: 0 }),
    errorPauseMs: num(options.errorPauseMs, DEFAULTS.errorPauseMs, 'error-pause-ms', { min: 0 }),
    maxConsecutiveFailures: num(
      options.maxConsecutiveFailures,
      DEFAULTS.maxConsecutiveFailures,
      'max-consecutive-failures',
      { min: 1, max: 100, integer: true },
    ),
    dryRun: !!options.dryRun,
    verbose: !!options.verbose,
  };
  if (opts.maxDelayMs < opts.minDelayMs) throw new Error('--max-delay не может быть меньше --min-delay');
  if (!/^[a-z0-9_-]+$/i.test(opts.prefix)) throw new Error('--prefix: только латиница, цифры, _ и -');

  const accountsDir = path.resolve(ROOT, opts.accountsDir);
  fs.mkdirSync(accountsDir, { recursive: true });
  const logFile = path.resolve(ROOT, options.logFile || path.join(accountsDir, 'create-many.log'));
  const reportFile = path.resolve(ROOT, options.reportFile || path.join(accountsDir, 'create-report.json'));
  const log = makeLogger(logFile);
  if (options.logFile && path.resolve(ROOT, options.logFile) !== logFile) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
    } catch {}
  }

  // start=auto -> следующий индекс после максимального существующего файла
  let start;
  if (String(opts.start).toLowerCase() === 'auto') {
    let maxIndex = 0;
    const pattern = new RegExp(`^${opts.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.json$`);
    try {
      for (const name of fs.readdirSync(accountsDir)) {
        const match = pattern.exec(name);
        if (match) maxIndex = Math.max(maxIndex, Number(match[1]));
      }
    } catch {}
    start = maxIndex + 1;
  } else {
    start = num(opts.start, 1, 'start', { min: 1, max: 1000000, integer: true });
  }
  const indexes = Array.from({ length: opts.count }, (_, i) => start + i);
  const used = collectUsedNames(accountsDir);

  // Debugger: silence chatty info per packet; warnings/errors only in verbose mode.
  global.Debugger = {
    info: () => {},
    warn: (...args) => {
      if (opts.verbose) log(`warn: ${args.join(' ')}`);
    },
    error: (...args) => {
      if (opts.verbose) log(`error: ${args.join(' ')}`);
    },
  };

  const report = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    accountsDir,
    prefix: opts.prefix,
    requested: opts.count,
    start,
    created: 0,
    skipped: 0,
    failed: 0,
    rateLimited: 0,
    deletedRecreated: 0,
    nickRejected: 0,
    accounts: [],
  };
  const writeReport = () => {
    report.finishedAt = report.accounts.length >= opts.count ? new Date().toISOString() : null;
    try {
      Store.write(reportFile, report);
    } catch (error) {
      log(`не удалось записать отчёт ${reportFile}: ${error.message}`);
    }
  };

  if (!fs.existsSync(path.join(ROOT, 'client-license.bin')) && !opts.dryRun) {
    // NullsLicense.apply кинет понятную ошибку, но проверим заранее, чтобы не гадать.
    log('внимание: client-license.bin отсутствует в корне клиента');
  }

  const onSignal = () => {
    stopping = true;
    try {
      activeClient?.close();
    } catch {}
    log('остановлено по сигналу');
    writeReport();
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  log(
    `старт: count=${opts.count} start=${start} dir=${accountsDir} delay=${opts.minDelayMs}-${opts.maxDelayMs}мс ` +
      `region=${opts.region} proxy=${opts.proxyPool || 'direct'} nick=${Nick ? 'lib/Nick.js' : 'fallback'}` +
      `${opts.dryRun ? ' (dry-run)' : ''}`,
  );

  let consecutiveFailures = 0;
  let processed = 0;
  for (const index of indexes) {
    if (stopping) break;
    const file = path.join(accountsDir, `${opts.prefix}-${index}.json`);
    const existing = safeRead(file);
    if (isRegistered(existing)) {
      report.skipped++;
      processed++;
      report.accounts.push({
        index,
        file: path.basename(file),
        name: existing.name || null,
        tag: tagOf(existing),
        status: 'exists',
        attempts: 0,
      });
      writeReport();
      log(`#${index} уже существует: ${maskName(existing.name)} ${tagOf(existing) || ''} — пропуск`);
      continue;
    }
    if (existing?.passToken && (existing.hi || existing.lo) && !options.force) {
      // Cannot happen with isRegistered, kept for clarity.
    }

    let name = typeof existing?.name === 'string' && existing.name ? existing.name : generateName(used);
    used.add(name.toLowerCase());
    if (opts.dryRun) {
      processed++;
      report.accounts.push({ index, file: path.basename(file), name, tag: null, status: 'planned', attempts: 0 });
      log(`#${index} план: файл ${path.basename(file)} ник ${name}`);
      continue;
    }

    Store.write(file, freshAccount(name));
    let done = false;
    let attempts = 0;
    let rateLimitWaits = 0;
    let deletedRetries = 0;
    let lastError = null;
    while (!done && attempts < opts.maxAttempts && !stopping) {
      attempts++;
      log(`#${index} попытка ${attempts}/${opts.maxAttempts}: ник ${name}`);
      const res = await attemptCreate({
        file,
        name,
        index,
        regionMode: opts.region,
        connectTimeoutMs: opts.connectTimeoutMs,
        verbose: opts.verbose,
        log,
        proxyPool: opts.proxyPool,
        proxyRetries: opts.proxyRetries,
      });
      if (res.ok) {
        const account = res.account;
        done = true;
        report.created++;
        const tag = tagOf(account);
        log(
          `#${index} создан: ${maskName(account.name)} ${tag || ''} region=${res.region} ` +
            `(home=${res.homeCountry}, попыток ${attempts})`,
        );
        report.accounts.push({
          index,
          file: path.basename(file),
          name: account.name || name,
          tag,
          region: res.region,
          homeCountry: res.homeCountry,
          status: 'created',
          attempts,
        });
        break;
      }
      const error = res.error || {};
      const message = error.message || String(error);
      lastError = message;
      const serverCode = error.details?.serverCode ?? null;
      const reason = error.details?.reason ?? null;
      if (res.created) {
        // Аккаунт уже зарегистрирован, но шаг региона/подтверждения не прошёл:
        // не сбрасываем идентичность, просто повторяем (fleet-run доведёт регион сам).
        const wait = Math.min(opts.errorBackoffMaxMs, opts.errorBackoffMs * 2 ** Math.max(0, attempts - 1));
        log(`#${index} аккаунт создан, но регион не подтверждён: ${message} — повтор через ${Math.round(wait / 1000)} с`);
        if (attempts < opts.maxAttempts) await sleep(wait);
        continue;
      }

      if (serverCode === 3 || reason === 'account-not-found') {
        // Сервер удалил/не знает аккаунт: новая идентичность устройства, тот же ник.
        report.deletedRecreated++;
        if (deletedRetries < 2) {
          deletedRetries++;
          attempts--; // не тратим попытку на пересоздание
          Store.write(file, freshAccount(name));
          log(`#${index} LoginFailed 3 (аккаунт не найден) — новая идентичность, повтор ${deletedRetries}/2`);
          await sleep(2000);
          continue;
        }
        log(`#${index} LoginFailed 3 повторяется — прекращаю`);
        break;
      }
      if (serverCode === 1) {
        report.rateLimited++;
        rateLimitWaits++;
        if (rateLimitWaits > opts.maxRateLimitWaits) {
          log(`#${index} LoginFailed 1 (лимит регистрации) — исчерпан лимит ожиданий (${opts.maxRateLimitWaits})`);
          break;
        }
        const wait = Math.min(
          opts.maxRateLimitWaitMs,
          opts.rateLimitWaitMs * 2 ** Math.max(0, rateLimitWaits - 1),
        );
        log(
          `#${index} LoginFailed 1 (лимит регистрации) — пауза ${Math.round(wait / 1000)} с ` +
            `(ожидание ${rateLimitWaits}/${opts.maxRateLimitWaits})`,
        );
        Store.write(file, freshAccount(name));
        await sleep(wait);
        attempts--; // ожидание лимита не расходует попытку
        continue;
      }
      if (/ник|nickname/i.test(message)) {
        report.nickRejected++;
        if (deletedRetries >= 2) break; // too many rejected nicknames
        log(`#${index} ник отклонён: ${message} — генерирую новый`);
        name = generateName(used);
        Store.write(file, freshAccount(name));
        await sleep(randomBetween(3000, 6000));
        // Rejected nickname gets a fresh attempt budget but bounded by deletedRetries counter.
        deletedRetries++;
        continue;
      }
      const wait = Math.min(opts.errorBackoffMaxMs, opts.errorBackoffMs * 2 ** Math.max(0, attempts - 1));
      log(
        `#${index} ошибка: ${message}${serverCode != null ? ` (serverCode=${serverCode})` : ''} — ` +
          `пауза ${Math.round(wait / 1000)} с`,
      );
      if (attempts < opts.maxAttempts) await sleep(wait);
    }

    processed++;
    if (!done) {
      const after = safeRead(file);
      if (isRegistered(after)) {
        // Аккаунт существует, но регион не подтвердился за отведённые попытки.
        done = true;
        report.created++;
        consecutiveFailures = 0;
        log(`#${index} создан, но регион НЕ подтверждён: ${lastError || 'неизвестная ошибка'} (fleet-run доведёт регион)`);
        report.accounts.push({
          index,
          file: path.basename(file),
          name: after.name || name,
          tag: tagOf(after),
          region: null,
          regionVerified: false,
          status: 'created-region-pending',
          attempts,
          error: lastError,
        });
      }
    }
    if (!done) {
      report.failed++;
      consecutiveFailures++;
      report.accounts.push({
        index,
        file: path.basename(file),
        name,
        tag: null,
        status: 'failed',
        attempts,
        error: lastError,
      });
      log(`#${index} НЕ создан после ${attempts} попыт(ок): ${lastError || 'неизвестная ошибка'}`);
      if (consecutiveFailures >= opts.maxConsecutiveFailures) {
        log(`стоп: ${consecutiveFailures} провалов подряд — прекращаю, чтобы не долбить сервер`);
        writeReport();
        break;
      }
      await sleep(opts.errorPauseMs);
    } else {
      consecutiveFailures = 0;
      // Spacing only between successfully created accounts (not after the last index).
      if (index !== indexes[indexes.length - 1]) {
        const delay = randomBetween(opts.minDelayMs, opts.maxDelayMs);
        log(`пауза ${(delay / 1000).toFixed(1)} с перед следующим аккаунтом`);
        await sleep(delay);
      }
    }
    writeReport();
  }

  // Refresh accounts/index.json when using the canonical <root>/accounts directory.
  try {
    if (path.resolve(Accounts.accountsDir(ROOT)) === accountsDir) Accounts.refresh(ROOT);
  } catch (error) {
    log(`реестр аккаунтов не обновлён: ${error.message}`);
  }
  report.finishedAt = new Date().toISOString();
  report.regions = report.accounts.reduce(
    (acc, item) => {
      const key = item.region || 'unknown';
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    },
    { RU: 0, KZ: 0 },
  );
  writeReport();
  log(
    `итог: создано ${report.created}, уже было ${report.skipped}, ошибок ${report.failed}, ` +
      `регионы RU=${report.regions.RU} KZ=${report.regions.KZ}, ` +
      `лимитов ${report.rateLimited}, пересоздано ${report.deletedRecreated}, отклонено ников ${report.nickRejected}` +
      ` [${timestamp()}]`,
  );
  if (report.failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, isRegistered, freshAccount, generateName, desiredRegionFor, normalizeRegionMode };
