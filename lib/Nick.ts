'use strict';

// Генератор ников для новых гостевых аккаунтов.
//
// Задача — не «красиво», а незаметно: старый шаблон `Прилагательное+Животное+1234`
// выглядел одинаково у всех ботов и легко ловился глазами (и, возможно, сервером).
// Здесь несколько разных схем, словари со сленгом и игровыми кличками, редкие цифры
// (и почти никогда в конце), лёгкий leet и подчёркивания.
//
// Ограничения: только латиница/цифры/`_`, длина 3..15 (лимит ника в BS — 15).

const LOWER: string[] = [
  'kek', 'lol', 'zloy', 'krut', 'sliv', 'nub', 'pro', 'cheat', 'kid', 'boss', 'lurk',
  'smurf', 'toxic', 'rage', 'meme', 'pixel', 'lag', 'clutch', 'boost', 'carry', 'flex',
  'noob', 'tryhard', 'sweat', 'tilt', 'snipe', 'push', 'rush', 'camp', 'spray', 'peek',
  'juke', 'dodge', 'crit', 'buff', 'nerf', 'op', 'ez', 'gg', 'wp', 'afk', 'ping',
  'brawl', 'gem', 'star', 'cube', 'trophy', 'club', 'skin', 'box', 'pass', 'quest',
];

const WORDS: string[] = [
  'Shadow', 'Blaze', 'Frost', 'Storm', 'Night', 'Ghost', 'Void', 'Neon', 'Steel', 'Crimson',
  'Lunar', 'Solar', 'Turbo', 'Hyper', 'Mega', 'Ultra', 'Micro', 'Pixel', 'Cyber', 'Glitch',
  'Rogue', 'Savage', 'Feral', 'Primal', 'Astral', 'Nova', 'Echo', 'Pulse', 'Hyper', 'Vortex',
  'Drift', 'Slick', 'Grime', 'Smoke', 'Ash', 'Dust', 'Rust', 'Chrome', 'Quartz', 'Onyx',
  'Kilo', 'Zulu', 'Alpha', 'Delta', 'Sigma', 'Omega', 'Prime', 'Zero', 'One', 'Ace',
  'Spike', 'Riot', 'Havoc', 'Chaos', 'Fury', 'Wrath', 'Bane', 'Hex', 'Jinx', 'Vex',
];

const SLANG: string[] = [
  'kekw', 'lmao', 'rofl', 'ezpz', 'ggwp', 'noscope', 'oneshot', 'clipit', 'rushb',
  'chill', 'vibe', 'lurk', 'grief', 'smurf', 'boosted', 'cracked', 'goated', 'sweaty',
  'tilted', 'mald', 'copium', 'hopium', 'gigachad', 'based', 'cringe', 'sus', 'yeet',
  'bruh', 'sheesh', 'bonk', 'yeet', 'zap', 'zoom', 'nyoom', 'woosh', 'boop', 'pew',
];

const TAILS: string[] = ['x', 'z', 'q', 'v', 'k', 'ex', 'ix', 'oz', 'uk', 'ik', 'oo', 'ah', 'yn'];

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];
const chance = (p: number): boolean => Math.random() < p;

// лёгкий leet, но не в каждом слове
function leet(word: string): string {
  const map: Record<string, string> = { a: '4', e: '3', o: '0', i: '1', s: '5' };
  let out = '';
  for (const ch of word) {
    const low = ch.toLowerCase();
    out += map[low] && chance(0.5) ? map[low] : ch;
  }
  return out;
}

function cap(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function digits(n = 2): string {
  let out = '';
  for (let i = 0; i < n; i++) out += Math.floor(Math.random() * 10);
  return out;
}

function scheme(): string {
  const r = Math.random();
  if (r < 0.34) {
    // одно слово, иногда строчными
    const w = pick(WORDS.concat(SLANG.map(cap)));
    return chance(0.5) ? w : w.toLowerCase();
  }
  if (r < 0.6) {
    // два слова слитно
    return cap(pick(WORDS).toLowerCase()) + cap(pick(WORDS).toLowerCase());
  }
  if (r < 0.72) {
    // слово + буквенный хвост
    return cap(pick(WORDS).toLowerCase()) + pick(TAILS);
  }
  if (r < 0.82) {
    // leet
    return leet(pick(WORDS).toLowerCase());
  }
  if (r < 0.92) {
    // цифры, но не в конце (или в конце всего одна)
    const w = pick(WORDS).toLowerCase();
    const pos = 1 + Math.floor(Math.random() * Math.max(1, w.length - 1));
    return w.slice(0, pos) + digits(1 + Math.floor(Math.random() * 2)) + w.slice(pos);
  }
  if (r < 0.97) {
    // сленг как есть
    return pick(SLANG);
  }
  // подчёркивание между двумя словами (редко)
  return pick(WORDS).toLowerCase() + '_' + pick(WORDS).toLowerCase();
}

function makeName(used: Set<string> = new Set()): string {
  for (let i = 0; i < 200; i++) {
    let name = scheme();
    if (chance(0.12)) name = leet(name);
    if (chance(0.06)) name += pick(TAILS);
    name = name.replace(/[^A-Za-z0-9_]/g, '');
    if (name.length < 3) continue;
    if (name.length > 15) name = name.slice(0, 15);
    const key = name.toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    return name;
  }
  // крайний случай: детерминированный, но всё ещё не шаблонный
  return 'gx' + Date.now().toString(36).slice(-6);
}

export = { makeName, scheme, leet, SLANG, WORDS, LOWER };
