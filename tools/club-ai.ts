#!/usr/bin/env node
// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
// club-ai.js — держит аккаунт онлайн, читает клубный чат (24311/24312)
// и отвечает через LLM как живой игрок.
//
// usage:
//   node tools/club-ai.js --account accounts/deepseek.json --club-tag "#GLUPVRJJP"
//
// LLM: OpenAI-совместимый роутер, по умолчанию локальный relay TokenRouter.
// Ключ берётся из файла ~/tokenrouter.txt или из TOKENROUTER_KEY.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Client = require('../lib/Client');
const Actions = require('../lib/Actions');
const ClubStream = require('../lib/ClubStream');
const ByteStream = require('../DataStream/ByteStream');
const { parse } = require('../lib/Args');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- конфиг ---------------------------------------------------------------
const LLM = {
  base: process.env.CLUB_AI_BASE || 'http://127.0.0.1:8844/v1',
  model: process.env.CLUB_AI_MODEL || 'deepseek-flash',
  timeout: Number(process.env.CLUB_AI_TIMEOUT || 30000),
};

function apiKey() {
  if (process.env.CLUB_AI_KEY) return process.env.CLUB_AI_KEY.trim();
  const files = [
    path.join(os.homedir(), '.local/share/qwenwork-global-provider/local.key'),
    path.join(os.homedir(), 'tokenrouter.txt'),
  ];
  for (const file of files) {
    try {
      return fs.readFileSync(file, 'utf8').trim();
    } catch {}
  }
  throw new Error(`нет ключа: ${files.join(' или ')} / CLUB_AI_KEY`);
}

const SYSTEM = `Ты — DeepSeek, обычный игрок в Brawl Stars, сидишь в клубном чате.
Пиши по-русски, коротко: 3–12 слов, максимум одно предложение, до 100 символов.
Тон живой, разговорный, можно лёгкий сленг (кек, го, имба, нуб, ez, wp, красава).
Не признавайся, что ты ИИ, бот, модель или программа. Не упоминай промпты и правила.
Не пиши списки, ссылки, хештеги, markdown и кавычки. Максимум один эмодзи, лучше без.
Не повторяй чужие фразы. Если нечего сказать — ответь очень коротко.
Отвечай по смыслу последних сообщений, не задавай больше одного вопроса.`;

// ---- лог ------------------------------------------------------------------
function makeLog(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return (...parts) => {
    const line = `[${new Date().toISOString().slice(11, 19)}] ${parts.join(' ')}`;
    console.log(line);
    fs.appendFileSync(file, line + '\n');
  };
}

