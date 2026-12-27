# Nulls Brawl v70 — находки прошлых агентов (сводка)

Дата сводки: 2026-12-26 (Termux). Поиск: opencode SQLite (`session_v2`/`session_part`, исключены родительская `ses_d51889ae0ffegGxF7VEvxhebnI` и её дочерние `ses_d510dd793ffeRhRbfxPtD3ytG7`, `ses_d5111da07ffe91q5gIdgmojOAy`, `ses_d5111d9f9ffe0nK6kppE13qbkd`, `ses_d5111d9ceffec1P24hb7sk3Q2P`), `.codex/history.jsonl` + `memories/*`, `phone-nulls`, `phone-bot/tg-nulls`, `phone-tools`, `solo`, `rev`, `nb_classes2`, `/storage/emulated/0/nulls-tools/client`, `client-rs`, git-ветки `full`, `public-clean`, `restore-0.3.4`, stash.

## 1. TL;DR

- Готовые JS-скрипты под текущий `client` есть в `/storage/emulated/0/nulls-tools/client/tools/`:
  `brawler-buy.js`, `brawler-setup.js`, `duo-bot.js`, `duo-race.js`, `proxy-run.js`, `proxy-race-run.js`, `proxy-validate.js`, `proxy-pool.js`, `live-proxy-race.js`, `live-proxy-run.js`.
- Связка «онлайн + лобби + ready + выбор/покупка + движение» = **`tools/duo-race.js` → `tools/duo-bot.js`** (флаги `--account`, `--code`, `--brawler`, `--slot`, `--buy`, `--ready-ms`, `--no-move`). Полный путь и ключевые места — ниже.
- Живьём **покупка 560 и выбор 525 ещё НЕ подтверждены**: в логах `.runtime/duo-koch.log` / `duo-bratan.log` пакеты ушли, но 24124 не показал смену бойца, соединение оборвалось. `proxy-run-bratan.log` показывает успешный `leave-room` (14353) и больше ничего.
- Rust-порт `client-rs` — **только исходники, не собран** (нет `cargo`/`rustc`, `Cargo.lock`, `target/`, `docs/`). В нём `duo_bot` использует устаревший `14375` вместо `525`, а `560` кодируется **неверно** (legacy 4+8 VInt вместо проверенного `DataReference(16,index)`). Движение `ClientInput type 2` и `14355 v9` — корректны.
- Прокси-пул: `tools/proxy-pool.js` (harvest 57 источников + TCP + ClientHello/ServerHello, `.runtime/proxies.json`), `refresh-pool.sh`, `duo-proxies.txt`; по логам 29–69 живых прокси на цикл.
- `/storage/emulated/0/Download/Telegram/id_annotated.txt` (проверено дополнительно): подтверждает 525 = `LogicSelectCharacterCommand`, 519 = `LogicPurchaseOfferCommand`, 520 = `LogicLevelUpCommand`, 14355 = `TeamSetMemberReadyMessage`; **560 и 14375 в файле отсутствуют** (список обрывается на 542/14373, 500 помечен как `LogicGatchaCommand` вопреки v70-фабрике) — см. раздел 5.

## 2. Проверенные форматы пакетов (v70.877, из libg.so — сессии `ses_d55f4d4d0ffeZMXpwAyD7IQEDF`, `ses_d55f4d4ceffeiSwrliv8q6J5WC`, `ses_d5123b5dfffe689qHist6n5oAI`)

### EndClientTurn 14102 v9
`bool(false), VInt tick, VInt count(=1), VInt commandId, 4×VInt(0,0,0,0), body..., optionalByteArray(null)`.

