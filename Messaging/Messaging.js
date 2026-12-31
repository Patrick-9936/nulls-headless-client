const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const createMessageByType = require('./LogicLaserMessageFactory');
const LegacyClientHelloMessage = require('./Messages/Client/ClientHelloMessage');
const LegacyLoginMessage = require('./Messages/Client/LoginMessage');
const ModernClientHelloMessage = require('./Messages/Client/ModernClientHelloMessage');
const ModernLoginMessage = require('./Messages/Client/ModernLoginMessage');
const AddFriendMessage = require('./Messages/Client/AddFriendMessage');
const StartSpectateMessage = require('./Messages/Client/StartSpectateMessage');
const LegacyCrypto = require('../Crypto/PepperCrypto');
const ModernCrypto = require('../Crypto/ModernCrypto');

// 20108 executeCode sandbox limits (see docs/CHALLENGE-20108.md; vm timeout lives in challengeWorker.js).
const CHALLENGE_HARD_KILL_MS = 2000;
const CHALLENGE_MAX_CODE_BYTES = 65536;
const CHALLENGE_WORKER = path.join(__dirname, 'challengeWorker.js');
// Captured canary tasks are `return A + B`; anything else is an escalation indicator.
const TRIVIAL_ARITHMETIC = /^\s*return\s+\d+\s*(?:[+\-*/%]\s*\d+\s*)+;?\s*$/;

// One shared sandbox worker per (libgPath, bssPath) per process. A persistent worker
// holds its own V8 isolate; creating one per Client meant 60 workers / >1 GB RSS per
// 60-bot attack. The worker is unref'd while idle and every execute still gets a fresh
// vm context inside it (challengeWorker.js). The worker holds no long-lived file
// descriptors, so hard-timeout terminate() cannot leak an fd.
const sharedChallengeWorkers = new Map();
const libgMetaCache = new Map();

function getLibgMeta(libgPath) {
  try {
    if (!libgPath) return { sha256: null, size: 0 };
    const st = fs.statSync(libgPath);
    const stamp = `${st.size}:${st.mtimeMs}`;
    const cached = libgMetaCache.get(libgPath);
    if (cached && cached.stamp === stamp) return cached.meta;
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(libgPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let pos = 0;
      while (true) {
        const n = fs.readSync(fd, buf, 0, buf.length, pos);
        if (!(n > 0)) break;
        hash.update(buf.subarray(0, n));
        pos += n;
      }
    } finally {
      fs.closeSync(fd);
    }
    const meta = { sha256: hash.digest('hex'), size: st.size };
    libgMetaCache.set(libgPath, { stamp, meta });
    return meta;
  } catch {
    return { sha256: null, size: 0 };
  }
}

function challengeHardKillMs(config) {
  const value = Number(config && config.challengeHardKillMs);
  if (!Number.isFinite(value) || value <= 0) return CHALLENGE_HARD_KILL_MS;
  return Math.min(600000, Math.max(10, Math.floor(value)));
}

function failChallengeEntry(entry, error, overrides) {
  if (sharedChallengeWorkers.get(entry.key) === entry) sharedChallengeWorkers.delete(entry.key);
  const message =
    (error && (error.code ? `${error.code}: ${error.message}` : error.message)) || String(error || 'worker failed');
  for (const [id, pending] of [...entry.pending]) {
    entry.pending.delete(id);
    pending.owner._challengePending.delete(id);
    clearTimeout(pending.timer);
    pending.resolve((overrides && overrides.get(id)) || { ok: false, kind: 'execError', error: message });
  }
  try {
    const ending = entry.worker.terminate();
    if (ending && typeof ending.catch === 'function') ending.catch(() => {});
  } catch {}
}

function createChallengeEntry(key, libgPath, bssPath, onWarning) {
  const worker = new Worker(CHALLENGE_WORKER, {
    workerData: { persistent: true, libgPath, bssPath, libgMeta: getLibgMeta(libgPath) },
    resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, codeRangeSizeMb: 16 },
  });
  const entry = {
    key,
    worker,
    pending: new Map(),
    seq: 0,
    warn:
      typeof onWarning === 'function'
        ? onWarning
        : (message) => {
            try {
              Debugger.warn(`[challenge] ${message}`);
            } catch {}
          },
  };
  sharedChallengeWorkers.set(key, entry);
  worker.on('message', (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'warning') {
      entry.warn(String(message.message || 'worker warning'));
      return;
    }
    const pending = entry.pending.get(message.id);
    if (!pending) return;
    entry.pending.delete(message.id);
    pending.owner._challengePending.delete(message.id);
    clearTimeout(pending.timer);
    if (entry.pending.size === 0) worker.unref();
    pending.resolve(message);
  });
  worker.on('error', (error) => failChallengeEntry(entry, error));
  worker.on('exit', (code) => {
    if (sharedChallengeWorkers.get(key) === entry)
      failChallengeEntry(entry, new Error(`worker exited with code ${code}`));
  });
  worker.unref();
  return entry;
}

