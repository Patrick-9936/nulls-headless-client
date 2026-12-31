const Protocol = require('./Protocol');
const Decode = require('./Decode');
const ByteStream = require('../DataStream/ByteStream');
const { AppError, codes } = require('./Errors');
const AccountLanguage = require('./AccountLanguage');
const ClubContext = require('./ClubContext');
const Store = require('./Store');
const path = require('node:path');

// Message остаётся прежним русским текстом; добавляются только машинные поля.
const invalid = (message, details) => new AppError(codes.INVALID_ARGUMENT, message, { details });
const state = (message, details) => new AppError(codes.STATE_ERROR, message, { details });
// Отказ сервера: STATE_ERROR, но kind=server и код отказа в details.serverCode.
const refused = (message, details) => new AppError(codes.STATE_ERROR, message, { kind: 'server', details });

const commands = [
  'login',
  'create-account',
  'account-region',
  'set-region',
  'account-lang',
  'set-lang',
  'accept-friend',
  'remove-friend',
  'decline-friend',
  'friend',
  'friends',
  'friends-online',
  'spectate',
  'brawl-tv',
  'brawl-tv-channels',
  'brawl-tv-next',
  'stop-spectate',
  'create-club',
  'join-club',
  'leave-club',
  'club-info',
  'club-recommendations',
  'club-members',
  'club-online',
  'club-chat',
  'club-stream',
  'club-requests',
  'club-settings',
  'club-description',
  'club-trophies',
  'club-role',
  'club-promote',
  'club-demote',
  'club-kick',
  'club-invite',
  'club-request',
  'club-answer',
  'create-room',
  'join-room',
  'leave-room',
  'team-info',
  'chat',
  'ready',
  'unready',
  'matchmake',
  'cancel-matchmake',
  'team-mode',
  'team-map',
  'team-event',
  'team-location',
  'team-invite',
  'team-answer',
  'invite-answer',
  'accept-invite',
  'decline-invite',
  'team-request',
  'team-cancel-request',
  'team-request-answer',
  'team-cancel-invite',
  'team-kick',
  'team-advertise',
  'team-status',
  'invitations',
  'team-brawler',
  'equip-brawler',
  'buy-brawler',
  'level-up-brawler',
  'team-bot',
  'practice',
  'player-status',
  'top',
];
const sameRef = (a, b) => !!(a && b && a.class === b.class && a.index === b.index);
const same = (a, b) => !!(a && b && a.hi === b.hi && a.lo === b.lo);
// Каталог регионов и определение страны/языка клуба вынесены в lib/ClubContext.js.
const {
  REGION_CLASS,
  regionCatalog,
  resolveRegion,
  describeRef,
  regionArg,
  clubRegionInfo,
  clubCountry,
  classifyClubLanguage,
} = ClubContext;
const invalidRegion = (args = {}) => {
  const value = regionArg(args);
  if (value === null)
    throw invalid(
      'Укажите регион: код страны (KZ), индекс или 14:N. Например: --region KZ; список: node Program.js regions',
      { argument: 'region' },
    );
  return resolveRegion(value);
};
function languageFromValue(value, argument = 'lang') {
  const resolved = AccountLanguage.resolve(value);
  if (!resolved)
    throw invalid(
      `Неизвестный язык ${JSON.stringify(String(value))}. Доступны: ${AccountLanguage.codes().join(', ')}`,
      { argument, language: value },
    );
  return resolved;
}
function currentLanguage(client) {
  if (!client) return null;
  const fromConfig = AccountLanguage.resolve(client.config?.preferredLanguage);
  if (fromConfig) return fromConfig;
  const fromClient = AccountLanguage.resolve(client.language);
  if (fromClient) return fromClient;
  return AccountLanguage.fromAccount(client.account);
}
function applyAccountLanguage(client, resolved) {
  if (!client) return null;
  client.language = resolved.lang;
  client.locale = resolved.locale;
  client.config ||= {};
  client.config.locale = resolved.locale;
  client.config.preferredLanguage = resolved.preferredLanguage;
  if (client.account) AccountLanguage.apply(client.account, resolved);
  return resolved;
}
async function verifyRegion(client, region, args) {
  if (args.verify === false) return { countryVerified: false, homeCountry: null, checked: false };
  const read = () => require('./HomeRegion')(client.home)?.country || client.homeRegion?.country || null;
  let homeCountry = read();
  let checked = homeCountry === region.Name;
  let verifyError = null;
  // Переподключение перезапрашивает Home и обрывает текущую сессию; у постоянного
  // бота fleet (reconnect=true) это делаем только по явному --verify.
  const mayReconnect = args.verify === true || client.options?.reconnect !== true;
  if (!checked && mayReconnect && client.state === 'online' && typeof client.reconnect === 'function') {
    try {
      await client.reconnect();
      homeCountry = read();
      checked = homeCountry !== null;
    } catch (error) {
      verifyError = error.message;
    }
  }
  return { countryVerified: homeCountry === region.Name, homeCountry, checked, verifyError };
}
function persistAccountRegion(client, region, reference, verified) {
  if (!client.account) return;
  client.account.country = region.Name;
  client.account.region = { class: REGION_CLASS, index: region.index };
  client.account.countryVerified = verified.countryVerified === true;
  if (typeof client.save === 'function') client.save();
}
const experimental = [
  'team-brawler',
  'club-invite',
  'team-advertise',
  'practice',
  'player-status',
  'team-answer',
];
const echo = (value) => {
  const s = new ByteStream();
  s.writeRequiredString(value);
  return s.getBytes();
};

