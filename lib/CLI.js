const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parse } = require('./Args');
const Store = require('./Store');
const Protocol = require('./Protocol');
const Actions = require('./Actions');
const Client = require('./Client');
const I18N = require('./i18n');
const AccountLanguage = require('./AccountLanguage');
const { AppError, codes, toJSON } = require('./Errors');
const ROOT = path.resolve(__dirname, '..');
const VERSION = require('../package.json').version;
const print = (value) => console.log(JSON.stringify(value, null, 2));
const configPath = () => path.join(ROOT, 'config.json');

// Глобальные флаги, которые Args.parse не знает и которые иначе съели бы следующий аргумент.
// --connect-bind — тоже голый переключатель: поддерживает =false/=0/=no.
const GLOBAL_FLAGS = { json: 'json', quiet: 'quiet', 'no-color': 'noColor', 'connect-bind': 'connectBind' };

// Вынимает --json/--quiet/--no-color/--connect-bind из argv до parse. Поддерживает =false/=0/=no.
// connectBind не попадает в flags по умолчанию: старые вызывающие сравнивают flags целиком.
function splitGlobals(argv = []) {
  const flags = { json: false, quiet: false, noColor: false };
  const rest = [];
  for (const item of argv) {
    if (typeof item === 'string' && item.startsWith('--')) {
      const [raw, ...inline] = item.slice(2).split('=');
      const key = GLOBAL_FLAGS[raw];
      if (key) {
        const value = inline.length ? !['false', '0', 'no'].includes(inline.join('=')) : true;
        flags[key] = value;
        continue;
      }
    }
    rest.push(item);
  }
  return { flags, argv: rest };
}

// no-op Debugger и подавление предупреждений: --quiet молчит, --json не пишет в stdout.
function makeLogger({ json = false, quiet = false } = {}) {
  const silent = (...args) => {
    void args;
  };
  return {
    json,
    quiet,
    installDebugger(target = global) {
      // --quiet: полностью no-op, включая info (он печатал бы в stdout).
      // Обычный режим: диагностика в stderr, чтобы не ломать машинный вывод.
      target.Debugger = quiet
        ? { info: silent, warn: silent, error: silent }
        : {
            info: (...args) => console.error(...args),
            warn: (...args) => console.error(...args),
            error: (...args) => console.error(...args),
          };
    },
    warning(error) {
      if (quiet) return;
      console.error(error instanceof Error ? error.message : String(error));
    },
    // --json: один объект {ok:true,result}; иначе прежний pretty-JSON.
    result(value) {
      if (json) this.jsonLine({ ok: true, result: value });
      else print(value);
    },
    // Уже готовый JSON-объект (watch сам формирует { ok, result }).
    jsonLine(value) {
      process.stdout.write(JSON.stringify(value) + '\n');
    },
    text(value) {
      if (json) return;
      console.log(value);
    },
    // --json: один объект {ok:false,error:{message,code?,kind,retryable,details?}} в stderr.
    // Код возврата: 2 для ошибок аргументов (kind=input), иначе 1; error.exitCode важнее.
    failure(error) {
      if (!json) throw error;
      const safe = toJSON(error);
      // safe.message is sanitized (Bearer/JWT/e-mail masked); never echo raw error.message in --json.
      const body = { ok: false, error: { message: safe.message || error.message } };
      if (error.code) body.error.code = error.code;
      body.error.kind = error.kind || safe.kind;
      body.error.retryable = error.retryable === undefined ? safe.retryable : error.retryable === true;
      if (Object.keys(safe.details).length) body.error.details = safe.details;
      if (error.result !== undefined) body.result = error.result;
      process.stderr.write(JSON.stringify(body) + '\n');
      process.exitCode = error.exitCode || (body.error.kind === 'input' ? 2 : 1);
    },
  };
}

// ---- автообновление лицензии перед входом ------------------------------------
// Только CLI login/create-account (не библиотечный Client и не юнит-тесты).
// Флаг: config.autoUpdateLicense (default true), --no-auto-license, --auto-update,
// env NULLS_AUTO_UPDATE_LICENSE=0/1. Сеть до входа дёргается только если мета
// отсутствует/устарела или файл лицензии невалиден; иначе — по LoginFailed 8/11.
const LICENSE_COMMANDS = new Set(['login', 'create-account']);
// Команды, для которых явный --lang сохраняется в язык аккаунта (account.lang/locale/preferredLanguage).
const PERSIST_LANGUAGE_COMMANDS = new Set([
  'login',
  'create-account',
  'account-region',
  'set-region',
  'account-lang',
  'set-lang',
  'play',
]);
const LICENSE_RETRY_CODES = new Set([8, 11]);

function licenseAutoEnabled(options = {}, config = {}) {
  if (options.noAutoLicense === true) return false;
  const raw = process.env.NULLS_AUTO_UPDATE_LICENSE;
  if (raw !== undefined && raw !== '') {
    const value = String(raw).trim().toLowerCase();
    if (['0', 'false', 'no', 'off'].includes(value)) return false;
    if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  }
  if (options.autoUpdate === true) return true;
  if (config && typeof config.autoUpdateLicense === 'boolean') return config.autoUpdateLicense;
  return false;
}

function licenseUpdateTimeout(options = {}, config = {}) {
  const raw = options.licenseTimeout ?? config.licenseUpdateTimeoutMs ?? process.env.NULLS_LICENSE_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 1000 ? Math.min(Math.floor(value), 120000) : 12000;
}

function isLicenseRejection(error) {
  return (
    error?.details?.reason === 'login-failed' &&
    LICENSE_RETRY_CODES.has(Number(error.details.serverCode))
  );
}

