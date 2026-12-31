#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};

// tools/fleet-run.js — autonomous keep-alive manager for a fleet of accounts on a VPS.
//
// One lightweight Node process holds N in-process Client sessions (Nulls.js/runtime is loaded
// once, so each extra bot costs only a few MB of RSS). Each bot:
//   - logs in with its own accounts/bot-N.json (login only; does not create accounts)
//   - stays online via the client's built-in 5s keep-alive (10108) and reconnects with
//     exponential backoff on disconnects, timeouts, LoginFailed 1 (rate limit) / 3 (deleted)
//   - writes its own log to <logs-dir>/bot-<N>.log (rotated/capped)
//   - optionally runs pluggable modules when they exist:
//       lib/Resident.js   run(client, account, ctx) or run(client) — called once per connection
//       lib/BattleBot.js  play(client, account, ctx) or play(client) — called occasionally
//       client.play(...)  — fallback if a module patched Client.prototype
//
// Status: <status-file> (status.json) rewritten atomically every few seconds:
//   per bot: status (idle|online|connecting|error|stopped), online, phase, error, lastError,
//            lastSeen, onlineSince, attempts, reconnects, actions, rttMs, ...
//
// Example:
//   node --max-old-space-size=96 tools/fleet-run.js \
//     --accounts-dir /home/admin/nb-fleet/accounts \
//     --logs-dir /home/admin/nb-fleet/logs \
//     --status-file /home/admin/nb-fleet/status.json \
//     --pid-file /home/admin/nb-fleet/fleet.pid \
//     --manager-log /home/admin/nb-fleet/logs/fleet.log

const fs = require('node:fs');
const path = require('node:path');
const v8 = require('node:v8');

const ROOT = path.resolve(__dirname, '..');
const Store = require('../lib/Store');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const TagCodec = require('../utils/TagCodec');

