'use strict';
// Язык аккаунта/бота для LoginMessage (locale в legacy-раскладке,
// preferredLanguage в modern) и для фильтрации рекомендаций клубов.
// Не путать с языком интерфейса CLI/TUI (lib/i18n.js): каталоги интерфейса
// есть только для ru/en/tr/zh, а сетевой язык поддерживает больше кодов.
interface LanguageEntry {
  locale: string;
  preferredLanguage: string;
  name: string;
}

interface ResolvedLanguage extends LanguageEntry {
  lang: string;
}

type AccountLike = Record<string, unknown> & {
  lang?: string;
  locale?: string;
  preferredLanguage?: string;
};

const LANGUAGES: Record<string, LanguageEntry> = {
  ru: { locale: 'ru-RU', preferredLanguage: 'ru', name: 'Русский' },
  en: { locale: 'en-US', preferredLanguage: 'en', name: 'English' },
  tr: { locale: 'tr-TR', preferredLanguage: 'tr', name: 'Türkçe' },
  zh: { locale: 'zh-CN', preferredLanguage: 'zh', name: '中文' },
  kk: { locale: 'kk-KZ', preferredLanguage: 'kk', name: 'Қазақша' },
  uk: { locale: 'uk-UA', preferredLanguage: 'uk', name: 'Українська' },
  be: { locale: 'be-BY', preferredLanguage: 'be', name: 'Беларуская' },
  uz: { locale: 'uz-UZ', preferredLanguage: 'uz', name: 'Oʻzbekcha' },
  ky: { locale: 'ky-KG', preferredLanguage: 'ky', name: 'Кыргызча' },
  tg: { locale: 'tg-TJ', preferredLanguage: 'tg', name: 'Тоҷикӣ' },
  az: { locale: 'az-AZ', preferredLanguage: 'az', name: 'Azərbaycanca' },
  ka: { locale: 'ka-GE', preferredLanguage: 'ka', name: 'ქართული' },
  hy: { locale: 'hy-AM', preferredLanguage: 'hy', name: 'Հայերեն' },
  de: { locale: 'de-DE', preferredLanguage: 'de', name: 'Deutsch' },
  fr: { locale: 'fr-FR', preferredLanguage: 'fr', name: 'Français' },
  es: { locale: 'es-ES', preferredLanguage: 'es', name: 'Español' },
  pt: { locale: 'pt-BR', preferredLanguage: 'pt', name: 'Português' },
  it: { locale: 'it-IT', preferredLanguage: 'it', name: 'Italiano' },
  pl: { locale: 'pl-PL', preferredLanguage: 'pl', name: 'Polski' },
  nl: { locale: 'nl-NL', preferredLanguage: 'nl', name: 'Nederlands' },
  ro: { locale: 'ro-RO', preferredLanguage: 'ro', name: 'Română' },
  cs: { locale: 'cs-CZ', preferredLanguage: 'cs', name: 'Čeština' },
  sk: { locale: 'sk-SK', preferredLanguage: 'sk', name: 'Slovenčina' },
  hu: { locale: 'hu-HU', preferredLanguage: 'hu', name: 'Magyar' },
  bg: { locale: 'bg-BG', preferredLanguage: 'bg', name: 'Български' },
  sr: { locale: 'sr-RS', preferredLanguage: 'sr', name: 'Српски' },
  hr: { locale: 'hr-HR', preferredLanguage: 'hr', name: 'Hrvatski' },
  el: { locale: 'el-GR', preferredLanguage: 'el', name: 'Ελληνικά' },
  sv: { locale: 'sv-SE', preferredLanguage: 'sv', name: 'Svenska' },
  no: { locale: 'nb-NO', preferredLanguage: 'nb', name: 'Norsk' },
  da: { locale: 'da-DK', preferredLanguage: 'da', name: 'Dansk' },
  fi: { locale: 'fi-FI', preferredLanguage: 'fi', name: 'Suomi' },
  lt: { locale: 'lt-LT', preferredLanguage: 'lt', name: 'Lietuvių' },
  lv: { locale: 'lv-LV', preferredLanguage: 'lv', name: 'Latviešu' },
  et: { locale: 'et-EE', preferredLanguage: 'et', name: 'Eesti' },
  ar: { locale: 'ar-SA', preferredLanguage: 'ar', name: 'العربية' },
  he: { locale: 'he-IL', preferredLanguage: 'he', name: 'עברית' },
  fa: { locale: 'fa-IR', preferredLanguage: 'fa', name: 'فارسی' },
  hi: { locale: 'hi-IN', preferredLanguage: 'hi', name: 'हिन्दी' },
  bn: { locale: 'bn-BD', preferredLanguage: 'bn', name: 'বাংলা' },
  id: { locale: 'id-ID', preferredLanguage: 'id', name: 'Bahasa Indonesia' },
  ms: { locale: 'ms-MY', preferredLanguage: 'ms', name: 'Bahasa Melayu' },
  th: { locale: 'th-TH', preferredLanguage: 'th', name: 'ไทย' },
  vi: { locale: 'vi-VN', preferredLanguage: 'vi', name: 'Tiếng Việt' },
  ja: { locale: 'ja-JP', preferredLanguage: 'ja', name: '日本語' },
  ko: { locale: 'ko-KR', preferredLanguage: 'ko', name: '한국어' },
};