// ---- явные источники лицензии -----------------------------------------------
// --license-file PATH (файл блока или папка с блоками), --license-apk PATH
// (вырезать 0x544e3713 из APK), --license-installed (из установленной на этом
// Android Null's Brawl), --license-dir DIR (папка с *.bin → локальный пул с
// ротацией и burn при error=8). Явный файл/APK/installed НЕ перезаписывается
// автообновлением; папка работает как пул.
function licenseBlockInfo(buf, source, file, extra = {}) {
  const M = require('../utils/LicenseMint');
  let layout;
  try {
    layout = M.parseLayout(buf);
  } catch (error) {
    throw new AppError(codes.LICENSE_INVALID, `Лицензия не подходит (${source}): ${error.message}`, {
      details: { file, source },
    });
  }
  return {
    kind: source,
    source,
    path: file,
    rel: file,
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    len1: layout.len1,
    len2: layout.len2,
    ...extra,
  };
}

function extractApkLicence(apkPath, root, source) {
  const M = require('../utils/LicenseMint');
  const abs = path.resolve(root, String(apkPath));
  let found;
  try {
    found = M.locateLicenceInApk(abs);
  } catch (error) {
    throw new AppError(codes.LICENSE_INVALID, `Не удалось достать лицензию из APK ${abs}: ${error.message}`, {
      details: { file: abs, source },
    });
  }
  const buf = found.value;
  const info = licenseBlockInfo(buf, source, abs, { apk: abs });
  const rel = path.join('.runtime', 'licenses', `${source}-${info.sha256.slice(0, 16)}.bin`);
  const outAbs = path.join(root, rel);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  if (!fs.existsSync(outAbs) || fs.readFileSync(outAbs).length !== buf.length) {
    const tmp = `${outAbs}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, outAbs);
  }
  return { ...info, path: outAbs, rel, extractedFrom: abs };
}

function findInstalledNullsApks() {
  const out = [];
  const pkgs = ['daniillnull.nulls.brawlstars'];
  for (const cmd of ['pm', '/system/bin/pm']) {
    for (const pkg of pkgs) {
      let res;
      try {
        res = spawnSync(cmd, ['path', pkg], { encoding: 'utf8', timeout: 8000 });
      } catch {
        continue;
      }
      if (res && res.status === 0 && res.stdout) {
        for (const line of String(res.stdout).split(/\r?\n/)) {
          if (line.startsWith('package:')) out.push(line.slice(8).trim());
        }
      }
    }
    if (out.length) break;
  }
  // Base APK first (single path or base.apk among split APKs).
  return out.sort((a, b) => (/(^|\/)base\.apk$/.test(b) ? 1 : 0) - (/(^|\/)base\.apk$/.test(a) ? 1 : 0));
}

function resolveExplicitLicense(options = {}, config = {}, root = ROOT) {
  const target = options.licenseFile || options.licensePath || options.licenseDir;
  if (target) {
    const abs = path.resolve(root, String(target));
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      throw new AppError(codes.LICENSE_INVALID, `Файл/папка лицензии не найдены: ${abs}`, {
        details: { file: abs },
      });
    }
    if (st.isDirectory()) return { kind: 'dir', source: 'dir', path: abs, rel: abs };
    const buf = fs.readFileSync(abs);
    return licenseBlockInfo(buf, 'file', abs);
  }
  if (options.licenseApk) return extractApkLicence(options.licenseApk, root, 'apk');
  if (options.licenseInstalled) {
    const apks = findInstalledNullsApks().filter((p) => fs.existsSync(p));
    if (!apks.length)
      throw new AppError(codes.LICENSE_INVALID, 'Установленный Null\'s Brawl APK не найден (pm path daniillnull.nulls.brawlstars)', {
        details: { source: 'installed' },
      });
    let lastError = null;
    for (const apk of apks) {
      try {
        return extractApkLicence(apk, root, 'installed');
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new AppError(codes.LICENSE_INVALID, 'Не удалось извлечь лицензию из установленного APK', {
      details: { source: 'installed', candidates: apks },
    });
  }
  return null;
}

// ---- уникальная лицензия на аккаунт -----------------------------------------
// Флаг: config.mintLicense (или uniqueLicense), --mint-license / --no-mint-license,
// env NULLS_MINT_LICENSE=1/0. По умолчанию выключено: включается в config.json после
// проверки на живом сервере. Мутация детерминированная и только в opaque-байтах,
// длина блока и оба uint16-поля длины сохраняются.
function licenseMintEnabled(options = {}, config = {}) {
  if (options.noMintLicense === true) return false;
  const raw = process.env.NULLS_MINT_LICENSE;
  if (raw !== undefined && raw !== '') {
    const value = String(raw).trim().toLowerCase();
    if (['0', 'false', 'no', 'off'].includes(value)) return false;
    if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  }
  if (options.mintLicense === true) return true;
  if (options.mintLicense === false) return false;
  if (config && typeof config.mintLicense === 'boolean') return config.mintLicense;
  if (config && typeof config.uniqueLicense === 'boolean') return config.uniqueLicense;
  return false;
}

function licenseMintBytes(options = {}, config = {}) {
  const raw = options.mintLicenseBytes ?? config.mintLicenseBytes ?? 1;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

function prepareMintedLicense(options = {}, config = {}, accountPath) {
  const M = require('../utils/LicenseMint');
  const root = options.root || ROOT;
  const basePath = config.clientLicensePath || 'client-license.bin';
  let result;
  try {
    result = M.mintForAccount({
      root,
      basePath,
      accountPath,
      bytes: licenseMintBytes(options, config),
    });
  } catch (error) {
    logLicense(`[license] mint skipped: ${error.message} — using shared licence`, true);
    return null;
  }
  const verb = result.reused ? 'reused' : 'minted';
  logLicense(
    `[license] ${verb} per-account ${result.minted.size} B (sha ${result.minted.head}) account ${result.accountKey} ` +
      `(base ${result.base.head}, ${result.bytes} byte${result.bytes === 1 ? '' : 's'}) -> ${result.rel}`,
  );
  return result;
}

function logLicense(message, failure = false) {
  const debug = globalThis.Debugger;
  const sink = failure ? debug?.warn || debug?.error || console.error : debug?.info || console.error;
  sink(message);
}

function logLicenseResult(result) {
  if (!result) return;
  if (!result.ok) {
    logLicense(`[license] update failed: ${result.error}`, true);
    return;
  }
  const source = result.source === 'url' ? 'url' : 'mirror';
  const version = result.mirror ? [result.mirror.version, result.mirror.build].filter(Boolean).join('/') : '';
  const label = `${source}${version ? ' ' + version : ''}`;
  if (result.wrote || result.changed)
    logLicense(`[license] updated ${result.licence_size} B (sha ${result.licence_head}) from ${label}`);
  else logLicense(`[license] up to date: ${result.licence_size} B (sha ${result.licence_head}) from ${label}`);
}

async function runLicenseUpdate(options = {}, config = {}, { force = false, ifStale = true } = {}) {
  const L = require('../utils/LicenseUpdater');
  return L.update({
    root: options.root || ROOT,
    out: config.clientLicensePath || 'client-license.bin',
    mirror: process.env.NULLS_LICENSE_MIRROR || undefined,
    timeoutMs: licenseUpdateTimeout(options, config),
    write: true,
    ifStale,
    force,
  });
}

// Перед входом: сеть только если кэш метаданных отсутствует/не совпадает с
// файлом или сам блок невалиден. Валидный блок без меты не трогаем — ждём 8/11.
async function refreshLicenseBeforeLogin(options = {}, config = {}) {
  if (!licenseAutoEnabled(options, config)) return null;
  const L = require('../utils/LicenseUpdater');
  const local = L.inspectLocal({ root: options.root || ROOT, out: config.clientLicensePath || 'client-license.bin' });
  if (local.valid && (!local.meta || local.matchesMeta)) return null;
  const result = await runLicenseUpdate(options, config, { ifStale: true });
  logLicenseResult(result);
  return result;
}

// ---- приватный пул лицензий ------------------------------------------------
// Флаг: --license-pool / --no-license-pool, config.licensePool (bool|object),
// env NULLS_LICENSE_POOL=1 (или путь к локальному пулу). По умолчанию выключено,
// чтобы не ломать тесты и входы без токена. Токен — только env/config, не argv.
function licensePoolEnabled(options = {}, config = {}) {
  if (options.noLicensePool === true) return false;
  if (options.licensePoolPath || options.licensePoolUrl || options.licensePoolToken) return true;
  const raw = process.env.NULLS_LICENSE_POOL;
  if (raw !== undefined && raw !== '') {
    const value = String(raw).trim().toLowerCase();
    if (['0', 'false', 'no', 'off'].includes(value)) return false;
    return true; // 1/true/on или путь к локальному пулу
  }
  if (options.licensePool === true) return true;
  if (options.licensePool === false) return false;
  if (config && typeof config.licensePool === 'boolean') return config.licensePool;
  if (config && config.licensePool && typeof config.licensePool === 'object') return config.licensePool.enabled !== false;
  return false;
}

function licensePoolConfig(options = {}, config = {}) {
  const P = require('../utils/LicensePoolClient');
  return P.resolveConfig(options, config);
}

function poolLeaseTag(lease) {
  return `${lease.source}, ${lease.size} B${lease.reused ? ', cached' : lease.rotated ? ', rotated' : ''}`;
}

// Арендует/переиспользует блок для аккаунта. Никогда не бросает: при любой
// проблеме пишет предупреждение и возвращает null (вход идёт по локальному блоку).
async function preparePoolLease(options = {}, config = {}, accountPath, state = {}) {
  const P = require('../utils/LicensePoolClient');
  const root = options.root || ROOT;
  state.enabled = true;
  state.lease = null;
  try {
    state.cfg = { ...licensePoolConfig(options, config), root };
    const res = await P.leaseBlock({ root, accountPath, cfg: state.cfg, rotate: options.licenseRotate === true });
    if (res.ok) {
      state.lease = res;
      logLicense(`[license] leased ${res.sha256} from pool (${poolLeaseTag(res)})`);
      return res;
    }
    logLicense(
      `[license] pool unavailable: ${res.error || res.reason} — using local ${config.clientLicensePath || 'client-license.bin'}`,
      true,
    );
  } catch (error) {
    logLicense(
      `[license] pool unavailable: ${P.scrub(error.message, state.cfg && state.cfg.token)} — using local ` +
        `${config.clientLicensePath || 'client-license.bin'}`,
      true,
    );
  }
  state.lease = null;
  return null;
}

// LoginFailed 8/11 на арендованном блоке: помечаем блок сгоревшим и арендуем
// следующий (один раз, без циклов). Возвращает новый lease или null.
async function reLeaseAfterBurn(error, ctx) {
  const P = require('../utils/LicensePoolClient');
  const state = ctx && ctx.poolState;
  const lease = state && state.lease;
  if (!lease) return null;
  const root = (ctx.options && ctx.options.root) || ROOT;
  const code = Number(error?.details?.serverCode) || 0;
  try {
    await P.burnBlock({
      root,
      sha256: lease.sha256,
      reason: `LoginFailed error=${code}`,
      errorCode: code,
      accountKey: lease.accountKey,
    });
  } catch {}
  logLicense(`[license] block ${lease.sha256} burned (error=${code}), leasing next`);
  state.lease = null;
  const next = await P.leaseBlock({
    root,
    accountPath: ctx.accountPath,
    cfg: state.cfg,
    rotate: true,
  });
  if (next.ok) {
    state.lease = next;
    logLicense(`[license] leased ${next.sha256} from pool (${poolLeaseTag(next)})`);
    return next;
  }
  logLicense(`[license] pool has no replacement block: ${next.error || next.reason}`, true);
  return null;
}

function releaseClientForRestart(client) {
  try {
    client.close();
  } catch {}
  // Only release the lock this client actually owns (AccountLock checks its id).
  // Unconditional rmSync(accountPath + '.lock') could delete another live process's lock.
  try {
    client.lock?.release?.();
  } catch {}
}

// Однократный ретрай входа: после обновления лицензии по LoginFailed 8/11 или
// пересоздания удалённого аккаунта (LoginFailed 3). Цикл ограничен 3 попытками.
async function connectWithRecovery(client, ctx) {
  let current = client;
  let licenseRetried = false;
  let accountRecreated = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await current.connect();
      return current;
    } catch (error) {
      const poolActive = Boolean(ctx.poolState && ctx.poolState.lease);
      if (
        !poolActive &&
        ctx.explicitLicense &&
        ctx.explicitLicense.kind !== 'dir' &&
        isLicenseRejection(error)
      ) {
        logLicense(
          `[license] LoginFailed error=${Number(error.details?.serverCode)}: блок ${ctx.explicitLicense.path} ` +
            'отклонён сервером; файл не перезаписываю. Укажите другой --license-file/--license-apk/--license-installed, ' +
            '--license-dir или --license-pool.',
          true,
        );
      }
      if ((ctx.autoLicense || poolActive) && !licenseRetried && isLicenseRejection(error)) {
        licenseRetried = true;
        if (poolActive) {
          const next = await reLeaseAfterBurn(error, ctx);
          if (next) {
            releaseClientForRestart(current);
            current = ctx.makeClient(ctx.options.name);
            continue;
          }
        }
        // Пул недоступен/исчерпан — прежний путь: обновление из зеркала.
        if (ctx.autoLicense) {
          const result = await runLicenseUpdate(ctx.options, ctx.config, { force: true, ifStale: false });
          logLicenseResult(result);
          if (result && result.ok) {
            releaseClientForRestart(current);
            current = ctx.makeClient(ctx.options.name);
            continue;
          }
        }
        throw error;
      }
      // Сервер удалил аккаунт (LoginFailed 3). Пересоздаём его как новую установку:
      // новый deviceId, тот же ник, нулевые id/токены — ровно то, что делает
      // create-account, и только через НОВЫЙ экземпляр клиента.
      if (!accountRecreated && error?.details?.reason === 'account-not-found' && ctx.command === 'login') {
        accountRecreated = true;
        const keep = Store.read(ctx.accountPath, {});
        // Start from the saved account so region/language preferences survive, but
        // drop the server identity and device id (a fresh guest = new identity).
        const recreated = {
          ...keep,
          hi: 0,
          lo: 0,
          name: keep.name || ctx.options.name,
          passToken: null,
          token: null,
          openDeviceId: '',
          androidId: '',
        };
        for (const key of ['deviceId', 'idForVendor', 'club', 'team', 'bindToken']) delete recreated[key];
        Store.write(ctx.accountPath, recreated);
        globalThis.Debugger?.warn?.(
          'сервер удалил аккаунт — создаём нового гостя под тем же ником (новая идентичность устройства)',
        );
        // Освобождаем блокировку аккаунта: новый Client иначе увидит lock от себя же.
        releaseClientForRestart(current);
        current = ctx.makeClient(keep.name || ctx.options.name);
        continue;
      }
      throw error;
    }
  }
  throw new AppError(codes.STATE_ERROR, 'Не удалось восстановить вход после обновления', {
    details: { command: ctx.command },
  });
}

// ---- connect-bind (необязательный шаг после login/create-account) ------------
// Шаг не должен требовать сети и не должен ломать вход: любая проблема с Nulls
// Connect превращается в {skipped:true, reason}, а основное действие остаётся
// ровно таким, каким его вернул Actions.execute.
const CONNECT_BIND_COMMANDS = new Set(['login', 'create-account']);
const CONNECT_SECRET_KEYS = /^(token|access_token|refresh_token|bearer|bind_token|bindToken|jwt|password|pin)$/i;

function connectBindRequested(flags, command) {
  return Boolean(flags && flags.connectBind) && CONNECT_BIND_COMMANDS.has(command);
}

// LoginOk сохраняет bind-token как {token, at}; старые файлы могли хранить строку.
function bindTokenOf(client) {
  const raw = client && client.account ? client.account.bindToken : null;
  const token = typeof raw === 'string' ? raw : raw && raw.token;
  return typeof token === 'string' && token.trim() ? token.trim() : null;
}

// Ответ Connect может содержать токены; в отчёт попадают только длины.
function redactConnect(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[слишком глубоко]';
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactConnect(item, depth + 1));
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (CONNECT_SECRET_KEYS.test(key) && typeof item === 'string') output[key] = `[скрыто, ${item.length} символов]`;
    else output[key] = redactConnect(item, depth + 1);
  }
  return output;
}

// Решает «bind или skip». deps.Connect подставляется тестами, чтобы не ходить в сеть.
async function maybeConnectBind(client, options = {}, deps = {}) {
  const bindToken = bindTokenOf(client);
  if (!bindToken) return { skipped: true, reason: 'no-bind-token' };
  const Connect = deps.Connect || require('./Connect');
  let bearer = null;
  try {
    bearer = Connect.tokenOf(options.connectToken);
  } catch {
    bearer = null;
  }
  if (!bearer) return { skipped: true, reason: 'no-bearer' };
  try {
    const result = await Connect.bind(bindToken, { token: bearer, game: options.game });
    return { ok: true, status: result.status, data: redactConnect(result.data) };
  } catch (error) {
    const skipped = { skipped: true, reason: (error && error.code) || 'error' };
    if (Number.isFinite(error && error.status)) skipped.status = error.status;
    if (error && error.message) skipped.message = error.message;
    return skipped;
  }
}

function readConfig() {
  return Store.read(configPath(), {});
}

// Сохраняем выбор языка, не трогая остальные ключи и их порядок.
function saveConfig(patch) {
  const config = { ...readConfig(), ...patch };
  Store.write(configPath(), config);
  return config;
}

function languageList(current) {
  return I18N.SUPPORTED.map((code) => ({ code, name: I18N.label(code), current: code === current }));
}

function sourceLabel(source) {
  return I18N.t(`cli.lang.source.${source}`);
}

function languageReport(info, config) {
  const language = info.language;
  return {
    language,
    name: I18N.label(language),
    mode: info.mode,
    modeLabel: I18N.t(`cli.lang.mode.${info.mode}`),
    source: info.source,
    sourceLabel: sourceLabel(info.source),
    configured: config && config.uiLanguage !== undefined ? config.uiLanguage : I18N.AUTO,
    message:
      info.mode === I18N.AUTO
        ? I18N.t('cli.lang.autoCurrent', { language: I18N.label(language) })
        : I18N.t('cli.lang.current', { language: I18N.label(language) }),
    supported: languageList(language),
  };
}

function unknownLanguage(requested) {
  return new AppError(
    codes.INVALID_ARGUMENT,
    I18N.t('cli.error.unknownLanguage', { language: requested, supported: I18N.SUPPORTED.join(', ') }),
    { details: { argument: 'lang', language: requested } },
  );
}

// Язык интерфейса: --lang -> config.uiLanguage -> env -> системная локаль -> ru.
// Возвращает { language, mode, source } для отчёта команды lang.
function bootLanguage(options, config, env = process.env) {
  if (options.lang !== undefined) {
    const mode = I18N.resolveMode(options.lang);
    if (mode === I18N.AUTO) {
      const info = I18N.detectInfo({ lang: I18N.AUTO, config, env });
      I18N.setLanguage(info.language);
      return info;
    }
    if (!mode) {
      // --lang может быть языком бота/аккаунта без каталога интерфейса (kk, uk, de, ...).
      const accountLang = AccountLanguage.resolve(options.lang);
      if (accountLang) {
        const info = I18N.detectInfo({ config, env });
        I18N.setLanguage(info.language);
        return { ...info, accountLanguage: accountLang.lang };
      }
      I18N.setLanguage(I18N.detect({ config, env }));
      throw unknownLanguage(options.lang);
    }
    I18N.setLanguage(mode);
    return { language: mode, mode: 'fixed', source: 'lang' };
  }
  const info = I18N.detectInfo({ config, env });
  I18N.setLanguage(info.language);
  return info;
}

function helpReport() {
  const language = { code: I18N.getLanguage(), name: I18N.label(I18N.getLanguage()) };
  const lines = [
    I18N.t('cli.help.title', { version: VERSION }),
    '',
    I18N.t('cli.help.usage'),
    I18N.t('cli.help.commands', { commands: Actions.commands.join(', ') }),
    '',
    I18N.t('cli.help.utilities'),
    I18N.t('cli.help.lang', { language: `${language.code} (${language.name})` }),
    I18N.t('cli.help.fleet'),
    I18N.t('cli.help.fleetCommand'),
    I18N.t('cli.help.connectBind'),
    I18N.t('cli.help.watch'),
    I18N.t('cli.help.docs'),
  ];
  return {
    version: VERSION,
    usage: I18N.t('cli.help.usage'),
    commands: Actions.commands.slice(),
    utilities: [
      'info',
      'account-info',
      'tag-decode',
      'tag-encode',
      'room-code',
      'update',
      'play',
      'tui',
      'modes',
      'regions',
      'club-badges',
      'features',
      'lang',
      'watch',
      'resident',
      'script-check',
      'resp-rebuild',
    ],
    language,
    text: lines.join('\n'),
  };
}

// Флаг --json: результат — ровно один объект. Логи и предупреждения уходят в stderr.
async function run(argv, flags, logger) {
  // `update` has its own argument parser (utils/AutoUpdate.parseArgs); the generic
  // Args.parse rejected its bare flags (--rollback) before dispatch. Handle it first.
  if (argv[0] === 'update') {
    await require('../utils/AutoUpdate').main(ROOT, argv.slice(1));
    return;
  }
  let parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    // Args.parse may throw AppError (INVALID_ARGUMENT); keep input kind/exit code 2.
    throw AppError.wrap(error, codes.INVALID_ARGUMENT);
  }
  const { options, positional } = parsed;
  const command = positional[0] || 'help';
  // --quiet is extracted by splitGlobals into flags; Play/resident read options.quiet.
  if (flags.quiet) options.quiet = true;
  if (flags.noColor) options.noColor = true;
  const config = readConfig();
  const boot = bootLanguage(options, config);
  flags.json = logger.json;
  if (PERSIST_LANGUAGE_COMMANDS.has(command)) options.persistLanguage = true;
  if (['account-region', 'set-region'].includes(command) && options.region === undefined && positional[1])
    options.region = positional[1];
  if (['account-lang', 'set-lang'].includes(command) && options.lang === undefined && positional[1])
    options.lang = positional[1];
  if (command === 'help') {
    const report = helpReport();
    if (flags.json) logger.result(report);
    else logger.text(report.text);
    return;
  }
  if (command === 'update') {
    // Flags before the command (`--lang en update --check`): forward args after `update`.
    const idx = argv.indexOf('update');
    await require('../utils/AutoUpdate').main(ROOT, idx >= 0 ? argv.slice(idx + 1) : argv.slice(1));
    return;
  }
  if (command === 'tui') {
    // TUI is advertised in docs/PLATFORMS.md and docs/TUI.md but CLI had no dispatch.
    if (options.quiet) {
      flags.quiet = true;
    }
    const TUI = require('../TUI');
    await TUI.main();
    return;
  }
  if (command === 'watch') {
    // tools/watch.js подключается лениво: фикстурам без каталога tools он не мешает.
    const watch = require('../tools/watch');
    const write = (chunk) => process.stdout.write(chunk);
    await watch.run({ root: ROOT, options, flags, print: (value) => logger.jsonLine(value), write });
    return;
  }
  if (command === 'resident') {
    const Resident = require('./Resident');
    const accounts = [];
    if (options.account) accounts.push(...String(options.account).split(',').map((v) => v.trim()).filter(Boolean));
    if (options.accounts)
      accounts.push(...String(options.accounts).split(',').map((v) => v.trim()).filter(Boolean));
    if (!accounts.length)
      throw new AppError(codes.INVALID_ARGUMENT, 'resident: укажите --account accounts/bot-1.json (или --accounts a,b,c)', {
        details: { argument: 'account', command },
      });
    if (options.dryRun) {
      const minDelayMs = options.minDelay === undefined ? Resident.DEFAULT_MIN_DELAY_MS : Number(options.minDelay) * 1000;
      const maxDelayMs = options.maxDelay === undefined ? Resident.DEFAULT_MAX_DELAY_MS : Number(options.maxDelay) * 1000;
      logger.result({
        command,
        network: false,
        accounts,
        options: {
          minDelayMs,
          maxDelayMs,
          theme: options.theme || 'mix',
          typoRate: options.typoRate === undefined ? 0.12 : Number(options.typoRate),
          leaveAfterMs: options.leaveAfter === undefined ? Resident.DEFAULT_LEAVE_AFTER_MS : Number(options.leaveAfter) * 1000,
          eventCooldownMs:
            options.eventCooldown === undefined ? Resident.DEFAULT_EVENT_COOLDOWN_MS : Number(options.eventCooldown) * 1000,
          clubTag: options.clubTag || null,
          minutes: options.minutes === undefined ? 60 : Number(options.minutes),
        },
        plans: accounts.map((account) => ({
          account,
          ...Resident.samplePlan({
            account,
            seed: options.seed,
            minDelayMs: Number.isFinite(minDelayMs) ? minDelayMs : Resident.DEFAULT_MIN_DELAY_MS,
            maxDelayMs: Number.isFinite(maxDelayMs) ? maxDelayMs : Resident.DEFAULT_MAX_DELAY_MS,
          }),
        })),
      });
      return;
    }
    logger.installDebugger();
    const log = (line) => {
      if (options.quiet) return;
      if (flags.json) process.stderr.write(line + '\n');
      else console.log(line);
    };
    const run = await Resident.runResidents({ root: ROOT, accounts, ...options, log });
    const onSignal = () => run.stopAll('signal');
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    try {
      const results = await Promise.all(
        run.residents.map((resident) =>
          resident.run().catch((error) => ({
            account: resident.account,
            key: resident.accountKey,
            error: error.message,
            ...resident.summary(),
          })),
        ),
      );
      const failed = results.every(
        (item) => item.error || item.online === false || item.stopReason === 'server-blocked' || !item.startedAt,
      );
      const report = { command: 'resident', accounts: results };
      if (flags.json) logger.jsonLine({ ok: true, result: report });
      else print(report);
      if (failed) process.exitCode = 1;
    } finally {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    }
    return;
  }
  if (command === 'lang' || command === 'language') {
    const requested = positional[1];
    if (!requested) {
      const info = I18N.detectInfo({ lang: options.lang, config, env: process.env });
      logger.result(languageReport(info, config));
      return;
    }
    const mode = I18N.resolveMode(requested);
    if (mode === I18N.AUTO) {
      const saved = saveConfig({ uiLanguage: I18N.AUTO });
      const info = I18N.detectInfo({ config: saved, env: process.env });
      I18N.setLanguage(info.language);
      logger.result({
        ...languageReport(info, saved),
        saved: true,
        file: 'config.json',
        message: I18N.t('cli.lang.autoChanged', { language: I18N.label(info.language) }),
      });
      return;
    }
    if (!mode) throw unknownLanguage(requested);
    const saved = saveConfig({ uiLanguage: mode });
    I18N.setLanguage(mode);
    logger.result({
      ...languageReport({ language: mode, mode: 'fixed', source: 'config' }, saved),
      saved: true,
      file: 'config.json',
      message: I18N.t('cli.lang.changed', { language: I18N.label(mode) }),
    });
    return;
  }
  if (command === 'script-check') {
    const watch = require('../lib/resp/script_watch.js');
    const report = await watch.checkScript({
      root: ROOT,
      config,
      fetchImpl: options.scriptFetch,
      timeoutMs: options.scriptTimeoutMs,
      writeOnChange: true,
    });
    if (report.status !== 'ok') {
      const text = watch.loginWarningText(report);
      if (text) logger.warning(new Error(text));
    }
    logger.result(report);
    if (report.status === 'error') process.exitCode = 1;
    return;
  }
  if (command === 'resp-rebuild') {
    const script = path.join(ROOT, 'scripts', 'build_resp_aot.py');
    if (!fs.existsSync(script)) {
      throw new Error('scripts/build_resp_aot.py not found: run resp-rebuild from the source checkout (scripts/ is dev-only)');
    }
    const args = [options.source || 'lib/resp/script.new.json', '--root', ROOT];
    if (options.out) args.push('--out', options.out);
    if (options.aot) args.push('--aot', options.aot);
    if (options.fast) args.push('--fast', options.fast);
    if (options.noFast) args.push('--no-fast');
    let result = null;
    for (const bin of ['python3', 'python']) {
      const proc = spawnSync(bin, [script, ...args], { cwd: ROOT, encoding: 'utf8' });
      if (proc.error && proc.error.code === 'ENOENT') continue;
      if (proc.error) throw proc.error;
      result = proc;
      break;
    }
    if (!result) throw new Error('python3 not found; resp-rebuild needs Python 3');
    if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'resp-rebuild failed').trim());
    const lines = (result.stdout || '').trim().split('\n');
    let report = null;
    try {
      report = JSON.parse(lines[lines.length - 1]);
    } catch {
      throw new Error('resp-rebuild produced unexpected output: ' + (result.stdout || '').trim());
    }
    logger.result(report);
    return;
  }
  if (command === 'info') {
    const c = config;
    logger.result({
      version: VERSION,
      host: c.host,
      binary: c.appBinaryVersion,
      content: `${c.major}.${c.minor}.${c.build}`,
      cryptoMode: c.cryptoMode,
      language: I18N.getLanguage(),
      languageMode: boot.mode,
      languageSource: boot.source,
    });
    return;
  }
  if (command === 'features') {
    logger.result(Store.read(path.join(ROOT, 'docs/features.json'), { commands: Actions.commands }));
    return;
  }
  if (command === 'account-info') {
    const account = Store.read(path.resolve(ROOT, options.account || 'account.json'), {});
    logger.result({
      tag: account.lo ? require('../utils/TagCodec').logicLongToTag(account.hi, account.lo) : null,
      name: account.name || null,
      club: account.club || null,
      team: account.team || null,
      saved: !!account.passToken,
    });
    return;
  }
  if (command === 'tag-decode') {
    logger.result(require('../utils/TagCodec').describeTag(positional[1] || options.tag));
    return;
  }
  if (command === 'room-code') {
    const codec = require('../utils/TeamCode');
    const room =
      options.code || positional[1]
        ? codec.decode(options.code || positional[1])
        : { hi: Number(options.high || 0), lo: Number(options.low) };
    const offset = Protocol.integer(options.offset || 0, 'offset', -0x7fffffff, 0x7fffffff);
    const lo = room.lo + offset;
    logger.result({ hi: room.hi, lo, code: codec.encode(room.hi, lo), note: I18N.t('cli.roomCode.note') });
    return;
  }
  if (command === 'tag-encode') {
    const Tag = require('../utils/TagCodec');
    logger.result({
      tag: options.encodedId
        ? Tag.encodedIdToTag(BigInt(options.encodedId))
        : Tag.logicLongToTag(Number(options.high), Number(options.low)),
    });
    return;
  }
  if (['regions', 'club-badges'].includes(command)) {
    logger.result(
      Store.read(path.join(ROOT, command === 'regions' ? 'data/regions.json' : 'data/club-badges.json'), []),
    );
    return;
  }
  if (command === 'modes') {
    let values = Store.read(path.join(ROOT, 'data/maps.json'), []);
    if (options.mode) values = values.filter((v) => v.mode.toLowerCase().includes(options.mode.toLowerCase()));
    logger.result({ source: I18N.t('cli.modes.source'), note: I18N.t('cli.modes.note'), maps: values });
    return;
  }
  if (command === 'play') {
    logger.installDebugger();
    await require('./Play').run({ root: ROOT, options, flags, logger });
    return;
  }
  if (!Actions.commands.includes(command))
    throw new AppError(codes.INVALID_ARGUMENT, I18N.t('cli.error.unknownCommand', { command }), {
      details: { command },
    });
  if (options.dryRun) {
    // Токены и пароли прокси не должны попасть в --json/pretty вывод.
    let safeOptions = options;
    const secretKey = /(token|secret|password|passToken|bindToken|integrity)/i;
    safeOptions = {};
    for (const [key, value] of Object.entries(options)) {
      if (typeof value === 'string' && value && secretKey.test(key))
        safeOptions[key] = `[скрыто, ${value.length} символов]`;
      else if (typeof value === 'string' && /^(proxy|proxyUrl|proxyPoolUrl)$/i.test(key))
        safeOptions[key] = value.replace(/\/\/[^/@]*@/, '//***@');
      else safeOptions[key] = value;
    }
    if (
      [
        'login',
        'create-account',
        'team-info',
        'club-members',
        'club-online',
        'friends-online',
        'club-description',
        'club-trophies',
        'club-promote',
        'club-demote',
        'club-settings',
        'team-mode',
        'team-map',
        'invitations',
        'account-region',
        'set-region',
        'account-lang',
        'set-lang',
        'club-stream',
        'club-requests',
        'club-answer',
      ].includes(command)
    ) {
      logger.result({ command, options: safeOptions, network: false });
      return;
    }
    let wireCommand =
      command === 'brawl-tv' && !options.tag
        ? options.channel !== undefined
          ? 'brawl-tv-next'
          : 'brawl-tv-channels'
        : command;
    const wireArgs = { ...options };
    // Aliases that Actions maps before Protocol.encode must be mapped here too,
    // otherwise --dry-run throws "Неизвестная команда".
    if (['accept-invite', 'decline-invite'].includes(command)) {
      wireCommand = 'invite-answer';
      wireArgs.accept = command === 'accept-invite';
    }
    if (wireCommand === 'matchmake') wireCommand = 'ready';
    const packet = Protocol.encode(wireCommand, wireArgs);
    logger.result({ command, packetId: packet.id, payloadHex: packet.payload.toString('hex'), network: false });
    return;
  }
  const accountPath = path.resolve(ROOT, options.account || 'account.json');
  const existing = Store.read(accountPath, {});
  if (command === 'create-account' && (existing.hi || existing.lo))
    throw new AppError(codes.STATE_ERROR, I18N.t('cli.error.accountExists'), {
      details: { file: accountPath, command },
    });
  if (!existing.lo && !existing.hi && !options.name)
    throw new AppError(codes.INVALID_ARGUMENT, I18N.t('cli.error.nameRequired'), {
      details: { argument: 'name', command },
    });
  if (existing.name && options.name && existing.name !== options.name)
    throw new AppError(codes.STATE_ERROR, I18N.t('cli.error.nameLocked'), {
      details: { argument: 'name', command },
    });
  // Debugger выставляется до конструктора Client: иначе Client подставит логгер в stdout.
  logger.installDebugger();
  const clientConfig = { ...Store.read(configPath(), {}), ...(options.config || {}) };
  const explicitLicense = resolveExplicitLicense(options, clientConfig, ROOT);
  const runOptions =
    explicitLicense && explicitLicense.kind === 'dir'
      ? { ...options, licensePool: true, licensePoolPath: explicitLicense.path }
      : options;
  const exactLicence = explicitLicense && explicitLicense.kind !== 'dir' ? explicitLicense : null;
  const poolEnabled = !exactLicence && licensePoolEnabled(runOptions, clientConfig);
  const poolState = { enabled: poolEnabled, lease: null, cfg: null, explicit: explicitLicense };
  if (poolEnabled) await preparePoolLease(runOptions, clientConfig, accountPath, poolState);
  const customConfigPath = !!(
    clientConfig.clientLicensePath && clientConfig.clientLicensePath !== 'client-license.bin'
  );
  const autoLicense =
    !explicitLicense &&
    !customConfigPath &&
    LICENSE_COMMANDS.has(command) &&
    licenseAutoEnabled(runOptions, clientConfig);
  if (autoLicense && !poolState.lease) await refreshLicenseBeforeLogin(runOptions, clientConfig);
  const mintLicense = !explicitLicense && licenseMintEnabled(runOptions, clientConfig);
  if (exactLicence)
    logLicense(
      `[license] using ${exactLicence.kind} licence ${exactLicence.size} B ` +
        `(sha ${exactLicence.sha256.slice(0, 12)}…) from ${exactLicence.extractedFrom || exactLicence.path} (not overwritten)`,
    );
  const makeClient = (name) => {
    let sessionOptions = runOptions;
    if (exactLicence) {
      sessionOptions = {
        ...runOptions,
        config: { ...(runOptions.config || {}), clientLicensePath: exactLicence.path },
      };
    } else if (poolState.lease) {
      // Блок из приватного пула приоритетнее минтинга из общего client-license.bin.
      sessionOptions = {
        ...runOptions,
        config: { ...(runOptions.config || {}), clientLicensePath: poolState.lease.rel },
      };
    } else if (mintLicense) {
      // Лицензия минтится из базового client-license.bin; после автообновления
      // base (retry 8/11) следующий makeClient пересчитает уникальный блок.
      const minted = prepareMintedLicense(runOptions, clientConfig, accountPath);
      if (minted) {
        sessionOptions = {
          ...runOptions,
          config: { ...(runOptions.config || {}), clientLicensePath: minted.rel },
        };
      }
    }
    const next = new Client({
      root: ROOT,
      ...sessionOptions,
      name,
      reconnect: !options.once && command === 'login',
    });
    next.on('warning', (error) => logger.warning(error));
    return next;
  };
  let client = makeClient(options.name);
  const stop = () => client.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    client = await connectWithRecovery(client, {
      command,
      options: runOptions,
      config: clientConfig,
      accountPath,
      autoLicense,
      poolState,
      explicitLicense: exactLicence || (explicitLicense && explicitLicense.kind === 'dir' ? explicitLicense : null),
      makeClient,
    });
    const result = await Actions.execute(client, command, options);
    let report = result;
    if (connectBindRequested(flags, command) && result && typeof result === 'object') {
      const connectBind = await maybeConnectBind(client, options);
      report = { ...result, connectBind };
      // Ни bearer, ни bind-token не печатаются: только статус/причина.
      if (connectBind.ok) globalThis.Debugger?.info?.(I18N.t('cli.connect.bindOk', { status: connectBind.status }));
      else globalThis.Debugger?.warn?.(I18N.t('cli.connect.bindSkipped', { reason: connectBind.reason }));
    }
    if (report && report.confirmed === false) {
      if (logger.json) {
        // Код 'unconfirmed' сохранён ради внешних скриптов (docs/COMMANDS.md); kind=server.
        const error = new AppError('unconfirmed', I18N.t('cli.json.unconfirmed'), {
          kind: 'server',
          details: { command },
        });
        error.result = report;
        error.exitCode = 2;
        logger.failure(error);
      } else {
        logger.result(report);
        process.exitCode = 2;
      }
    } else {
      logger.result(report);
    }
    if (
      options.once ||
      result.stage === 'external-stream' ||
      !['login', 'create-room', 'join-room', 'matchmake'].includes(command)
    )
      client.close();
  } catch (error) {
    client.close();
    throw error;
  }
}

async function main(argv = process.argv.slice(2)) {
  const { flags, argv: rest } = splitGlobals(argv);
  const logger = makeLogger(flags);
  logger.installDebugger();
  try {
    await run(rest, flags, logger);
  } catch (error) {
    // Код возврата: 2 для ошибок аргументов, 1 для остальных. Program.js печатает текст и
    // сохраняет свой прежний код, поэтому здесь только фиксируется признак для --json.
    if (!logger.json) {
      process.exitCode = error instanceof AppError && error.kind === 'input' ? 2 : 1;
      throw error;
    }
    logger.failure(error);
  }
}
module.exports = {
  main,
  splitGlobals,
  makeLogger,
  helpReport,
  connectBindRequested,
  bindTokenOf,
  maybeConnectBind,
  licenseAutoEnabled,
  licenseUpdateTimeout,
  licenseMintEnabled,
  licenseMintBytes,
  prepareMintedLicense,
  resolveExplicitLicense,
  findInstalledNullsApks,
  isLicenseRejection,
  runLicenseUpdate,
  refreshLicenseBeforeLogin,
  licensePoolEnabled,
  licensePoolConfig,
  preparePoolLease,
  reLeaseAfterBurn,
  connectWithRecovery,
};