const BOOLEAN_FLAGS = new Set(['help', 'verbose', 'no-actions', 'recreate-deleted']);
const DEFAULTS = {
  accountsDir: 'accounts',
  logsDir: 'logs',
  statusFile: 'status.json',
  pidFile: 'fleet.pid',
  managerLog: '',
  prefix: 'bot',
  region: 'mix',
  start: 0,
  count: 0,
  concurrency: 1000,
  connectConcurrency: 6,
  staggerMs: 1000,
  regionConcurrency: 2,
  regionRetryMs: 300000,
  proxyPool: '',
  proxyFile: '',
  proxyRetries: 2,
  proxyRetryMinMs: 3000,
  proxyRetryMaxMs: 60000,
  connectTimeoutMs: 75000,
  idleTimeoutMs: 30000,
  watchdogMs: 75000,
  statusIntervalMs: 3000,
  reconnectMinMs: 5000,
  reconnectMaxMs: 300000,
  reconnectJitter: 0.2,
  stableResetMs: 60000,
  rateLimitCooldownMs: 300000,
  rateLimitMaxMs: 1800000,
  deletedCooldownMs: 600000,
  battleMinMs: 180000,
  battleMaxMs: 480000,
  residentRetryMs: 60000,
  botLogMaxBytes: 256 * 1024,
  botLogKeep: 1,
  managerLogMaxBytes: 1024 * 1024,
  managerLogKeep: 2,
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

const nowIso = () => new Date().toISOString();
const randomBetween = (min, max) => Math.round(min + Math.random() * Math.max(0, max - min));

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

function tagOf(account) {
  try {
    return account && account.lo ? TagCodec.logicLongToTag(account.hi, account.lo) : null;
  } catch {
    return null;
  }
}

function resolveRunner(mod, names) {
  if (!mod) return null;
  if (typeof mod === 'function') return mod;
  for (const name of names) if (typeof mod[name] === 'function') return mod[name].bind(mod);
  if (mod.default) return resolveRunner(mod.default, names);
  return null;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

class RotatingLog {
  file: any;
  keep: any;
  maxBytes: any;
  size: any;
  constructor(file, { maxBytes = 512 * 1024, keep = 1 } = {}) {
    this.file = file;
    this.maxBytes = maxBytes;
    this.keep = Math.max(0, keep);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    } catch {}
    try {
      this.size = fs.statSync(file).size;
    } catch {
      this.size = 0;
    }
  }
  rotate() {
    if (this.keep < 1) {
      try {
        fs.truncateSync(this.file, 0);
      } catch {}
      this.size = 0;
      return;
    }
    try {
      fs.rmSync(`${this.file}.${this.keep}`, { force: true });
    } catch {}
    for (let i = this.keep - 1; i >= 1; i--) {
      try {
        fs.renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
      } catch {}
    }
    try {
      fs.renameSync(this.file, `${this.file}.1`);
    } catch {}
    this.size = 0;
  }
  write(line) {
    const text = line.endsWith('\n') ? line : line + '\n';
    const bytes = Buffer.byteLength(text);
    if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate();
    try {
      fs.appendFileSync(this.file, text, { mode: 0o600 });
      this.size += bytes;
    } catch {}
  }
}

class FleetManager {
  bots: any;
  managerLog: any;
  nextLaunchAtMs: any;
  optional: any;
  opts: any;
  quiet: any;
  regionRunning: any;
  startedAt: any;
  statusErrorAt: any;
  statusTimer: any;
  stopping: any;
  tickTimer: any;
  constructor(opts) {
    this.opts = opts;
    this.bots = new Map();
    this.stopping = false;
    this.startedAt = Date.now();
    this.optional = new Map();
    this.statusErrorAt = 0;
    this.managerLog = new RotatingLog(opts.managerLog, {
      maxBytes: opts.managerLogMaxBytes,
      keep: opts.managerLogKeep,
    });
    this.botLogs = new Map();
    this.tickTimer = null;
    this.statusTimer = null;
    this.nextLaunchAtMs = 0;
    this.regionRunning = 0;
  }

  mgrLog(message) {
    const line = `${nowIso()} ${message}`;
    this.managerLog.write(line);
    if (this.opts.verbose || !this.quiet) console.log(line);
  }

  quietLog(message) {
    const line = `${nowIso()} ${message}`;
    this.managerLog.write(line);
    console.log(line);
  }

  getBotLog(index) {
    let log = this.botLogs.get(index);
    if (!log) {
      log = new RotatingLog(path.join(this.opts.logsDir, `bot-${index}.log`), {
        maxBytes: this.opts.botLogMaxBytes,
        keep: this.opts.botLogKeep,
      });
      this.botLogs.set(index, log);
    }
    return log;
  }

  botLog(index, message) {
    this.getBotLog(index).write(`${nowIso()} ${message}`);
  }

  loadOptional(name) {
    const file = path.join(ROOT, 'lib', `${name}.js`);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      this.optional.delete(name);
      return null;
    }
    const cached = this.optional.get(name);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.mod;
    try {
      const resolved = require.resolve(file);
      delete require.cache[resolved];
      const mod = require(file);
      this.optional.set(name, { mtimeMs: stat.mtimeMs, mod });
      const keys = mod && (typeof mod === 'object' || typeof mod === 'function') ? Object.keys(mod) : [];
      this.mgrLog(`опциональный модуль lib/${name}.js загружен (${keys.join(', ') || 'function'})`);
      return mod;
    } catch (error) {
      this.optional.set(name, { mtimeMs: stat.mtimeMs, mod: null });
      this.mgrLog(`lib/${name}.js найден, но не загрузился: ${error.message}`);
      return null;
    }
  }

  optionalPresent(name) {
    return fs.existsSync(path.join(ROOT, 'lib', `${name}.js`));
  }

  init() {
    fs.mkdirSync(this.opts.logsDir, { recursive: true });
    fs.mkdirSync(path.dirname(this.opts.statusFile), { recursive: true });
    fs.mkdirSync(path.dirname(this.opts.pidFile), { recursive: true });

    // Single instance guard.
    try {
      const oldPid = Number(fs.readFileSync(this.opts.pidFile, 'utf8').trim());
      if (pidAlive(oldPid) && oldPid !== process.pid) {
        let cmdline = '';
        try {
          cmdline = fs.readFileSync(`/proc/${oldPid}/cmdline`, 'utf8');
        } catch {}
        if (!cmdline || cmdline.includes('fleet-run')) {
          throw new Error(`fleet-run уже запущен (PID ${oldPid}, ${this.opts.pidFile})`);
        }
      }
    } catch (error) {
      if (/уже запущен/.test(error.message)) throw error;
    }
    fs.writeFileSync(this.opts.pidFile, String(process.pid), { mode: 0o600 });

    // Client/Messaging are chatty at info level (one line per packet); keep it out of logs.
    global.Debugger = {
      info: (...args) => {
        if (this.opts.verbose) this.managerLog.write(`${nowIso()} INFO ${args.join(' ')}`);
      },
      warn: (...args) => {
        this.managerLog.write(`${nowIso()} WARN ${args.join(' ')}`);
        if (this.opts.verbose) console.error(...args);
      },
      error: (...args) => {
        this.managerLog.write(`${nowIso()} ERROR ${args.join(' ')}`);
        if (this.opts.verbose) console.error(...args);
      },
    };

    this.eagerLoadOptional();

    const pattern = new RegExp(`^${this.opts.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.json$`);
    let names = [];
    try {
      names = fs.readdirSync(this.opts.accountsDir);
    } catch (error) {
      throw new Error(`не читается каталог аккаунтов ${this.opts.accountsDir}: ${error.message}`);
    }
    const entries = [];
    for (const name of names) {
      const match = pattern.exec(name);
      if (!match) continue;
      const index = Number(match[1]);
      if (this.opts.start && index < this.opts.start) continue;
      if (this.opts.count && index > this.opts.start + this.opts.count - 1) continue;
      entries.push({ index, name });
    }
    entries.sort((a, b) => a.index - b.index);
    for (const { index, name } of entries) {
      const file = path.join(this.opts.accountsDir, name);
      let account;
      try {
        account = Store.read(file, {});
      } catch (error) {
        this.mgrLog(`bot-${index} пропущен: битый ${name}: ${error.message}`);
        continue;
      }
      if (!isRegistered(account)) {
        this.mgrLog(`bot-${index} пропущен: ${name} не зарегистрирован (нет passToken/hi/lo)`);
        continue;
      }
      this.bots.set(index, {
        index,
        file,
        account,
        name: account.name || null,
        tag: tagOf(account),
        client: null,
        connected: false,
        connecting: false,
        token: 0,
        phase: 'none',
        abort: null,
        attempts: 0,
        connectOk: 0,
        reconnects: 0,
        failureStreak: 0,
        proxyFailStreak: 0,
        rateLimitCount: 0,
        onlineSince: null,
        lastSeenMs: 0,
        lastSeen: null,
        lastError: null,
        lastWarning: null,
        rttMs: null,
        matchmaking: null,
        desiredRegion: desiredRegionFor(index, this.opts.region),
        regionVerified: false,
        homeCountry: null,
        homeHost: null,
        nextRegionAtMs: 0,
        stableSinceMs: 0,
        firstStartAtMs: 0,
        reconnectAtMs: 0,
        actions: 0,
        lastActionAt: null,
        lastActionResult: null,
        nextBattleAtMs: 0,
        nextResidentAtMs: 0,
        residentDoneForToken: -1,
        stopped: false,
      });
    }
    if (!this.bots.size) throw new Error(`нет зарегистрированных аккаунтов ${this.opts.prefix}-N.json в ${this.opts.accountsDir}`);

    const launchAt = Date.now();
    for (const bot of this.bots.values()) bot.firstStartAtMs = launchAt;
    this.nextLaunchAtMs = launchAt;
    const keys = [...this.bots.keys()];
    this.quietLog(
      `fleet-run старт: pid=${process.pid} ботов=${this.bots.size} ` +
        `(${keys.length > 20 ? `${keys.slice(0, 10).join(',')}…${keys.slice(-3).join(',')}` : keys.join(',')}) ` +
        `concurrency=${this.opts.concurrency} connectConcurrency=${this.opts.connectConcurrency} stagger=${this.opts.staggerMs}мс ` +
        `region=${this.opts.region} regionConcurrency=${this.opts.regionConcurrency} ` +
        `proxyPool=${this.opts.proxyPool || 'none'} actions=${this.opts.actions ? 'on' : 'off'} ` +
        `heapLimit=${Math.round(v8.getHeapStatistics().heap_size_limit / 1048576)}MB`,
    );
  }

  eagerLoadOptional() {
    for (const name of ['Resident', 'BattleBot']) {
      if (this.optionalPresent(name)) this.loadOptional(name);
    }
  }

  requestStatusWrite() {
    // Status is written by the periodic timer; state changes only trigger an early flush if due.
    // Kept as a no-op hook for clarity (timer interval is 3s by default).
  }

  readHome(client) {
    try {
      return require('../lib/HomeRegion')(client.home);
    } catch {
      return null;
    }
  }

  tick() {
    if (this.stopping) return;
    const now = Date.now();
    let connected = 0;
    let connecting = 0;
    for (const bot of this.bots.values()) {
      if (bot.connected) connected++;
      else if (bot.connecting) connecting++;
    }

    for (const bot of this.bots.values()) {
      if (bot.stopped) continue;
      if (bot.connected) {
        if (bot.stableSinceMs && now - bot.stableSinceMs >= this.opts.stableResetMs) {
          if (bot.failureStreak || bot.rateLimitCount || bot.proxyFailStreak) {
            bot.failureStreak = 0;
            bot.proxyFailStreak = 0;
            bot.rateLimitCount = 0;
          }
          bot.stableSinceMs = now;
        }
        if (now - bot.lastSeenMs > this.opts.watchdogMs) {
          const silentSec = Math.round((now - bot.lastSeenMs) / 1000);
          this.botLog(bot.index, `watchdog: нет пакетов от сервера ${silentSec} с — переподключение`);
          this.mgrLog(`bot-${bot.index} watchdog: нет пакетов ${silentSec} с — переподключаю`);
          const client = bot.client;
          if (client) this.dropConnection(bot, client, 'watchdog', { error: `watchdog: нет пакетов ${silentSec} с` });
          continue;
        }
        if (bot.desiredRegion && !bot.regionVerified) {
          this.maybeRunRegion(bot);
        } else {
          this.maybeRunResident(bot);
          this.maybeBattle(bot);
        }
        continue;
      }
      if (bot.connecting) continue;
      if (now < bot.firstStartAtMs) continue;
      if (now < bot.reconnectAtMs) continue;
      if (connected + connecting >= this.opts.concurrency) continue;
      if (connecting >= this.opts.connectConcurrency) continue;
      if (now < this.nextLaunchAtMs) continue;
      connecting++;
      this.nextLaunchAtMs = now + this.opts.staggerMs;
      this.startConnect(bot).catch((error) => {
        bot.connecting = false;
        bot.lastError = error.message;
        this.mgrLog(`bot-${bot.index} внутренняя ошибка подключения: ${error.message}`);
        this.scheduleReconnect(bot, 'connect-failed', { message: error.message });
      });
    }
  }

  async startConnect(bot) {
    if (this.stopping || bot.stopped || bot.connecting || bot.connected) return;
    bot.connecting = true;
    bot.attempts++;
    const token = ++bot.token;
    bot.lastError = null;
    let account;
    try {
      account = Store.read(bot.file, {});
    } catch (error) {
      bot.connecting = false;
      bot.lastError = `битый файл аккаунта: ${error.message}`;
      this.scheduleReconnect(bot, 'connect-failed', { message: bot.lastError });
      return;
    }
    const needsCreate = !isRegistered(account);
    if (needsCreate && !this.opts.recreateDeleted) {
      bot.connecting = false;
      bot.lastError = 'аккаунт не зарегистрирован';
      bot.reconnectAtMs = Date.now() + this.opts.deletedCooldownMs;
      return;
    }
    bot.account = account;
    const client = new Client({
      root: ROOT,
      account: bot.file,
      name: needsCreate ? account.name || bot.name || undefined : undefined,
      reconnect: false,
      idleTimeout: this.opts.idleTimeoutMs,
      connectTimeout: this.opts.connectTimeoutMs,
      proxyFile: this.opts.proxyFile || undefined,
      proxyPoolFile: this.opts.proxyPool || undefined,
      proxyRetries: this.opts.proxyRetries,
      index: bot.index + (bot.attempts - 1),
    });
    bot.client = client;
    this.botLog(bot.index, `connect attempt #${bot.attempts}${needsCreate ? ' (new guest)' : ''}`);
    let guard = null;

    client.on('warning', (error) => {
      if (bot.client !== client) return;
      const message = error?.message || String(error);
      bot.lastWarning = message;
      // Log transport errors; ignore noisy parse warnings unless verbose.
      if (this.opts.verbose || /Нет ответа|таймаут|timed out|ECONN|ETIMEDOUT|EPIPE|SOCKS|proxy|соединени/i.test(message))
        this.botLog(bot.index, `warning: ${message}`);
    });
    client.on('packet', (packet) => {
      if (bot.client !== client) return;
      bot.lastSeenMs = Date.now();
      bot.lastSeen = new Date(bot.lastSeenMs).toISOString();
      bot.rttMs = Number.isFinite(client.rttMs) ? client.rttMs : null;
      if (packet.type === 20405) {
        bot.matchmaking = client.matchmaking || { updatedAt: bot.lastSeen };
      } else if ([20406, 20559, 24112, 23456].includes(packet.type)) {
        bot.matchmaking = null;
      }
    });
    client.on('account', (updated) => {
      if (bot.client !== client) return;
      if (updated && typeof updated === 'object') {
        bot.account = updated;
        if (updated.name) bot.name = updated.name;
        if (updated.lo) bot.tag = tagOf(updated) || bot.tag;
      }
    });
    client.on('disconnected', () => {
      if (bot.client !== client) return;
      if (!bot.connected) return;
      const reason = bot.lastError || client.lastError || 'соединение закрыто';
      this.botLog(bot.index, `disconnected: ${reason}`);
      this.dropConnection(bot, client, 'disconnected', { error: reason });
    });

    try {
      const guardPromise = new Promise((_, reject) => {
        guard = setTimeout(() => {
          try {
            client.close();
          } catch {}
          reject(
            Object.assign(new Error(`таймаут подключения ${Math.round((this.opts.connectTimeoutMs + 5000) / 1000)} с`), {
              code: 'TIMEOUT',
            }),
          );
        }, this.opts.connectTimeoutMs + 5000);
        guard.unref?.();
      });
      await Promise.race([client.connect(), guardPromise]);
      clearTimeout(guard);
      if (this.stopping || bot.token !== token || bot.client !== client) {
        try {
          client.close();
        } catch {}
        return;
      }
      bot.connecting = false;
      bot.connected = true;
      bot.connectOk++;
      bot.stableSinceMs = Date.now();
      bot.onlineSince = client.onlineSince || nowIso();
      bot.lastSeenMs = Date.now();
      bot.lastSeen = nowIso();
      bot.lastError = null;
      bot.phase = 'none';
      bot.matchmaking = client.matchmaking || null;
      if (client.account) {
        bot.account = client.account;
        if (client.account.name) bot.name = client.account.name;
        if (client.account.lo) bot.tag = tagOf(client.account) || bot.tag;
      }
      bot.nextBattleAtMs = Date.now() + randomBetween(this.opts.battleMinMs, this.opts.battleMaxMs);
      bot.nextResidentAtMs = 0;
      bot.residentDoneForToken = -1;
      // Region: verify HomeData (24101) country and save botRegion; fix later via 12998 if needed.
      const home = this.readHome(client);
      bot.homeCountry = home?.country || null;
      bot.homeHost = home?.host || null;
      bot.nextRegionAtMs = 0;
      if (bot.desiredRegion && home?.country === bot.desiredRegion) {
        bot.regionVerified = true;
        if (!bot.account.botRegion || bot.account.botRegion.country !== bot.desiredRegion || !bot.account.botRegion.verified) {
          bot.account.botRegion = {
            country: bot.desiredRegion,
            reference: bot.account.botRegion?.reference || null,
            homeCountry: home.country,
            host: home.host || null,
            verified: true,
            confirmedAt: nowIso(),
          };
          try {
            Store.write(bot.file, bot.account);
          } catch (error) {
            this.botLog(bot.index, `не удалось сохранить botRegion: ${error.message}`);
          }
        }
      } else {
        bot.regionVerified = !bot.desiredRegion;
      }
      this.botLog(
        bot.index,
        `online name=${bot.name || '?'}${bot.tag ? ` tag=${bot.tag}` : ''} home=${bot.homeCountry || '?'} ` +
          `region=${bot.desiredRegion}${bot.regionVerified ? ' (verified)' : ' (pending)'}`,
      );
      this.mgrLog(
        `bot-${bot.index} online${bot.tag ? ` ${bot.tag}` : ''} home=${bot.homeCountry || '?'} ` +
          `region=${bot.desiredRegion}${bot.regionVerified ? '' : ' (нужно выставить)'} (попытка ${bot.attempts})`,
      );
      if (bot.regionVerified) this.maybeRunResident(bot);
    } catch (error) {
      clearTimeout(guard);
      if (bot.token !== token || bot.client !== client) {
        try {
          client.close();
        } catch {}
        return;
      }
      const message = error?.message || String(error);
      const serverCode = error?.details?.serverCode ?? null;
      const reason = error?.details?.reason ?? null;
      const errorCode = error?.code ?? null;
      try {
        client.close();
      } catch {}
      if (bot.client === client) bot.client = null;
      bot.connecting = false;
      bot.connected = false;
      bot.phase = 'none';
      bot.lastError = message;
      if (serverCode === 1) {
        this.scheduleReconnect(bot, 'rate-limited', { message, serverCode });
      } else if (errorCode === 'PROXY_FAILED' || /proxy|прокси|Все прокси/i.test(message)) {
        this.scheduleReconnect(bot, 'proxy-failed', { message, serverCode });
      } else if (serverCode === 3 || reason === 'account-not-found') {
        if (this.opts.recreateDeleted) {
          const current = (() => {
            try {
              return Store.read(bot.file, {});
            } catch {
              return bot.account || {};
            }
          })();
          Store.write(bot.file, {
            hi: 0,
            lo: 0,
            name: current.name || bot.name || undefined,
            passToken: null,
            token: null,
            openDeviceId: '',
            androidId: '',
          });
          this.mgrLog(`bot-${bot.index} LoginFailed 3 (аккаунт удалён) — идентичность сброшена, пересоздам гостя`);
          this.botLog(bot.index, 'LoginFailed 3 (account-not-found): reset identity for guest recreation');
        }
        this.scheduleReconnect(bot, 'account-not-found', { message, serverCode });
      } else {
        this.scheduleReconnect(bot, 'connect-failed', { message, serverCode });
      }
    }
  }

  dropConnection(bot, client, reason, { error, serverCode = null } = {}) {
    if (bot.client !== client) return;
    try {
      bot.abort?.abort();
    } catch {}
    bot.abort = null;
    bot.phase = 'none';
    bot.token++;
    bot.connected = false;
    bot.connecting = false;
    bot.client = null;
    bot.matchmaking = null;
    try {
      client.close();
    } catch {}
    bot.lastError = error || null;
    this.scheduleReconnect(bot, reason, { message: error || null, serverCode });
  }

  scheduleReconnect(bot, reason, { message = null, serverCode = null } = {}) {
    if (this.stopping) return;
    bot.stableSinceMs = 0;
    bot.failureStreak++;
    let base;
    if (reason === 'rate-limited') {
      bot.rateLimitCount++;
      base = Math.min(this.opts.rateLimitMaxMs, this.opts.rateLimitCooldownMs * 2 ** Math.max(0, bot.rateLimitCount - 1));
    } else if (reason === 'proxy-failed') {
      bot.proxyFailStreak = (bot.proxyFailStreak || 0) + 1;
      base = Math.min(this.opts.proxyRetryMaxMs, this.opts.proxyRetryMinMs * 2 ** Math.min(bot.proxyFailStreak - 1, 6));
    } else if (reason === 'account-not-found') {
      base = this.opts.deletedCooldownMs;
    } else {
      base = Math.min(this.opts.reconnectMaxMs, this.opts.reconnectMinMs * 2 ** Math.min(Math.max(0, bot.failureStreak - 1), 12));
    }
    const jitter = Math.round(base * this.opts.reconnectJitter * Math.random());
    const delay = base + jitter;
    bot.reconnectAtMs = Date.now() + delay;
    bot.reconnects++;
    const labels = {
      'rate-limited': 'LoginFailed 1 (лимит входа)',
      'account-not-found': 'LoginFailed 3 (аккаунт не найден)',
      disconnected: 'обрыв соединения',
      'connect-failed': 'ошибка входа',
      'proxy-failed': 'прокси недоступен',
      watchdog: 'watchdog',
    };
    const text =
      `${labels[reason] || reason}${message ? `: ${message}` : ''} — повтор через ${Math.round(delay / 1000)} с ` +
      `(failStreak=${bot.failureStreak}${bot.rateLimitCount ? `, rateLimit=${bot.rateLimitCount}` : ''}` +
      `${serverCode != null ? `, serverCode=${serverCode}` : ''})`;
    this.mgrLog(`bot-${bot.index} offline: ${text}`);
    this.botLog(bot.index, `offline: ${text}`);
  }

  maybeRunRegion(bot) {
    if (!bot.connected || bot.phase !== 'none' || !bot.desiredRegion) return;
    if (Date.now() < (bot.nextRegionAtMs || 0)) return;
    if (this.regionRunning >= this.opts.regionConcurrency) return;
    const desired = bot.desiredRegion;
    const token = bot.token;
    this.regionRunning++;
    this.runActivity(
      bot,
      'region',
      `account-region ${desired}`,
      async () => {
        const client = bot.client;
        if (!client || client.state !== 'online') throw new Error(`клиент не онлайн (${client?.state || '?'})`);
        const result = await Actions.execute(client, 'account-region', {
          region: desired,
          timeout: 15000,
          verify: true,
        });
        if (bot.token !== token || bot.client !== client) throw new Error('соединение сменилось во время смены региона');
        const home = this.readHome(client);
        if (!result.countryVerified || result.homeCountry !== desired || home?.country !== desired)
          throw new Error(`регион ${desired} не подтверждён: home=${result.homeCountry ?? home?.country ?? '?'}`);
        bot.account = client.account || bot.account;
        bot.account.botRegion = {
          country: desired,
          reference: result.region || null,
          homeCountry: result.homeCountry,
          host: home?.host || null,
          verified: true,
          confirmedAt: nowIso(),
        };
        bot.homeCountry = result.homeCountry;
        bot.homeHost = home?.host || null;
        bot.regionVerified = true;
        bot.nextRegionAtMs = 0;
        Store.write(bot.file, bot.account);
        this.mgrLog(`bot-${bot.index} region=${desired} подтверждён (home=${result.homeCountry} ${home?.host || '?'})`);
        this.botLog(bot.index, `region=${desired} verified home=${result.homeCountry} host=${home?.host || '?'}`);
      },
      (ok, error) => {
        this.regionRunning = Math.max(0, this.regionRunning - 1);
        if (!ok) {
          bot.regionVerified = false;
          bot.nextRegionAtMs = Date.now() + this.opts.regionRetryMs;
          this.mgrLog(`bot-${bot.index} регион ${desired} не установлен: ${error?.message || 'ошибка'}`);
          if (bot.client && bot.client.state !== 'online' && bot.token === token) {
            this.dropConnection(bot, bot.client, 'connect-failed', { error: `region: ${error?.message || 'ошибка'}` });
          }
        }
      },
    );
  }

  maybeRunResident(bot) {
    if (!this.opts.actions || !bot.connected || bot.phase !== 'none') return;
    if (bot.desiredRegion && !bot.regionVerified) return;
    if (bot.residentDoneForToken === bot.token) return;
    if (Date.now() < (bot.nextResidentAtMs || 0)) return;
    const mod = this.loadOptional('Resident');
    const fn = resolveRunner(mod, ['run', 'start', 'attach']);
    if (!fn) return;
    const token = bot.token;
    bot.residentDoneForToken = token;
    this.runActivity(
      bot,
      'resident',
      'Resident.run',
      (ctx) => (fn.length <= 1 ? fn(bot.client) : fn(bot.client, bot.account, ctx)),
      (ok) => {
        if (!ok && bot.token === token) {
          bot.residentDoneForToken = -1;
          bot.nextResidentAtMs = Date.now() + this.opts.residentRetryMs;
        }
      },
    );
  }

  maybeBattle(bot) {
    if (!this.opts.actions || !bot.connected || bot.phase !== 'none') return;
    if (bot.desiredRegion && !bot.regionVerified) return;
    const now = Date.now();
    if (!bot.nextBattleAtMs) bot.nextBattleAtMs = now + randomBetween(this.opts.battleMinMs, this.opts.battleMaxMs);
    if (now < bot.nextBattleAtMs) return;
    bot.nextBattleAtMs = now + randomBetween(this.opts.battleMinMs, this.opts.battleMaxMs);
    const mod = this.loadOptional('BattleBot');
    const fn = resolveRunner(mod, ['play', 'run', 'battle']);
    let invoke = null;
    let label = 'BattleBot.play';
    if (fn) {
      invoke = (ctx) => (fn.length <= 1 ? fn(bot.client) : fn(bot.client, bot.account, ctx));
    } else if (bot.client && typeof bot.client.play === 'function') {
      label = 'client.play';
      invoke = (ctx) =>
        bot.client.play.length <= 1 ? bot.client.play(bot.account) : bot.client.play(bot.account, ctx);
    }
    if (!invoke) return;
    this.runActivity(bot, 'battle', label, invoke, null);
  }

  runActivity(bot, kind, label, invoke, onDone) {
    if (!bot.connected || bot.phase !== 'none' || this.stopping) {
      onDone?.(false, new Error('not connected'));
      return;
    }
    const token = bot.token;
    bot.phase = kind;
    bot.actions++;
    bot.lastActionAt = nowIso();
    bot.lastActionResult = 'running';
    const abort = new AbortController();
    bot.abort = abort;
    this.botLog(bot.index, `${label} start`);
    const ctx = {
      index: bot.index,
      bot: bot.index,
      account: bot.account,
      name: bot.name,
      signal: abort.signal,
      log: (message) => this.botLog(bot.index, String(message)),
      actions: Actions,
      client: bot.client,
    };
    let promise;
    try {
      promise = Promise.resolve(invoke(ctx));
    } catch (error) {
      promise = Promise.reject(error);
    }
    promise.then(
      () => {
        if (bot.phase === kind && bot.token === token) {
          bot.phase = 'none';
          bot.abort = null;
        }
        if (bot.token === token) bot.lastActionResult = 'ok';
        this.botLog(bot.index, `${label} done`);
        onDone?.(true, null);
      },
      (error) => {
        const message = error?.message || String(error);
        if (bot.phase === kind && bot.token === token) {
          bot.phase = 'none';
          bot.abort = null;
        }
        if (bot.token === token) bot.lastActionResult = `error: ${message}`;
        this.botLog(bot.index, `${label} error: ${message}`);
        onDone?.(false, error);
      },
    );
  }

  snapshot() {
    const counts = { total: 0, online: 0, idle: 0, active: 0, connecting: 0, error: 0, stopped: 0 };
    const regions = { RU: 0, KZ: 0, other: 0, pending: 0 };
    const bots = [];
    for (const bot of [...this.bots.values()].sort((a, b) => a.index - b.index)) {
      counts.total++;
      let status;
      if (this.stopping || bot.stopped) status = 'stopped';
      else if (bot.connected) status = bot.phase === 'none' ? 'idle' : 'online';
      else if (bot.connecting) status = 'connecting';
      else status = 'error';
      if (status === 'stopped') counts.stopped++;
      else if (bot.connected) {
        counts.online++;
        if (status === 'idle') counts.idle++;
        else counts.active++;
      } else if (status === 'connecting') counts.connecting++;
      else counts.error++;
      if (bot.connected) {
        if (!bot.regionVerified) regions.pending++;
        else if (bot.homeCountry === 'RU') regions.RU++;
        else if (bot.homeCountry === 'KZ') regions.KZ++;
        else regions.other++;
      }
      bots.push({
        index: bot.index,
        name: bot.name || null,
        tag: bot.tag || null,
        status,
        online: !!bot.connected,
        phase: bot.phase,
        region: bot.homeCountry || null,
        desiredRegion: bot.desiredRegion || null,
        regionVerified: !!bot.regionVerified,
        matchmaking: bot.matchmaking || null,
        error: bot.connected ? null : bot.lastError || null,
        lastError: bot.lastError || null,
        lastWarning: bot.lastWarning || null,
        lastSeen: bot.lastSeen || null,
        onlineSince: bot.onlineSince || null,
        attempts: bot.attempts,
        reconnects: bot.reconnects,
        failureStreak: bot.failureStreak,
        proxyFailStreak: bot.proxyFailStreak || 0,
        rateLimitCount: bot.rateLimitCount,
        actions: bot.actions,
        lastActionAt: bot.lastActionAt || null,
        lastActionResult: bot.lastActionResult || null,
        rttMs: Number.isFinite(bot.rttMs) ? bot.rttMs : null,
        nextRetryAt:
          !bot.connected && !bot.connecting && bot.reconnectAtMs > Date.now()
            ? new Date(bot.reconnectAtMs).toISOString()
            : null,
      });
    }
    const mem = process.memoryUsage();
    return {
      pid: process.pid,
      startedAt: new Date(this.startedAt).toISOString(),
      updatedAt: nowIso(),
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      node: process.version,
      heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576),
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      rssPerBotBytes: counts.total ? Math.round(mem.rss / counts.total) : mem.rss,
      accountsDir: this.opts.accountsDir,
      logsDir: this.opts.logsDir,
      regionMode: this.opts.region,
      regions,
      actions: {
        enabled: this.opts.actions,
        resident: this.optionalPresent('Resident'),
        battleBot: this.optionalPresent('BattleBot'),
      },
      counts,
      bots,
    };
  }

  writeStatus() {
    try {
      Store.write(this.opts.statusFile, this.snapshot());
    } catch (error) {
      const now = Date.now();
      if (now - this.statusErrorAt > 60000) {
        this.statusErrorAt = now;
        this.mgrLog(`не удалось записать ${this.opts.statusFile}: ${error.message}`);
      }
    }
  }

  start() {
    this.writeStatus();
    this.tickTimer = setInterval(() => {
      try {
        this.tick();
      } catch (error) {
        this.mgrLog(`ошибка tick: ${error.stack || error.message}`);
      }
    }, 1000);
    this.statusTimer = setInterval(() => this.writeStatus(), this.opts.statusIntervalMs);
    this.tick();
  }

  stop(reason = 'signal') {
    if (this.stopping) return;
    this.stopping = true;
    clearInterval(this.tickTimer);
    clearInterval(this.statusTimer);
    this.mgrLog(`остановка (${reason})...`);
    for (const bot of this.bots.values()) {
      bot.stopped = true;
      try {
        bot.abort?.abort();
      } catch {}
      const client = bot.client;
      bot.client = null;
      bot.connected = false;
      bot.connecting = false;
      bot.token++;
      try {
        client?.close();
      } catch {}
      this.botLog(bot.index, `stopped (${reason})`);
    }
    this.writeStatus();
    try {
      const current = Number(fs.readFileSync(this.opts.pidFile, 'utf8').trim());
      if (current === process.pid) fs.unlinkSync(this.opts.pidFile);
    } catch {}
    this.mgrLog('остановлено');
    setTimeout(() => process.exit(0), 150);
  }
}

