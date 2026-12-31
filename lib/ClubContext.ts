'use strict';
export {};
// Регион и язык клуба: каталог data/regions.json, разбор региона из
// кода/DisplayName/индекса/14:N, определение страны клуба по 24301/24399
// (secondaryName/region) и языковой контекст названия/описания клуба.
const { AppError, codes } = require('./Errors');
const AccountLanguage = require('./AccountLanguage');

const REGION_CLASS = 14;
const invalid = (message, details) => new AppError(codes.INVALID_ARGUMENT, message, { details });
const regionCatalog = () => require('../data/regions.json');

function regionCountries() {
  return regionCatalog()
    .filter((r) => r.IsCountry === 'TRUE')
    .map((r) => r.Name);
}

function resolveRegion(value) {
  const text = value == null ? '' : String(value).trim();
  if (!text)
    throw invalid(
      'Укажите регион: код страны (KZ), индекс или 14:N. Например: --region KZ; список: node Program.js regions',
      { argument: 'region' },
    );
  const catalog = regionCatalog();
  const upper = text.toUpperCase();
  const region =
    catalog.find((r) => r.Name === upper) ||
    catalog.find((r) => r.reference === text) ||
    catalog.find((r) => String(r.index) === text) ||
    catalog.find((r) => String(r.DisplayName || '').toLowerCase() === text.toLowerCase());
  if (!region)
    throw invalid(
      `Неизвестный регион ${JSON.stringify(text)}. Страны: ${regionCountries().join(', ')}; ` +
        'также принимается индекс или 14:N',
      { argument: 'region', region: text },
    );
  return { region, reference: { class: REGION_CLASS, index: region.index } };
}

function describeRef(ref) {
  return ref ? `${ref.class}:${ref.index}` : 'null';
}