### 560 — LogicPurchaseBrawlerCommand (покупка бойца)
- Type getter `0xeda6e0` (`0x230`), vptr `0x142aa78`, encode `0xeda680`, decode `0xeda6ac`.
- Тело: **только один DataReference(16, index)** = `VInt 16, VInt index` (id = `16000000 + index`).
- Пример index=5, tick=1: `00 01 01 b0 08 00 00 00 00 10 05` (11 байт).
- Конструктор `0xeda628(this, ref)`: ref = строка `CharacterData` (characters.csv). Проверка `0xeda6e8`: 0 успех, 3 не хватает валюты (гемы/хроматик), 4 уже есть.
- Семантика: unlock бойца через `LogicBrawlerRecruitRoad` (`playerData+0xc0`), не магазинный бандл. Магазинный путь — **519** (shop offer/bundle, отдельная команда), прокачка — **520** (DataRef + 1-bit bool).

### 525 — LogicSelectCharacterCommand (выбор бойца)
- Type getter `0xee2de8` (`0x20d`), vptr `0x142b568`, encode `0xee2df0`, decode `0xee2e30`.
- Тело: `DataReference(16, index)` + **int8 slot/loadout** (обычно `0`).
- Пример index=5, tick=1, slot=0: `00 01 01 8d 08 00 00 00 00 10 05 00` (12 байт).
- Из логов: `16:1` → `0001018d0800000000100100`, `16:2` → `0001018d0800000000100200`.
- Прошлый live-тест выбора через `14375` провалился, потому что слался не тот пакет (см. ниже), а не из-за формата 525.

### 519 / 520
- **519** (`0x207`, ctor `0xedc698`, factory `0xec2010`, 19 UI callsites) — магазинный offer/bundle (`TID_SHOP_CLAIM`, `TID_SHOP_OFFER_PURCHASE_ERROR_CLAIMED`, `PurchaseOfferHighlightPopupHandler`), 7 аргументов, не путать с 560.
- **520** (`0x208`, ctor `0xed8bcc(this, ref, bool)`) — прокачка/апгрейд бойца, тело DataRef + bool (bit-packed).
- id 500 через фабрику `0xec11c8` не существует (уходит в null/default `0xec221c`).

### 14375 — ChangeBrawlerMessage (team-сообщение, НЕ работает как выбор)
- vptr `0x1437950`, version 23, encode `0x105692c`.
- Тело: `int32 slot BE + int32 numericId BE` (`16000000+index`), 8 байт. Пример slot=0, 16:5: `0000000000f42405`.
- Живьём сервер v70 принимает молча и **игнорирует** (ни 24124, ни 24129; в TeamData боец не меняется). Оставлен только как `--team-select` фолбэк.

### 14355 — ReadyMessage
- version 9, тело: `bool ready` (1 байт). Payload `01` = ready. В Phone-nulls `lib/Protocol.js` (`team-brawler`/`ready`) и в `client-rs/src/runtime/duo_bot.rs` (`send_ready`).

### Клиентский ввод в бою (ClientInput)
- `type 2 = MoveTo` (движение), `x/y` — направление/цель, `auto_attack=false` (без стрельбы). Именно так сделано в `client/tools/duo-bot.js` (`{ index, type: 2, x: tx, y: ty, autoAttack: false }`, тик 700–1300 мс) и в `client-rs/src/runtime/battle_protocol.rs::ClientInput::movement` (`input_type: 2`, x/y = dir×~1000). Старые JS-пробы использовали type 0 — для duo_bot исправлено на type 2.

## 3. Готовые артефакты и что в них реализовано

