'use strict';
// lib/Resident.js — автономный «житель» аккаунта: клуб, чат, приглашения,
// «Кандидаты дня» (слот 12) и другие события. Темп задаёт seeded RNG на бота:
// случайные паузы 2–60 с, разные начальные задержки, бэкофф при ошибках/лимитах.
const path = require('node:path');
const Store = require('./Store');
const { currentEvent } = require('./CandidateLoop');
const AccountLanguage = require('./AccountLanguage');
const ClubContext = require('./ClubContext');

const DEFAULT_MIN_DELAY_MS = 2000;
const DEFAULT_MAX_DELAY_MS = 60000;
const DEFAULT_LEAVE_AFTER_MS = 15 * 60 * 1000;
const DEFAULT_EVENT_COOLDOWN_MS = 10 * 60 * 1000;
const INCOMING_FRIEND_RELATIONSHIP = 2;
const MAX_BACKOFF_MS = 15 * 60 * 1000;

// ---- seeded RNG (mulberry32) -------------------------------------------------
function hashSeed(text) {
  let h = 2166136261 >>> 0;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
class Rng {
  constructor(seed) {
    this.seed = (Number(seed) >>> 0) || 1;
    this._next = mulberry32(this.seed);
    this.calls = 0;
  }
  float() {
    this.calls++;
    return this._next();
  }
  // Целое [min, max] включительно.
  int(min, max) {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    if (hi <= lo) return lo;
    return lo + Math.floor(this.float() * (hi - lo + 1));
  }
  pick(list) {
    if (!Array.isArray(list) || !list.length) return undefined;
    return list[Math.floor(this.float() * list.length)];
  }
  chance(probability) {
    return this.float() < probability;
  }
  shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(this.float() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
  weighted(items, weightOf = (item) => item.weight ?? 1) {
    const total = items.reduce((sum, item) => sum + Math.max(0, Number(weightOf(item)) || 0), 0);
    if (total <= 0) return items[0];
    let roll = this.float() * total;
    for (const item of items) {
      roll -= Math.max(0, Number(weightOf(item)) || 0);
      if (roll < 0) return item;
    }
    return items[items.length - 1];
  }
}
function createRng(seed) {
  return new Rng(seed);
}

// ---- тематические фразы и «человеческие» опечатки ---------------------------
const PHRASES = {
  ru: {
    greeting: ['всем привет', 'привет всем', 'ку', 'хай', 'йо', 'доброго дня', 'привет', 'здарова'],
    club: [
      'кто в игру?',
      'кто онлайн?',
      'го поиграть',
      'кто хочет в тиму?',
      'нужен напарник',
      'го кандидаты дня',
      'кто на кандидатах?',
      'карта дня имба',
      'кто голосует за карту?',
      'норм карта попалась',
      'го ранкед',
      'кто в клуб?',
      'есть свободные?',
      'го пару каток',
    ],
    apply: ['привет, возьмите в клуб', 'можно к вам в клуб?', 'ищу активный клуб', 'го в клуб, я активный'],
    team: ['го', 'готов', 'го лобби', 'я в деле', 'погнали', 'кто ещё?', 'го катку'],
    reaction: ['кек', 'лол', 'ор', 'база', 'согласен', 'жаль', 'ок', '++', 'го', 'имба', 'красава'],
  },
  en: {
    greeting: ['hey all', 'hello everyone', 'hi', 'yo', 'sup', 'good day', 'hey'],
    club: [
      'who is online?',
      'anyone up for a game?',
      'need a teammate',
      'lets play candidates of the day',
      'who is voting for the map?',
      'nice map',
      'gg wp',
      'who wants to team?',
      'anyone in lobby?',
      'ranked anyone?',
    ],
    apply: ['hey, can I join the club?', 'looking for an active club', 'invite me pls', 'active player, can I join?'],
    team: ['go', 'ready', 'lets go', 'im in', 'who else?', 'go go'],
    reaction: ['lol', 'kek', 'true', 'nice', 'ok', '++', 'gg', 'wp', 'based'],
  },
};
const CATEGORY_WEIGHTS = { greeting: 2, club: 4, team: 2, reaction: 3 };

function applyTypo(text, rng) {
  const words = String(text).split(' ');
  const eligible = [];
  for (let i = 0; i < words.length; i++) if (/[A-Za-zА-Яа-яЁё]{4,}/.test(words[i])) eligible.push(i);
  if (!eligible.length) return text;
  const index = rng.pick(eligible);
  const chars = [...words[index]];
  const op = rng.int(0, 3);
  if (op === 0 && chars.length > 2) {
    const pos = rng.int(1, chars.length - 2);
    [chars[pos], chars[pos + 1]] = [chars[pos + 1], chars[pos]];
  } else if (op === 1) {
    const vowels = [];
    for (let i = 1; i < chars.length; i++) if ('аеёиоуыэюяaeiouy'.includes(chars[i].toLowerCase())) vowels.push(i);
    const pos = vowels.length ? rng.pick(vowels) : rng.int(1, chars.length - 1);
    chars.splice(pos, 1);
  } else if (op === 2 && chars.length > 2) {
    const pos = rng.int(1, chars.length - 2);
    chars.splice(pos, 0, chars[pos]);
  } else {
    const pos = rng.int(1, chars.length - 1);
    const lower = chars[pos].toLowerCase();
    const ru = { о: 'а', а: 'о', е: 'и', и: 'е', ы: 'и' };
    const en = { o: 'a', a: 'o', e: 'i', i: 'e', y: 'i' };
    if (ru[lower]) chars[pos] = ru[lower];
    else if (en[lower]) chars[pos] = en[lower];
    else chars.splice(pos, 0, chars[pos]);
  }
  words[index] = chars.join('');
  return words.join(' ');
}

function composeMessage(rng, options = {}) {
  const theme = ['ru', 'en', 'mix'].includes(options.theme) ? options.theme : 'mix';
  const lang = theme === 'mix' ? (rng.chance(0.6) ? 'ru' : 'en') : theme;
  const pool = PHRASES[lang] || PHRASES.ru;
  let categories = Array.isArray(options.categories) && options.categories.length
    ? options.categories.filter((c) => pool[c] && pool[c].length)
    : Object.keys(CATEGORY_WEIGHTS);
  // Unknown/empty category filter must fall back to the default list instead of
  // making rng.weighted([]) return undefined and throwing on `.name`.
  if (!categories.length) categories = Object.keys(CATEGORY_WEIGHTS);
  const category = rng.weighted(categories.map((name) => ({ name, weight: CATEGORY_WEIGHTS[name] || 1 }))).name;
  const recent = new Set(options.recent || []);
  let variants = pool[category].filter((phrase) => !recent.has(phrase));
  if (!variants.length) variants = pool[category];
  let text = rng.pick(variants);
  if (options.typoRate > 0 && rng.chance(options.typoRate)) text = applyTypo(text, rng);
  return text;
}

// ---- разбор событий из HomeData (24101/24180) --------------------------------
// «Кандидаты дня» в Nulls/Brawl Stars — слот 12 (PLAYER_MAP_TEST_SLOT): карты
// игроков, за которые голосуют после матча. currentEvent() из CandidateLoop
// ищет ровно его; homeEvents() дополнительно собирает остальные события ротации.
function homeEvents(home) {
  if (!Buffer.isBuffer(home) || home.length > 1024 * 1024) return [];
  const ByteStream = require('../DataStream/ByteStream');
  const s = new ByteStream();
  s.set(home);
  const matches = new Map();
  const now = Date.now();
  for (let offset = 0; offset < home.length - 10; offset++) {
    s.offset = offset;
    s.booleanBit = 0;
    try {
      const event = s.readVInt();
      const slot = s.readVInt();
      const kind = s.readVInt();
      if (event < 10000000 || event >= 1000000000) continue;
      if (slot < 0 || slot > 40 || kind !== 0) continue;
      const start = s.readVInt();
      const end = s.readVInt();
      const modifier = s.readVInt();
      if (start > 0 || start < -86400 || end <= 0 || end > 86400) continue;
      const cls = s.readVInt();
      if (cls !== 0 && cls !== 15) continue;
      let location = null;
      if (cls) location = { class: cls, index: s.readVInt() };
      if (!matches.has(event))
        matches.set(event, { event, slot, start, end, modifier, location, expiresAt: now + end * 1000 });
    } catch {
      // Сканирование идёт по каждому смещению: обрыв на мусоре — норма.
    }
  }
  return [...matches.values()];
}
function candidateOfTheDay(home) {
  try {
    const value = currentEvent(home);
    return { ...value, source: 'candidates' };
  } catch {
    const found = homeEvents(home).filter((item) => item.slot === 12);
    return found.length === 1 ? { ...found[0], source: 'candidates-scan' } : null;
  }
}

// ---- ошибки/бэкофф -----------------------------------------------------------
const RATE_LIMIT_RE = /(429|rate.?limit|too many|flood|limit exceeded|лимит|слишком часто)/i;
function isRateLimit(value) {
  if (!value) return false;
  const text = `${value.message || value.detail || value || ''} ${value.details?.serverCode ?? value.details?.reason ?? ''}`;
  return RATE_LIMIT_RE.test(text);
}
function errorText(error) {
  return error && error.message ? error.message : String(error);
}

class Resident {
  constructor(options = {}) {
    this.root = path.resolve(options.root || path.join(__dirname, '..'));
    if (!options.account) throw new Error('Resident: не указан account');
    this.account = path.resolve(this.root, options.account);
    this.accountKey = path.basename(this.account).replace(/\.json$/i, '');
    this.name = options.name || null;
    this.index = Number(options.index ?? 0);
    this.options = options;
    this.ClientClass = options.ClientClass || require('./Client');
    this.actions = options.actions || require('./Actions');
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.sleepFn = typeof options.sleep === 'function' ? options.sleep : null;

    this.minDelayMs = Number(options.minDelayMs ?? DEFAULT_MIN_DELAY_MS);
    this.maxDelayMs = Number(options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
    if (!Number.isFinite(this.minDelayMs) || this.minDelayMs < 0) throw new Error('Resident: minDelayMs >= 0');
    if (!Number.isFinite(this.maxDelayMs) || this.maxDelayMs < this.minDelayMs)
      throw new Error('Resident: maxDelayMs должен быть >= minDelayMs');
    this.initialDelayMs = options.initialDelayMs === undefined ? null : Number(options.initialDelayMs);
    this.leaveAfterMs = Number(options.leaveAfterMs ?? DEFAULT_LEAVE_AFTER_MS);
    this.leaveChance = Math.min(1, Math.max(0, Number(options.leaveChance ?? 0.6) || 0));
    this.eventCooldownMs = Number(options.eventCooldownMs ?? DEFAULT_EVENT_COOLDOWN_MS);
    this.inviteAcceptRate = Math.min(1, Math.max(0, Number(options.inviteAcceptRate ?? 0.7)));
    this.theme = options.theme || 'mix';
    this.typoRate = Math.min(1, Math.max(0, Number(options.typoRate ?? 0.12)));
    this.clubTag = options.clubTag || null;
    this.allowForeignClubs = !!(options.allowForeignClubs || options.clubAnyRegion);
    // CLI passes --club-requests false as a string; treat "false"/"0"/"no" as disabled.
    this.clubRequests = !(
      options.clubRequests === false ||
      ['false', '0', 'no', 'off'].includes(String(options.clubRequests ?? '').trim().toLowerCase())
    );
    this.autoMatch = !!options.matchmake;
    this.enabled = new Set(
      Array.isArray(options.actionsEnabled) && options.actionsEnabled.length
        ? options.actionsEnabled
        : ['chat', 'club', 'social', 'event', 'battle'],
    );
    this.maxActions = Number(options.maxActions ?? 0);
    this.deadline = options.deadline ?? null;
    this.persistent = options.persistent !== false;
    this.stateDir = options.stateDir
      ? path.resolve(this.root, options.stateDir)
      : path.join(this.root, '.runtime/resident');
    this.stateFile = path.join(this.stateDir, `${this.accountKey}.json`);

    // Seed: явный --seed смешивается с именем аккаунта, иначе берётся из аккаунта/файла.
    const account = Store.read(this.account, {});
    this.accountName = account.name || null;
    this.baseSeed = options.seed !== undefined && options.seed !== null && options.seed !== ''
      ? `seed:${options.seed}`
      : `acct:${this.accountKey}:${account.lo || 0}`;
    this.seed = hashSeed(`${this.baseSeed}:${this.accountKey}`);
    this.rng = new Rng(this.seed);

    this.battleHook = null;
    const hook = options.battleHook || options.onBattleIdle || null;
    if (typeof hook === 'function') this.battleHook = hook;
    else if (typeof hook === 'string' && hook.trim()) {
      const mod = require(path.resolve(this.root, hook));
      const fn = typeof mod === 'function' ? mod : mod.onBattleIdle || mod.run || mod.default;
      if (typeof fn !== 'function') throw new Error(`Resident: battle-hook ${hook} не экспортирует функцию`);
      this.battleHook = fn;
    }

    this.client = null;
    this.stopped = false;
    this.stopReason = null;
    this.startedAt = null;
    this.finishedAt = null;
    this.wasOnline = false;
    this.waiters = new Set();
    this.timers = new Set();
    this.deadlineTimer = null;
    this.recentPhrases = [];
    this.lastFriendsAt = 0;
    this.clubMembersCache = { at: 0, members: [] };
    this.lastEvent = null;
    this.lastLeftTag = null;
    this.consecutiveErrors = 0;
    this.softFailures = 0;
    this.backoffLevel = 0;
    this.backoffUntil = 0;
    this.history = [];
    this.stats = {
      actions: 0,
      skipped: 0,
      chats: 0,
      clubJoins: 0,
      clubRequests: 0,
      clubLeaves: 0,
      events: 0,
      lobbies: 0,
      invitesSent: 0,
      invitesAccepted: 0,
      invitesDeclined: 0,
      friendsAccepted: 0,
      teamRequestsAccepted: 0,
      battles: 0,
      errors: 0,
      backoffs: 0,
    };
    this.state = {
      joinedAt: null,
      clubTag: null,
      lastEvent: null,
      pendingClubRequests: {},
      updatedAt: null,
    };
    if (this.persistent) this.loadState();
  }

  loadState() {
    try {
      const saved = Store.read(this.stateFile, null);
      if (saved && typeof saved === 'object') {
        this.state = { ...this.state, ...saved };
        this.state.pendingClubRequests ||= {};
        if (this.state.lastEvent) this.lastEvent = this.state.lastEvent;
      }
    } catch (error) {
      this.log(`[state] не прочитано: ${error.message}`);
    }
  }

  saveState() {
    if (!this.persistent) return;
    try {
      // Drop stale pending club requests (older than 1 h) so the state file does not grow forever.
      const now = this.now();
      const pending = {};
      for (const [tag, at] of Object.entries(this.state.pendingClubRequests || {})) {
        const value = Number(at);
        if (!Number.isFinite(value) || now - value <= 3600000) pending[tag] = at;
      }
      this.state.pendingClubRequests = pending;
      Store.write(this.stateFile, {
        account: this.accountKey,
        seed: this.seed,
        joinedAt: this.state.joinedAt,
        clubTag: this.state.clubTag,
        lastEvent: this.state.lastEvent,
        pendingClubRequests: pending,
        updatedAt: new Date(now).toISOString(),
      });
    } catch (error) {
      this.log(`[state] не сохранено: ${error.message}`);
    }
  }

  // ---- клиент ----------------------------------------------------------------
  createClient() {
    const clientOptions = {
      root: this.root,
      account: this.account,
      reconnect: true,
      ...(this.options.clientOptions || {}),
    };
    if (this.name) clientOptions.name = this.name;
    if (Number.isInteger(this.index)) clientOptions.index = this.index;
    if (this.options.proxyFile) clientOptions.proxyFile = this.options.proxyFile;
    if (this.options.proxyPoolFile) clientOptions.proxyPoolFile = this.options.proxyPoolFile;
    if (this.options.battleTransport) clientOptions.battleTransport = this.options.battleTransport;
    this.client = new this.ClientClass(clientOptions);
    if (typeof this.client.on === 'function') {
      this.client.on('state', (event) => {
        if (event && event.state) this.log(`[state] ${event.state}${event.error ? ` — ${event.error}` : ''}`);
      });
      this.client.on('warning', (error) => this.log(`[warn] ${errorText(error)}`));
    }
    this.state.joinedAt ||= this.club() ? this.now() : null;
    return this.client;
  }
  club() {
    const c = this.client;
    if (!c) return null;
    if (c.club) return c.club;
    if (c.clubStreamReady && c.account?.club) return c.account.club;
    return null;
  }
  team() {
    return this.client?.team || null;
  }
  selfTag() {
    const acc = this.client?.account;
    if (!acc || (!acc.hi && !acc.lo)) return null;
    try {
      return require('../utils/TagCodec').logicLongToTag(acc.hi, acc.lo);
    } catch {
      return null;
    }
  }

  // ---- ожидание/сон ----------------------------------------------------------
  sleep(ms) {
    if (this.sleepFn) return this.sleepFn(ms);
    return new Promise((resolve) => {
      if (this.stopped || !(ms > 0)) return resolve();
      const done = () => {
        clearTimeout(timer);
        this.timers.delete(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.timers.add(timer);
      this.waiters.add(done);
    });
  }
  stop(reason = 'stopped') {
    if (this.stopped) return;
    this.stopped = true;
    this.stopReason ||= reason;
    clearTimeout(this.deadlineTimer);
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const wake of [...this.waiters]) wake();
    this.waiters.clear();
    try {
      this.client?.close();
    } catch {}
    this.finishedAt = new Date(this.now()).toISOString();
    this.saveState();
  }
  async waitOnline(timeoutMs = 60000) {
    const until = this.now() + timeoutMs;
    while (!this.stopped) {
      if (this.client?.state === 'online') return true;
      if (this.client?.permanentError) return false;
      if (this.now() >= until) return false;
      await this.sleep(250);
    }
    return false;
  }

  // ---- выбор действия ---------------------------------------------------------
  chooseAction() {
    const actions = [];
    const club = this.club();
    const team = this.team();
    const invitations = (this.client?.invitations || []).filter((item) => item && item.team);
    const hasSocial =
      invitations.length > 0 ||
      (team && Array.isArray(team.requests) && team.requests.length > 0) ||
      (this.client?.friends || []).some((f) => f.relationship === INCOMING_FRIEND_RELATIONSHIP);

    if (this.enabled.has('club')) {
      if (!club) actions.push({ name: 'club-join', weight: 34 });
      else if (this.canLeaveClub()) actions.push({ name: 'club-leave', weight: 4 * this.leaveChance });
    }
    if (this.enabled.has('chat') && (club || team)) actions.push({ name: 'chat', weight: 26 });
    if (this.enabled.has('social')) {
      let weight = 8;
      if (invitations.length) weight = 45;
      if (team && team.requests?.length) weight = Math.max(weight, 32);
      if ((this.client?.friends || []).some((f) => f.relationship === INCOMING_FRIEND_RELATIONSHIP)) weight = Math.max(weight, 36);
      actions.push({ name: 'social', weight });
    }
    if (this.enabled.has('event')) {
      const stale = !team || team.event !== this.lastEvent?.event || this.now() - (this.lastEvent?.at || 0) >= this.eventCooldownMs;
      actions.push({ name: 'event', weight: stale ? 18 : 4 });
    }
    if (this.enabled.has('battle') && this.battleHook) actions.push({ name: 'battle', weight: 12 });
    if (!actions.length) actions.push({ name: 'idle', weight: 1 });
    const choice = this.rng.weighted(actions);
    return choice.name;
  }

  canLeaveClub() {
    const club = this.club();
    if (!club) return false;
    if (this.client?.role === 2) return false; // президент клуб не покидает
    const joinedAt = Number(this.state.joinedAt || 0);
    return this.now() - joinedAt >= this.leaveAfterMs;
  }

  async runAction(name) {
    switch (name) {
      case 'club-join':
        return this.doClubJoin();
      case 'club-leave':
        return this.doClubLeave();
      case 'chat':
        return this.doChat();
      case 'social':
        return this.doSelfSocial();
      case 'event':
        return this.doEvent();
      case 'battle':
        return this.doBattle();
      default:
        return { action: 'idle', skipped: true, detail: 'нет доступных действий' };
    }
  }

  // ---- клуб -------------------------------------------------------------------
  async doClubJoin() {
    const candidates = [];
    if (this.clubTag) {
      candidates.push({ tag: this.clubTag, name: 'указанный клуб', preferred: true });
    } else {
      const ownCountry = this.client?.homeRegion?.country || this.client?.account?.country || null;
      const ownLangInfo =
        AccountLanguage.resolve(this.options.lang) ||
        AccountLanguage.resolve(this.client?.language) ||
        AccountLanguage.fromAccount(this.client?.account) ||
        AccountLanguage.fromCountry(ownCountry);
      const ownLanguage = ownLangInfo?.lang || null;
      const recArgs = { timeout: 15000 };
      if (ownCountry) recArgs.region = ownCountry;
      if (ownLanguage) recArgs.lang = ownLanguage;
      if (this.allowForeignClubs) recArgs.allRegions = true;
      let recommendations;
      try {
        recommendations = await this.actions.execute(this.client, 'club-recommendations', recArgs);
      } catch (error) {
        return { action: 'club-join', ok: false, soft: true, detail: `рекомендации: ${errorText(error)}`, error };
      }
      const clubs = (recommendations.clubs || []).filter((c) => c && c.tag && c.tag !== this.lastLeftTag);
      if (!clubs.length)
        return {
          action: 'club-join',
          skipped: true,
          detail:
            recommendations.totalBeforeFilter && recommendations.filteredOut
              ? `в рекомендациях нет клубов региона/языка ${ownCountry || '—'}/${ownLanguage || '—'}`
              : 'сервер не дал рекомендаций',
        };
      // 24304 отдаёт не join-тип (в живом v70.877 у всех записей type:1, а 24301
      // для клуба с заявками возвращает type:2 и join-club отвечает 24333/43).
      // Сверяем кандидатов через club-info (14302 v11), предпочитаем настоящие открытые
      // и не берём чужие страну/язык, если не разрешено --club-any-region.
      const checked = [];
      let probes = 0;
      let foreignSkipped = 0;
      const probeLimit = ownCountry || ownLanguage ? 12 : 8;
      for (const rec of this.rng.shuffle(clubs)) {
        if (checked.filter((c) => c.type === 1 && c.verified).length >= 3 || probes >= probeLimit) break;
        probes++;
        let actual = rec;
        let country = rec.country || null;
        let language = rec.language || null;
        const preverified = rec.verified === true && Number.isInteger(rec.verifiedType);
        if (preverified) {
          actual = { ...rec, type: rec.verifiedType, verified: true };
        } else {
          try {
            const info = await this.actions.execute(this.client, 'club-info', { clubTag: rec.tag, timeout: 12000 });
            if (info && info.club && info.club.tag === rec.tag) {
              actual = { ...rec, ...info.club, verified: true };
              country = country || ClubContext.clubRegionInfo(info.club)?.region?.Name || null;
              const langInfo = ClubContext.classifyClubLanguage(info.club);
              language = language || langInfo.lang || null;
            }
          } catch {}
        }
        if (!this.allowForeignClubs) {
          if (ownCountry && country !== ownCountry) {
            foreignSkipped++;
            continue;
          }
          if (ownLanguage && language && language !== ownLanguage) {
            foreignSkipped++;
            continue;
          }
        }
        checked.push(actual);
      }
      if (!checked.length) {
        if (foreignSkipped)
          return {
            action: 'club-join',
            skipped: true,
            detail: `пропущены клубы чужих региона/языка (${ownCountry || '—'}/${ownLanguage || '—'}: ${foreignSkipped})`,
          };
        return { action: 'club-join', skipped: true, detail: 'сервер не дал рекомендаций' };
      }
      const ordered = [...checked].sort((a, b) => (a.type === 1 ? 0 : 1) - (b.type === 1 ? 0 : 1));
      candidates.push(...ordered.slice(0, 3));
    }
    let lastError = null;
    let pendingSkipped = 0;
    for (const club of candidates) {
      const pendingAt = Number(this.state.pendingClubRequests?.[club.tag] || 0);
      if (pendingAt && this.now() - pendingAt < 3600000) {
        pendingSkipped++;
        continue; // заявка уже отправлена недавно
      }
      // Подтверждённый club-info не-open клуб не пытаемся join-ить — сразу заявка.
      if (club.preferred || !club.verified || club.type === 1) {
        try {
          await this.actions.execute(this.client, 'join-club', { clubTag: club.tag, timeout: 15000 });
          this.state.joinedAt = this.now();
          this.state.clubTag = club.tag;
          this.lastLeftTag = null;
          this.stats.clubJoins++;
          this.saveState();
          return {
            action: 'club-join',
            ok: true,
            detail: `вступил в ${club.tag}${club.name ? ` «${club.name}»` : ''}`,
          };
        } catch (error) {
          lastError = error;
        }
      }
      // Вступление не прошло или клуб не open (по заявке/закрыт/полон) — пробуем заявку.
      if (!this.clubRequests) continue;
      try {
        const text = composeMessage(this.rng, { theme: this.theme, typoRate: 0, categories: ['apply'] });
        await this.actions.execute(this.client, 'club-request', { clubTag: club.tag, text, timeout: 12000 });
        this.state.pendingClubRequests ||= {};
        this.state.pendingClubRequests[club.tag] = this.now();
        this.stats.clubRequests++;
        this.saveState();
        return { action: 'club-request', ok: true, detail: `заявка в ${club.tag}: «${text}»` };
      } catch (requestError) {
        lastError = requestError;
      }
    }
    if (!lastError && pendingSkipped)
      return { action: 'club-join', skipped: true, detail: 'заявки в клубы уже отправлены — ждём ответа' };
    return {
      action: 'club-join',
      ok: false,
      soft: true,
      detail: lastError ? errorText(lastError) : 'не удалось вступить или подать заявку',
      error: lastError,
    };
  }

  async doClubLeave() {
    const club = this.club();
    if (!club) return { action: 'club-leave', skipped: true, detail: 'уже вне клуба' };
    if (this.client?.role === 2) return { action: 'club-leave', skipped: true, detail: 'президент клуба — не выходим' };
    try {
      await this.actions.execute(this.client, 'leave-club', { timeout: 15000 });
      this.lastLeftTag = club.tag || this.state.clubTag || null;
      this.state.joinedAt = null;
      this.state.clubTag = null;
      this.stats.clubLeaves++;
      this.saveState();
      return { action: 'club-leave', ok: true, detail: `вышел из ${club.tag || club.name || 'клуба'}` };
    } catch (error) {
      return { action: 'club-leave', ok: false, soft: true, detail: errorText(error), error };
    }
  }

  // ---- чат --------------------------------------------------------------------
  async doChat() {
    const club = this.club();
    const team = this.team();
    if (!club && !team) return { action: 'chat', skipped: true, detail: 'не в клубе и не в лобби' };
    const useClub = !!club && (!team || this.rng.chance(0.75));
    const text = composeMessage(this.rng, {
      theme: this.theme,
      typoRate: this.typoRate,
      recent: this.recentPhrases,
      categories: team && !useClub ? ['team', 'reaction', 'greeting'] : undefined,
    });
    try {
      if (useClub) await this.actions.execute(this.client, 'club-chat', { text, timeout: 12000 });
      else await this.actions.execute(this.client, 'chat', { text, timeout: 12000 });
      this.rememberPhrase(text);
      this.stats.chats++;
      return { action: 'chat', ok: true, detail: `${useClub ? 'club-chat' : 'team-chat'}: «${text}»` };
    } catch (error) {
      return { action: 'chat', ok: false, soft: true, detail: errorText(error), error };
    }
  }
  rememberPhrase(text) {
    this.recentPhrases.push(text);
    if (this.recentPhrases.length > 12) this.recentPhrases.shift();
  }

  // ---- социальное: приглашения, заявки, друзья --------------------------------
  async doSelfSocial() {
    // 1. Входящие приглашения в лобби (24589): принять или отклонить.
    const invitations = (this.client?.invitations || []).filter((item) => item && item.team);
    if (invitations.length) {
      const invitation = invitations[invitations.length - 1];
      const accept = this.rng.chance(this.inviteAcceptRate);
      try {
        await this.actions.execute(this.client, 'invite-answer', {
          team: invitation.team,
          accept,
          timeout: 15000,
        });
        if (accept) {
          this.stats.invitesAccepted++;
          return {
            action: 'social',
            ok: true,
            detail: `принял приглашение ${invitation.inviter?.tag || invitation.inviter?.name || 'игрока'}`,
          };
        }
        this.stats.invitesDeclined++;
        return { action: 'social', ok: true, detail: 'отклонил приглашение в лобби' };
      } catch (error) {
        // Убираем обработанное приглашение, чтобы не зациклиться на отказе сервера.
        this.client.invitations = (this.client.invitations || []).filter((i) => i !== invitation);
        return { action: 'social', ok: false, soft: true, detail: errorText(error), error };
      }
    }

    // 2. Заявки в наше лобби (team.requests): принять первую.
    const team = this.team();
    const request = team && Array.isArray(team.requests) ? team.requests[0] : null;
    if (request) {
      try {
        await this.actions.execute(this.client, 'team-request-answer', {
          tag: request.player,
          accept: true,
          timeout: 12000,
        });
        this.stats.teamRequestsAccepted++;
        return { action: 'social', ok: true, detail: `принял заявку в лобби ${request.player?.tag || ''}` };
      } catch (error) {
        return { action: 'social', ok: false, soft: true, detail: errorText(error), error };
      }
    }

    // 3. Входящие заявки в друзья (20105): обновляем список не чаще раза в минуту.
    if (this.now() - this.lastFriendsAt > 60000) {
      try {
        await this.actions.execute(this.client, 'friends', { timeout: 15000 });
        this.lastFriendsAt = this.now();
      } catch (error) {
        this.lastFriendsAt = this.now();
      }
    }
    const incoming = (this.client?.friends || []).find(
      (friend) => friend && friend.tag && friend.relationship === INCOMING_FRIEND_RELATIONSHIP,
    );
    if (incoming) {
      try {
        await this.actions.execute(this.client, 'accept-friend', { tag: incoming.tag, timeout: 15000 });
        this.stats.friendsAccepted++;
        return { action: 'social', ok: true, detail: `принял заявку в друзья ${incoming.tag}` };
      } catch (error) {
        return { action: 'social', ok: false, soft: true, detail: errorText(error), error };
      }
    }

    // 4. Пригласить соклубника/друга в наше лобби (если мы в лобби и мы владелец).
    const lobby = this.team();
    const self = this.client?.account;
    const owner = lobby?.members?.[0];
    const isOwner = !!(lobby && self && owner && owner.hi === self.hi && owner.lo === self.lo);
    if (lobby && isOwner && this.rng.chance(0.5)) {
      const target = await this.pickInviteTarget(lobby);
      if (target) {
        const pending = (lobby.pendingInvites || []).some((inv) => inv.player && inv.player.tag === target.tag);
        const member = (lobby.members || []).some((m) => m.tag === target.tag || (m.hi === target.hi && m.lo === target.lo));
        if (!pending && !member) {
          try {
            await this.actions.execute(this.client, 'team-invite', {
              tag: target.tag,
              slot: 0,
              type: 0,
              spectator: false,
              timeout: 12000,
            });
            this.stats.invitesSent++;
            return { action: 'social', ok: true, detail: `пригласил в лобби ${target.tag}` };
          } catch (error) {
            return { action: 'social', ok: false, soft: true, detail: errorText(error), error };
          }
        }
      }
    }
    return { action: 'social', skipped: true, detail: 'нечего принимать или приглашать' };
  }

  async pickInviteTarget(lobby) {
    const selfTag = this.selfTag();
    const friends = (this.client?.friends || []).filter(
      (f) => f && f.tag && f.relationship === 4 && f.online === true && f.tag !== selfTag,
    );
    if (friends.length) return this.rng.pick(friends);
    const members = await this.clubMembers();
    const busy = new Set((lobby.members || []).map((m) => m.tag).filter(Boolean));
    const clubmates = members.filter((m) => m.tag && m.tag !== selfTag && !busy.has(m.tag));
    return clubmates.length ? this.rng.pick(clubmates) : null;
  }

  async clubMembers() {
    if (this.now() - this.clubMembersCache.at < 5 * 60 * 1000) return this.clubMembersCache.members;
    const club = this.club();
    if (!club) return [];
    try {
      const info = await this.actions.execute(this.client, 'club-info', { clubTag: club.tag, timeout: 15000 });
      // Actions club-info возвращает {confirmed, club:{members}}, а не members сверху.
      const members = (info?.club?.members || info?.members || []).map((m) => ({
        ...m,
        tag: m.tag || (m.lo || m.hi ? require('../utils/TagCodec').logicLongToTag(m.hi, m.lo) : null),
      }));
      this.clubMembersCache = { at: this.now(), members };
      return members;
    } catch {
      this.clubMembersCache = { at: this.now(), members: [] };
      return [];
    }
  }

  // ---- «Кандидаты дня» / события ------------------------------------------------
  selectEventTarget() {
    if (this.options.event !== undefined && this.options.event !== null) {
      const event = Number(this.options.event);
      const slot = Number(this.options.slot ?? 12);
      if (Number.isFinite(event)) return { event, slot, source: 'explicit' };
    }
    const home = this.client?.home;
    if (!Buffer.isBuffer(home)) return null;
    const candidate = candidateOfTheDay(home);
    if (candidate) return candidate;
    const events = homeEvents(home).filter((item) => item.slot !== 12 && item.slot !== 13);
    if (events.length) return { ...this.rng.pick(events), source: 'rotation' };
    return null;
  }

  async ensureLobby() {
    const team = this.team();
    if (team && team.type === 0) return team;
    if (team) await this.actions.execute(this.client, 'leave-room', { timeout: 12000 });
    try {
      await this.actions.execute(this.client, 'create-room', { type: 0, timeout: 15000 });
      this.stats.lobbies++;
    } catch (error) {
      // Логин мог восстановить снапшот лобби — сервер отвечает кодом 10.
      if (!/команда 10:/.test(errorText(error))) throw error;
      await this.actions.execute(this.client, 'leave-room', { timeout: 12000 });
      await this.actions.execute(this.client, 'create-room', { type: 0, timeout: 15000 });
      this.stats.lobbies++;
    }
    return this.team();
  }

  async doEvent() {
    const target = this.selectEventTarget();
    if (!target) return { action: 'event', skipped: true, detail: 'в Home нет подходящего события' };
    const team = this.team();
    if (
      team &&
      team.type === 0 &&
      team.event === target.event &&
      team.eventSlot === target.slot &&
      this.now() - (this.lastEvent?.at || 0) < this.eventCooldownMs
    ) {
      return { action: 'event', skipped: true, detail: `событие ${target.event}/${target.slot} уже выбрано` };
    }
    try {
      await this.ensureLobby();
      await this.actions.execute(this.client, 'team-event', {
        event: target.event,
        slot: target.slot,
        modifier: 0,
        timeout: 15000,
      });
      this.lastEvent = { event: target.event, slot: target.slot, at: this.now(), source: target.source || 'home' };
      this.state.lastEvent = this.lastEvent;
      this.stats.events++;
      this.saveState();
      let detail = `выбрано событие ${target.event} (слот ${target.slot}, ${this.lastEvent.source})`;
      if (this.autoMatch) {
        const result = await this.actions.execute(this.client, 'matchmake', { timeout: 30000 });
        detail += `, подбор: ${result.stage || result.response || 'ok'}`;
      }
      return { action: 'event', ok: true, detail };
    } catch (error) {
      return { action: 'event', ok: false, soft: true, detail: errorText(error), error };
    }
  }

  // ---- необязательный хук боя ---------------------------------------------------
  async doBattle() {
    if (!this.battleHook) return { action: 'battle', skipped: true, detail: 'battle hook не задан' };
    if (this.client?.battle || this.client?.matchmaking)
      return { action: 'battle', skipped: true, detail: 'бой или подбор уже идёт' };
    try {
      const result = await this.battleHook(this.client, this);
      if (result === true || (result && (result.started || result.ok))) {
        this.stats.battles++;
        return { action: 'battle', ok: true, detail: (result && result.detail) || 'хук боя запущен' };
      }
      return { action: 'battle', skipped: true, detail: (result && result.detail) || 'хук не запустил бой' };
    } catch (error) {
      return { action: 'battle', ok: false, soft: true, detail: `battle-hook: ${errorText(error)}`, error };
    }
  }

  // ---- шаг и пейсинг -------------------------------------------------------------
  record(result) {
    const entry = {
      at: new Date(this.now()).toISOString(),
      action: result.action,
      ok: !!result.ok,
      skipped: !!result.skipped,
      detail: result.detail || null,
    };
    this.history.push(entry);
    if (this.history.length > 40) this.history.shift();
    const line = `[${this.accountKey}] ${result.action}: ${result.ok ? 'ok' : result.skipped ? 'skip' : 'fail'}${result.detail ? ` — ${result.detail}` : ''}${result.backoffMs ? ` (backoff ${Math.round(result.backoffMs / 1000)}s)` : ''}`;
    this.log(line);
    return entry;
  }

  noteHardFailure(error, result) {
    this.stats.errors++;
    this.consecutiveErrors++;
    this.softFailures = 0;
    this.backoffLevel = Math.min(this.backoffLevel + 1, 6);
    const rate = isRateLimit(error) || isRateLimit(result?.detail);
    const base = rate ? 60000 : Math.max(5000, Math.min(30000, this.maxDelayMs));
    const jitter = 0.8 + this.rng.float() * 0.4;
    const delay = Math.min(Math.round(base * 2 ** (this.backoffLevel - 1) * jitter), MAX_BACKOFF_MS);
    this.backoffUntil = this.now() + delay;
    this.stats.backoffs++;
    return delay;
  }

  async step() {
    if (this.stopped) return { action: 'stopped', skipped: true };
    if (!this.client || this.client.state !== 'online') {
      const result = { action: 'offline', skipped: true, detail: this.client?.state || 'нет клиента' };
      this.stats.skipped++;
      return result;
    }
    const name = this.chooseAction();
    let result;
    try {
      result = await this.runAction(name);
    } catch (error) {
      result = { action: name, ok: false, detail: errorText(error), error };
    }
    result ||= { action: name, skipped: true };
    if (result.ok) {
      this.stats.actions++;
      this.consecutiveErrors = 0;
      this.softFailures = 0;
      this.backoffLevel = 0;
      this.backoffUntil = 0;
    } else if (result.skipped) {
      this.stats.skipped++;
    } else {
      result.soft = true;
      this.stats.errors++;
      this.softFailures++;
      // 429/лимит — бэкофф сразу; остальные отказы — после трёх подряд.
      if (isRateLimit(result.error) || isRateLimit(result.detail) || this.softFailures >= 3) {
        result.backoffMs = this.noteHardFailure(result.error, result);
        result.soft = false;
      }
    }
    this.record(result);
    return result;
  }

  nextDelay(hard = false) {
    const now = this.now();
    if (!hard && this.backoffUntil > now) return Math.max(0, this.backoffUntil - now);
    return this.rng.int(this.minDelayMs, Math.max(this.minDelayMs, this.maxDelayMs));
  }

  async run() {
    this.startedAt = new Date(this.now()).toISOString();
    this.log(`[${this.accountKey}] старт: seed=${this.seed} пауза ${this.minDelayMs}–${this.maxDelayMs} мс`);
    if (this.deadline) {
      const left = this.deadline - this.now();
      if (left <= 0) this.stop('deadline');
      else {
        // setTimeout overflows the 32-bit signed delay above ~24.8 days and fires in 1 ms.
        // The main loop also checks deadline on every iteration, so clamp long delays.
        const MAX_DELAY = 0x7fffffff;
        this.deadlineTimer = setTimeout(() => this.stop('deadline'), Math.min(left, MAX_DELAY));
        this.deadlineTimer.unref?.();
      }
    }
    if (!this.stopped) {
      this.createClient();
      // Первое подключение: ошибки сети/сервера ведут к бэкоффу, а не к падению.
      while (!this.stopped) {
        try {
          await this.client.connect();
          if (this.client.state === 'online') break;
        } catch (error) {
          this.log(`[${this.accountKey}] connect: ${errorText(error)}`);
          if (this.client.permanentError) {
            this.stopReason = 'server-blocked';
            this.stop('server-blocked');
            break;
          }
        }
        if (this.stopped) break;
        if (this.client.permanentError) {
          this.stop('server-blocked');
          break;
        }
        const delay = this.noteHardFailure(new Error('connect'), null);
        this.log(`[${this.accountKey}] backoff ${Math.round(delay / 1000)}s`);
        await this.sleep(delay);
      }
    }
    if (!this.stopped && this.client?.state === 'online') {
      this.wasOnline = true;
      this.accountName = this.client.account?.name || this.accountName;
      if (this.club() && !this.state.joinedAt) {
        this.state.joinedAt = this.now();
        this.state.clubTag = this.club().tag || this.state.clubTag;
        this.saveState();
      }
      this.log(`[${this.accountKey}] онлайн: ${this.accountName || '?'} ${this.selfTag() || ''}`);
      const initial =
        this.initialDelayMs !== null
          ? this.initialDelayMs
          : this.rng.int(this.minDelayMs, Math.max(this.minDelayMs, this.maxDelayMs));
      this.log(`[${this.accountKey}] первое действие через ${(initial / 1000).toFixed(1)} с`);
      await this.sleep(initial);
    }
    while (!this.stopped) {
      if (this.maxActions > 0 && this.stats.actions >= this.maxActions) {
        this.stop('max-actions');
        break;
      }
      if (this.deadline && this.now() >= this.deadline) {
        this.stop('deadline');
        break;
      }
      if (this.client?.permanentError) {
        this.stop('server-blocked');
        break;
      }
      if (this.client?.state !== 'online') {
        const ok = await this.waitOnline(30000);
        if (!ok) {
          if (this.stopped) break;
          if (this.client?.permanentError) {
            this.stop('server-blocked');
            break;
          }
          // Login cooldown / silent reject leaves Client in 'blocked' with no reconnect
          // timer; without an explicit connect() the resident would only watch
          // waitOnline() time out until the deadline. Reconnect under backoff.
          let connectError = null;
          const state = this.client?.state;
          if (
            this.client &&
            typeof this.client.connect === 'function' &&
            ['blocked', 'failed', 'stopped'].includes(state)
          ) {
            try {
              await this.client.connect();
            } catch (error) {
              connectError = error;
            }
            if (this.stopped) break;
            if (this.client?.permanentError) {
              this.stop('server-blocked');
              break;
            }
            if (this.client?.state === 'online') continue;
          }
          const detail = connectError?.message || `offline: ${this.client?.state}`;
          const delay = this.noteHardFailure(new Error(detail), connectError);
          this.log(`[${this.accountKey}] офлайн (${this.client?.state}) — backoff ${Math.round(delay / 1000)}s: ${detail}`);
          await this.sleep(delay);
          continue;
        }
      }
      const result = await this.step();
      if (this.stopped) break;
      const delay = this.nextDelay();
      await this.sleep(delay);
      void result;
    }
    this.finish();
    return this.summary();
  }

  finish() {
    if (!this.stopped) {
      this.stopped = true;
      clearTimeout(this.deadlineTimer);
      for (const timer of this.timers) clearTimeout(timer);
      this.timers.clear();
      for (const wake of [...this.waiters]) wake();
      this.waiters.clear();
      try {
        this.client?.close();
      } catch {}
      this.finishedAt = new Date(this.now()).toISOString();
      this.saveState();
    }
  }

  summary() {
    const club = this.club();
    return {
      account: this.account,
      key: this.accountKey,
      name: this.client?.account?.name || this.accountName || null,
      tag: this.selfTag(),
      seed: this.seed,
      state: this.client?.state || 'stopped',
      online: this.wasOnline,
      stopReason: this.stopReason,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      club: club ? { tag: club.tag || null, name: club.name || null } : null,
      event: this.lastEvent || null,
      stats: { ...this.stats },
      lastActions: this.history.slice(-12),
    };
  }
}

// ---- запуск нескольких резидентов в одном процессе ----------------------------
function secondsToMs(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) : fallback;
}

function samplePlan(options = {}, count = 8) {
  const seed = hashSeed(`plan:${options.seed ?? ''}:${options.account || ''}`);
  const rng = new Rng(seed);
  const min = options.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
  const max = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const catalog = ['club-join', 'chat', 'event', 'social', 'chat', 'event', 'chat', 'social'];
  const steps = [];
  for (let i = 0; i < count; i++) {
    steps.push({ afterMs: rng.int(min, max), action: catalog[(i + rng.int(0, 2)) % catalog.length] });
  }
  return { seed, minDelayMs: min, maxDelayMs: max, steps };
}

async function runResidents(options = {}, deps = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const accounts = (options.accounts || []).map((file) => path.resolve(root, file));
  if (!accounts.length) throw new Error('resident: укажите --account accounts/… или --accounts a,b,c');
  const minutes = options.minutes === undefined ? 60 : Number(options.minutes);
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error('resident: --minutes >= 0');
  const deadline = minutes > 0 ? Date.now() + minutes * 60000 : null;
  const KNOWN_ACTIONS = new Set(['chat', 'club', 'social', 'event', 'battle']);
  let enabled = Array.isArray(options.actionsEnabled) ? options.actionsEnabled : undefined;
  if (!enabled && typeof options.actions === 'string' && options.actions.trim()) {
    enabled = options.actions
      .split(',')
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    const unknown = enabled.filter((name) => !KNOWN_ACTIONS.has(name));
    if (unknown.length) throw new Error(`resident: неизвестные действия ${unknown.join(', ')} (доступны: chat, club, social, event, battle)`);
  }
  const residents = accounts.map((account, index) => {
    const resident = new Resident({
      root,
      account,
      index,
      seed: options.seed,
      minDelayMs: secondsToMs(options.minDelay, DEFAULT_MIN_DELAY_MS / 1000),
      maxDelayMs: secondsToMs(options.maxDelay, DEFAULT_MAX_DELAY_MS / 1000),
      initialDelayMs: options.initialDelay === undefined ? undefined : Number(options.initialDelay) * 1000,
      leaveAfterMs: secondsToMs(options.leaveAfter, DEFAULT_LEAVE_AFTER_MS / 1000),
      leaveChance: options.leaveChance === undefined ? undefined : Number(options.leaveChance),
      eventCooldownMs: secondsToMs(options.eventCooldown, DEFAULT_EVENT_COOLDOWN_MS / 1000),
      inviteAcceptRate: options.inviteAcceptRate === undefined ? undefined : Number(options.inviteAcceptRate),
      theme: options.theme,
      typoRate: options.typoRate === undefined ? undefined : Number(options.typoRate),
      clubTag: options.clubTag,
      // runResidents receives raw CLI options; forward the flags Resident reads directly.
      allowForeignClubs: options.allowForeignClubs ?? options.clubAnyRegion,
      clubRequests: options.clubRequests,
      lang: options.lang,
      persistent: options.persistent,
      stateDir: options.stateDir,
      name: options.name,
      matchmake: !!options.matchmake,
      battleHook: options.battleHook,
      actionsEnabled: enabled,
      maxActions: options.maxActions === undefined ? 0 : Number(options.maxActions),
      proxyFile: options.proxyFile,
      proxyPoolFile: options.proxyPoolFile,
      battleTransport: options.battleTransport,
      deadline,
      log: options.log,
      ClientClass: deps.ClientClass,
      actions: deps.actions,
    });
    if (deps.now) resident.now = deps.now;
    return resident;
  });
  const stopAll = (reason) => residents.forEach((resident) => resident.stop(reason));
  return { residents, stopAll, deadline };
}

module.exports = {
  Resident,
  Rng,
  createRng,
  hashSeed,
  mulberry32,
  PHRASES,
  CATEGORY_WEIGHTS,
  applyTypo,
  injectTypo: applyTypo,
  composeMessage,
  homeEvents,
  candidateOfTheDay,
  isRateLimit,
  samplePlan,
  runResidents,
  INCOMING_FRIEND_RELATIONSHIP,
  DEFAULT_MIN_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_LEAVE_AFTER_MS,
  DEFAULT_EVENT_COOLDOWN_MS,
};