function regionArg(args: Record<string, any> = {}) {
  for (const key of ['region', 'country']) {
    const value = args[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

// 24301/24399 несут регион клуба как DataReference (обычно пустой) и строку
// secondaryName (в живой проверке — код страны 'TR'/'KZ'). Сверяем оба поля.
function clubRegionInfo(club) {
  if (!club) return null;
  const catalog = regionCatalog();
  const raw = typeof club.region === 'string' ? club.region : '';
  if (club.region && typeof club.region === 'object' && Number.isInteger(club.region.index)) {
    const entry = catalog.find((r) => r.index === club.region.index);
    if (entry) return { reference: { class: REGION_CLASS, index: entry.index }, region: entry };
  }
  const text = String(club.secondaryName || club.country || raw || '').trim();
  if (!text) return null;
  const upper = text.toUpperCase();
  const entry =
    catalog.find((r) => r.Name === upper) ||
    catalog.find((r) => r.reference === text) ||
    catalog.find((r) => String(r.index) === text) ||
    catalog.find((r) => String(r.DisplayName || '').toLowerCase() === text.toLowerCase());
  return entry ? { reference: { class: REGION_CLASS, index: entry.index }, region: entry } : null;
}

function clubCountry(club) {
  return clubRegionInfo(club)?.region?.Name || null;
}

// ---- язык клуба ------------------------------------------------------------
// В 24301/24399 нет отдельного поля языка (только название, описание, страна),
// поэтому язык определяется по письменности/словарю названия и описания; при
// неоднозначности берётся язык по умолчанию для подтверждённой страны клуба.
const TURKISH_CHARS = /[ğüşıöçĞÜŞİÖÇ]/;
const KAZAKH_CYR = /[әғқңөұүһӘҒҚҢӨҰҮҺ]/;
const UKRAINIAN_CYR = /[іїєґІЇЄҐ]/;

const WORD_SETS = {
  tr: [
    'klan', 'klubu', 'kulubu', 'kulup', 'kulubu', 'takim', 'takimi', 'oyuncu', 'oyuncular', 'aktif',
    'sohbet', 'arkadas', 'arkadaslar', 'kardes', 'kardeslik', 'turk', 'turkiye', 'turkish', 'birlik',
    'birlikte', 'guc', 'guclu', 'kral', 'kraliyet', 'efsane', 'yildiz', 'yildizlar', 'aslan',
    'aslanlar', 'kartal', 'kartallar', 'cimbom', 'fener', 'fenerbahce', 'galatasaray',
    'galatasarayli', 'sampiyon', 'sampiyonlar', 'iyi', 'hos', 'hosgeldiniz', 'gel', 'bekleriz',
    'katil', 'katilin', 'buyrun', 'merhaba', 'selam', 'oyun', 'oyna', 'biz', 'icin', 'bir', 'bu',
    'ile', 'dostluk', 'saygi', 'sevgi', 'aile', 'millet', 'vatan', 'bayrak', 'zafer', 'savas',
    'savascilar', 'komando', 'polis', 'asker', 'reis', 'reisler', 'baba', 'kanka', 'kankalar',
    'kardesim', 'abi', 'haci', 'hacilar', 'delikanli', 'delikanlilar', 'genc', 'gencler',
    'kara', 'siyah', 'beyaz', 'kirmizi', 'mavi', 'yesil', 'sari', 'altin', 'gumus', 'demir',
    'celik', 'kursun', 'ates', 'toprak', 'gokyuzu', 'gece', 'gun', 'sabah', 'aksam', 'burak',
    'mehmet', 'mustafa', 'ahmet', 'emre', 'murat', 'huseyin', 'hasan', 'ismail', 'osman', 'yusuf',
  ],
  en: [
    'club', 'clans', 'clan', 'the', 'join', 'open', 'active', 'players', 'player', 'welcome',
    'team', 'teams', 'friends', 'friend', 'best', 'pro', 'king', 'kings', 'elite', 'gang',
    'squad', 'family', 'we', 'are', 'free', 'fun', 'noobs', 'noob', 'for', 'of', 'and', 'to',
    'in', 'my', 'our', 'you', 'all', 'here', 'everyone', 'anyone', 'who', 'wants', 'looking',
    'members', 'member', 'new', 'old', 'top', 'only', 'rules', 'rule', 'war', 'wars', 'fighters',
    'fight', 'brawl', 'brawlers', 'brawler', 'stars', 'star', 'legend', 'legends', 'legendary',
    'dragon', 'dragons', 'wolf', 'wolves', 'kingdom', 'empire', 'army', 'soldiers', 'soldier',
    'killer', 'killers', 'skull', 'skulls', 'death', 'dark', 'light', 'fire', 'water', 'earth',
    'air', 'night', 'day', 'sun', 'moon', 'sky', 'god', 'gods', 'boss', 'bosses', 'need', 'speed',
  ],
  ru: [
    'klan', 'klub', 'brat', 'bratva', 'bratishki', 'bratki', 'rus', 'russkie', 'russia',
    'rossiya', 'drug', 'druzya', 'druzia', 'igra', 'igrat', 'igroki', 'igrok', 'zovi', 'zov',
    'vhod', 'dobro', 'dobrovol', 'nabor', 'naborv', 'svobodno', 'svobodnye', 'mesta', 'davaite',
    'davai', 'poigrat', 'poigraem', 'komanda', 'komandy', 'sostav', 'onlain', 'aktiv', 'luchshie',
    'luchshii', 'krutye', 'krutoi', 'silnye', 'sila', 'pobeda', 'pobedy', 'voiny', 'voin',
    'boitsy', 'boets', 'druzhina', 'otryad', 'legion', 'imperiya', 'koroli', 'korol', 'tsar',
    'tsari', 'bog', 'bogi', 'tma', 'teni', 'ogon', 'voda', 'zemlya', 'nebo', 'zvezdy', 'zvezda',
    'solnce', 'luna', 'noch', 'zhizn', 'smert', 'krov', 'krasnye', 'chernye', 'belye',
    'zolotye', 'serebryanye',
  ],
  de: ['klan', 'club', 'verein', 'spieler', 'aktiv', 'willkommen', 'freunde', 'bruder', 'team', 'die', 'der', 'das', 'und', 'mit', 'fur'],
  fr: ['club', 'guilde', 'joueurs', 'actif', 'bienvenue', 'amis', 'freres', 'equipe', 'les', 'des', 'et', 'pour'],
  es: ['club', 'clan', 'jugadores', 'activo', 'bienvenidos', 'amigos', 'hermanos', 'equipo', 'los', 'las', 'para'],
  pt: ['clube', 'cla', 'jogadores', 'ativo', 'bemvindos', 'amigos', 'irmaos', 'equipe', 'os', 'para'],
  id: ['klan', 'club', 'pemain', 'aktif', 'selamat', 'teman', 'saudara', 'tim', 'yang', 'dan', 'untuk'],
  ms: ['klan', 'kelab', 'pemain', 'aktif', 'selamat', 'kawan', 'saudara', 'pasukan', 'yang', 'dan', 'untuk'],
};

function detectTextLanguage(text) {
  if (!text) return null;
  const value = String(text);
  if (/[\u3040-\u30ff]/.test(value)) return 'ja';
  if (/[\uac00-\ud7af]/.test(value)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(value)) return 'zh';
  if (/[\u0600-\u06ff]/.test(value)) return 'ar';
  if (/[\u0590-\u05ff]/.test(value)) return 'he';
  if (/[\u0e00-\u0e7f]/.test(value)) return 'th';
  if (/[\u0900-\u097f]/.test(value)) return 'hi';
  if (/[\u0370-\u03ff]/.test(value)) return 'el';
  if (/[\u0400-\u04ff]/.test(value)) {
    if (KAZAKH_CYR.test(value)) return 'kk';
    if (UKRAINIAN_CYR.test(value)) return 'uk';
    return 'ru';
  }
  if (TURKISH_CHARS.test(value)) return 'tr';

  const words = value.toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length) return null;
  const scores: Record<string, any> = {};
  for (const [lang, list] of Object.entries(WORD_SETS)) {
    const set = new Set(list);
    let hits = 0;
    for (const word of words) if (set.has(word)) hits++;
    if (hits) scores[lang] = hits;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return null;
  return ranked[0][0];
}

function classifyClubLanguage(club) {
  const text = [club && club.name, club && club.description].filter(Boolean).join(' ');
  const detected = detectTextLanguage(text);
  if (detected) return { lang: detected, source: 'text' };
  const country = clubCountry(club);
  const fallback = AccountLanguage.fromCountry(country);
  if (fallback) return { lang: fallback.lang, source: 'country' };
  return { lang: null, source: 'unknown' };
}

function clubLanguage(club) {
  return classifyClubLanguage(club).lang;
}

module.exports = {
  REGION_CLASS,
  regionCatalog,
  regionCountries,
  resolveRegion,
  describeRef,
  regionArg,
  clubRegionInfo,
  clubCountry,
  detectTextLanguage,
  classifyClubLanguage,
  clubLanguage,
};