### `/storage/emulated/0/nulls-tools/client/tools/` (JS, рабочий клиент 0.4.4+)
| Файл | Что реализовано | Запуск / флаги |
|---|---|---|
| `duo-bot.js` | Онлайн через `--proxy`, вход в комнату `join-room`, `ready` 14355 каждые `--ready-ms` (пауза при дублях бойцов), выбор 525 + опционально покупка 560, в бою (по `battle-vision`) шлёт ClientInput `type: 2` без стрельбы, авто-reconnect, `24129`/`24124` в лог | `node tools/duo-bot.js --account accounts/koch.json --proxy socks5://ip:port --code XDFWWWQ --brawler 16:1 --slot 1 [--buy] [--ready-ms 2000] [--no-move]` |
| `duo-race.js` | Супервизор: параллельно запускает `duo-bot.js` на свежих прокси (ProxyScrape + кэш `.runtime/proxies.json`), первый, кто вывел `DUO_WIN`, остаётся; при обрыве перезапускает гонку | `node tools/duo-race.js --account accounts/koch.json --code XDFWWWQ --brawler 16:1 --slot 1 [--buy] [--concurrency 8] [--timeout 15000] [--verified-only] [--proxy-list FILE]` |
| `brawler-buy.js` | Single-session: `14102 v9` 560 (buy) и/или 525 (select, DataRef + int8), опц. 14375 `--team-select`; логирует hex, декодирует 24129, печатает 24124; direct запрещён | `node tools/brawler-buy.js --account accounts/koch.json --proxy URL --brawler 16:5 [--buy] [--code XDFWWWQ] [--no-select] [--team-select] [--slot 0] [--buy-select 0] [--turn-version 9] [--wait-buy 3500] [--wait-select 4000]` |
| `brawler-setup.js` | Сценарий «выйти из комнаты 14353 → купить 560 → выбрать 525 → вернуться в комнату»; всё в 14102 v9 | `node tools/brawler-setup.js --account accounts/bratan.json --proxy URL --brawler 16:1 [--code XDFWWWQ] [--no-buy] [--version 9]` |
| `proxy-pool.js` | Пул: harvest 57 источников, TCP + game-handshake (ClientHello→ServerHello 20100), скоринг, `.runtime/proxies.json` + `.txt` | `NULLS_NO_DIRECT=1 node tools/proxy-pool.js once --budget-ms 90000 --candidates 4000 --concurrency 250 --game-concurrency 100` (ещё `run/start/stop/status/merge`) |
| `proxy-validate.js` | Быстрая валидация списка прокси игровым handshake, пишет good-файл + `.json` | `node tools/proxy-validate.js --list .runtime/raw-proxies.txt --out .runtime/good.txt [--concurrency 150] [--timeout 5000]` |
| `proxy-run.js` | Гонка произвольного скрипта через прокси: спавнит `<script> --account ... --proxy URL`, первый по `--marker` побеждает, остальные убиваются, лог в `.runtime/proxy-run-<name>.log` | `node tools/proxy-run.js --account accounts/bratan.json --list .runtime/raw-proxies.txt --concurrency 16 --timeout 25000 --marker "DUO_WIN\|ONLINE" -- tools/duo-bot.js --code XDFWWWQ --brawler 16:2` |
| `proxy-race-run.js` | То же для single-session probe: `--script tools/brawler-buy.js --args "--brawler 16:1 --no-buy"`, маркер `ONLINE`, `--log` | `node tools/proxy-race-run.js --account accounts/koch.json --script tools/brawler-buy.js --args "--brawler 16:1 --no-buy" --proxy-list .runtime/raw-proxies.txt --concurrency 30 --timeout 12000 --marker ONLINE --log .runtime/race.log` |
| `live-proxy-race.js` / `live-proxy-run.js` | Гонка/последовательный перебор свежих ProxyScrape-прокси для CLI-команды (`Program.js ... --proxy`) | `node tools/live-proxy-race.js --account accounts/bratan.json join-room --code XDFWWWQ` |
| `.runtime/refresh-pool.sh` | Бесконечный цикл `proxy-pool.js once` с `NULLS_NO_DIRECT=1`, лог `.runtime/pool-loop.log` | `sh .runtime/refresh-pool.sh` (в фоне) |
| `.runtime/kill-duo.sh` | Убивает процессы `tools/duo-race.js` и `tools/duo-bot.js` | `sh .runtime/kill-duo.sh` |