async function clubInfo(client, args) {
  const target = Protocol.target(args.clubTag || client.club || client.account.club);
  await client.request(
    'club-info',
    { clubTag: target },
    { types: [24301], check: (p) => same(Decode.club(p.type, p.payload), target) },
  );
  return client.clubInfo;
}
// ---- рекомендации клубов: проверка страны/языка через 24301 и фильтр ----------
const CLUB_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CLUB_CACHE_MAX = 1500;
function clubCacheFile(client) {
  return path.join(client?.root || path.join(__dirname, '..'), '.runtime', 'club-regions.json');
}
function readClubCache(client, ttlMs = CLUB_CACHE_TTL_MS) {
  const now = Date.now();
  let data = {};
  try {
    data = Store.read(clubCacheFile(client), {});
  } catch {
    data = {};
  }
  const entries = data && typeof data.entries === 'object' && !Array.isArray(data.entries) ? data.entries : {};
  const fresh = new Map();
  for (const [tag, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== 'object') continue;
    const at = Date.parse(entry.at || '');
    if (!Number.isFinite(at) || now - at > ttlMs) continue;
    if (!entry.country) continue;
    fresh.set(tag, { ...entry, cached: true, verified: true, languageSource: entry.languageSource || (entry.language ? 'text' : null) });
  }
  return fresh;
}
function writeClubCache(client, updates) {
  if (!updates || !updates.size) return;
  const file = clubCacheFile(client);
  let data = {};
  try {
    data = Store.read(file, {});
  } catch {
    data = {};
  }
  const entries = data && typeof data.entries === 'object' && !Array.isArray(data.entries) ? { ...data.entries } : {};
  for (const [tag, entry] of updates) entries[tag] = entry;
  const now = Date.now();
  const ordered = Object.entries(entries)
    .filter(([, entry]) => entry && Number.isFinite(Date.parse(entry.at || '')))
    .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
    .slice(0, CLUB_CACHE_MAX);
  for (const [tag, entry] of ordered) {
    if (now - Date.parse(entry.at) > CLUB_CACHE_TTL_MS * 2) delete entries[tag];
  }
  const kept = Object.fromEntries(ordered);
  try {
    Store.write(file, { version: 1, updatedAt: new Date().toISOString(), entries: kept });
  } catch {}
}
async function mapPool(items, concurrency, fn) {
  const output = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length || 1) }, worker));
  return output;
}
async function fetchClubInfoForFilter(client, club, timeout) {
  const target = Protocol.target(club.tag || { hi: club.hi, lo: club.lo });
  let captured = null;
  let result = null;
  if (typeof client.request !== 'function') throw new Error('клиент не поддерживает club-info');
  result = await client.request('club-info', { clubTag: target }, {
    types: [24301],
    timeout,
    check: (packet) => {
      try {
        const decoded = Decode.club(packet.type, packet.payload);
        if (same(decoded, target)) {
          captured = decoded;
          return true;
        }
      } catch {}
      return false;
    },
  });
  if (!captured && result && result.club && same(result.club, target)) captured = result.club;
  if (!captured && client.clubInfo && same(client.clubInfo, target)) captured = client.clubInfo;
  if (!captured) captured = { hi: target.hi, lo: target.lo, tag: club.tag || target, name: club.name || null };
  return captured;
}
async function filterRecommendations(client, rawClubs, args = {}) {
  const allRegions = args.allRegions === true || args.allRegions === 'true';
  const explicitLangRaw = args.lang !== undefined && args.lang !== null && args.lang !== '' ? args.lang : args.language;
  const explicitLang =
    explicitLangRaw !== undefined && explicitLangRaw !== null && explicitLangRaw !== ''
      ? languageFromValue(explicitLangRaw)
      : null;
  const explicitRegionRaw = regionArg(args);
  const explicitRegion = explicitRegionRaw !== null ? resolveRegion(explicitRegionRaw) : null;
  const accountCountry =
    client.homeRegion?.country || require('./HomeRegion')(client.home)?.country || client.account?.country || null;
  let targetRegion = explicitRegion;
  if (!allRegions && !targetRegion && accountCountry) {
    try {
      targetRegion = resolveRegion(accountCountry);
    } catch {}
  }
  let targetLang = explicitLang;
  if (!targetLang && !allRegions) {
    if (explicitRegion) targetLang = AccountLanguage.fromCountry(explicitRegion.region.Name);
    else {
      const stored = AccountLanguage.fromAccount(client.account);
      if (stored) targetLang = stored;
      else if (accountCountry) targetLang = AccountLanguage.resolve(client.language) || AccountLanguage.fromCountry(accountCountry);
    }
  }
  const base = {
    totalBeforeFilter: rawClubs.length,
    filteredOut: 0,
    country: targetRegion?.region?.Name || null,
    region: targetRegion?.reference || null,
    language: targetLang?.lang || null,
    locale: targetLang?.locale || null,
  };
  if (!targetRegion && !targetLang) {
    return {
      clubs: rawClubs,
      ...base,
      verifiedCount: 0,
      unknownRegion: rawClubs.length,
      unknownLanguage: rawClubs.length,
    };
  }
  if (args.verifyRegion === false) {
    return {
      clubs: rawClubs,
      ...base,
      verified: false,
      verifiedCount: 0,
      unknownRegion: rawClubs.length,
      unknownLanguage: rawClubs.length,
      warning:
        'Проверка страны/языка клубов отключена (--no-verify-region); 24304 не содержит региона клуба — ' +
        'фильтр не применён',
    };
  }
  const timeoutRaw = Number(args.clubInfoTimeout ?? args.timeout ?? 8000);
  const timeout = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.min(Math.round(timeoutRaw), 12000) : 8000;
  const useCache = args.cache !== false;
  const cache = useCache ? readClubCache(client, Number(args.cacheTtlMs) > 0 ? Number(args.cacheTtlMs) : CLUB_CACHE_TTL_MS) : new Map();
  const updates = new Map();
  const metadata = await mapPool(rawClubs, Number(args.concurrency) > 0 ? Number(args.concurrency) : 4, async (club) => {
    const tag = club.tag || (club.hi != null && club.lo != null ? require('../utils/TagCodec').logicLongToTag(club.hi, club.lo) : null);
    const cached = tag ? cache.get(tag) : null;
    if (cached) {
      return {
        country: cached.country || null,
        language: cached.language || null,
        languageSource: cached.languageSource || null,
        type: cached.type ?? null,
        verified: true,
        cached: true,
      };
    }
    try {
      const info = await fetchClubInfoForFilter(client, club, timeout);
      const regionInfo = clubRegionInfo(info);
      const country = regionInfo?.region?.Name || null;
      const merged = { ...info, secondaryName: info.secondaryName || country || '', country };
      const langInfo = classifyClubLanguage(merged);
      const meta = {
        country,
        language: langInfo.lang || null,
        languageSource: langInfo.source || null,
        type: Number.isInteger(info.type) ? info.type : null,
        name: info.name || club.name || null,
        verified: info.complete !== false,
      };
      if (useCache && tag && country)
        updates.set(tag, {
          country,
          language: meta.language,
          languageSource: meta.languageSource,
          type: meta.type,
          name: meta.name,
          at: new Date().toISOString(),
        });
      return meta;
    } catch (error) {
      const fallback = classifyClubLanguage(club);
      return {
        country: null,
        language: fallback.lang || null,
        languageSource: fallback.source || null,
        type: null,
        verified: false,
        error: error.message,
      };
    }
  });
  if (useCache) writeClubCache(client, updates);
  const enriched = rawClubs.map((club, index) => {
    const meta = metadata[index] || {};
    let language = meta.language || null;
    let languageSource = meta.languageSource || null;
    if (!language && meta.country) {
      const fallback = AccountLanguage.fromCountry(meta.country);
      if (fallback) {
        language = fallback.lang;
        languageSource = 'country';
      }
    }
    const item = {
      ...club,
      country: meta.country || null,
      language,
      languageSource,
      regionVerified: !!meta.country,
      verified: !!meta.verified,
      verifiedType: meta.type ?? null,
    };
    if (meta.cached) item.cached = true;
    return item;
  });
  const byCountry = {};
  const byLanguage = {};
  for (const club of enriched) {
    const countryKey = club.country || 'unknown';
    const languageKey = club.language || 'unknown';
    byCountry[countryKey] = (byCountry[countryKey] || 0) + 1;
    byLanguage[languageKey] = (byLanguage[languageKey] || 0) + 1;
  }
  let filteredByRegion = 0;
  let filteredByLanguage = 0;
  const clubs = enriched.filter((club) => {
    if (targetRegion && club.country !== targetRegion.region.Name) {
      filteredByRegion++;
      return false;
    }
    if (targetLang && club.language && club.language !== targetLang.lang) {
      filteredByLanguage++;
      return false;
    }
    return true;
  });
  const result = {
    clubs,
    ...base,
    filteredOut: filteredByRegion + filteredByLanguage,
    filteredByRegion,
    filteredByLanguage,
    verifiedCount: metadata.filter((meta) => meta.verified).length,
    cachedCount: metadata.filter((meta) => meta.cached).length,
    unknownRegion: enriched.filter((club) => !club.country).length,
    unknownLanguage: enriched.filter((club) => !club.language).length,
    counts: { total: enriched.length, byCountry, byLanguage },
  };
  if (!clubs.length)
    result.note =
      `В выданном сервером списке (${rawClubs.length}) нет клубов для страны/языка ` +
      `${base.country || '—'}/${base.language || '—'}; --all-regions покажет исходный список`;
  return result;
}