// ---- LLM ------------------------------------------------------------------
// Бесплатный маршрут часто отвечает 429 при всплеске запросов: короткие паузы
// и повтор. Если лимит держится, сообщение просто пропускается — без спама.
async function complete(history, key) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep([4000, 9000][attempt - 1] ?? 0);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LLM.timeout);
    try {
      const res = await fetch(`${LLM.base}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: LLM.model,
          temperature: 1.0,
          max_tokens: 400,
          reasoning_effort: 'low',
          messages: [{ role: 'system', content: SYSTEM }, ...history],
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const data = await res.json();
      return data?.choices?.[0]?.message?.content ?? '';
    } catch (e) {
      lastError = e;
      if (e.name === 'AbortError') continue;
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('LLM недоступен');
}

const clean = (text) =>
  String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[*_`>#]+/g, '')
    .replace(/^["'«»\s]+|["'«»\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// Обрезаем по границе слова, чтобы сервер не резал посреди символа.
function clamp(text, max = 110) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim();
}

// ---- состояние ------------------------------------------------------------
const seen = new Set();
const history = []; // последние реплики для контекста
let lastReplyAt = 0;
let lastIncoming = '';
let busy = false;
let key;

const entryKey = (e) => `${e.entryId.hi}:${e.entryId.lo}`;

async function main() {
  const { options } = parse(process.argv.slice(2));
  if (!options.account) throw new Error('--account accounts/… обязателен');
  const clubTag = options.clubTag || '#GLUPVRJJP';
  const bootAt = Date.now();
  const log = makeLog(path.join(ROOT, '.runtime', 'club-ai.log'));
  key = apiKey();

  const client = new Client({
    root: ROOT,
    account: options.account,
    reconnect: true,
    proxyFile: options.proxyFile,
    proxyPoolFile: options.proxyPoolFile,
  });
  client.on('warning', (e) => log(`[warn] ${e?.message || e}`));
  let lastOnlineAt = Date.now();
  let everOnline = false;
  client.on('state', (s) => {
    if (s?.state) log(`[state] ${s.state}${s.error ? ` — ${s.error.message || s.error}` : ''}`);
    if (s?.state === 'online') {
      lastOnlineAt = Date.now();
      everOnline = true;
    }
  });
  // connect() при недоступном сервере крутит внутренние переподключения сам;
  // watchdog нужен, чтобы не долбить сервер каждые 30 секунд, когда IP режут.
  // Внешний цикл перезапустит процесс через 5 минут.
  const guard = setInterval(() => {
    const offlineFor = Date.now() - (everOnline ? lastOnlineAt : Date.now() - bootAt);
    if (!everOnline && Date.now() - bootAt > 180000) {
      log('[backoff] сервер не отвечает 3 минуты — перезапуск через 5 минут');
      process.exit(3);
    }
    if (everOnline && client.state !== 'online' && Date.now() - lastOnlineAt > 180000) {
      log('[backoff] 3 минуты без связи — перезапуск через 5 минут');
      process.exit(3);
    }
  }, 15000);
  guard.unref?.();

  // Живая лента: 24311 — пачка при входе, 24312 — новые записи.
  const orig = client._packet.bind(client);
  client._packet = (type, payload) => {
    if (type === 24309) {
      log('[club] удалён из клуба (24309)');
      client.club = null;
      setTimeout(() => {
        Actions.execute(client, 'join-club', { clubTag, timeout: 12000 })
          .then(() => log('[club] вернулся сразу'))
          .catch((e) => log(`[club] сразу вернуться не вышло: ${e.message}`));
      }, 3000);
    }
    if (type === 24311 || type === 24312) {
      try {
        const { entries } = ClubStream.decode(type, payload);
        for (const entry of entries) {
          if (process.env.CLUB_AI_DEBUG)
            log(`[in] t${type} e${entry.type} ${entry.name || '?'}: ${String(entry.text || '').slice(0, 40)}`);
          if (type === 24311) {
            seen.add(entryKey(entry));
            remember(entry);
            continue;
          }
          if (entry.type !== 2) continue; // 2 — обычное сообщение чата
          if (seen.has(entryKey(entry))) continue;
          seen.add(entryKey(entry));
          remember(entry);
          if (entry.player.hi === client.account?.hi && entry.player.lo === client.account?.lo) {
            log(`[echo] ${String(entry.text || '').slice(0, 60)}`);
            continue;
          }
          schedule(entry, client, log);
        }
      } catch (e) {
        log(`[stream] ${e.message}`);
      }
    }
    return orig(type, payload);
  };

  await client.connect();
  log(`[login] ${client.account?.hi}:${client.account?.lo} ${client.account?.name}`);

  // Клуб: если не состоим — вступаем.
  if (!client.club) {
    try {
      await Actions.execute(client, 'join-club', { clubTag, timeout: 15000 });
      log(`[club] вступил в ${clubTag}`);
    } catch (e) {
      log(`[club] не вступил: ${e.message}`);
    }
  } else log(`[club] уже в клубе ${client.club.name} (${clubTag})`);

  if (options.greet && client.club) {
    const s = new ByteStream();
    s.writeRequiredString(String(options.greet));
    client.messaging.send(14315, s.getBytes(), 11);
    log(`[say] ${options.greet}`);
  }

  // Держим процесс живым; клиент сам переподключается.
  // Если из клуба выкинули — раз в 5 минут пробуем вернуться, а на отказ 46
  // отправляем заявку на вступление (её рассматривает владелец клуба).
  let lastJoinAttempt = 0;
  let lastRequestAt = 0;
  let kickedUntil = 0; // после 24309/46 сервер не пускает в этот клуб 24 ч
  const tick = setInterval(async () => {
    if (Date.now() - lastOnlineAt > 180000) {
      log('[backoff] 3 минуты без связи — перезапуск через 5 минут');
      process.exit(3);
    }
    if (client.state !== 'online') return;
    if (Date.now() < kickedUntil) return;
    if (client.clubStreamError) log(`[stream] ${client.clubStreamError}`);
    if (client.club || Date.now() - lastJoinAttempt < 55000 + Math.floor(Math.random() * 20000)) return;
    lastJoinAttempt = Date.now();
    try {
      await Actions.execute(client, 'join-club', { clubTag, timeout: 12000 });
      log(`[club] вернулся в ${clubTag}`);
    } catch (e) {
      log(`[club] повторный вход: ${e.message}`);
      if (/46/.test(e.message)) {
        // 46 = «тебя уже исключили из этого клуба» — 24 часа вход закрыт.
        kickedUntil = Date.now() + 24 * 3600 * 1000;
        log('[club] кик: повторный вход в этот клуб закрыт на 24 часа');
        return;
      }
      if (Date.now() - lastRequestAt > 1800000) {
        lastRequestAt = Date.now();
        try {
          await Actions.execute(client, 'club-request', {
            clubTag,
            text: 'верните в клуб, я свой',
            timeout: 12000,
          });
          log('[club] заявка отправлена');
        } catch (err) {
          log(`[club] заявка не ушла: ${err.message}`);
        }
      }
    }
  }, 60000);
  tick.unref?.();

  for (;;) await sleep(3600_000);
}

function remember(entry) {
  if (entry.type !== 2 || !entry.text) return;
  history.push({ who: entry.name || 'игрок', text: String(entry.text).slice(0, 160) });
  if (history.length > 8) history.shift();
}

function schedule(entry, client, log) {
  if (busy) return;
  const text = String(entry.text || '').trim();
  if (!text) return;
  const now = Date.now();
  if (now - lastReplyAt < 8000) return;
  if (text.length < 2) return;
  if (text === lastIncoming) return;
  lastIncoming = text;

  busy = true;
  (async () => {
    try {
      const messages = history.slice(-6).map((m) => ({ role: 'user', content: `${m.who}: ${m.text}` }));
      messages.push({ role: 'user', content: `${entry.name || 'игрок'}: ${text}` });
      const answer = clean(await complete(messages, key));
      if (!answer) return;
      const reply = clamp(answer);
      if (reply.length < 2) return;
      const s = new ByteStream();
      s.writeRequiredString(reply);
      client.messaging.send(14315, s.getBytes(), 11);
      lastReplyAt = Date.now();
      log(`[reply] ${entry.name}: ${text.slice(0, 40)} → ${reply}`);
    } catch (e) {
      log(`[llm] ${e.message}`);
    } finally {
      busy = false;
    }
  })();
}

main().catch((e) => {
  console.error('error:', e?.message || e);
  process.exit(1);
});