class Messaging {
  constructor(socket, queue, options) {
    this._socket = socket;
    this._queue = queue;
    this.config = options.config;
    this.account = options.account;
    this.action = options.action;
    this.root = options.root || path.resolve(__dirname, '..');
    this.accountPath = options.accountPath || path.join(this.root, 'account.json');
    this.reconnect = options.reconnect;
    this.dump = !!options.dump;
    this.actionSent = false;
    this.crypto =
      this.config.cryptoMode === 'nulls-native19'
        ? new (require('../Crypto/NullsCrypto'))(this.config)
        : this.config.cryptoMode === 'legacy'
          ? new LegacyCrypto(this.config)
          : new ModernCrypto(this.config);
    if (this.dump) fs.mkdirSync(path.join(this.root, 'PacketsDumps'), { recursive: true });
    this._challengeEntry = null;
    this._challengePending = new Map();
    // Warm the shared persistent sandbox worker before login so the first 20108 is answered
    // within the server's short retry window instead of paying ~250 ms worker startup.
    try {
      this._ensureChallengeWorker();
    } catch {}
  }
  saveAccount() {
    fs.writeFileSync(this.accountPath, JSON.stringify(this.account, null, 2));
  }
  saveConfig() {
    fs.writeFileSync(path.join(this.root, 'config.json'), JSON.stringify(this.config, null, 2));
  }
  close(reason = 'done') {
    if (this.closing) return;
    this.closing = true;
    this.closeReason = reason;
    clearInterval(this.keepAlive);
    clearTimeout(this.actionTimeout);
    // Drop only this connection's pending challenge calls; the shared worker stays warm
    // for other Clients in the same process.
    this._cancelChallengePending(new Error('connection closed'));
    Debugger.info(`closing connection: ${reason}`);
    try {
      this._socket.end();
    } catch {}
    setTimeout(() => {
      try {
        this._socket.destroy();
      } catch {}
    }, 100).unref?.();
  }
  pendingJob() {
    if (this._queue.size() < 7) return false;
    return this._queue.get().readUIntBE(2, 3) <= this._queue.size() - 7;
  }
  logChallenge(entry) {
    try {
      const dir = path.join(this.root, '.runtime');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, 'challenge-log.jsonl');
      // Bounded log (5 MiB, one .previous rotation) with owner-only permissions:
      // challenge payloads/code are server data and should not be world-readable or grow forever.
      try {
        if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, file + '.previous');
      } catch {}
      const line =
        JSON.stringify({ at: new Date().toISOString(), ...entry }, (key, value) =>
          typeof value === 'string' && value.length > 8000 ? value.slice(0, 8000) + '…' : value,
        ) + '\n';
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch {}
  }
  normalizeChallengeTask(task) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) return null;
    const delay = Number.isInteger(task.delay) ? Math.min(60000, Math.max(0, task.delay)) : 0;
    const scope = Number.isInteger(task.scope) ? task.scope : 0;
    if (task.action === 'scheduleTasks' && Array.isArray(task.tasks) && task.tasks.length)
      return { action: 'scheduleTasks', delay, scope, tasks: task.tasks };
    if (task.action === 'executeCode' && Object.prototype.hasOwnProperty.call(task, 'code'))
      return { action: 'executeCode', delay, scope, code: String(task.code) };
    // updateUIItem/removeUIItem are native-UI only; Node keeps the action for logging but does not run it.
    return { action: task.action, delay, scope };
  }
  executeChallengeCode(code) {
    // Serialize executions so reply order matches the real synchronous fn193/fn191 loop.
    const run = () => this.runChallengeCode(code);
    const next = (this._challengeChain || Promise.resolve()).then(run, run);
    this._challengeChain = next.catch(() => {});
    return next;
  }
  challengePaths() {
    return {
      // data/libg.so and data/libg-bss.bin.gz are the vendored v70.877 image + stable .bss overlay;
      // tests can point config.libgPath / config.libgBssPath elsewhere.
      libgPath: (this.config && this.config.libgPath) || path.join(__dirname, '..', 'data', 'libg.so'),
      bssPath:
        this.config && this.config.libgBssPath !== undefined
          ? this.config.libgBssPath
          : path.join(__dirname, '..', 'data', 'libg-bss.bin.gz'),
    };
  }
  _warnChallengeWorker(message) {
    const text = String(message || 'worker warning');
    try {
      Debugger.warn(`[challenge] ${text}`);
    } catch {}
    this.logChallenge({ event: 'workerWarning', message: text });
  }
  _cancelChallengePending(error) {
    const message = (error && error.message) || String(error || 'cancelled');
    for (const [id, pending] of [...this._challengePending]) {
      this._challengePending.delete(id);
      clearTimeout(pending.timer);
      const entry = pending.entry;
      if (entry && entry.pending.get(id) === pending) {
        entry.pending.delete(id);
        if (entry.pending.size === 0) entry.worker.unref();
      }
      pending.resolve({ ok: false, kind: 'execError', error: message });
    }
  }
  _ensureChallengeWorker() {
    const { libgPath, bssPath } = this.challengePaths();
    const key = `${libgPath}\0${bssPath}`;
    if (
      this._challengeEntry &&
      this._challengeEntry.key === key &&
      sharedChallengeWorkers.get(key) === this._challengeEntry
    )
      return this._challengeEntry;
    let entry = sharedChallengeWorkers.get(key);
    if (!entry) entry = createChallengeEntry(key, libgPath, bssPath, (message) => this._warnChallengeWorker(message));
    this._challengeEntry = entry;
    return entry;
  }
  _runChallengeWorkerCode(code) {
    return new Promise((resolve) => {
      let entry;
      try {
        entry = this._ensureChallengeWorker();
      } catch (error) {
        resolve({ ok: false, kind: 'execError', error: String((error && error.message) || error) });
        return;
      }
      const id = ++entry.seq;
      const pending = { entry, owner: this, timer: null, resolve };
      const hardKillMs = challengeHardKillMs(this.config);
      const timer = setTimeout(() => {
        if (entry.pending.get(id) !== pending) return;
        // Hard timeout means the shared worker itself is stuck (vm timeout should have
        // caught ordinary loops): discard it and fail every request it held; the next
        // challenge spawns a fresh worker. Other connections are unaffected otherwise.
        const overrides = new Map();
        for (const [otherId] of entry.pending) {
          overrides.set(otherId, {
            ok: false,
            kind: otherId === id ? 'timeout' : 'execError',
            error: otherId === id ? `hard timeout after ${hardKillMs}ms` : 'worker killed after timeout',
          });
        }
        failChallengeEntry(entry, new Error(`hard timeout after ${hardKillMs}ms`), overrides);
      }, hardKillMs);
      timer.unref?.();
      pending.timer = timer;
      entry.pending.set(id, pending);
      this._challengePending.set(id, pending);
      entry.worker.ref();
      try {
        entry.worker.postMessage({ type: 'execute', id, code });
      } catch (error) {
        entry.pending.delete(id);
        this._challengePending.delete(id);
        clearTimeout(timer);
        if (entry.pending.size === 0) entry.worker.unref();
        resolve({ ok: false, kind: 'execError', error: String((error && error.message) || error) });
      }
    });
  }
  runChallengeCode(code) {
    return new Promise((resolve) => {
      const started = Date.now();
      const size = Buffer.byteLength(String(code), 'utf8');
      if (size > CHALLENGE_MAX_CODE_BYTES) {
        const error = `code too large (${size} > ${CHALLENGE_MAX_CODE_BYTES} bytes)`;
        Debugger.error(`20108 executeCode: ${error}`);
        this.logChallenge({ event: 'execError', code, error, durationMs: Date.now() - started });
        resolve();
        return;
      }
      this._runChallengeWorkerCode(String(code)).then((outcome) => {
        if (!outcome || !outcome.ok) {
          const kind = outcome && outcome.kind === 'timeout' ? 'timeout' : 'execError';
          const error = String((outcome && outcome.error) || 'unknown error');
          Debugger.error(`20108 executeCode ${kind}: ${error}`);
          this.logChallenge({ event: kind, code, error, durationMs: Date.now() - started });
          resolve();
          return;
        }
        const outbox = Array.isArray(outcome.outbox) ? outcome.outbox : [];
        this.logChallenge({ event: 'execOk', code, outboxLen: outbox.length, durationMs: Date.now() - started });
        for (const item of outbox) {
          try {
            this.sendAttributionEvent10321(item);
          } catch (error) {
            const message = String((error && error.message) || error);
            Debugger.error(`20108 executeCode send: ${message}`);
            this.logChallenge({ event: 'execError', code, error: message, durationMs: Date.now() - started });
          }
        }
        resolve();
      });
    });
  }
  on20108(payload) {
    if (!payload || !payload.length) return Promise.resolve();
    const raw = Buffer.isBuffer(payload) ? payload.toString('utf8') : Buffer.from(payload).toString('utf8');
    Debugger.info(`20108 challenge payload len=${payload.length}`);
    this.logChallenge({ event: 'recv20108', raw });
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch (error) {
      Debugger.error(`20108 JSON parse: ${error.message}`);
      this.logChallenge({ event: 'parse-error', raw, error: error.message });
      return Promise.resolve();
    }
    const top = this.normalizeChallengeTask(obj);
    if (!top) return Promise.resolve();
    const queue = [[top, 0]];
    const buckets = new Map();
    let processed = 0;
    while (queue.length && processed < 300) {
      const [item, baseTime] = queue.shift();
      processed++;
      if (item.action === 'scheduleTasks') {
        for (const sub of item.tasks) {
          const norm = this.normalizeChallengeTask(sub);
          if (norm) queue.push([norm, baseTime + item.delay * 1000]);
        }
        continue;
      }
      if (item.action !== 'executeCode') continue;
      if (!TRIVIAL_ARITHMETIC.test(item.code)) {
        Debugger.warn(`[challenge] NON-ARITHMETIC CODE: ${item.code}`);
        this.logChallenge({
          event: 'suspiciousCode',
          code: item.code,
          scope: item.scope,
          delay: item.delay,
          raw,
        });
      }
      // Wildcat fn187 La(): only odd scope values execute code.
      if (!(item.scope & 1)) continue;
      const time = baseTime + item.delay * 1000;
      const list = buckets.get(time) || [];
      list.push(item);
      buckets.set(time, list);
    }
    let wait = Promise.resolve();
    const delayed = [];
    for (const [time, tasks] of buckets) {
      const run = () => {
        let chain = Promise.resolve();
        for (const task of tasks) chain = chain.then(() => this.executeChallengeCode(task.code));
        return chain;
      };
      if (time > 0) {
        // Delayed tasks (delay in seconds) are part of the challenge and must keep the
        // on20108 promise pending until their 10321 reply is sent; otherwise Client
        // treats the challenge as done and fires the request too early (or exits).
        delayed.push(
          new Promise((resolve) => {
            setTimeout(() => {
              run().then(resolve, resolve);
            }, time);
          }),
        );
      } else {
        wait = wait.then(run);
      }
    }
    return Promise.all([wait, ...delayed]).then(() => {});
  }
  sendAttributionEvent10321(str) {
    const text = String(str);
    const parts = [text, '', '', '', '', '', '', '', ''];
    const bufs = [];
    for (const part of parts) {
      const data = Buffer.from(part, 'utf8');
      const len = Buffer.alloc(4);
      len.writeInt32BE(data.length, 0);
      bufs.push(len, data);
    }
    bufs.push(Buffer.from([0]));
    const payload = Buffer.concat(bufs);
    this.logChallenge({
      event: 'send10321',
      raw: text,
      payloadLen: payload.length,
      payloadHex: payload.toString('hex'),
    });
    this.send(10321, payload, 9);
    return payload;
  }
  update() {
    const buffer = this._queue.get();
    const length = buffer.readUIntBE(2, 3);
    const type = buffer.readUInt16BE(0);
    const version = buffer.readUInt16BE(5);
    const encrypted = buffer.slice(7, 7 + length);
    this._queue.release(length + 7);
    const stamp = `${Date.now()}-${type}`;
    if (this.dump) {
      // Save the raw frame payload even if decryption/decoding fails.
      fs.writeFileSync(path.join(this.root, 'PacketsDumps', `${stamp}.raw.bin`), encrypted);
      const meta = {
        type,
        length,
        version,
        cryptoEstablished: !!this.crypto.established,
        hasSessionKey: !!this.crypto.sessionKey,
      };
      fs.writeFileSync(path.join(this.root, 'PacketsDumps', `${stamp}.json`), JSON.stringify(meta, null, 2));
    }
    let payload;
    try {
      payload = this.crypto.decrypt(type, encrypted);
    } catch (e) {
      Debugger.error(`decrypt ${type}: ${e.message}`);
      return;
    }
    if (payload == null) return Debugger.error(`Failed to decrypt packet ${type}`);
    this.onPacket?.(type, payload);
    if (type !== 20108 && type !== 49001)
      Debugger.info(`recv type=${type} len=${length} ver=${version} decrypted=${payload.length}`);
    if (this.dump) {
      fs.writeFileSync(path.join(this.root, 'PacketsDumps', `${stamp}.dec.bin`), payload);
    }
    if ([24301, 24399].includes(type) && ['create-club', 'join-club', 'club-info'].includes(this.action?.mode)) {
      try {
        const data = require('../utils/ClubProtocol').decode(type, payload);
        const club = type === 24399 ? data.club : data;
        if (club) {
          Debugger.info(`Club state: ${JSON.stringify(club)}`);
          const expected =
            this.action.mode === 'create-club'
              ? club.name === this.action.clubName
              : club.hi === this.action.target.hi && club.lo === this.action.target.lo;
          if (expected && (club.hi || club.lo) && (type === 24399 || this.action.mode === 'club-info')) {
            this.clubConfirmed = true;
            clearTimeout(this.actionTimeout);
            if (type === 24399) {
              this.account.club = { ...club, role: data.role, verifiedAt: new Date().toISOString() };
              this.saveAccount();
            }
            Debugger.info(
              `Club ${this.action.mode} confirmed: ${require('../utils/TagCodec').logicLongToTag(club.hi, club.lo)}`,
            );
            if (this.action.once) this.close('club confirmed');
          }
        }
      } catch (e) {
        Debugger.error(`Club decode ${type}: ${e.message}`);
      }
      return;
    }
    if (type === 24111) {
      const ByteStream = require('../DataStream/ByteStream');
      const s = new ByteStream();
      s.set(payload);
      if (s.readVInt() === 201) {
        const name = s.readString();
        s.readVInt();
        const token = s.readString();
        this.account.name = name;
        if (token) this.account.nameChangeToken = token;
        this.saveAccount();
        Debugger.info(`Nickname confirmed: ${JSON.stringify(name)}; reconnecting`);
        this.close('nickname changed');
        this.reconnect?.();
      }
      return;
    }
    if (type === 24131 && this.action.mode === 'chat' && this.actionSent) {
      const ByteStream = require('../DataStream/ByteStream');
      const marker = new ByteStream();
      marker.writeRequiredString(this.action.text);
      if (payload.includes(marker.getBytes())) {
        this.chatConfirmed = true;
        clearTimeout(this.actionTimeout);
        Debugger.info(`Chat message confirmed in server team stream: ${JSON.stringify(this.action.text)}`);
        if (this.action.once) this.close('chat confirmed');
      }
    }
    if (type === 20300) {
      const ByteStream = require('../DataStream/ByteStream');
      const s = new ByteStream();
      s.set(payload);
      const changed = s.readBoolean(),
        code = s.readInt(),
        name = s.readString();
      Debugger.info(`Nickname response: changed=${changed} code=${code} name=${JSON.stringify(name)}`);
      if (this.nameValidationPending) {
        this.nameValidationPending = false;
        this.account.nameValidation = {
          requested: this.action.name,
          changed,
          code,
          name,
          at: new Date().toISOString(),
        };
        this.saveAccount();
        if (code !== 0 || name !== this.action.name) {
          this.failProfile(new Error(`Сервер отклонил ник ${JSON.stringify(this.action.name)}: код проверки ${code}`));
          return;
        }
        this.sendRequestedName();
        return;
      }
      if (name && name === this.action.name) {
        this.account.name = name;
        this.saveAccount();
      }
      this.namePending = false;
      if (this.action.mode === 'rename' && this.action.once) this.close('nickname response received');
      else this.runAction('nickname-response');
      return;
    }
    if (type === 20205 && this.namePending) {
      const code = payload.length >= 4 ? payload.readInt32BE(0) : null;
      this.failProfile(new Error(`Сервер отклонил установку ника ${JSON.stringify(this.action.name)}: код ${code}`));
      return;
    }
    if (type === 24105 || type === 20112) {
      const code = payload.length >= 4 ? payload.readInt32BE(0) : null;
      Debugger.error(`${type === 24105 ? 'Spectate' : 'Friend request'} rejected: server error ${code}`);
      process.exitCode = 1;
      if (this.action.once) this.close('action rejected');
      return;
    }
    if (type === 20106 && this.action.mode === 'friend') {
      const ByteStream = require('../DataStream/ByteStream');
      const s = new ByteStream();
      s.set(payload);
      s.readBoolean();
      const target = s.readLong();
      if (target.hi === this.action.target.hi && target.lo === this.action.target.lo) {
        this.friendUpdateReceived = true;
        Debugger.info(`Friend update confirmed for ${this.action.targetLabel}`);
        clearTimeout(this.actionTimeout);
        if (this.action.once) this.close('target friend update received');
      }
    }
    if (type === 20108) {
      if (payload.length) {
        // on20108 is async (worker + delayed tasks); swallow rejections so a bad
        // challenge cannot become an unhandledRejection that kills the process.
        try {
          const pending = this.on20108(payload);
          if (pending && typeof pending.catch === 'function') pending.catch(() => {});
        } catch {}
      }
      return;
    }
    if (type === 49001) return;
    if (type === 24125 && this.action.mode === 'leave-room' && this.actionSent) {
      const reason = payload.length >= 4 ? payload.readInt32BE(0) : null;
      if (reason === 0) {
        this.leaveConfirmed = true;
        this.account.team = null;
        this.saveAccount();
        Debugger.info('Room leave confirmed by server (reason 0)');
        if (this.action.once) this.close('room leave confirmed');
      } else {
        Debugger.error(`Room leave response: reason=${reason}`);
        if (this.action.once) {
          process.exitCode = 1;
          this.close('room leave unconfirmed');
        }
      }
      return;
    }
    if (type === 24125 && ['join-room', 'create-room'].includes(this.action?.mode)) {
      const ByteStream = require('../DataStream/ByteStream');
      const stream = new ByteStream();
      stream.set(payload);
      Debugger.error(`Room join rejected: server error ${stream.readInt()}`);
      process.exitCode = 1;
      this.close('room join rejected');
      return;
    }
    if (type === 24124 && ['join-room', 'create-room'].includes(this.action?.mode)) {
      const ByteStream = require('../DataStream/ByteStream');
      const stream = new ByteStream();
      stream.set(payload);
      stream.readVInt();
      stream.readBoolean();
      stream.readVInt();
      const team = stream.readLong();
      if (
        this.action.mode === 'create-room'
          ? team.hi !== 0 || team.lo !== 0
          : team.hi === this.action.target.hi && team.lo === this.action.target.lo
      ) {
        const first = !this.roomJoined;
        this.roomJoined = true;
        this.account.team = team;
        this.saveAccount();
        if (first)
          Debugger.info(
            `Room ${this.action.mode === 'create-room' ? 'created' : 'joined'}: ${require('../utils/TeamCode').encode(team.hi, team.lo)} team=${team.hi}:${team.lo}`,
          );
        if (this.action.once) this.close('room membership confirmed');
      } else Debugger.warn(`Team state received for ${team.hi}:${team.lo}; requested room remains unconfirmed`);
      return;
    }
    const message = createMessageByType(type, this.config);
    if (message) {
      message.ByteStream.set(payload);
      try {
        message.decode();
        message.process(this);
      } catch (e) {
        Debugger.error(`Decode/process ${type}: ${e.message}`);
      }
    } else {
      Debugger.info(`unsupported decrypted message ${type}; use --dump to inspect it`);
    }
  }
  sendPepperAuthentication() {
    const Cls = this.config.cryptoMode === 'legacy' ? LegacyClientHelloMessage : ModernClientHelloMessage;
    const m = new Cls(this.config);
    m.encode();
    this.send(this.config.packetIds.clientHello, m.ByteStream.getBytes());
  }
  sendPepperLogin() {
    const needsChallenge = this.config.cryptoMode === 'native19' && this.config.loginLayout === 'hello';
    if (needsChallenge) {
      try {
        const AndroidChallengeBridge = require('../Crypto/AndroidChallengeBridge');
        const response = new AndroidChallengeBridge(this.root).respond(this.crypto.sessionKey);
        this.crypto.setChallengeResponse(response);
        Debugger.info(`SDK challenge response prepared: ${response.length} bytes`);
      } catch (error) {
        Debugger.error(error.message);
        process.exitCode = 1;
        this.close('SDK challenge processing failed');
        return;
      }
      this._sendLoginMessage();
      return;
    }
    if (this.config.loginLayout === 'hello') {
      if (this.config.scriptCheck === false) {
        this._prepareRespAndSendLogin(null);
        return;
      }
      const watch = require('../lib/resp/script_watch.js');
      const pending = this.scriptState || watch.ensureScriptState({ root: this.root, config: this.config });
      Promise.resolve(pending).then(
        (report) => {
          if (this.closing || this._socket?.destroyed) return;
          this._prepareRespAndSendLogin(report);
        },
        (error) => {
          if (this.closing || this._socket?.destroyed) return;
          this._prepareRespAndSendLogin({
            ok: false,
            status: 'error',
            changed: false,
            warning: `Wildcat script check failed: ${error.message}; using vendored oracle`,
            error: error.message,
          });
        },
      );
      return;
    }
    this._sendLoginMessage();
  }
  _prepareRespAndSendLogin(report) {
    if (this.closing || this._socket?.destroyed) return;
    const watch = require('../lib/resp/script_watch.js');
    const warning = watch.warnOnceForLogin(report);
    if (warning) Debugger.warn(warning);
    const t0 = Date.now();
    const token = Buffer.from(this.crypto.sessionKey);
    const changed = report && report.status === 'changed';
    try {
      let oracle;
      if (changed) {
        const internal = report._internal;
        const factory = internal && (internal.getOracle || (internal.oracle ? () => internal.oracle : null));
        oracle = factory ? factory() : null;
        if (!oracle) throw new Error(report.error || 'runtime oracle unavailable for fetched script');
      } else {
        oracle = require('../lib/resp/fast_oracle.js').vendoredOracle();
      }
      const resp = oracle.computeResp(token).resp;
      Debugger.info(`resp computed in ${Date.now() - t0} ms${changed ? ' (fetched script)' : ''}`);
      this.crypto.setChallengeResponse(resp);
    } catch (error) {
      Debugger.error(
        `Wildcat script changed: resp oracle may be stale — runtime resp oracle failed: ${error.message}; run \`node Program.js script-check\``,
      );
      process.exitCode = 1;
      this.close('resp oracle failed');
      return;
    }
    this._sendLoginMessage();
  }
  _sendLoginMessage() {
    const Cls = this.config.loginEncoder === 'modern' ? ModernLoginMessage : LegacyLoginMessage;
    const m = new Cls(this.config, this.account);
    m.encode();
    this.send(this.config.packetIds.login, m.ByteStream.getBytes());
  }
  onLoggedIn() {
    this.keepAlive = setInterval(() => {
      if (!this._socket.destroyed) this.send(10108, Buffer.alloc(0), 1);
    }, 5000);
    this.keepAlive.unref();
    this._socket.once('close', () => clearInterval(this.keepAlive));
    this._socket.once('close', () => clearTimeout(this.actionTimeout));
    if (this.action.mode !== 'login' || this.action.name || this.action.age !== undefined) {
      this.actionTimeout = setTimeout(() => {
        if (
          this.clubConfirmed ||
          this.roomJoined ||
          this.friendUpdateReceived ||
          this.chatConfirmed ||
          this.leaveConfirmed ||
          (this.action.mode === 'rename' && this.account.name === this.action.name)
        )
          return;
        Debugger.error('Action was sent, but the server has not confirmed success within 15 seconds.');
        if (this.action.once) {
          process.exitCode = 1;
          this.close('action unconfirmed');
        }
      }, 15000);
      this.actionTimeout.unref();
    }
    if (!this.action || this.action.mode === 'none' || this.action.mode === 'login') return;
    setTimeout(() => this.runAction('login-delay'), this.config.postLoginDelayMs || 1200);
  }
  onHomeReady(payload) {
    const ageState = require('../utils/HomeAge')(payload);
    if (ageState) {
      this.account.serverAgeState = ageState.state;
      this.saveAccount();
    }
    if (this.action.age !== undefined && !this.action.ageConfirmed) {
      if (this.action.ageAttempted) {
        if (ageState?.state !== 2) {
          Debugger.error(`Age was not confirmed by server: state=${ageState?.state ?? 'unknown'}`);
          process.exitCode = 1;
          this.close('age verification failed');
          return;
        }
        this.account.age = this.action.age;
        this.account.ageVerification = {
          state: 2,
          previousState: 1,
          requestedAge: this.action.age,
          confirmedAt: new Date().toISOString(),
        };
        this.action.ageConfirmed = true;
        this.saveAccount();
        Debugger.info(`Age ${this.action.age} accepted: server age state changed from unset to adult`);
      } else if (ageState?.state === 1) {
        const SetAge = require('./Messages/Client/SetAgeMessage');
        const age = new SetAge(this.action.age);
        age.encode();
        this.action.ageAttempted = true;
        this.send(14102, age.ByteStream.getBytes(), 0);
        this.account.requestedAge = this.action.age;
        this.saveAccount();
        Debugger.info(`Age ${this.action.age} requested; reconnecting to verify server state`);
        setTimeout(() => {
          if (!this._socket.destroyed) {
            this.close('verify age');
            this.reconnect?.();
          }
        }, 1000);
        return;
      } else if (ageState?.state === 2 && this.account.age === this.action.age && this.account.ageVerification) {
        this.action.ageConfirmed = true;
      } else {
        Debugger.error(
          `Cannot confirm requested age ${this.action.age}: server state=${ageState?.state ?? 'unknown'}, exact existing age=${this.account.age ?? 'unknown'}`,
        );
        process.exitCode = 1;
        this.close('age could not be set');
        return;
      }
    }
    if (!this.profileSetupSent) {
      this.profileSetupSent = true;
      if (this.action.name && this.action.name !== this.account.name) {
        this.namePending = true;
        if (this.config.cryptoMode === 'nulls-native19') {
          const s = new (require('../DataStream/ByteStream'))();
          s.writeRequiredString(this.action.name);
          this.nameValidationPending = true;
          this.send(14600, s.getBytes(), 9);
        } else this.sendRequestedName();
      }
    }
    if (this.namePending) return;
    this.runAction('home-data');
    if (this.action.mode === 'rename' && this.account.name === this.action.name && this.action.once)
      this.close('nickname confirmed after reconnect');
    if (['login', 'set-age'].includes(this.action?.mode) && this.action.once)
      this.close('login and home-data confirmed');
  }
  sendRequestedName() {
    const ChangeName = require('./Messages/Client/ChangeNameMessage');
    const name = new ChangeName(
      this.action.name,
      this.config.cryptoMode === 'nulls-native19' ? false : !this.account.name,
    );
    name.encode();
    this.namePending = true;
    this.send(10212, name.ByteStream.getBytes(), 0);
  }
  failProfile(error) {
    Debugger.error(error.message);
    this.onProfileError?.(error);
    this.close('profile rejected');
  }
  runAction(source) {
    if (this.action.age !== undefined && !this.action.ageConfirmed) return;
    if (this._socket.destroyed || this.closing) return;
    if (
      this.actionSent ||
      this.namePending ||
      !this.action ||
      ![
        'friend',
        'spectate',
        'join-room',
        'leave-room',
        'chat',
        'create-room',
        'create-club',
        'join-club',
        'club-info',
      ].includes(this.action.mode)
    )
      return;
    this.actionSent = true;
    if (['create-club', 'join-club', 'club-info'].includes(this.action.mode)) {
      const club = require('../utils/ClubProtocol');
      const id = this.action.mode === 'create-club' ? 14301 : this.action.mode === 'join-club' ? 14305 : 14302;
      const body =
        this.action.mode === 'create-club'
          ? club.create(this.action.clubName)
          : this.action.mode === 'join-club'
            ? club.join(this.action.target)
            : club.info(this.action.target);
      this.send(id, body, 0);
      return;
    }
    if (this.action.mode === 'create-room') {
      const ByteStream = require('../DataStream/ByteStream');
      const s = new ByteStream();
      s.writeLong(0, 0);
      s.writeVInt(0);
      s.writeVInt(-1);
      s.writeVInt(-1);
      this.send(12541, s.getBytes(), 0);
      return;
    }
    if (this.action.mode === 'leave-room') {
      this.send(14353, Buffer.alloc(0), 0);
      return;
    }
    if (this.action.mode === 'chat') {
      const ByteStream = require('../DataStream/ByteStream');
      const s = new ByteStream();
      s.writeRequiredString(this.action.text);
      this.send(14049, s.getBytes(), 23); // libg v70: version 23, было 0
      return;
    }
    if (this.action.mode === 'join-room') {
      const ByteStream = require('../DataStream/ByteStream');
      const stream = new ByteStream();
      stream.writeVInt(this.action.target.hi);
      stream.writeVInt(this.action.target.lo);
      stream.writeVInt(1);
      Debugger.info(`Joining room ${this.action.targetLabel}`);
      this.send(14358, stream.getBytes(), 0);
      return;
    }
    Debugger.info('friend/spectate encoders match the supplied native v69 library; checking the server result.');
    Debugger.info(`Sending ${this.action.mode} action (${source}) to ${this.action.targetLabel}`);
    if (this.action.mode === 'friend') {
      const m = new AddFriendMessage(this.action.target, this.action.reason ?? 0, this.action.reasonDetails ?? 0);
      m.encode();
      this.send(this.config.packetIds.addFriend, m.ByteStream.getBytes());
    } else {
      const m = new StartSpectateMessage(this.action.target, this.action.afterDeath);
      m.encode();
      this.send(this.config.packetIds.startSpectate, m.ByteStream.getBytes());
    }
  }
  messageVersion() {
    if (!this.config.usePackedHeaderVersion) return 0;
    const v = ((this.config.major & 0x7ff) << 20) | ((this.config.minor & 0x3ff) << 10) | (this.config.build & 0x3ff);
    return v & 0xffff;
  }
  send(type, payload, version = undefined, onFlushed = undefined) {
    if (type === this.config.packetIds.login) this.loginSent = true;
    const header = Buffer.alloc(7);
    header.writeUInt16BE(type, 0);
    let encrypted;
    try {
      encrypted = this.crypto.encrypt(type, payload);
    } catch (e) {
      Debugger.error(`encrypt ${type}: ${e.message}`);
      return;
    }
    header.writeUIntBE(encrypted.length, 2, 3);
    let wireVersion = version;
    if (wireVersion === undefined) {
      // Successful official-client capture: Hello=0, Login=10 (v69.414).
      wireVersion =
        type === this.config.packetIds.clientHello
          ? 0
          : type === this.config.packetIds.login
            ? (this.config.loginHeaderVersion ?? 10)
            : this.messageVersion();
    }
    header.writeUInt16BE(wireVersion, 5);
    this._socket.write(header);
    this._socket.write(encrypted, onFlushed);
    if (type !== 10108) Debugger.info(`sent type=${type} len=${encrypted.length} ver=${wireVersion}`);
  }
}
module.exports = Messaging;