Ключевые фрагменты `duo-bot.js`:
```js
// 525: DataRef(16,index)+int8(0), 560: DataRef(16,index), всё в 14102 v9
function sendSelect525(index) {
  sendEndTurnCommand(525, (s) => { s.writeVInt(16); s.writeVInt(index); s.writeByte(0); }, ...);
}
function sendBuy560(index) {
  sendEndTurnCommand(560, (s) => { s.writeVInt(16); s.writeVInt(index); }, ...);
}
// бой: движение type 2, без autoAttack
const input = { index: inputIndex || 1, type: 2, x: tx, y: ty, autoAttack: false };
client.battleSession.inputs = [input];
// ready:
const msg = Protocol.encode('ready', {}); client.messaging.send(msg.id, msg.payload, msg.version); // 14355 v9, payload 01
```
Внимание по порядку действий: `duo-bot.js` при `--buy` сначала шлёт 525, ждёт 900 мс, потом 560, потом 525 снова. По реверсу **560 — Home-команда, её лучше слать до входа в комнату, а 525 — уже в лобби**. Для чистого сценария используйте `brawler-setup.js` (или `duo-bot.js` без `--buy`, предварительно купив `brawler-buy.js`/`brawler-setup.js`).

### `/storage/emulated/0/nulls-tools/client-rs` (Rust-порт, только исходники)
- `src/runtime/duo_bot.rs` — постоянный онлайн-бот: гонка прокси (`ProxyFeed` + `proxy_pool::race_proxies`), вход/создание комнаты, `send_ready` (14355 v9, bool true) при `ready=false` и повтор каждые `readyIntervalMs`, выбор бойца, покупка, при 24112 открывает `BattleSession` и шлёт случайное движение (`ClientInput::movement`, type 2) каждые 0.3–1.5 с, без стрельбы, реконнект. **НО:** выбор делает через `send_brawler_select` = **14375** (v23, slot+id), а не 525; покупка `send_buy_brawler` → `integration::purchase_brawler_packet` → `encode_purchase_brawler`.
- `src/runtime/integration.rs` — `purchase_brawler_packet(index)` = `14102 v0` + `560` + legacy `purchase_brawler_body`.
- `src/proto/messages/client/end_client_turn.rs` — `purchase_brawler_body`: **неверный для v70 формат** — 4×VInt(0) + 8 VInt (`tick1, unk1, unk2, vints1, skipped, brawler_id, unk3, unk`) без DataReference. Нужно заменить на `write_vint(16); write_vint(index)`. В `commands.rs` также есть `"purchase-brawler" | "buy-brawler"` (id 14102), `"ready" | "unready" | "matchmake"` (id 14355, bool), `"team-brawler"` (14375). Команды `525`/`select-character` в Rust **нет**.
- `src/proto/actions.rs` — `purchase-brawler`/`buy-brawler` шлёт команду и возвращает `confirmed:false` `[INFERRED]`; `team-brawler` (14375) сверяет бойца в 24124 и честно возвращает ошибку «сервер не подтвердил» с подсказкой про 14375.
- `src/runtime/battle_protocol.rs` — `ClientInput::movement`: `input_type: 2`, `auto_attack: false`; комментарий «MoveTo, no attack».
- `src/runtime/proxy_pool.rs`, `proxy_rotator.rs`, `proxy_sources.rs`, `proxy_connect.rs` — порт JS-пула (harvest/validate/scoring) + `race_proxies`; есть `src/runtime/tools/proxy_pool_tool.rs`, `live_proxy_race.rs`, `room_session.rs`, `fleet_tool.rs`.
- `src/runtime/cli.rs` — `duo-bot --account FILE | --accounts a,b [--code CODE] [--create] [--brawler X] ...`; `proxy-pool once|run|start|stop|status|refresh|merge`; `resident` не портирован. `src/proto/commands.rs` содержит `brawler_index`/`BRAWLER_ID_BASE`.
- Состояние сборки: `Cargo.toml` (edition 2021, deps serde/serde_json/rand/...), **нет `Cargo.lock`, `target/`, `docs/`; `cargo`/`rustc` в Termux не установлены** → не компилировалось здесь.