const COUNTRY_DEFAULT_LANGUAGE: Record<string, string> = {
  TR: 'tr',
  RU: 'ru',
  KZ: 'ru',
  KG: 'ru',
  TJ: 'tg',
  UZ: 'uz',
  TM: 'ru',
  AZ: 'az',
  UA: 'uk',
  BY: 'ru',
  MD: 'ro',
  GE: 'ka',
  AM: 'hy',
  US: 'en',
  GB: 'en',
  CA: 'en',
  AU: 'en',
  NZ: 'en',
  IE: 'en',
  KE: 'en',
  NG: 'en',
  ZA: 'en',
  DE: 'de',
  AT: 'de',
  CH: 'de',
  FR: 'fr',
  BE: 'fr',
  ES: 'es',
  MX: 'es',
  AR: 'es',
  CO: 'es',
  CL: 'es',
  PE: 'es',
  BR: 'pt',
  PT: 'pt',
  IT: 'it',
  PL: 'pl',
  NL: 'nl',
  RO: 'ro',
  CZ: 'cs',
  SK: 'sk',
  HU: 'hu',
  BG: 'bg',
  RS: 'sr',
  HR: 'hr',
  GR: 'el',
  SE: 'sv',
  NO: 'no',
  DK: 'da',
  FI: 'fi',
  LT: 'lt',
  LV: 'lv',
  EE: 'et',
  SA: 'ar',
  AE: 'ar',
  EG: 'ar',
  IL: 'he',
  IR: 'fa',
  IN: 'hi',
  BD: 'bn',
  ID: 'id',
  MY: 'ms',
  TH: 'th',
  VN: 'vi',
  JP: 'ja',
  KR: 'ko',
  CN: 'zh',
  TW: 'zh',
  HK: 'zh',
};

function normalizeBase(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const base = value
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
    .split('-')[0]
    .split('.')[0];
  if (!base) return null;
  if (base === 'nb' || base === 'nn') return 'no';
  if (base === 'iw') return 'he';
  return base;
}

function resolve(value: unknown): ResolvedLanguage | null {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const base = normalizeBase(text);
  if (base && LANGUAGES[base]) return { lang: base, ...LANGUAGES[base] };
  const lower = text.toLowerCase();
  const byName = Object.keys(LANGUAGES).find((code) => LANGUAGES[code].name.toLowerCase() === lower);
  return byName ? { lang: byName, ...LANGUAGES[byName] } : null;
}

function fromAccount(account: unknown): ResolvedLanguage | null {
  if (!account || typeof account !== 'object') return null;
  for (const key of ['lang', 'language', 'preferredLanguage', 'locale']) {
    const found = resolve((account as AccountLike)[key]);
    if (found) return found;
  }
  return null;
}

function apply(account: unknown, language: ResolvedLanguage | null | undefined): ResolvedLanguage | null {
  if (!account || typeof account !== 'object' || !language) return null;
  const target = account as AccountLike;
  target.lang = language.lang;
  target.locale = language.locale;
  target.preferredLanguage = language.preferredLanguage;
  return language;
}

function fromCountry(country: unknown): ResolvedLanguage | null {
  if (!country) return null;
  return resolve(COUNTRY_DEFAULT_LANGUAGE[String(country).trim().toUpperCase()] || null);
}

function codes(): string[] {
  return Object.keys(LANGUAGES);
}

function list(): Array<{ code: string } & LanguageEntry> {
  return codes().map((code) => ({ code, ...LANGUAGES[code] }));
}

export = {
  LANGUAGES,
  COUNTRY_DEFAULT_LANGUAGE,
  normalizeBase,
  resolve,
  fromAccount,
  apply,
  fromCountry,
  codes,
  list,
};
