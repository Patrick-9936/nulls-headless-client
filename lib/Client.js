const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const Messaging = require('../Messaging/Messaging');
const Queue = require('../DataStream/Queue');
const Proxy = require('../utils/ProxyConnect');
const Rotator = require('./ProxyRotator');
const Store = require('./Store');
const Decode = require('./Decode');
const Protocol = require('./Protocol');
const I18N = require('./i18n');
const AccountLanguage = require('./AccountLanguage');
const { AppError, codes, fromFilesystem } = require('./Errors');

// The client language setting (--lang -> config.uiLanguage -> env -> system -> ru)
// selects the locale/language pair sent in the Login body.
const LOGIN_LOCALES = {
  ru: { locale: 'ru-RU', preferredLanguage: 'ru' },
  en: { locale: 'en-US', preferredLanguage: 'en' },
  tr: { locale: 'tr-TR', preferredLanguage: 'tr' },
  zh: { locale: 'zh-CN', preferredLanguage: 'zh' },
};

const KNOWN_LOGIN_FAILED_CODES = new Set([7, 8, 9]);
const LOGIN_REJECTED_HINT =
  'login rejected silently — possibly Wildcat script changed; run `node Program.js script-check`';
const LOGIN_INTEGRITY_GUARD_HINT =
  'login rejected — IP may be burned by the new Integrity gate; do not retry from the same IP';
const LOGIN_SILENT_AFTER_LOGIN_HINT =
  'login rejected silently — server closed TCP right after Login (no LoginOk/LoginFailed/20108); ' +
  'this is a server-side IP/Integrity-gate cooldown, not a Wildcat script error; do not retry from the same IP';
const LOGIN_COOLDOWN_DEFAULT_MS = 120000;

// Proxy URLs may carry user:password@; never write them to logs, status files or
// cooldown keys. Host/port stay readable for diagnostics.
function redactProxyUrl(url) {
  if (!url) return url;
  return String(url).replace(/\/\/[^/@]*@/, '//***@');
}

// Real client sends a 10-character uppercase alphanumeric Build.SERIAL-like id
// (for example "25028PC03G"). Used per account, never shared between accounts.
function generateDeviceId() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let id = '';
  while (id.length < 10) {
    for (const byte of crypto.randomBytes(16)) {
      if (byte >= 252) continue; // reject the incomplete 36-symbol range (252 = 36 * 7)
      id += alphabet[byte % 36];
      if (id.length === 10) break;
    }
  }
  return id;
}

// RTT считается только по запросам с ожиданием ответа (Client.request → совпавший pending).
// Окно короткое: 50 последних замеров, чтобы метрика отражала текущую сеть, а не всю сессию.
const RTT_WINDOW = 50;