### `/data/data/com.termux/files/home/phone-nulls` (JS-клиент версии 18–19.12)
- `lib/Protocol.js`: `team-brawler` → 14375 v23 (int32 slot + int32 числовой id), `ready`/`unready` → 14355 v9 (bool). `lib/Actions.js`: команда `team-brawler` помечена `experimental`, подтверждение по 24124; **команд 525 и 560 (покупка/выбор) нет**.
- `docs/REQUESTS.md` (+ `docs/native/team-brawler-*.md`): подробный разбор 14375, живые пробы на 69.252 — сервер молча игнорирует 14375; `14355` при дублях даёт 24129 код 17.
- `lib/ProxySources.js` (57 источников), `tools/proxy-watch.js`, `tools/pool-refresh.js`, `tools/vless-bridge.js`, `tools/register-*.sh`; `ProxyPool.js` в phone-nulls нет (он в `client`).
- `.runtime/*`: логи/скрипты комнат/чата/прокси, готовых скриптов покупки/ready-цикла нет.

### Telegram-бот `/data/data/com.termux/files/home/phone-bot/tg-nulls/bot.js`
- Только команды Telegram-бота (атаки/комнаты/прокси-статус, «готово» — это текст UI), логики 560/525/14355/ClientInput нет.

### Прочее проверено
- `git` в `client`: ветки `full`, `public-clean`, `restore-0.3.4`; stash пуст; в истории только старый `team-brawler` 14375 (experimental), коммитов/файлов с 560/525/автоготовностью нет. Рабочее дерево `full` содержит незакоммиченные правки `BattleProtocol.js`, `BattleSession.js`, `Client.js`, `CLI.js`, `Fleet.js`, `ProxyConnect.js`, `ProxyPool.js`, `ProxyRotator.js`, `Resident.js` и новые tools.
- `unique` старые каталоги `rev` (ozon/kaspi), `solo` (steppe-climate-ml), `nb_classes2`, `koch-bot`/`kochwork` (старые APK/сервер, не v70-клиент), `gemini-guest-duo` (Telegram Gemini) — по теме готовых скриптов нет.
- `.codex/history.jsonl` и `memories/raw_memories.md` / `phase2_workspace_diff.md`: только упоминания v70 (APK/моды/версии), скриптов покупки/ready нет.
- opencode-сессии прошлых агентов: отчёты лежали в `/data/data/com.termux/files/home/nulls-v70/.runtime/subagents/*.md` (`purchase-semantics.md`, `wire-format.md`, `home-parser.md`, `cli-plan.md`), **сам каталог `nulls-v70` сейчас отсутствует** — содержимое сохранено в текстах сессий `ses_d55f4d4a*`, `ses_d55f4d4d0f*`, `ses_d55f4d4ce*` (см. раздел 2). `HomeData.js` (парсер 24101: selectedBrawlers, brawlers, resources) тоже был в `nulls-v70/lib/` — на диске не найден, только описание в сессии.

## 4. Логи живой проверки (`.runtime/`)
- `duo-koch.log`, `duo-bratan.log`: обе цели прошли гонку прокси и вышли в комнату `XDFWWWQ` (`DUO_WIN`), отправили 525 (`16:1` / `16:2`), затем 560 (`16:1`), получили `24124`, но `brawler` у участников остался `16:0` → **выбор/покупка не подтверждены**, далее `disconnected` и рестарт гонки.
- `proxy-run-bratan.log`: онлайн через `http://45.224.22.63:999`, `24101`, `24124` (Братан/Коч), `leave-room`, далее лог обрывается.
- `pool-loop.log`: 58/61 источников, raw ~50k, unique 4000, tcp ~1100, game ~29–69 валидных за цикл.
- `.runtime/proxies.json`/`proxies.txt`, `.runtime/duo-proxies.txt` (~62 KB), `.runtime/raw-proxies.txt` (~62 KB), `.runtime/bratan-good.txt(.json)` — готовые списки прокси.

## 5. Сопоставление с `/storage/emulated/0/Download/Telegram/id_annotated.txt`

Файл: 396 строк, 44 646 байт, md5 `044a6aa84fda7f2ffff70c66ec335169`, шапка `tg: @ApkServerBs`. Это общий справочник ID сообщений (10100–28363, 14350–14867) и серверных/клиентских команд (204–224, 500–542) — **не привязан к бинарнику v70.877**.