async function execute(client, command, args = {}) {
  if (!commands.includes(command)) throw invalid(`Неизвестная команда ${command}`, { command });
  if (experimental.includes(command) && !args.experimental)
    throw invalid('Формат пакета восстановлен, результат не проверен; для этой команды требуется --experimental', {
      command,
      argument: 'experimental',
    });
  if (command === 'set-region') return { ...(await execute(client, 'account-region', args)), command: 'set-region' };
  if (command === 'set-lang') return { ...(await execute(client, 'account-lang', args)), command: 'set-lang' };
  if (command === 'brawl-tv') return require('./BrawlTV').start(client, args);
  if (command === 'brawl-tv-channels') return require('./BrawlTV').getChannels(client, args);
  if (command === 'brawl-tv-next') return require('./BrawlTV').getNext(client, args);
  if (command === 'spectate')
    return require('./Spectate').run(client, {
      ...args,
      brawlTv: !!(args.brawlTv ?? args.afterDeath),
      mode: 'spectate',
    });
  if (command === 'club-recommendations') {
    let clubs;
    const result = await client.request(command, args, {
      types: [24304],
      errors: [24320, 24332],
      timeout: args.timeout,
      check: (packet) => {
        clubs = Decode.recommendedClubs(packet.payload);
        return true;
      },
    });
    const filtered = await filterRecommendations(client, clubs, args);
    return { ...result, source: 'server-recommendations', ...filtered };
  }
  if (['create-account', 'login'].includes(command) && regionArg(args) !== null) {
    const region = await execute(client, 'account-region', { ...args });
    return { ...region, command, confirmed: true, account: publicAccount(client) };
  }
  if (command === 'create-club' && regionArg(args) === null) {
    // Default to the account's own country, not a hard-coded KZ (14:125).
    const country = client.homeRegion?.country || client.account?.country;
    if (country) args = { ...args, region: country };
  } else if (command === 'create-club' && args.region === undefined) {
    args = { ...args, region: regionArg(args) };
  }
  if (['login', 'create-account'].includes(command)) {
    const lang = currentLanguage(client) || AccountLanguage.fromAccount(client.account);
    return {
      confirmed: true,
      account: publicAccount(client),
      ...(lang ? { language: lang.lang, locale: lang.locale, preferredLanguage: lang.preferredLanguage } : {}),
    };
  }
  if (command === 'decline-friend') return { ...(await execute(client, 'remove-friend', args)), command };
  if (['accept-invite', 'decline-invite'].includes(command))
    return { ...(await execute(client, 'invite-answer', { ...args, accept: command === 'accept-invite' })), command };
  if (['club-stream', 'club-requests'].includes(command)) {
    if (args.refresh) await client.reconnect();
    if (!client.clubStreamReady)
      await client.wait([24311], () => client.clubStreamReady, [], args.timeout || 10000).promise;
    if (client.clubStreamError)
      throw AppError.wrap(client.clubStreamError, codes.STATE_ERROR, {
        details: { command, reason: 'stream-unparsed' },
      });
    return {
      confirmed: true,
      entries: (client.clubStream || []).filter((e) => command !== 'club-requests' || (e.type === 3 && e.state === 1)),
    };
  }
  if (command === 'club-request') {
    Protocol.text(args.text, 'text');
    const club = Protocol.target(args.clubTag);
    const owner = [...(client.peers?.values() || [])].find((peer) => same(peer.club, club));
    const existing = owner?.clubStream?.findLast(
      (e) => e.type === 3 && e.state === 1 && same(e.player, client.account),
    );
    if (existing) return { command, confirmed: true, alreadyPending: true, entry: existing };
    const wait = owner?.wait(
      [24312],
      () =>
        owner.clubStream?.some(
          (e) => e.type === 3 && e.state === 1 && same(e.player, client.account) && e.text === args.text,
        ),
      [],
      args.timeout || 10000,
    );
    let response;
    try {
      response = await client.request(command, args, { types: [24333], errors: [24332], timeout: args.timeout });
      const code = client.clubResponse?.code;
      if (code === 52) {
        wait?.cancel(state('Заявка уже существует', { command, serverCode: code }));
        return {
          command,
          confirmed: false,
          alreadyPending: true,
          response: response.response,
          code,
          note: 'Сервер сообщает существующую заявку. Её текст проверяется владельцем через club-requests',
        };
      }
      if (code !== 50)
        throw refused(`Сервер не подтвердил отправку заявки: ${code}`, { command, serverCode: code ?? null });
      if (wait) await wait.promise;
    } catch (error) {
      wait?.cancel(error);
      throw error;
    }
    return {
      ...response,
      stage: 'pending',
      textVerified: !!wait,
      entry: owner?.clubStream?.findLast((e) => e.type === 3 && same(e.player, client.account) && e.text === args.text),
      note: wait
        ? undefined
        : 'Сервер подтвердил отправку заявки кодом 50. Текст и ID записи доступны владельцу через club-requests',
    };
  }
  if (command === 'club-answer') {
    await execute(client, 'club-stream', args);
    const who = args.tag ? Protocol.target(args.tag) : null;
    const id =
      typeof args.entryId === 'string'
        ? (() => {
            const [hi, lo] = args.entryId.split(':').map(Number);
            return { hi, lo };
          })()
        : args.entryId;
    const entry = client.clubStream.findLast(
      (e) => e.type === 3 && e.state === 1 && (id ? same(e.entryId, id) : same(e.player, who)),
    );
    if (!entry) throw state('Нет ожидающей заявки: укажите --tag игрока или --entry-id hi:lo', { command });
    const result = await client.request(
      command,
      { ...args, entryId: entry.entryId },
      {
        types: [24312],
        timeout: args.timeout,
        check: () => client.clubStream.some((e) => same(e.entryId, entry.entryId) && e.state === (args.accept ? 2 : 3)),
      },
    );
    if (args.accept && !(await clubInfo(client, {})).members?.some((m) => same(m, entry.player)))
      throw state('Заявка одобрена, но членство игрока пока не подтверждено', { command });
    return { ...result, entry: client.clubStream.find((e) => same(e.entryId, entry.entryId)) };
  }
  if (command === 'account-region') {
    const { region, reference } = invalidRegion(args);
    const previousCountry =
      client.homeRegion?.country || require('./HomeRegion')(client.home)?.country || client.account?.country || null;
    let previousLang = currentLanguage(client) || AccountLanguage.fromAccount(client.account);
    const requestedLangRaw =
      args.lang !== undefined && args.lang !== null && args.lang !== '' ? args.lang : args.language;
    const requestedLang =
      requestedLangRaw !== undefined && requestedLangRaw !== null && requestedLangRaw !== ''
        ? languageFromValue(requestedLangRaw)
        : null;
    const result = await client.request(command, { region: reference }, { types: [24178], timeout: args.timeout });
    const answer = client.regionResult;
    if (!answer) throw state('Сервер не прислал результат смены региона (24178)', { command, packet: 24178 });
    if (answer.code !== 0)
      throw refused(`Сервер не подтвердил регион ${region.Name}: код ${answer.code}`, {
        command,
        serverCode: answer.code,
        region: region.Name,
      });
    if (!sameRef(answer.region, reference))
      throw refused(
        `Сервер не подтвердил регион ${region.Name}: пришёл ${describeRef(answer.region)} вместо ${describeRef(reference)}`,
        { command, serverCode: answer.code, expected: describeRef(reference), actual: describeRef(answer.region) },
      );
    if (requestedLang) {
      applyAccountLanguage(client, requestedLang);
      // Сохраняем язык до переподключения: _startOpen перечитывает файл аккаунта,
      // и без записи новый Login locale/account.lang потерялся бы после reconnect.
      if (typeof client.save === 'function') client.save();
    }
    const verified = await verifyRegion(client, region, args);
    if (verified.checked && !verified.countryVerified)
      throw refused(`Сервер принял ${region.Name} (24178/0), но страна в Home осталась ${verified.homeCountry}`, {
        command,
        serverCode: 0,
        expected: region.Name,
        actual: verified.homeCountry,
      });
    persistAccountRegion(client, region, reference, verified);
    const lang = currentLanguage(client) || AccountLanguage.fromAccount(client.account);
    const uncheckedNote = `Код 24178/0 получен; Home не перезапрашивался (--no-verify или постоянный бот fleet)${
      verified.verifyError ? `: ${verified.verifyError}` : ''
    }`;
    return {
      ...result,
      confirmed: true,
      previousCountry,
      regionChanged: previousCountry !== region.Name,
      country: region.Name,
      displayName: region.DisplayName,
      region: reference,
      countryVerified: verified.countryVerified,
      homeCountry: verified.homeCountry,
      language: lang?.lang || null,
      locale: lang?.locale || null,
      preferredLanguage: lang?.preferredLanguage || null,
      languageChanged: requestedLang
        ? (previousLang?.lang === requestedLang.lang && client.previousLanguage !== undefined
            ? client.previousLanguage
            : previousLang?.lang) !== requestedLang.lang
        : false,
      account: publicAccount(client),
      note: verified.checked ? undefined : uncheckedNote,
    };
  }
  if (command === 'account-lang') {
    const requestedRaw =
      args.lang !== undefined && args.lang !== null && args.lang !== ''
        ? args.lang
        : args.language !== undefined && args.language !== null && args.language !== ''
          ? args.language
          : null;
    if (requestedRaw === null)
      throw invalid(
        `Укажите язык: --lang tr (доступны: ${AccountLanguage.codes().join(', ')})`,
        { command, argument: 'lang' },
      );
    const resolved = languageFromValue(requestedRaw);
    const current = currentLanguage(client) || AccountLanguage.fromAccount(client.account);
    const alreadyApplied =
      current?.lang === resolved.lang &&
      (!client.account || client.account.lang === resolved.lang) &&
      client.config?.locale === resolved.locale;
    let previousLang = current;
    if (alreadyApplied && client.previousLanguage !== undefined)
      previousLang = AccountLanguage.resolve(client.previousLanguage);
    applyAccountLanguage(client, resolved);
    const persist = !alreadyApplied || client.account?.lang !== resolved.lang;
    if (persist && typeof client.save === 'function') client.save();
    let reconnected = false;
    let verifyError = null;
    if (!alreadyApplied && args.verify !== false && client.state === 'online' && typeof client.reconnect === 'function') {
      try {
        await client.reconnect();
        reconnected = true;
      } catch (error) {
        verifyError = error.message;
      }
    }
    return {
      confirmed: true,
      languageChanged: previousLang?.lang !== resolved.lang,
      previousLanguage: previousLang?.lang || null,
      language: resolved.lang,
      locale: resolved.locale,
      preferredLanguage: resolved.preferredLanguage,
      name: resolved.name,
      reconnected,
      account: publicAccount(client),
      note:
        alreadyApplied
          ? 'Язык уже применён в текущей сессии и сохранён в аккаунте'
          : args.verify === false
            ? 'Язык сохранён в аккаунт; переподключение отключено (--no-verify), новый Login locale применится при следующем входе'
            : verifyError
              ? `Язык сохранён в аккаунт, но переподключение не удалось: ${verifyError}`
              : !reconnected
                ? 'Язык сохранён в аккаунт; клиент не онлайн — новый Login locale применится при следующем входе'
                : undefined,
    };
  }
  if (['team-request', 'team-cancel-request', 'team-request-answer'].includes(command)) {
    const requester = command === 'team-request-answer' ? Protocol.target(args.tag) : client.account;
    const owner =
      command === 'team-request-answer'
        ? client
        : [...(client.peers?.values() || [])].find(
            (p) =>
              (args.tag || client.requestOwner) && same(p.account, Protocol.target(args.tag || client.requestOwner)),
          );
    const present = () => owner.team?.requests?.some((r) => same(r.player, requester));
    if (command === 'team-request' && owner) {
      const wait = owner.wait([24124], present, [], args.timeout || 10000);
      const packet = Protocol.encode(command, args);
      client.messaging.send(packet.id, packet.payload, packet.version);
      await wait.promise;
      client.requestOwner = owner.account;
      return { command, confirmed: true, request: owner.team.requests.find((r) => same(r.player, requester)) };
    }
    if (command === 'team-cancel-request' && owner) {
      if (!present()) throw state('Нет ожидающей заявки в лобби', { command });
      const wait = owner.wait([24124], () => !present(), [], args.timeout || 10000);
      const packet = Protocol.encode(command, args);
      client.messaging.send(packet.id, packet.payload, packet.version);
      await wait.promise;
      client.requestOwner = null;
      return { command, confirmed: true, cancelled: true };
    }
    if (command !== 'team-request-answer' && !owner) {
      const packet = Protocol.encode(command, args);
      await new Promise((resolve, reject) =>
        client.messaging.send(packet.id, packet.payload, packet.version, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
      if (command === 'team-request') client.requestOwner = Protocol.target(args.tag);
      return {
        command,
        confirmed: false,
        note: 'Отправлено. Подтверждение появления/удаления заявки доступно владельцу лобби; fleet проверяет его через второго онлайн-бота',
      };
    }
    if (command === 'team-request-answer') {
      if (!present()) throw state('Нет ожидающей заявки от игрока', { command });
      const result = await client.request(command, args, {
        types: [24124],
        errors: [24129],
        timeout: args.timeout,
        check: () => !present() && (!args.accept || client.team.members?.some((m) => same(m, requester))),
      });
      return { ...result, accepted: !!args.accept, team: client.team };
    }
  }
  if (command === 'team-invite') {
    if (!client.team?.members) throw state('Сначала создайте лобби', { command });
    const who = Protocol.target(args.tag);
    await execute(client, 'friends');
    let allowed = client.friends.some((friend) => same(friend, who) && friend.relationship === 4);
    if (!allowed && client.club) allowed = (await clubInfo(client, {})).members?.some((member) => same(member, who));
    if (!allowed) throw state('Игрок должен принять дружбу или состоять в вашем клубе', { command });
    const receiver = [...(client.peers?.values() || [])].find((peer) => same(peer.account, who));
    const incoming = receiver?.wait(
      [24589],
      () => receiver.invitations?.some((inv) => same(inv.team, client.team)),
      [],
      args.timeout || 10000,
    );
    let result;
    try {
      result = await client.request(command, args, {
        types: [24124],
        errors: [24129],
        timeout: args.timeout,
        check: () =>
          client.team?.pendingInvites?.some((invite) => same(invite.player, who)) ||
          client.team?.members?.some((member) => same(member, who)),
      });
      if (incoming) await incoming.promise;
    } catch (error) {
      incoming?.cancel(error);
      throw error;
    }
    return { ...result, delivered: !!incoming, stage: 'invited', team: client.team };
  }
  if (command === 'team-cancel-invite') {
    const who = Protocol.target(args.tag);
    if (!client.team?.pendingInvites?.some((inv) => same(inv.player, who)))
      throw state('Нет ожидающего приглашения этому игроку', { command });
    const result = await client.request(command, args, {
      types: [24124],
      errors: [24129],
      timeout: args.timeout,
      check: () => !client.team?.pendingInvites?.some((inv) => same(inv.player, who)),
    });
    return { ...result, cancelled: true, team: client.team };
  }
  if (command === 'invite-answer') {
    const incoming = (client.invitations || [])
      .slice()
      .reverse()
      .find((inv) => inv.team && (!args.tag || same(inv.inviter, Protocol.target(args.tag))));
    const team = args.team || (args.code ? require('../utils/TeamCode').decode(args.code) : incoming?.team);
    if (!team) throw invalid('Нет входящего приглашения; укажите --code из приглашения', { command, argument: 'code' });
    if (args.accept) {
      const result = await client.request(
        command,
        { ...args, team },
        { types: [24124], errors: [24129], timeout: args.timeout, check: () => same(client.team, team) },
      );
      client.invitations = client.invitations.filter((inv) => !same(inv.team, team));
      return { ...result, team: client.team };
    }
    const owner = [...(client.peers?.values() || [])].find(
      (peer) => same(peer.team, team) && peer.team?.pendingInvites?.some((inv) => same(inv.player, client.account)),
    );
    const waiter = owner?.wait(
      [24124],
      () => same(owner.team, team) && !owner.team.pendingInvites?.some((inv) => same(inv.player, client.account)),
      [],
      args.timeout || 10000,
    );
    const packet = Protocol.encode(command, { ...args, team });
    client.messaging.send(packet.id, packet.payload, packet.version);
    if (waiter) await waiter.promise;
    client.invitations = client.invitations.filter((inv) => !same(inv.team, team));
    return {
      command,
      confirmed: !!waiter,
      stage: 'declined',
      note: waiter ? undefined : 'Отказ отправлен; подтверждение удаления заявки доступно на стороне владельца лобби',
    };
  }
  if (['team-mode', 'team-map'].includes(command)) {
    const maps = Store.read(require('node:path').join(client.root, 'data/maps.json'), []);
    if (!Array.isArray(maps) || !maps.length)
      throw state('Каталог карт data/maps.json пуст или не прочитан; восстановите файл из репозитория', { command });
    if (!args.mode && !args.map && args.location === undefined)
      throw invalid(
        'Укажите режим (--mode BrawlBall), карту (--map Wanted7) или ссылку (--location 15:5). ' +
          'Список режимов и карт: node Program.js modes',
        { command, arguments: ['mode', 'map', 'location'] },
      );
    const lower = (v) => String(v).toLowerCase();
    const modes = [...new Set(maps.map((m) => m.mode))];
    let map = null;
    if (args.location !== undefined && args.location !== null && args.location !== '') {
      const index = Number(
        typeof args.location === 'object' && args.location ? args.location.index : String(args.location).split(':').pop(),
      );
      map = maps.find((m) => m.index === index);
      if (!map)
        throw invalid(`Карта ${JSON.stringify(args.location)} не найдена в data/maps.json; укажите --location 15:N из node Program.js modes`, {
          command,
          argument: 'location',
          location: args.location,
        });
    } else {
      if (args.mode && !modes.some((m) => lower(m) === lower(args.mode)))
        throw invalid(`Неизвестный режим ${JSON.stringify(args.mode)}. Доступны: ${modes.join(', ')}`, {
          command,
          argument: 'mode',
          mode: args.mode,
        });
      const candidates = maps.filter(
        (m) => (!args.mode || lower(m.mode) === lower(args.mode)) && (!args.map || lower(m.name) === lower(args.map)),
      );
      map = candidates[0];
      if (!map) {
        const names = maps.map((m) => m.name);
        const similar = names.filter((n) => args.map && lower(n).includes(lower(args.map))).slice(0, 8);
        const inMode = args.mode ? maps.filter((m) => lower(m.mode) === lower(args.mode)).slice(0, 8) : [];
        throw invalid(
          `Карта ${JSON.stringify(args.map ?? '')} не найдена${args.mode ? ` в режиме ${args.mode}` : ''}. ` +
            (similar.length
              ? `Похожие: ${similar.join(', ')}. `
              : inMode.length
                ? `Примеры карт режима ${args.mode}: ${inMode.map((m) => m.name).join(', ')}. `
                : '') +
            'Полный каталог: node Program.js modes',
          { command, argument: 'map', map: args.map ?? null, mode: args.mode ?? null },
        );
      }
    }
    if (args.mode && lower(map.mode) !== lower(args.mode))
      throw invalid(
        `Карта ${map.name} (${map.reference}) относится к режиму ${map.mode}, а не ${args.mode}. ` +
          'Уберите --mode или выберите карту этого режима через --mode ' + args.mode,
        { command, argument: 'map', map: map.name, mapMode: map.mode, mode: args.mode },
      );
    const result = await execute(client, 'team-location', { ...args, location: map.reference });
    return { ...result, command, map };
  }
  if (command === 'stop-spectate') {
    if (!client.battle) throw state('Нет подтверждённого наблюдения/боя в этой сессии', { command });
    const packet = Protocol.encode(command, args);
    client.messaging.send(packet.id, packet.payload, packet.version);
    await client.reconnect();
    client.battle = null;
    return { confirmed: true, method: 'stop-request-and-reconnect', account: publicAccount(client) };
  }
  if (['ready', 'matchmake'].includes(command) && client.team?.type === 0 && client.team.members) {
    const fighters = client.team.members.map((m) => m.brawler?.index).filter((n) => n !== undefined);
    if (new Set(fighters).size !== fighters.length)
      throw refused('Обычный подбор требует разных бойцов у участников команды (ошибка сервера 17)', {
        command,
        serverCode: 17,
      });
  }
  if (command === 'invitations') return { confirmed: true, invitations: client.invitations || [] };
  if (command === 'team-info') {
    if (!client.team) throw state('Сервер ещё не сообщил состояние команды', { command });
    return { confirmed: true, team: client.team };
  }
  if (['club-info', 'club-members', 'club-online'].includes(command)) {
    const club = await clubInfo(client, args);
    if (command === 'club-members') {
      if (!club.members) throw state(club.parseWarning || 'Ответ не содержит список участников', { command });
      return { confirmed: true, members: club.members };
    }
    if (command === 'club-online')
      return {
        confirmed: true,
        club,
        online: client.clubOnline || null,
        note: client.clubOnline
          ? undefined
          : 'Сервер не прислал данные присутствия; наличие участника не означает онлайн',
      };
    return { confirmed: true, club };
  }
  if (['club-settings', 'club-description', 'club-trophies'].includes(command)) {
    const current = await clubInfo(client, args);
    if (!current.complete || current.description === undefined)
      throw state('Не удалось прочитать настройки; изменение отменено', { command });
    if (!same(current, client.club)) throw state('Изменять можно только свой клуб', { command });
    const settings = { ...current };
    for (const key of ['description', 'badge', 'type', 'requiredTrophies', 'familyFriendly'])
      if (args[key] !== undefined) settings[key] = args[key];
    settings.type = Protocol.integer(settings.type, 'club-type', 1, 3);
    settings.requiredTrophies = Protocol.integer(settings.requiredTrophies, 'required-trophies', 0, 1000000);
    let requestedRegion = null;
    if (regionArg(args) !== null) {
      requestedRegion = resolveRegion(regionArg(args));
      settings.region = requestedRegion.reference;
    } else {
      const catalog = require('../data/regions.json');
      const accountCountry = client.homeRegion?.country || client.account?.country;
      settings.region ||=
        catalog.find((r) => r.Name === current.secondaryName)?.reference ||
        (accountCountry && catalog.find((r) => r.Name === accountCountry)?.reference) ||
        client.clubSettingsRegion ||
        client.config?.defaultClubRegion || { class: 14, index: 125 };
    }
    const ref = (value, cls) =>
      typeof value === 'object' ? value : { class: cls, index: Number(String(value).split(':').pop()) };
    settings.badge = ref(settings.badge, 8);
    settings.region = ref(settings.region, 14);
    const catalog = require('../data/regions.json');
    const regionEntry = catalog.find((r) => r.index === settings.region.index);
    const country = regionEntry?.Name;
    const displayName = regionEntry?.DisplayName;
    const regionMatches = () =>
      sameRef(settings.region, client.clubInfo.region) ||
      (!!country &&
        (client.clubInfo.secondaryName === country || client.clubInfo.secondaryName === displayName));
    const fieldsMatch = () =>
      ['description', 'type', 'requiredTrophies', 'familyFriendly'].every(
        (key) => settings[key] === client.clubInfo[key],
      ) && sameRef(settings.badge, client.clubInfo.badge);
    const matches = () => fieldsMatch() && regionMatches();
    const message = Protocol.encode('club-settings', { settings });
    client.messaging.send(message.id, message.payload, message.version);
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await clubInfo(client, { clubTag: current });
      if (matches()) break;
    }
    for (const key of ['description', 'type', 'requiredTrophies', 'familyFriendly']) {
      if (settings[key] !== client.clubInfo[key])
        throw refused(`Сервер не подтвердил настройку ${key}`, { command, field: key });
    }
    if (!sameRef(settings.badge, client.clubInfo.badge))
      throw refused('Сервер не подтвердил эмблему клуба', { command, field: 'badge' });
    const regionApplied = regionMatches();
    if (!regionApplied && !requestedRegion)
      throw refused('Сервер не подтвердил регион клуба', { command, field: 'region' });
    client.clubSettingsRegion = settings.region;
    const out = {
      confirmed: true,
      region: regionApplied ? settings.region : client.clubInfo.region || null,
      requestedRegion: settings.region,
      regionApplied,
      country: regionEntry?.Name || null,
      secondaryName: client.clubInfo.secondaryName || null,
      club: client.clubInfo,
    };
    if (!regionApplied) {
      out.warning =
        `Сервер не отразил регион клуба в 24301 (region: ${describeRef(client.clubInfo.region)}, ` +
        `secondaryName: ${client.clubInfo.secondaryName || '—'}). 14316 регион не применяет — ` +
        `задавайте его при создании клуба: create-club --region ${requestedRegion.region.Name}`;
    }
    return out;
  }
  if (['club-promote', 'club-demote', 'club-role'].includes(command)) {
    const current = await clubInfo(client, args);
    const who = Protocol.target(args.tag);
    const member = current.members?.find((m) => same(m, who));
    if (!member) throw state('Участник не найден в ответе клуба', { command });
    const order = [1, 3, 4, 2];
    const role =
      command === 'club-role'
        ? (Protocol.roles[args.role] ?? Number(args.role))
        : order[order.indexOf(member.role) + (command === 'club-promote' ? 1 : -1)];
    if (!role) throw state('Участник уже имеет крайнюю роль', { command });
    if (role === 2 && args.role !== 'president' && Number(args.role) !== 2)
      throw invalid('Передача президентства требует явного --role president', { command, argument: 'role' });
    const message = Protocol.encode('club-role', { ...args, role });
    client.messaging.send(message.id, message.payload, message.version);
    await clubInfo(client, { clubTag: current });
    const changed = client.clubInfo.members?.find((m) => same(m, who));
    if (changed?.role !== role) throw refused('Сервер не подтвердил изменение роли', { command });
    return { confirmed: true, member: changed };
  }
  if (['friend', 'accept-friend', 'remove-friend'].includes(command)) {
    const who = Protocol.target(args.tag);
    const result = await client.request(command, args, {
      types: [20106],
      errors: [20112],
      check: (p) => {
        const s = Decode.stream(p.payload);
        s.readBoolean();
        const matches = same(s.readLong(), who);
        return matches && (command !== 'accept-friend' || Decode.friendUpdate(p.payload).friend.relationship === 4);
      },
    });
    if (command === 'remove-friend') {
      await client.request('friends', {}, { types: [20105] });
      if (client.friends?.some((f) => same(f, who)))
        throw refused('Серверный список всё ещё содержит друга', { command });
      return { ...result, removed: who };
    }
    const friend = client.friends?.find((f) => same(f, who));
    if (command === 'accept-friend' && friend?.relationship !== 4)
      throw refused('Принятие заявки не подтверждено состоянием дружбы', { command });
    if (command === 'remove-friend' && friend) throw refused('Друг всё ещё присутствует в ответе сервера', { command });
    return {
      ...result,
      friend,
      note: command === 'friend' ? 'Запись игрока обновлена; принятие заявки проверяется отдельно' : undefined,
    };
  }
  if (['friends', 'friends-online'].includes(command)) {
    await client.request('friends', args, { types: [20105] });
    if (!client.friends)
      throw AppError.wrap(client.friendParseError || 'Список друзей не разобран', codes.STATE_ERROR, {
        details: { command },
      });
    return {
      confirmed: true,
      friends: command === 'friends-online' ? client.friends.filter((f) => f.online === true) : client.friends,
      unknownPresence: client.friends.filter((f) => f.online === undefined).length,
    };
  }
  if (command === 'player-status') {
    const observer = [...(client.peers?.values() || [])].find((peer) =>
      peer.friends?.some((f) => same(f, client.account) && f.relationship === 4),
    );
    if (!observer) throw state('Проверка статуса требует онлайн-друга в том же fleet', { command });
    const wait = observer.wait(
      [24555],
      (p) => {
        const value = Decode.friendPresence(p.payload);
        return same(value, client.account) && value.status === Number(args.status);
      },
      [],
      args.timeout || 10000,
    );
    const packet = Protocol.encode(command, args);
    client.messaging.send(packet.id, packet.payload, packet.version);
    await wait.promise;
    return { command, confirmed: true, presence: observer.friendPresence.get(publicAccount(client).tag) };
  }
  if (command === 'team-bot') {
    const slot = Protocol.integer(args.slot, 'slot', 0, 9);
    if (client.team?.type !== 1 || slot >= client.team.maxMembers)
      throw state('Встроенные боты доступны в пустых слотах дружеского лобби', { command });
  }
  // Выбор бойца: LogicSelectCharacterCommand (525) внутри EndClientTurn 14102 v9.
  // Сервер применяет 525 только вне команды (в лобби 14354/14375 не меняют
  // members[own].brawler), поэтому команда сама выходит из комнаты, шлёт 525
  // и возвращается по --code (или прежнему коду команды), затем проверяет TeamData.
  if (command === 'equip-brawler' || command === 'select-brawler') {
    const target = Protocol.brawlerIndex(args.brawler);
    const previous = client.team?.code || null;
    const code = args.code ? String(args.code).replace(/^#/, '').toUpperCase() : previous;
    if (client.team) {
      const leave = Protocol.encode('leave-room', {});
      client.messaging.send(leave.id, leave.payload, leave.version);
      for (let i = 0; i < 40 && client.team; i++) await new Promise((r) => setTimeout(r, 100));
      if (client.team)
        throw state(
          `Не удалось выйти из комнаты ${client.team.code || '—'} за 4 с (24125 не пришёл); выбор бойца отменён. ` +
            'Повторите позже или отправьте leave-room вручную.',
          { command, code: client.team.code || null },
        );
    }
    const select = Protocol.encode('equip-brawler', { brawler: target, loadout: Number(args.loadout ?? 0) });
    client.messaging.send(select.id, select.payload, select.version);
    await new Promise((r) => setTimeout(r, 1600));
    if (code) {
      try {
        await execute(client, 'join-room', { ...args, code, timeout: args.timeout || 12000 });
      } catch (e) {
        throw state(`Не удалось вернуться в комнату ${code} после выбора бойца: ${e.message}`, { command, code });
      }
    }
    const ownMember = (client.team?.members || []).find((m) => same(m, client.account));
    if (!ownMember || ownMember.brawler?.index !== target) {
      throw state(
        `Сервер не подтвердил выбор бойца 16:${target}` +
          (ownMember ? ` (в TeamData 16:${ownMember.brawler?.index ?? '—'})` : ' (нет TeamData — укажите --code)'),
        { command, expected: target, actual: ownMember?.brawler ?? null },
      );
    }
    return { command: 'equip-brawler', confirmed: true, brawler: ownMember.brawler, team: client.team };
  }
  // Покупка бойца (560) и прокачка (520) внутри EndClientTurn 14102 v9. Формат
  // восстановлен из libg v70.877: DataReference(16,index) [+ bool для 520].
  // Сервер не шлёт отдельного "success" пакета: подтверждением служит обновление
  // состояния (24101/24124/24125) в пределах таймаута, ошибка приходит как 24129.
  if (command === 'buy-brawler' || command === 'level-up-brawler') {
    const target = Protocol.brawlerIndex(args.brawler);
    const label = command === 'buy-brawler' ? '560 LogicPurchaseBrawler' : '520 LogicLevelUp';
    const message = Protocol.encode(command, { ...args, brawler: target });
    const timeout = Number(args.timeout) > 0 ? Math.min(Number(args.timeout), 30000) : 2500;
    const wait = client.wait([24129, 24101, 24124, 24125], () => true, [24129], timeout);
    client.messaging.send(message.id, message.payload, message.version);
    let response = null;
    try {
      response = (await wait.promise).type;
    } catch (error) {
      if (error?.code !== codes.TIMEOUT) throw error;
    }
    return {
      command,
      confirmed: !!response,
      sent: true,
      packet: message.id,
      innerCommand: command === 'buy-brawler' ? 560 : 520,
      brawler: { class: 16, index: target },
      response,
      note: response
        ? `${label} отправлена для 16:${target}; сервер прислал ${response} за ${timeout} мс. ` +
          'Проверить бойца можно через team-brawler/equip-brawler (24124) или профиль.'
        : `${label} отправлена для 16:${target}, но за ${timeout} мс не пришло 24101/24124/24125/24129 — ` +
          'результат не подтверждён (увеличьте --timeout или проверьте бойца в лобби через team-brawler).',
    };
  }
  // Matchmaking ready (14355) only works inside a team: without one the server
  // silently ignores the request (no 20405/20559). Create a normal (type 0)
  // room automatically for solo matchmaking.
  if (command === 'matchmake' && !client.team?.members?.length) {
    await execute(client, 'create-room', {
      ...args,
      type: args.roomType ?? 0,
      timeout: args.timeout,
    });
  }
  const expected = {
    'create-club': [24399],
    'join-club': [24399],
    'leave-club': [24399],
    'club-stream': [24311],
    'club-chat': [24312, 24311],
    'club-kick': [24309],
    'club-invite': [24322],
    'club-request': [24319],
    'club-answer': [24312, 24399],
    'create-room': [24124],
    'join-room': [24124],
    'leave-room': [24125],
    chat: [24131],
    'cancel-matchmake': [20406, 24101],
    'team-brawler': [24124],
    ready: [24124],
    unready: [24124],
    matchmake: [20405, 20559, 24112],
    'team-event': [24124],
    'team-location': [24124],
    'team-invite': [24582, 24589],
    'team-answer': [24124, 24125],
    'invite-answer': [24124, 24125],
    'team-cancel-invite': [24582, 24589],
    'team-kick': [24124],
    'team-request': [24589, 24582, 24124],
    'team-cancel-request': [24589, 24582, 24124],
    'team-request-answer': [24589, 24582, 24124],
    'team-advertise': [24124, 24312],
    'team-status': [24124],
    'team-bot': [24124],
    practice: [20559, 24112, 20405],
    'player-status': [24555, 24364, 20199, 24124],
    top: [24403],
    spectate: [20559, 20405, 24112],
    'stop-spectate': [24101],
  };
  const types = expected[command];
  const request = command === 'matchmake' ? 'ready' : command;
  const target = args.clubTag ? Protocol.target(args.clubTag) : null;
  const own = (m) => same(m, client.account);
  const check = (p) => {
    if (command === 'join-club') return same(client.club, target);
    if (command === 'create-club') return client.club?.name === args.clubName;
    if (command === 'leave-club') return !client.club;
    if (command === 'join-room') return client.team?.code === String(args.code).toUpperCase();
    if (command === 'leave-room') return p.payload.length >= 4 && p.payload.readInt32BE(0) === 0;
    if (['chat', 'club-chat'].includes(command)) return p.payload.includes(echo(args.text));
    if (['ready', 'unready'].includes(command)) return client.team?.members?.find(own)?.ready === (command === 'ready');
    if (command === 'team-kick')
      return !!client.team?.members && !client.team.members.some((m) => same(m, Protocol.target(args.tag)));
    if (command === 'club-kick') {
      const s = Decode.stream(p.payload);
      s.readLong();
      return same(s.readLong(), Protocol.target(args.tag));
    }
    if (command === 'team-event')
      return client.team?.event === Number(args.event) && client.team?.eventSlot === Number(args.slot ?? 0);
    if (command === 'team-status') return client.team?.members?.find(own)?.status === Number(args.status);
    if (command === 'team-brawler')
      return client.team?.members?.find(own)?.brawler?.index === Protocol.brawlerIndex(args.brawler);
    if (command === 'team-bot')
      return (
        Array.isArray(client.team?.disabledSlots) &&
        client.team.disabledSlots.includes(Number(args.slot)) === !!args.disabled
      );
    if (command === 'team-location') {
      const location = typeof args.location === 'object' && args.location ? args.location : args.location;
      const wanted = Number(
        location && typeof location === 'object' ? location.index : String(location).split(':').pop(),
      );
      return client.team?.location?.index === wanted;
    }
    return true;
  };
  const clubRegion = command === 'create-club' && regionArg(args) !== null ? resolveRegion(regionArg(args)) : null;
  const result = await client.request(request, args, {
    types,
    check,
    errors: [20112, 24105, 24129, 24320, 24321, 24332, 24333],
    timeout: args.timeout,
  });
  result.command = command;
  if (command === 'create-club' && clubRegion) {
    let info = result.club || client.club;
    let infoError = null;
    if (info) {
      try {
        info = await clubInfo(client, { clubTag: info });
      } catch (error) {
        infoError = error.message;
      }
    }
    const actualInfo = clubRegionInfo(info);
    const actual = actualInfo?.reference || null;
    const matched = !!actual && sameRef(actual, clubRegion.reference);
    if (actual && !matched)
      throw refused(
        `Сервер создал клуб в регионе ${actualInfo.region.Name} (${describeRef(actual)}) вместо ${clubRegion.region.Name} (${describeRef(clubRegion.reference)})`,
        {
          command,
          expected: describeRef(clubRegion.reference),
          actual: describeRef(actual),
          region: clubRegion.region.Name,
        },
      );
    result.country = clubRegion.region.Name;
    result.requestedRegion = clubRegion.reference;
    result.region = actual;
    result.regionVerified = matched;
    result.secondaryName = info?.secondaryName || result.club?.secondaryName || null;
    if (info) result.club = info;
    if (infoError)
      result.warning = `Клуб создан, но club-info 24301 не прочитан для сверки региона: ${infoError}`;
    else if (!actual)
      result.warning = 'Клуб создан, но ответ 24301/24399 не содержит региона — регион не сверен';
  }
  if (command === 'matchmake') {
    result.stage = result.response === 20405 ? 'queued' : 'loading';
    result.matchmaking = client.matchmaking || null;
  }
  if (
    [
      'team-invite',
      'team-request',
      'team-cancel-request',
      'team-request-answer',
      'club-invite',
      'team-advertise',
      'practice',
      'player-status',
      'team-answer',
      'invite-answer',
      'team-cancel-invite',
    ].includes(command)
  ) {
    result.confirmed = false;
    result.note = 'Ответ протокола получен; конечный результат этой функции ещё не проверен';
  }
  if (command === 'team-brawler') {
    const member = client.team?.members?.find(own);
    const expected = Protocol.brawlerIndex(args.brawler);
    if (!member)
      throw state('Сервер не прислал TeamData с вашим участником — выбирайте бойца внутри лобби', {
        command,
        expected,
      });
    if (member.brawler?.index !== expected)
      throw state(
        `Сервер не подтвердил выбор бойца: в TeamData 16:${member.brawler?.index ?? '—'}, ожидался 16:${expected}`,
        {
          command,
          expected,
          actual: member.brawler ?? null,
          // 14375 разбирается сервером (короткий payload рвёт соединение), но состояние
          // команды не меняет и 24124 не присылает — живая проба 21.11.2026, docs/REQUESTS.md.
          hint: 'Пакет 14375 на этом сервере принимается молча и не применяется; команда остаётся experimental',
        },
      );
    return { ...result, brawler: member.brawler, slot: Number(args.slot ?? 0), team: client.team };
  }
  if (command === 'top') {
    if (!client.leaderboard) throw state('Не удалось разобрать ответ рейтинга', { command });
    return { ...result, leaderboard: client.leaderboard };
  }
  if (command === 'join-club' && client.club) {
    const joined = clubRegionInfo(client.club);
    result.region = joined?.reference || client.club.region || null;
    result.country = joined?.region?.Name || null;
    result.club = joined && !client.club.region ? { ...client.club, region: joined.reference } : client.club;
  }
  if (['create-club', 'join-club'].includes(command)) return { ...result, club: result.club || client.club };
  if (
    ['create-room', 'join-room', 'ready', 'unready', 'team-location', 'team-event', 'team-status', 'team-bot'].includes(
      command,
    )
  )
    return { ...result, team: client.team };
  return result;
}
function publicAccount(client) {
  const account = client.account || {};
  const lang = AccountLanguage.fromAccount(account);
  return {
    tag: account.lo ? require('../utils/TagCodec').logicLongToTag(account.hi, account.lo) : null,
    name: account.name || null,
    country: account.country || client.homeRegion?.country || null,
    region: account.region || null,
    countryVerified: account.countryVerified === true,
    lang: lang?.lang || account.lang || null,
    locale: lang?.locale || account.locale || null,
    preferredLanguage: lang?.preferredLanguage || account.preferredLanguage || null,
    club: client.club,
    team: client.team,
    state: client.state,
  };
}
module.exports = { execute, commands, experimental, publicAccount, same };