class Client extends EventEmitter {
  constructor(options = {}) {
    super();
    this.root = path.resolve(options.root || path.join(__dirname, '..'));
    this.file = path.resolve(this.root, options.account || 'account.json');
    this.config = { ...Store.read(path.join(this.root, 'config.json')), ...options.config };
    if (this.config.cryptoMode !== 'nulls-native19')
      throw new AppError(codes.INVALID_CONFIG, 'Этот клиент поддерживает Nulls Native19', {
        details: { field: 'cryptoMode', cryptoMode: this.config.cryptoMode ?? null },
      });
    require('../utils/NullsLicense').apply(this.config, this.root);
    this.account = Store.read(this.file, { hi: 0, lo: 0 });
    // Язык бота: явный --lang важнее сохранённого в аккаунте; если в аккаунте
    // языка нет — прежнее поведение (uiLanguage/--lang -> locale/preferredLanguage).
    const explicitLang =
      options.lang !== undefined && options.lang !== null && options.lang !== '' ? AccountLanguage.resolve(options.lang) : null;
    const storedLang = AccountLanguage.fromAccount(this.account);
    this.previousLanguage = storedLang?.lang || null;
    let accountLanguage = explicitLang || storedLang;
    if (!accountLanguage) {
      const loginLanguage = I18N.detect({ lang: options.lang, config: this.config });
      const loginLocale = LOGIN_LOCALES[loginLanguage] || LOGIN_LOCALES.ru;
      accountLanguage =
        AccountLanguage.resolve(loginLanguage) ||
        AccountLanguage.resolve(Object.keys(LOGIN_LOCALES).find((code) => LOGIN_LOCALES[code].locale === loginLocale.locale)) ||
        AccountLanguage.resolve('ru');
    }
    this.language = accountLanguage.lang;
    this.locale = accountLanguage.locale;
    this.config.locale = accountLanguage.locale;
    this.config.preferredLanguage = accountLanguage.preferredLanguage;
    if (explicitLang && options.persistLanguage === true) {
      AccountLanguage.apply(this.account, explicitLang);
      Store.write(this.file, this.account);
    }
    if (options.age !== undefined)
      throw new AppError(
        codes.INVALID_ARGUMENT,
        'Nulls v69 не сообщает подтверждаемое состояние возраста; --age здесь не поддерживается',
        { details: { argument: 'age' } },
      );
    this.options = options;
    // Proxy pool rotation: --proxy-pool <file> (alias of --proxy-pool-file) or env.
    const poolFile = options.proxyPoolFile || process.env.NULLS_PROXY_POOL || process.env.PROXY_POOL;
    if (poolFile)
      this.options.proxyPoolFile = path.isAbsolute(String(poolFile))
        ? String(poolFile)
        : path.resolve(this.root, String(poolFile));
    this.fixedProxy = options.proxy ? Proxy.parseProxy(options.proxy) : null;
    if (options.proxyRetries === undefined && process.env.NULLS_PROXY_RETRIES !== undefined)
      this.options.proxyRetries = process.env.NULLS_PROXY_RETRIES;
    const proxyRetries = Number(this.options.proxyRetries);
    this.proxyMaxRetries = Number.isFinite(proxyRetries) ? Math.max(0, Math.min(20, Math.floor(proxyRetries))) : 3;
    const badCooldown = Number(
      this.options.proxyBadCooldownMs ?? this.options.proxyBadMs ?? process.env.NULLS_PROXY_BAD_MS,
    );
    this.proxyBadCooldownMs =
      Number.isFinite(badCooldown) && badCooldown >= 1000 ? badCooldown : Rotator.DEFAULT_BAD_COOLDOWN_MS;
    this.proxyAttempt = 0;
    this.proxyTried = new Set();
    this.currentProxyUrl = null;
    // Login 10101 +0x178 (str178) is gated by Play Integrity: a failed login can
    // burn the source IP. Default is one attempt and no auto-retry after a silent
    // close/FIN that follows Login. Opt-in extra attempts: --login-retry N,
    // config.loginRetry or env NULLS_LOGIN_RETRY (0 = never retry, default).
    const loginRetryRaw = options.loginRetry ?? this.config.loginRetry ?? process.env.NULLS_LOGIN_RETRY;
    const loginRetryNum = loginRetryRaw === true ? 1 : Number(loginRetryRaw);
    this.loginRetry = Number.isFinite(loginRetryNum)
      ? Math.max(0, Math.min(10, Math.floor(loginRetryNum)))
      : 0;
    this.loginRejections = 0;
    // After a silent close the server drops TCP right after Login (rate-limit /
    // Integrity gate); every repeat attempt can lengthen the IP burn. Persist a
    // cooldown so one-shot commands (brawl-tv/spectate) fail fast with a clear
    // diagnosis instead of re-burning the IP. Override: --login-cooldown-ms N,
    // config.loginCooldownMs, env NULLS_LOGIN_COOLDOWN_MS (0 disables).
    const cooldownRaw =
      options.loginCooldownMs ?? this.config.loginCooldownMs ?? process.env.NULLS_LOGIN_COOLDOWN_MS;
    const cooldownNum = cooldownRaw === '' || cooldownRaw === undefined ? NaN : Number(cooldownRaw);
    this.loginCooldownMs = Number.isFinite(cooldownNum)
      ? Math.max(0, Math.min(86400000, Math.floor(cooldownNum)))
      : LOGIN_COOLDOWN_DEFAULT_MS;
    this.cooldownFile = path.join(this.root, '.runtime', 'login-cooldowns.json');
    // CLI aliases for the +0x178 field read by LoginMessage (opt-in, default '').
    if (options.loginIntegrity !== undefined && this.config.loginIntegrity === undefined)
      this.config.loginIntegrity = options.loginIntegrity;
    if (options.loginStr178 !== undefined && this.config.loginStr178 === undefined)
      this.config.loginStr178 = options.loginStr178;
    this.state = 'stopped';
    this.closed = false;
    this.pending = new Set();
    if (options.battleTransport !== undefined && !['none', 'udp'].includes(options.battleTransport))
      throw new AppError(codes.INVALID_ARGUMENT, 'battle-transport: none|udp', {
        details: { argument: 'battleTransport', value: options.battleTransport },
      });
    this.generation = 0;
    this.failures = 0;
    this.club = null;
    this.team = null;
    // Замеры RTT: rttWindow — последние RTT_WINDOW значений в мс, rttTotalMs — их сумма
    // (скользящее среднее без пересчёта массива), rttSamples — размер окна.
    this.rttWindow = [];
    this.rttTotalMs = 0;
    this.rttMs = null;
    this.rttSamples = 0;
    global.Debugger ||= Object.fromEntries(
      ['info', 'warn', 'error'].map((k) => [k, (...args) => console[k === 'info' ? 'log' : k](...args)]),
    );
  }
  save() {
    Store.write(this.file, this.account);
    this.emit('account', this.account);
  }
  // error: string | Error. Текст остаётся прежним; для Error дополнительно отдаются
  // code/kind, чтобы fleet мог отличить сеть от отказа сервера без разбора сообщения.
  status(state, error = null) {
    this.state = state;
    const failure = error instanceof Error ? error : null;
    this.lastError = failure ? failure.message : error;
    this.emit('state', {
      state,
      error: this.lastError,
      code: failure?.code ?? null,
      kind: failure?.kind ?? null,
    });
  }
  _recordLoginRejection(reason, serverCode = null, meta = {}) {
    if (this._rejectionReported) return;
    this._rejectionReported = true;
    const afterLogin = !!(meta && meta.afterLogin);
    globalThis.Debugger?.error?.(afterLogin ? LOGIN_SILENT_AFTER_LOGIN_HINT : LOGIN_REJECTED_HINT);
    try {
      const dir = path.join(this.root, '.runtime');
      fs.mkdirSync(dir, { recursive: true });
      const key = this.messaging?.crypto?.sessionKey;
      const token = key ? Buffer.from(key).toString('hex') : null;
      const record = {
        timestamp: new Date().toISOString(),
        token,
        reason,
        serverCode,
      };
      if (meta && typeof meta === 'object') {
        if (Number.isFinite(meta.elapsedMs)) record.elapsedMs = Math.round(meta.elapsedMs);
        if (meta.stage) record.stage = meta.stage;
        if (afterLogin) record.afterLogin = true;
      }
      // 0600: the record carries the session key hex (used for diagnosis), keep it owner-only.
      fs.writeFileSync(path.join(dir, 'last-rejected.json'), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    } catch (error) {
      globalThis.Debugger?.warn?.(`last-rejected save failed: ${error.message}`);
    }
  }
  // Cooldown is scoped to the proxy endpoint (or account for direct connections),
  // never global per machine: one burned proxy must not pause other accounts.
  _loginCooldownKey() {
    if (this.currentProxyUrl) return 'proxy:' + redactProxyUrl(this.currentProxyUrl);
    if (this.options.proxy && typeof this.options.proxy === 'string') return 'proxy:' + redactProxyUrl(this.options.proxy);
    if (this.fixedProxy) return 'proxy:' + `${this.fixedProxy.host}:${this.fixedProxy.port}`;
    const p = this.currentProxy;
    if (p && p.host) return 'proxy:' + `${p.host}:${p.port}`;
    return 'direct:' + this._accountKey();
  }
  _loginCooldownKeyHint() {
    // With a proxy pool the next proxy is chosen per attempt inside _startOpen;
    // do not block before selection.
    if (this.options.proxyPoolFile) return null;
    return this._loginCooldownKey();
  }
  _readCooldownMap() {
    try {
      const data = JSON.parse(fs.readFileSync(this.cooldownFile, 'utf8'));
      if (data && typeof data === 'object' && !Array.isArray(data) && !('until' in data)) return data;
    } catch {}
    return {};
  }
  _loginCooldownRemaining(key = this._loginCooldownKey()) {
    if (!(this.loginCooldownMs > 0) || this.loginRetry > 0 || !key) return 0;
    try {
      const map = this._readCooldownMap();
      const entry = map[key];
      const until = Number(entry && entry.until);
      if (!Number.isFinite(until) || until <= Date.now()) return 0;
      return until - Date.now();
    } catch {
      return 0;
    }
  }
  _writeLoginCooldown(key = this._loginCooldownKey()) {
    if (!(this.loginCooldownMs > 0) || !key) return;
    try {
      const dir = path.dirname(this.cooldownFile);
      fs.mkdirSync(dir, { recursive: true });
      const now = Date.now();
      const map = this._readCooldownMap();
      for (const k of Object.keys(map)) {
        const u = Number(map[k] && map[k].until);
        if (!Number.isFinite(u) || u <= now - 86400000) delete map[k];
      }
      const keys = Object.keys(map);
      if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete map[k];
      map[key] = {
        createdAt: new Date(now).toISOString(),
        until: now + this.loginCooldownMs,
        cooldownMs: this.loginCooldownMs,
        reason: 'login-rejected-silent',
        account: this._accountKey(),
      };
      const tmp = `${this.cooldownFile}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n');
      fs.renameSync(tmp, this.cooldownFile);
    } catch {}
  }
  connect() {
    if (this.state === 'online') return Promise.resolve(this);
    if (this.openPromise) return this.openPromise;
    const cooldownKey = this._loginCooldownKeyHint();
    const cooldownRemaining = cooldownKey ? this._loginCooldownRemaining(cooldownKey) : 0;
    if (cooldownRemaining > 0) {
      const seconds = Math.ceil(cooldownRemaining / 1000);
      const message =
        `login paused: ${seconds}s cooldown after a silent server close (login rejected before LoginOk). ` +
        'Likely IP rate-limit/Integrity-gate burn; do not retry from the same IP now. ' +
        'Wait for the cooldown, use another IP/proxy pool, or override with --login-cooldown-ms 0.';
      const error = new AppError(codes.STATE_ERROR, message, {
        kind: 'server',
        retryable: true,
        details: {
          reason: 'login-cooldown',
          remainingMs: cooldownRemaining,
          cooldownMs: this.loginCooldownMs,
          key: cooldownKey,
        },
      });
      this.status('blocked', error);
      return Promise.reject(error);
    }
    this.closed = false;
    if (this.options.noAccountLock !== true) this.lock ||= new (require('./AccountLock'))(this.file);
    if (this.lock && !this.lock.owned) this.lock.acquire();
    this.openPromise = new Promise((resolve, reject) => {
      this.resolveOpen = resolve;
      this.rejectOpen = reject;
    });
    this._open();
    return this.openPromise;
  }
  _open() {
    try {
      this._startOpen();
    } catch (error) {
      this.status('failed', error);
      this.rejectOpen?.(error);
      this.openPromise = null;
      this.socket?.destroy();
      this.lock?.release();
    }
  }
  _startOpen() {
    if (this.closed) return;
    this._rejectionReported = false;
    this.timedOut = false;
    this.team = null;
    this.club = null;
    this.recommendedClubs = null;
    this.leaderboard = null;
    this.invitations = [];
    this.friendPresence = new Map();
    this.clubStream = [];
    this.clubStreamError = null;
    this.clubStreamReady = false;

    const generation = ++this.generation;
    this.connectedAt = Date.now();
    this.status('connecting');
    this.attempts = (this.attempts || 0) + 1;
    this.account = Store.read(this.file, this.account);
    // Per-account device id: generated once on first login/create-account and persisted.
    // Native writes empty openDeviceId/androidId on a clean install; the reference client
    // sends a 10-char uppercase alphanumeric deviceId and validation accepts it.
    this.account.deviceId ||= generateDeviceId();
    this.account.openDeviceId ||= '';
    this.account.androidId ||= '';
    this.account.idForVendor ||= this.account.deviceId;
    this.save();
    this.socket = new net.Socket();
    this.socket.setTimeout(this.options.idleTimeout || 30000);
    const socket = this.socket;
    const queue = new Queue();
    const action = { mode: 'login', name: this.options.name, once: false };
    const messaging = new Messaging(socket, queue, {
      config: this.config,
      account: this.account,
      action,
      root: this.root,
      accountPath: this.file,
      dump: !!this.options.dump,
      reconnect: () => this._schedule(250),
    });
    this.messaging = messaging;
    this.challengeEpoch = 0;
    this.challengeActive = 0;
    this.challengeSeen = false;
    this.challengeWatch = true;
    // Считаем активные 20108 и эпоху их жизненного цикла: request() ждёт завершения
    // челленджа и его ответа 10321, прежде чем отправлять/повторять пакет.
    const handle20108 = messaging.on20108.bind(messaging);
    messaging.on20108 = (payload) => {
      if (!payload || !payload.length) return Promise.resolve();
      this.challengeSeen = true;
      this._noteChallengeStart();
      let pending;
      try {
        pending = Promise.resolve(handle20108(payload));
      } catch (error) {
        pending = Promise.reject(error);
      }
      return pending.finally(() => this._noteChallengeDone());
    };
    messaging.saveAccount = () => this.save();
    messaging.onProfileError = (error) => {
      this.permanentError = error.message;
      this.status('blocked', error);
      this.rejectOpen?.(error);
      this.resolveOpen = this.rejectOpen = null;
      this.openPromise = null;
    };
    messaging.saveConfig = () => Store.write(path.join(this.root, 'config.json'), this.config);
    messaging.onPacket = (id, payload) => this._packet(id, payload);
    const loggedIn = messaging.onLoggedIn.bind(messaging);
    messaging.onLoggedIn = () => {
      messaging.loginOkReceived = true;
      this._accountResetRetry = false;
      this.loginRejections = 0;
      if (!this.account.passToken || (!this.account.hi && !this.account.lo))
        throw new AppError(codes.STATE_ERROR, 'LoginOk не содержит действительных данных аккаунта', {
          kind: 'server',
          details: { reason: 'login-ok-empty' },
        });
      this.status('setting-profile');
      loggedIn();
      clearTimeout(messaging.actionTimeout);
    };
    const homeReady = messaging.onHomeReady.bind(messaging);
    messaging.onHomeReady = (payload) => {
      homeReady(payload);
      this.home = Buffer.from(payload);
      if (messaging.namePending || (this.options.name && this.account.name !== this.options.name)) return;
      const wasOnline = this.state === 'online';
      clearTimeout(this.deadline);
      this.failures = 0;
      this.proxyAttempt = 0;
      this.proxyTried?.clear();
      if (this.currentProxyUrl && this.options.proxyPoolFile) {
        try {
          Rotator.markGood(this.options.proxyPoolFile, this.currentProxyUrl);
        } catch {}
      }
      this.onlineSince = new Date().toISOString();
      this.status('online');
      this.resolveOpen?.(this);
      this.resolveOpen = this.rejectOpen = null;
      this.openPromise = null;
      if (!wasOnline) this.emit('online');
    };
    clearTimeout(this.deadline);
    const connectTimeout = this.options.connectTimeout || 60000;
    this.deadline = setTimeout(() => {
      this.timedOut = true;
      socket.destroy(
        new AppError(codes.TIMEOUT, `Не подтверждён этап ${this.state} за 60 секунд`, {
          details: { stage: this.state, timeoutMs: connectTimeout },
        }),
      );
    }, connectTimeout);
    let tunnelReady = false;
    socket.on('data', (bytes) => {
      if (generation !== this.generation || !tunnelReady) return;
      this.lastServerAt = new Date().toISOString();
      queue.add(bytes);
      if (queue.size() > 16 * 1024 * 1024)
        return socket.destroy(
          new AppError(codes.INTERNAL, 'Переполнена очередь пакетов', {
            details: { queueBytes: queue.size(), limitBytes: 16 * 1024 * 1024 },
          }),
        );
      try {
        while (generation === this.generation && messaging.pendingJob()) messaging.update();
      } catch (error) {
        socket.destroy(error);
      }
    });
    socket.on('timeout', () =>
      socket.destroy(
        new AppError(codes.TIMEOUT, 'Нет ответа сервера 30 секунд', {
          details: { idleTimeoutMs: this.options.idleTimeout || 30000 },
        }),
      ),
    );
    socket.on('end', () => {
      if (generation !== this.generation) return;
      const m = this.messaging;
      if (
        m &&
        m.loginSent &&
        !m.loginOkReceived &&
        !this.closed &&
        !this.permanentError &&
        !this.timedOut
      )
        this._recordLoginRejection('silent-close', null, {
          afterLogin: true,
          stage: this.state,
          elapsedMs: Date.now() - (this.connectedAt || Date.now()),
        });
    });
    socket.on('error', (error) => {
      this.lastError = error.message;
      this.emit('warning', error);
    });
    socket.on('close', () => {
      if (generation !== this.generation) return;
      const m = this.messaging;
      const loginRejected =
        m && m.loginSent && !m.loginOkReceived && !this.closed && !this.permanentError && !this.timedOut;
      if (loginRejected) {
        this._recordLoginRejection('silent-close', null, {
          afterLogin: true,
          stage: this.state,
          elapsedMs: Date.now() - (this.connectedAt || Date.now()),
        });
        this.loginRejections = (this.loginRejections || 0) + 1;
      }
      this.battleAttempt = (this.battleAttempt || 0) + 1;
      clearTimeout(this.battleRetryTimer);
      this.battleSession?.close();
      clearTimeout(this.deadline);
      this.emit('disconnected');
      for (const item of [...this.pending])
        item.reject(
          new AppError(codes.STATE_ERROR, 'Соединение прервано; результат действия неизвестен', {
            details: { expected: item.types, state: this.state },
          }),
        );
      if (this.closed || this.permanentError) {
        this.lock?.release();
        return;
      }
      // Integrity-gate guard: after Login the server closes the socket (FIN/RST)
      // without LoginFailed/LoginOk when +0x178 is rejected. Every such attempt
      // can burn the IP, so stop after one attempt unless loginRetry > 0.
      if (loginRejected && this.loginRejections > this.loginRetry) {
        this.lock?.release();
        this._writeLoginCooldown();
        if (this._handleProxyFailure(new AppError(codes.PROXY_FAILED, 'silent close after Login'))) return;
        const until = Date.now() + this.loginCooldownMs;
        const cooldownNote = this.loginCooldownMs
          ? `; next attempt from this IP is paused for ${Math.ceil(this.loginCooldownMs / 1000)}s`
          : '';
        const message = `${LOGIN_SILENT_AFTER_LOGIN_HINT}${cooldownNote}`;
        this.lastError = message;
        this.status('blocked', message);
        const error = new AppError(codes.STATE_ERROR, message, {
          kind: 'server',
          details: {
            reason: 'login-rejected-silent',
            retriesAllowed: this.loginRetry,
            elapsedMs: Date.now() - (this.connectedAt || Date.now()),
            cooldownMs: this.loginCooldownMs,
            cooldownUntil: this.loginCooldownMs ? new Date(until).toISOString() : null,
          },
        });
        this.rejectOpen?.(error);
        this.resolveOpen = this.rejectOpen = null;
        this.openPromise = null;
        return;
      }
      if (this._handleProxyFailure(this.lastError)) return;
      const profileReconnect = messaging.closing && ['nickname changed', 'verify age'].includes(messaging.closeReason);
      if (this.options.reconnect || this.reconnectTimer || profileReconnect)
        this._schedule(1000 * 2 ** Math.min(this.failures++, 5));
      else {
        this.lock?.release();
        this.status('failed', this.lastError || 'Соединение закрыто');
        this.rejectOpen?.(
          AppError.wrap(new Error(this.lastError || 'Соединение закрыто'), codes.NETWORK_ERROR, {
            details: { state: this.state },
          }),
        );
        this.openPromise = null;
      }
    });
    let proxy;
    try {
      proxy = this._selectProxy();
    } catch (error) {
      socket.destroy(error);
      return;
    }
    this.currentProxy = proxy;
    Proxy.connectSocket(socket, { host: this.config.host, port: this.config.port, proxy }, () => {
      if (generation !== this.generation || this.closed) return;
      tunnelReady = true;
      this.status('authenticating');
      messaging.sendPepperAuthentication();
    });
  }
  _accountKey() {
    if (this.options.accountKey !== undefined) return String(this.options.accountKey);
    if (this.account && (this.account.hi || this.account.lo)) return `${this.account.hi || 0}:${this.account.lo || 0}`;
    return path.basename(this.file);
  }
  _selectProxy() {
    this.currentProxyUrl = null;
    if (this.fixedProxy) {
      this.currentProxyUrl = typeof this.options.proxy === 'string' ? this.options.proxy : null;
      return this.fixedProxy;
    }
    const single = Proxy.loadProxy(this.options.proxyFile);
    if (single) return single;
    if (!this.options.proxyPoolFile) return null;
    let entries;
    try {
      entries = Rotator.loadPoolEntries(this.options.proxyPoolFile);
    } catch (error) {
      if (error.code === 'ENOENT') entries = [];
      else throw fromFilesystem(error, { file: this.options.proxyPoolFile, operation: 'read' });
    }
    if (!entries.length) {
      this.options.onProxyPoolEmpty?.();
      throw new AppError(codes.PROXY_FAILED, 'Нет проверенных прокси', {
        details: { file: this.options.proxyPoolFile },
      });
    }
    // Sticky per account: hash(account) picks a stable start entry in the
    // score-sorted pool; retries advance to the next healthy proxy.
    const entry = Rotator.chooseProxy(entries, {
      accountKey: this._accountKey(),
      attempt: this.proxyAttempt,
      tried: this.proxyTried,
    });
    if (!entry) {
      throw new AppError(codes.PROXY_FAILED, 'Все прокси из пула недоступны', {
        details: { file: this.options.proxyPoolFile, attempts: this.proxyAttempt, pool: entries.length },
      });
    }
    this.currentProxyUrl = entry.url;
    this.currentProxyScore = entry.score;
    return entry.proxy;
  }
  // Pre-online connection failure in pool mode: mark proxy bad, try the next one.
  _handleProxyFailure(error) {
    if (!this.options.proxyPoolFile || !this.currentProxyUrl) return false;
    if (this.closed || this.permanentError) return false;
    if (this.state === 'online') return false;
    const url = this.currentProxyUrl;
    const safeUrl = redactProxyUrl(url);
    const message = error instanceof Error ? error.message : String(error || 'connection closed');
    try {
      Rotator.markBad(this.options.proxyPoolFile, url, { error: message, cooldownMs: this.proxyBadCooldownMs });
    } catch {}
    this.proxyTried?.add(url);
    if (this.proxyAttempt >= this.proxyMaxRetries) {
      this.proxyAttempt = 0;
      this.proxyTried?.clear();
      return false;
    }
    this.proxyAttempt++;
    const attempt = this.proxyAttempt;
    this.emit(
      'warning',
      new AppError(
        codes.PROXY_FAILED,
        `proxy ${safeUrl} failed: ${redactProxyUrl(message)}; switching proxy (${attempt}/${this.proxyMaxRetries})`,
        { details: { proxy: safeUrl, attempt, max: this.proxyMaxRetries } },
      ),
    );
    this._schedule(250);
    return true;
  }
  _schedule(delay) {
    if (this.closed || this.permanentError || this.reconnectTimer) return;
    this.status('reconnecting', this.lastError);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._open();
    }, delay);
  }
  // Замер — две метки hrtime.bigint() и сумма в окне; в протокол ничего не добавляется.
  // Таймауты, отмены и серверные отказы сюда не попадают: они отклоняют waiter без resolve.
  _recordRtt(startedAt, receivedAt = process.hrtime.bigint()) {
    // Тестовые/упрощённые клиенты могут не проходить через конструктор.
    this.rttWindow ||= [];
    this.rttTotalMs ??= 0;
    const elapsed = Number(receivedAt - startedAt) / 1e6;
    if (!Number.isFinite(elapsed) || elapsed < 0) return;
    this.rttWindow.push(elapsed);
    this.rttTotalMs += elapsed;
    if (this.rttWindow.length > RTT_WINDOW) this.rttTotalMs -= this.rttWindow.shift();
    this.rttMs = Math.round(this.rttTotalMs / this.rttWindow.length);
    this.rttSamples = this.rttWindow.length;
  }
  _packet(type, payload) {
    // Момент прихода пакета до декодирования: RTT не должен включать разбор payload.
    const receivedAt = process.hrtime.bigint();
    if (type === this.config.packetIds.loginFailed) {
      const code = payload.length >= 4 ? payload.readInt32BE(0) : null;
      // Код 3 — сервер не нашёл аккаунт и предлагает создать новый. Это решает
      // верхний уровень (CLI): он пересоздаёт файл аккаунта как новую установку.
      if (code === 3) {
        this.permanentError = 'Аккаунт не найден на сервере';
        this.status('blocked', this.permanentError);
        this.rejectOpen?.(
          new AppError(codes.STATE_ERROR, this.permanentError, {
            kind: 'server',
            details: { serverCode: code, reason: 'account-not-found' },
          }),
        );
        this.openPromise = null;
        return;
      }
      if (!KNOWN_LOGIN_FAILED_CODES.has(code)) this._recordLoginRejection('login-failed', code);
      this.permanentError = `Сервер отклонил вход: ${code}`;
      this.status('blocked', this.permanentError);
      this.rejectOpen?.(
        new AppError(codes.STATE_ERROR, this.permanentError, {
          kind: 'server',
          details: { serverCode: code, reason: 'login-failed' },
        }),
      );
      this.openPromise = null;
    }
    try {
      if (type === 24700) this.tvChannels = require('./BrawlTV').channels(payload);
      if (type === 24701) this.tvNext = require('./BrawlTV').nextUp(payload);
      if (type === 20405) this.matchmaking = { ...Decode.matchmaking(payload), updatedAt: new Date().toISOString() };
      if ([20406, 20559, 24112, 23456].includes(type)) this.matchmaking = null;
      if (type === 24106) {
        const s = new (require('../DataStream/ByteStream'))();
        s.writeVInt(0);
        s.writeVInt(0);
        s.writeVInt(0);
        this.messaging.send(14105, s.getBytes(), 9);
      }
      if ([20559, 24112].includes(type)) this.battle = { packet: type, at: new Date().toISOString() };
      if (type === 24112 && this.options.battleTransport === 'udp') {
        const connection = require('./BattleProtocol').connection(payload);
        this._openBattle(connection).catch((e) => this.emit('warning', e));
      }
      if (type === 23456) {
        this.battleAttempt = (this.battleAttempt || 0) + 1;
        clearTimeout(this.battleRetryTimer);
        this.battleSession?.close();
      }
      if (type === 24399) {
        const result = Decode.club(type, payload);
        this.club = result.club;
        this.role = result.role;
        this.account.club = result.club;
        this.save();
      }
      if (type === 24178) {
        const s = Decode.stream(payload);
        this.regionResult = {
          code: s.readVInt(),
          region: Protocol.readReference(s),
          at: new Date().toISOString(),
        };
      }
      if ([24101, 24180].includes(type)) {
        this.homeRegion = require('./HomeRegion')(payload);
        if (this.homeRegion && this.account && this.account.country !== this.homeRegion.country) {
          this.account.country = this.homeRegion.country;
          if (typeof this.save === 'function') this.save();
        }
      }
      if (type === 24301) this.clubInfo = Decode.club(type, payload);
      if (type === 24304) this.recommendedClubs = Decode.recommendedClubs(payload);
      if (type === 24124) {
        this.team = Decode.team(payload);
        this.account.team = this.team;
        this.save();
      }
      if (type === 24125) {
        this.team = null;
        this.account.team = null;
        this.save();
      }
      if ([24311, 24312].includes(type)) {
        try {
          const decoded = require('./ClubStream').decode(type, payload);
          this.clubStreamError = null;
          if (type === 24311) {
            this.clubStream = decoded.entries;
            this.clubStreamReady = true;
          } else
            for (const entry of decoded.entries) {
              this.clubStream = (this.clubStream || []).filter(
                (old) => old.entryId.hi !== entry.entryId.hi || old.entryId.lo !== entry.entryId.lo,
              );
              this.clubStream.push(entry);
            }
        } catch (error) {
          this.clubStreamError = error.message;
          throw error;
        }
      }
      if (type === 24333) {
        const s = Decode.stream(payload);
        this.clubResponse = { code: s.readVInt(), detail: s.readVInt(), at: Date.now() };
      }
      if (type === 24555) {
        const presence = Decode.friendPresence(payload);
        this.friendPresence ||= new Map();
        this.friendPresence.set(presence.tag, presence);
        for (const friend of this.friends || [])
          if (friend.tag === presence.tag)
            Object.assign(friend, { online: presence.online, status: presence.status ?? 0 });
      }
      if (type === 24403) this.leaderboard = Decode.leaderboard(payload);
      if ([24589, 24582].includes(type)) {
        this.invitations ||= [];
        this.invitations.push(Decode.invitation(type, payload));
        if (this.invitations.length > 50) this.invitations.shift();
      }
      if (type === 20207) this.clubOnline = Decode.clubOnline(payload);
      if (type === 20105) {
        this.friends = Decode.friends(payload).friends.map((friend) => ({
          ...friend,
          ...(this.friendPresence?.get(friend.tag) || {}),
        }));
        this.friendParseError = null;
      }
      if (type === 20106) {
        const update = Decode.friendUpdate(payload);
        this.friends ||= [];
        this.friends = this.friends.filter(
          (friend) => friend.hi !== update.friend.hi || friend.lo !== update.friend.lo,
        );
        if (update.added && update.friend.relationship !== 0) this.friends.push(update.friend);
      }
    } catch (error) {
      this.emit(
        'warning',
        AppError.wrap(error, codes.INTERNAL, {
          message: `Разбор ${type}: ${error.message}`,
          details: { packet: type },
        }),
      );
    }
    const packet = { type, payload, at: new Date().toISOString() };
    for (const item of [...this.pending]) {
      try {
        if (item.errors.includes(type)) {
          let detail = `пакет ${type}, данные ${payload.toString('hex').slice(0, 32)}`;
          // Код отказа сервера для 24129 — второе VInt; кладём его в details, текст не меняется.
          const details = { packet: type, expected: item.types };
          if (type === 24129) {
            const s = Decode.stream(payload);
            s.readVInt();
            const code = s.readVInt();
            detail = `команда ${code}: ${require('../data/team-errors.json')[code] || 'Неизвестная ошибка команды'}`;
            details.serverCode = code;
            details.reason = detail;
          }
          if (type === 24333) {
            // 24333 — ответ клуба (code + detail); для join-club/leave-club это отказ
            // (живой v70.877: join клуба type=2 вернул 24333/43 вместо 24399).
            const s = Decode.stream(payload);
            const code = s.readVInt();
            const clubDetail = s.remaining() > 0 ? s.readVInt() : 0;
            detail = `ответ клуба ${code}`;
            details.serverCode = code;
            details.clubCode = code;
            details.clubDetail = clubDetail;
            details.reason = detail;
          }
          item.reject(
            new AppError(codes.STATE_ERROR, `Сервер отклонил действие: ${detail}`, {
              kind: 'server',
              details,
            }),
          );
        } else if (item.types.includes(type) && item.check(packet)) {
          // Метка ставится в request() непосредственно перед отправкой; rttStart === null
          // у ожиданий, созданных напрямую через wait() (без известной точки отправки).
          if (item.rttStart !== null) this._recordRtt(item.rttStart, receivedAt);
          item.resolve(packet);
        }
      } catch (error) {
        item.reject(error);
      }
    }
    // Пакет отдаётся после сопоставления с pending: подписчик ('packet') видит уже
    // обновлённые rttMs/rttSamples текущего ответа (Fleet пишет их в слот).
    this.emit('packet', packet);
  }
  wait(types, check = () => true, errors = [], timeout = 20000) {
    let item;
    const promise = new Promise((resolve, reject) => {
      const done = (fn) => (value) => {
        clearTimeout(item.timer);
        this.pending.delete(item);
        fn(value);
      };
      item = { types, errors, check, started: Date.now(), rttStart: null };
      item.resolve = done(resolve);
      item.reject = done(reject);
      item.timer = setTimeout(() => {
        const response = this.clubResponse?.at >= item.started ? `; ответ клуба ${this.clubResponse.code}` : '';
        item.reject(
          new AppError(
            codes.TIMEOUT,
            `Нет подтверждения сервера за ${timeout / 1000} секунд (ожидались ${types.join(', ')})${response}`,
            { details: { expected: types, timeoutMs: timeout } },
          ),
        );
      }, timeout);
      this.pending.add(item);
    });
    promise.catch(() => {});
    // item отдаётся request(): он ставит метку отправки уже после создания waiter,
    // но до messaging.send, не меняя сигнатуру публичного wait().
    return { promise, cancel: (error) => item.reject(error), item };
  }
  async request(command, args = {}, options = {}) {
    if (this.state !== 'online')
      throw new AppError(codes.STATE_ERROR, `Бот не готов: ${this.state}`, { details: { state: this.state } });
    const message = Protocol.encode(command, args);
    const timeout = options.timeout || 20000;
    const retries = Number.isInteger(options.challengeRetries) ? Math.max(0, options.challengeRetries) : 4;
    // Сервер присылает 20108-челлендж после HomeData (иногда уже после первого
    // клиентского пакета) и молча игнорирует запросы, отправленные до ответа 10321.
    // Ждём завершения активного челленджа до отправки, а если челлендж пришёл во
    // время ожидания — отменяем waiter, дожидаемся 10321 и повторяем запрос целиком
    // (каждая попытка снова ждёт полный timeout).
    for (let attempt = 0; ; attempt++) {
      if (attempt === 0 && this.challengeWatch && !this.challengeSeen)
        await this._awaitInitialChallenge(options);
      await this._waitChallengesSettled();
      const epochBefore = this.challengeEpoch || 0;
      const waiter = this.wait(options.types || [], options.check, options.errors || [], timeout);
      // Единственная точка замера: перед отправкой и в _packet при совпадении ответа.
      waiter.item.rttStart = process.hrtime.bigint();
      this.messaging.send(message.id, message.payload, message.version);
      const outcome = await this._awaitResponseOrChallenge(waiter.promise, epochBefore);
      if (outcome.challenge) {
        waiter.cancel(new AppError(codes.TIMEOUT, `Запрос ${command} отменён: 20108 челлендж`, { details: { command } }));
        if (attempt >= retries)
          throw new AppError(
            codes.TIMEOUT,
            `Сервер не ответил на ${command}: челлендж 20108 не завершился за ${retries + 1} попыток`,
            { details: { command, challengeRetries: retries } },
          );
        await this._waitChallengesSettled();
        // Даём серверу обработать только что отправленный 10321 перед повтором.
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      if (outcome.error) throw outcome.error;
      return { command, confirmed: true, response: outcome.value.type };
    }
  }
  _noteChallengeStart() {
    this.challengeEpoch = (this.challengeEpoch || 0) + 1;
    this.challengeActive = (this.challengeActive || 0) + 1;
  }
  _noteChallengeDone() {
    this.challengeActive = Math.max(0, (this.challengeActive || 0) - 1);
    // Второй сдвиг эпохи: даже если челлендж успел завершиться между опросами,
    // request увидит изменение и повторит пакет.
    this.challengeEpoch = (this.challengeEpoch || 0) + 1;
  }
  async _waitChallengesSettled(limitMs = 10000) {
    const deadline = Date.now() + limitMs;
    while ((this.challengeActive || 0) > 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
  }
  // Новый сервер присылает 20108 через ~0.5–1 с после HomeData и игнорирует
  // пакет, ушедший до 10321. Поэтому первый request на соединении ждёт окно
  // челленджа (если он ещё не приходил), а не стреляет сразу после online.
  async _awaitInitialChallenge(options = {}) {
    const graceMs = Number.isFinite(options.challengeGraceMs) ? Math.max(0, options.challengeGraceMs) : 1400;
    const deadline = Date.now() + graceMs;
    while (!this.challengeSeen && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    if (!this.challengeSeen) return;
    await this._waitChallengesSettled();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  _awaitResponseOrChallenge(promise, epochBefore) {
    let timer;
    const pending = promise.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    const changed = new Promise((resolve) => {
      timer = setInterval(() => {
        if ((this.challengeEpoch || 0) !== epochBefore || (this.challengeActive || 0) > 0) {
          clearInterval(timer);
          resolve({ challenge: true });
        }
      }, 15);
    });
    return Promise.race([pending, changed]).finally(() => clearInterval(timer));
  }
  async reconnect() {
    this.close();
    this.permanentError = null;
    this.lastError = null;
    this.proxyAttempt = 0;
    this.proxyTried?.clear();
    this.loginRejections = 0;
    await this.connect();
    return this;
  }
  async _openBattle(connection) {
    clearTimeout(this.battleRetryTimer);
    this.battleSession?.close();
    const generation = this.generation;
    const attempt = (this.battleAttempt = (this.battleAttempt || 0) + 1);
    const cacheFile = path.join(this.root, '.runtime/udp-proxies.json');
    const cached = Store.read(cacheFile, { proxies: [] });
    this.udpUnsupported ||= new Map();
    const proxies = [];
    const add = (proxy) => {
      if (proxy && Date.now() < (this.udpUnsupported.get(proxy.host + ':' + proxy.port) || 0)) return;
      if (!proxies.some((p) => p === proxy || (p && proxy && p.host === proxy.host && p.port === proxy.port)))
        proxies.push(proxy);
    };
    if (this.udpProxy) add(this.udpProxy);
    for (const entry of cached.proxies || []) {
      try {
        const proxy = Proxy.parseProxy(entry);
        if (proxy.type === 'socks5') add(proxy);
      } catch {}
    }
    add(this.currentProxy);
    if (this.options.proxyPoolFile)
      for (const proxy of Proxy.loadPool(this.options.proxyPoolFile)) {
        if (proxy.type === 'socks5') add(proxy);
      }
    // Try direct UDP first (battle server is a different endpoint), then SOCKS5 relay proxies.
    proxies.unshift(null);
    for (const proxy of proxies.slice(0, 8)) {
      if (this.closed || generation !== this.generation || attempt !== this.battleAttempt) return;
      const session = (this.battleSession = new (require('./BattleSession'))(connection, { proxy }));
      session.on('packet', (p) => {
        if (this.battleSession === session) this.emit('battle-packet', p);
      });
      session.on('vision', (v) => {
        if (this.battleSession === session) this.emit('battle-vision', v);
      });
      const established = await new Promise((resolve) => {
        session.once('vision', () => resolve(true));
        session.once('warning', () => resolve(false));
        session.once('close', () => resolve(false));
        session.start();
      });
      if (established) {
        this.udpProxy = proxy;
        if (proxy) {
          const url = `socks5://${proxy.host.includes(':') ? '[' + proxy.host + ']' : proxy.host}:${proxy.port}`;
          const current = Store.read(cacheFile, { proxies: [] });
          Store.write(cacheFile, {
            proxies: [
              { url, username: proxy.username, password: proxy.password, confirmedAt: new Date().toISOString() },
              ...(current.proxies || []).filter((p) => p.url !== url),
            ].slice(0, 32),
          });
        }
        session.on('warning', (e) => {
          this.emit('warning', e);
          if (!this.closed && generation === this.generation && attempt === this.battleAttempt)
            this.battleRetryTimer = setTimeout(
              () => this._openBattle(connection).catch((error) => this.emit('warning', error)),
              1000,
            );
        });
        return;
      }
      session.close();
      if (proxy)
        this.udpUnsupported.set(
          proxy.host + ':' + proxy.port,
          Date.now() + (/rejected:\s*7$/.test(session.error || '') ? 120000 : 30000),
        );
      if (proxy) {
        if (this.udpProxy?.host === proxy.host && this.udpProxy?.port === proxy.port) this.udpProxy = null;
        const current = Store.read(cacheFile, { proxies: [] });
        Store.write(cacheFile, {
          proxies: (current.proxies || []).filter((entry) => {
            try {
              const p = Proxy.parseProxy(entry);
              return p.host !== proxy.host || p.port !== proxy.port;
            } catch {
              return false;
            }
          }),
        });
      }
    }
    if (!this.closed && generation === this.generation && attempt === this.battleAttempt) {
      this.emit(
        'warning',
        new AppError(codes.NETWORK_ERROR, 'Не подтверждён UDP-канал боя через доступные прокси', {
          details: { proxies: proxies.length },
        }),
      );
      this.battleRetryTimer = setTimeout(
        () => this._openBattle(connection).catch((e) => this.emit('warning', e)),
        proxies.length ? 1000 : 15000,
      );
    }
  }
  close() {
    clearTimeout(this.battleRetryTimer);
    this.battleAttempt = (this.battleAttempt || 0) + 1;
    this.battleSession?.close();
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    clearTimeout(this.deadline);
    for (const item of [...this.pending])
      item.reject(new AppError(codes.STATE_ERROR, 'Клиент остановлен', { details: { state: this.state } }));
    this.messaging?.close('client stopped');
    this.socket?.destroy();
    this.status('stopped');
    this.rejectOpen?.(new AppError(codes.STATE_ERROR, 'Клиент остановлен', { details: { state: 'stopped' } }));
    this.openPromise = null;
    this.lock?.release();
  }
}
module.exports = Client;