function helpText() {
  return `tools/fleet-run.js — автономный менеджер флота (один процесс, N клиентов)

  --accounts-dir DIR       каталог с ${DEFAULTS.prefix}-N.json (${DEFAULTS.accountsDir})
  --logs-dir DIR           каталог логов bot-N.log (${DEFAULTS.logsDir})
  --status-file FILE       status.json (${DEFAULTS.statusFile})
  --pid-file FILE          pid-файл (${DEFAULTS.pidFile})
  --manager-log FILE       лог менеджера (по умолчанию <logs-dir>/fleet.log)
  --prefix NAME            префикс файлов аккаунтов (${DEFAULTS.prefix})
  --region MODE            регион: mix (нечётные RU, чётные KZ), RU или KZ (${DEFAULTS.region})
  --start N                первый индекс (0 = без ограничения)
  --count N                количество индексов от start (0 = все)
  --concurrency N          максимум одновременно онлайн/подключаемых ботов (${DEFAULTS.concurrency})
  --connect-concurrency N  максимум одновременных входов (${DEFAULTS.connectConcurrency})
  --stagger-ms MS          минимальный интервал между запусками входов (${DEFAULTS.staggerMs})
  --region-concurrency N   максимум одновременных смен региона (${DEFAULTS.regionConcurrency})
  --region-retry-ms MS     повтор смены региона после ошибки (${DEFAULTS.regionRetryMs})
  --proxy-pool FILE        JSON-пул прокси для Client (proxyPoolFile + ProxyRotator)
  --proxy-file FILE        один прокси для Client (proxyFile)
  --proxy-retries N        смен прокси на одну попытку входа (${DEFAULTS.proxyRetries})
  --proxy-retry-min-ms MS  пауза прокси-ошибки (${DEFAULTS.proxyRetryMinMs})
  --proxy-retry-max-ms MS  предел паузы прокси-ошибки (${DEFAULTS.proxyRetryMaxMs})
  --connect-timeout-ms MS  таймаут входа (${DEFAULTS.connectTimeoutMs})
  --idle-timeout-ms MS     idleTimeout сокета клиента (${DEFAULTS.idleTimeoutMs})
  --watchdog-ms MS         нет пакетов дольше — переподключение (${DEFAULTS.watchdogMs})
  --status-interval-ms MS  период записи status.json (${DEFAULTS.statusIntervalMs})
  --reconnect-min-ms MS    база экспоненциального backoff (${DEFAULTS.reconnectMinMs})
  --reconnect-max-ms MS    предел backoff (${DEFAULTS.reconnectMaxMs})
  --rate-limit-cooldown-ms MS  пауза при LoginFailed 1 (${DEFAULTS.rateLimitCooldownMs})
  --rate-limit-max-ms MS   предел паузы LoginFailed 1 (${DEFAULTS.rateLimitMaxMs})
  --deleted-cooldown-ms MS пауза при LoginFailed 3 (${DEFAULTS.deletedCooldownMs})
  --recreate-deleted       при LoginFailed 3 сбросить идентичность и создать нового гостя
  --battle-min-ms MS       минимальный интервал боя (${DEFAULTS.battleMinMs})
  --battle-max-ms MS       максимальный интервал боя (${DEFAULTS.battleMaxMs})
  --resident-retry-ms MS   повтор Resident.run после ошибки (${DEFAULTS.residentRetryMs})
  --no-actions             не вызывать Resident/BattleBot
  --bot-log-max-bytes N    порог ротации bot-N.log (${DEFAULTS.botLogMaxBytes})
  --bot-log-keep N         архивов bot-N.log (${DEFAULTS.botLogKeep})
  --manager-log-max-bytes N  порог ротации лога менеджера (${DEFAULTS.managerLogMaxBytes})
  --manager-log-keep N     архивов лога менеджера (${DEFAULTS.managerLogKeep})
  --verbose                писать info-логи клиента и предупреждения
  --help
`;
}