| ID | Аннотация в `id_annotated.txt` | Сопоставление с реверсом v70.877 / сессиями |
|---|---|---|
| **14355** | `TeamSetMemberReadyMessage` — «отметка готовности участника» | **Совпадает.** В `libg.so` v70: пакет 14355, version 9, тело `bool`; в `Protocol.js` — `ready`/`unready` → 14355 v9. |
| **525** | `LogicSelectCharacterCommand` — «выбор персонажа» | **Совпадает.** Реверс v70: type getter `0xee2de8` (`0x20d`), тело `DataReference(16,index) + int8 slot(0)` внутри `EndClientTurn 14102 v9`. |
| **519** | `"LogicPurchaseOfferCommand"` — «покупка предложения/оффера» | **Совпадает** с выводом сессии `Purchase/select call sites in libg`: 519 — магазинный offer/bundle (`TID_SHOP_CLAIM`, `PurchaseOfferHighlightPopupHandler`), отдельно от 560. |
| **520** | `LogicLevelUpCommand` — «повышение уровня» | **Согласуется с сессией:** в v70 `0xed8bcc(this, ref, bool)`, вызывает level-cost хелперы из Hero-Info (`upgrade_brawler_click`), т.е. прокачка/level-up, **не** покупка бойца. |
| **560** | **Отсутствует** (список команд обрывается на 542, 560 не перечислен) | Единственный источник формата 560 — дизасм `libg.so` v70.877 и отчёт `purchase-semantics.md` (сессия `ses_d55f4d4ceffeiSwrliv8q6J5WC`): `LogicPurchaseBrawlerCommand`, `DataReference(16,index)`, unlock бойца через Recruit Road. |
| **14375** | **Отсутствует** (есть 14373 `TeamBotSlotDisableMessage`, 14375 пропущен) | В v70 это `ChangeBrawlerMessage` v23 (int32 slot + int32 id), живым сервером молча игнорируется. В аннотации не значится — ещё один признак, что список неполный/не v70. |
| **500** | `LogicGatchaCommand` | **Расхождение:** в v70 фабрика `0xec11c8` для id 500 уходит в null/default путь `0xec221c` (сессия `purchase-semantics`), т.е. аннотация от другой версии/сервера. |
| **521 / 531** | `LogicPurchaseHeroLvlUpMaterialCommand` / `LogicCancelPurchaseOfferCommand` | Полезный контекст: покупка материалов прокачки и отмена оффера — отдельные команды, не 560. |

Вывод: `id_annotated.txt` подтверждает имена/семантику **525 (выбор), 519 (покупка оффера), 520 (level-up), 14355 (ready)** и полезен как карта соседних ID, но **не содержит 560 и 14375** и содержит несовместимый с v70 `500` — для покупки бойца (560) и выбора в лобби (14375/525) опираться только на реверс `libg.so` v70.877 и живые пробы.

## 6. Рекомендуемый порядок для koch/bratan
1. Обновить пул: `cd /storage/emulated/0/nulls-tools/client && NULLS_NO_DIRECT=1 node tools/proxy-pool.js once --budget-ms 90000 --candidates 4000 --concurrency 250 --game-concurrency 100` (или `sh .runtime/refresh-pool.sh`).
2. Купить бойца вне комнаты и выбрать в лобби: `node tools/brawler-setup.js --account accounts/koch.json --proxy <URL> --brawler 16:N --code XDFWWWQ` (выйти 14353 → 560 → 525 → join-room). Тот же скрипт для `bratan.json`.
3. Автоготовность + онлайн + движение: `node tools/duo-race.js --account accounts/koch.json --code XDFWWWQ --brawler 16:N --slot 0 --ready-ms 2000` (без `--buy`), параллельно для `bratan.json` с другим `--slot`/`--brawler`.
4. Если 560 в лобби/вне лобби даёт `24129` — проверить payload `000101b0080000000010NN` (v9, tick=1) и альтернативный `--version 0`; 525 отправлять только внутри комнаты (`0001018d080000000010NN00`).