function buildOptions(raw) {
  const accountsDir = path.resolve(ROOT, String(raw.accountsDir ?? DEFAULTS.accountsDir));
  const logsDir = path.resolve(ROOT, String(raw.logsDir ?? DEFAULTS.logsDir));
  const statusFile = path.resolve(ROOT, String(raw.statusFile ?? DEFAULTS.statusFile));
  const pidFile = path.resolve(ROOT, String(raw.pidFile ?? DEFAULTS.pidFile));
  const managerLog = raw.managerLog
    ? path.resolve(ROOT, String(raw.managerLog))
    : path.join(logsDir, 'fleet.log');
  const opts = {
    accountsDir,
    logsDir,
    statusFile,
    pidFile,
    managerLog,
    prefix: String(raw.prefix ?? DEFAULTS.prefix),
    region: normalizeRegionMode(raw.region ?? DEFAULTS.region),
    start: num(raw.start, DEFAULTS.start, 'start', { min: 0, max: 1000000, integer: true }),
    count: num(raw.count, DEFAULTS.count, 'count', { min: 0, max: 100000, integer: true }),
    concurrency: num(raw.concurrency, DEFAULTS.concurrency, 'concurrency', { min: 1, max: 100000, integer: true }),
    connectConcurrency: num(raw.connectConcurrency, DEFAULTS.connectConcurrency, 'connect-concurrency', {
      min: 1,
      max: 500,
      integer: true,
    }),
    staggerMs: num(raw.staggerMs, DEFAULTS.staggerMs, 'stagger-ms', { min: 0, max: 600000 }),
    regionConcurrency: num(raw.regionConcurrency, DEFAULTS.regionConcurrency, 'region-concurrency', {
      min: 1,
      max: 200,
      integer: true,
    }),
    regionRetryMs: num(raw.regionRetryMs, DEFAULTS.regionRetryMs, 'region-retry-ms', { min: 1000, max: 86400000 }),
    proxyPool: raw.proxyPool ? path.resolve(ROOT, String(raw.proxyPool)) : '',
    proxyFile: raw.proxyFile ? path.resolve(ROOT, String(raw.proxyFile)) : '',
    proxyRetries: num(raw.proxyRetries, DEFAULTS.proxyRetries, 'proxy-retries', { min: 0, max: 20, integer: true }),
    proxyRetryMinMs: num(raw.proxyRetryMinMs, DEFAULTS.proxyRetryMinMs, 'proxy-retry-min-ms', { min: 500, max: 600000 }),
    proxyRetryMaxMs: num(raw.proxyRetryMaxMs, DEFAULTS.proxyRetryMaxMs, 'proxy-retry-max-ms', { min: 1000, max: 3600000 }),
    connectTimeoutMs: num(raw.connectTimeoutMs, DEFAULTS.connectTimeoutMs, 'connect-timeout-ms', {
      min: 5000,
      max: 300000,
    }),
    idleTimeoutMs: num(raw.idleTimeoutMs, DEFAULTS.idleTimeoutMs, 'idle-timeout-ms', { min: 5000, max: 600000 }),
    watchdogMs: num(raw.watchdogMs, DEFAULTS.watchdogMs, 'watchdog-ms', { min: 10000, max: 3600000 }),
    statusIntervalMs: num(raw.statusIntervalMs, DEFAULTS.statusIntervalMs, 'status-interval-ms', {
      min: 500,
      max: 600000,
      integer: true,
    }),
    reconnectMinMs: num(raw.reconnectMinMs, DEFAULTS.reconnectMinMs, 'reconnect-min-ms', { min: 500, max: 3600000 }),
    reconnectMaxMs: num(raw.reconnectMaxMs, DEFAULTS.reconnectMaxMs, 'reconnect-max-ms', { min: 1000, max: 86400000 }),
    reconnectJitter: num(raw.reconnectJitter, DEFAULTS.reconnectJitter, 'reconnect-jitter', { min: 0, max: 1 }),
    stableResetMs: num(raw.stableResetMs, DEFAULTS.stableResetMs, 'stable-reset-ms', { min: 1000, max: 86400000 }),
    rateLimitCooldownMs: num(raw.rateLimitCooldownMs, DEFAULTS.rateLimitCooldownMs, 'rate-limit-cooldown-ms', {
      min: 1000,
      max: 86400000,
    }),
    rateLimitMaxMs: num(raw.rateLimitMaxMs, DEFAULTS.rateLimitMaxMs, 'rate-limit-max-ms', { min: 1000, max: 86400000 }),
    deletedCooldownMs: num(raw.deletedCooldownMs, DEFAULTS.deletedCooldownMs, 'deleted-cooldown-ms', {
      min: 1000,
      max: 86400000,
    }),
    battleMinMs: num(raw.battleMinMs, DEFAULTS.battleMinMs, 'battle-min-ms', { min: 1000, max: 86400000 }),
    battleMaxMs: num(raw.battleMaxMs, DEFAULTS.battleMaxMs, 'battle-max-ms', { min: 1000, max: 86400000 }),
    residentRetryMs: num(raw.residentRetryMs, DEFAULTS.residentRetryMs, 'resident-retry-ms', { min: 1000, max: 86400000 }),
    botLogMaxBytes: num(raw.botLogMaxBytes, DEFAULTS.botLogMaxBytes, 'bot-log-max-bytes', { min: 1024, max: 104857600 }),
    botLogKeep: num(raw.botLogKeep, DEFAULTS.botLogKeep, 'bot-log-keep', { min: 0, max: 20, integer: true }),
    managerLogMaxBytes: num(raw.managerLogMaxBytes, DEFAULTS.managerLogMaxBytes, 'manager-log-max-bytes', {
      min: 1024,
      max: 104857600,
    }),
    managerLogKeep: num(raw.managerLogKeep, DEFAULTS.managerLogKeep, 'manager-log-keep', { min: 0, max: 20, integer: true }),
    actions: !raw.noActions,
    recreateDeleted: !!raw.recreateDeleted,
    verbose: !!raw.verbose,
  };
  if (opts.reconnectMaxMs < opts.reconnectMinMs) throw new Error('--reconnect-max-ms меньше --reconnect-min-ms');
  if (opts.battleMaxMs < opts.battleMinMs) throw new Error('--battle-max-ms меньше --battle-min-ms');
  if (!/^[a-z0-9_-]+$/i.test(opts.prefix)) throw new Error('--prefix: только латиница, цифры, _ и -');
  return opts;
}

function main() {
  const { options } = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  const opts = buildOptions(options);
  const manager = new FleetManager(opts);
  manager.quiet = true; // only manager-level lines through mgrLog go to stdout; bots stay in files
  manager.init();
  manager.start();

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    manager.stop(signal);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (error) => {
    manager.mgrLog(`unhandledRejection: ${error?.stack || error}`);
  });
  process.on('uncaughtException', (error) => {
    manager.mgrLog(`uncaughtException: ${error?.stack || error}`);
    manager.stop('uncaughtException');
    setTimeout(() => process.exit(1), 200);
  });
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, buildOptions, FleetManager, RotatingLog, resolveRunner, isRegistered, desiredRegionFor, normalizeRegionMode };
