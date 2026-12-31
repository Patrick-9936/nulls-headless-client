# nulls headless client

[![ci](https://github.com/Patrick-9936/nulls-headless-client/actions/workflows/ci.yml/badge.svg)](https://github.com/Patrick-9936/nulls-headless-client/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/Patrick-9936/nulls-headless-client)](https://github.com/Patrick-9936/nulls-headless-client/releases)
[![node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen)](package.json)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Клиент протокола **Nulls Brawl 70.877** для Node.js: аккаунты, клубы, лобби, друзья,
наблюдение за боями и несколько онлайн-сессий одновременно. Без игры, без root, без
правки APK — только сеть и протокол.

Проект неофициальный и не связан с Supercell или Nulls. Подробности — [`LICENSE`](LICENSE).

Нужен только Node.js 20+: клиент запускается на **Windows, Linux, macOS и Android (Termux)**.
Что где работает и какие есть ограничения — [`docs/PLATFORMS.md`](docs/PLATFORMS.md).

## Что умеет

| Область | Возможности |
|---|---|
| Аккаунты | создание гостя, вход по сохранённому токену, регион, смена устройства, блокировка файла от двух сессий |
| Клубы | создание, вход, чат, лента, заявки, роли, кик, приглашения, настройки, топ, рекомендации |
| Лобби | создание комнаты и вход по коду, приглашения друга и соклубника, ответы, режим и карта, готовность |
| Друзья | добавление по тегу, принятие, отказ, удаление, список и онлайн |
| Бой | подбор, отмена, загрузка боя, UDP-кадры `24109 VisionUpdate` v70.877 (свой персонаж, игроки, сущности, события) |
| Автономный `play` | движение по waypoint/к ближайшему врагу, атака, супер, гаджет, эмоция, спрей, гиперзаряд через UDP-инпуты `10555` |
| Наблюдение | Brawl TV (каналы, следующий игрок, поток) и `spectate` по тегу/каналу с live-разбором `VisionUpdate` |
| Песочница `20108` | изолированный worker + `node:vm`: `api = {bindings, libg, libc, send}`, эмуляция `NativeFunction`/`$armv8_armv7` по байтам `libg.so`, ответы в `10321` |
| Лицензия | автообновление блока из `bs-apk-mirror` по HTTP Range, cron-обёртка, автоподмена при входе по `LoginFailed 8/11` |
| Флот | запуск десятков ботов, команды на лету, пауза и возобновление, статусы |
| Интерфейс | интерактивное меню, CLI, четыре языка (ru / en / tr / zh), JSON-вывод для скриптов |
| Связка | Nulls Connect: PIN на e-mail, bearer-токен, bind игрового аккаунта |

Что проверено на v70 и живом сервере, а что пока нет — [`docs/VERIFICATION-v70.md`](docs/VERIFICATION-v70.md),
история проверок — [`docs/VERIFICATION.md`](docs/VERIFICATION.md) и
`node Program.js features`.

## TypeScript-сборка

В ветке `typescript-migration` все исходники — `.ts` (172 файла) и компилируются через `tsc` в `dist/` (CJS, ES2022).
149 файлов проходят полную проверку типов, 23 ещё с `// @ts-nocheck` (только вендорный `Crypto/NaClNative19.ts` + 22 теста).
Запуск и тесты — из `dist/`: `npm run build && node dist/Program.js help`, `npm test`.
Статус, список файлов, сборка и подводные камни — [`docs/TYPESCRIPT.md`](docs/TYPESCRIPT.md).

## Быстрый старт

### Одним файлом

Скачайте `Nulls.js` из [последнего релиза](https://github.com/Patrick-9936/nulls-headless-client/releases/latest)
и запустите:

```sh
node Nulls.js
```

Нужен Node.js 20+, зависимости уже внутри. Управление: стрелки, enter, esc, ctrl+c.
При первом запуске рядом появится `.nulls-single-<версия>` с настройками и аккаунтами —
не удаляйте её, в ней живут ваши сохранённые входы. Подробнее: [`docs/TUI.md`](docs/TUI.md).

### Из git

```sh
git clone https://github.com/Patrick-9936/nulls-headless-client.git
cd nulls-headless-client
npm ci --ignore-scripts
node TUI.js
```

### Из zip в Termux

Распаковывайте **в домашнюю папку**, не запускайте из общего хранилища Android —
там нет прав на создание файлов состояния:

```sh
pkg install nodejs unzip
unzip /sdcard/Download/nulls-headless-client-0.5.1.zip -d "$HOME"
cd ~/nulls-headless-client-0.5.1
node Program.js create-account --account accounts/bot-1.json --name 'МойБот' --once
node Program.js login --account accounts/bot-1.json
```

В zip зависимости и блок лицензии уже входят. Ник задаётся при регистрации, сменить его
потом нельзя.

## Аккаунты

`accounts/*.json` содержат `passToken` — это и есть вход. Сохраняйте файлы: удаление
аккаунта создаёт нового гостя, а не восстанавливает прежнего. Один файл аккаунта может
использовать только одна сессия; это защищает `lib/AccountLock.js` и файл `.lock`.

Архив релиза не содержит готовых аккаунтов — только код, зависимости и блок лицензии.

## Язык интерфейса

```sh
node Program.js lang           # текущий язык, режим и источник
node Program.js lang tr        # зафиксировать язык в config.json
node Program.js lang auto      # вернуть авто-выбор по системе
node Program.js help --lang en # разовый запуск на другом языке
```

Поддерживаются `ru`, `en`, `tr`, `zh`. По умолчанию включён авто-режим
(`uiLanguage: "auto"`): язык берётся из `NULLS_LANG` / `LC_ALL` / `LC_MESSAGES` / `LANG`,
затем из системной локали Node (`Intl`), иначе `ru`. Явный `--lang` важнее конфига,
конкретный код в `uiLanguage` важнее окружения.

Переключение языка интерфейса **не** меняет раскладку логина: `locale` уходит только в
legacy-логин, а `preferredLanguage` / `storefront*` — только в modern, и включать modern
вслепую небезопасно (issue #3). Как добавить свой язык — [`docs/I18N.md`](docs/I18N.md).

## Несколько ботов

```sh
node tools/fleet.js start --first 1 --count 3 --name-prefix 'МойБот' --concurrency 3
node tools/fleet.js status
node tools/fleet.js command --bot 1 --action create-club --club-name 'НашКлуб'
node tools/fleet.js command --bot 2 --action join-club --club-tag '#ТЕГ_ИЗ_ОТВЕТА'
node tools/fleet.js stop
```

`--first` и `--count` задают файлы `accounts/bot-N.json`, `--name-prefix` применяется
только к новым аккаунтам. Ошибка одного бота не замораживает очередь: отказ виден в
`clubError`, уже вошедший бот остаётся онлайн. Есть `retry`, `pause`, `resume`.

Фоновый процесс пишет `fleet.log` и `fleet-status.json`, переподключается после разрыва и
просит termux wake-lock (на Windows/Linux/macOS — no-op). Android всё равно может прибить
Termux — для постоянной работы нужен сервер, а не телефон. Наличие процесса не значит, что
все боты вошли: смотрите `states` и `bots`. `--timeout` — миллисекунды.

### Наблюдение и реестр

```sh
node Program.js watch                    # живой дашборд: статусы, метрики, хвост fleet.log
node Program.js watch --once --json      # один кадр в JSON
node tools/accounts.js list              # реестр accounts/index.json: теги, имена, клубы
node tools/accounts.js stats
node tools/accounts.js prune --dry-run   # что можно удалить, ничего не удаляя
```

`watch` читает `fleet-status.json`, `fleet.pid`, `fleet.log`, `accounts/index.json` и
`.runtime/results`; флаги `--interval`, `--log-lines`, `--bots 1:13`, `--no-color`:
[`docs/WATCH.md`](docs/WATCH.md). Реестр и `prune` (файлы с токенами не удаляются никогда):
[`docs/ACCOUNTS.md`](docs/ACCOUNTS.md).

`fleet-status.json` содержит `metrics`: uptime, входы, провалы, `avgLoginMs`, `p95LoginMs`,
`avgRttMs` (время «запрос→ответ», окно 50), счётчики команд. Статус пишется не чаще 2 раз в секунду (коалесирование событий);
`--status-interval 0` возвращает запись на каждое изменение. `fleet.log` ротируется
(5 МБ × 3 архива, `--log-max-bytes`, `--log-keep`), `.runtime` чистится от старых
результатов и зависших команд. Подробности — [`docs/FLEET.md`](docs/FLEET.md).

## Лобби и бой

Команды лобби и боя лучше отправлять через `fleet command`: так сохраняется одна
онлайн-сессия, а не открывается новая на каждую команду.

```sh
node tools/fleet.js command --bot 1 --action create-room --type 0
node tools/fleet.js command --bot 1 --action chat --text 'Привет'
node tools/fleet.js command --bot 1 --action matchmake
node tools/fleet.js command --bot 1 --action cancel-matchmake
node tools/fleet.js command --bot 1 --action leave-room
```

`--type 0` — обычная команда, `--type 1` — дружеский бой. В обычной команде сервер
запрещает одинаковых бойцов. Выбор бойца в лобби — `team-brawler --brawler <id> [--slot 0]`
(пакет 14375, экспериментальная: раскладка восстановлена из libg, живьём сервер её пока
не подтвердил — см. [`docs/REQUESTS.md`](docs/REQUESTS.md)).

### Выбор бойца в лобби

```sh
# выйти из комнаты, выбрать бойца (525) и вернуться по коду; проверяется по TeamData (24124)
node Program.js equip-brawler --account accounts/koch.json --brawler 16:5 --code XABCQDL
```

`LogicSelectCharacterCommand` (525, `EndClientTurn 14102 v9`, тело `DataReference(16,index) + int8 0`)
сервер применяет только вне команды; отправка 14354/14375 в лобби не меняет `members[own].brawler`.
Команда `equip-brawler` сама делает `14353 leave-room → 525 → join-room --code → сверка 24124`.
Покупка `560 LogicPurchaseBrawler` и прокачка `520` в v70 живым сервером пока не подтверждены
(560 в тесте обрывает соединение), поэтому в этой версии их нет.

### Автономный бой (`play`) и UDP-инпуты

`--battle-transport udp` включает боевой UDP-канал (через SOCKS5 или напрямую). Кадры
`24109 VisionUpdate` v70.877 разбираются полностью (свой персонаж, игроки, сущности,
события `move/damage/heal/death/revive/spawn/despawn`), входящие инпуты шифруются
`UdpCipher` (XSalsa20-Poly1305 из `24112`, пустой ключ — plaintext-путь). `BattleSession`
умеет отправлять `move/moveBy/stop/attack/attackAngle/super/superAngle/gadget/emote/spray/
hypercharge/overcharge` и хранит очередь неподтверждённых инпутов по `handledInputs`.

```sh
node Program.js play --account accounts/bot.json --seconds 20 --matchmake --license-pool
node Program.js play --account accounts/bot.json --seconds 15 --matchmake --gadget --emote 1 --hypercharge --spray 2 --license-pool-path .runtime/license-pool
node Program.js play --account accounts/bot.json --seconds 10 --waypoint 2700,9000 --gadget --emote 1 --hypercharge --license-path /sdcard/nulls-license-1.bin
node Program.js play --account accounts/bot.json --code X5AMWKM --spray 2 --blind
```

Флаги: `--seconds N` (по умолчанию 20), `--matchmake` (соло сам создаёт комнату type 0) /
`--code X...` / `--practice` / комната по умолчанию (`--room-type N`), `--waypoint x,y`,
`--gadget`, `--emote N`, `--hypercharge`, `--spray N`, `--force-super`, `--blind`
(двигаться без `VisionUpdate`), `--no-attack`, `--no-super`, `--attack-interval MS`,
`--control-interval MS`, `--battle-wait SEC`, `--license-pool` / `--license-pool-path DIR`
(свежий блок из приватного пула), `--license-path FILE` (локальный блок вместо общего
`client-license.bin`). Команда печатает JSON-отчёт (`loading20559`, `endpoint`, `license`,
`visionFrames`, `decodedFrames`, `own`, `ownStart`, `ownMoved`, `entities`, `characters`,
`inputAck`, `framesWithAck`, `bindings`, `controller.stats`, `udp`). Контроллер — `lib/BattleController.js`,
запуск — `lib/Play.js`; stale `24112` при входе игнорируется, контроллер привязывается к
свежей UDP-сессии. Подробности: [`docs/BATTLE_UDP.md`](docs/BATTLE_UDP.md) и
[`docs/BATTLE-LIVE.md`](docs/BATTLE-LIVE.md).

### Brawl TV и наблюдение

```sh
node Program.js brawl-tv-channels --account accounts/bot.json --once
node Program.js brawl-tv-next --account accounts/bot.json --channel 2 --once
node Program.js brawl-tv --account accounts/bot.json --channel 2 --seconds 30
node Program.js spectate --account accounts/bot.json --tag '#TAG' --seconds 30
node Program.js spectate --account accounts/bot.json --brawl-tv --channel 2 --seconds 30
node Program.js stop-spectate --account accounts/bot.json --once
```

`14104 StartSpectateMessage` v70.877 несёт третий nullable byte-array (Brawl TV передаёт
`null`), после `20559`/`24112` клиент держит UDP-сессию (`10555` каждые 50 мс), принимает
`24109 VisionUpdate` и корректно завершает наблюдение по `24105`/`23456`/`--seconds`.
Подробности: [`docs/BRAWL_TV.md`](docs/BRAWL_TV.md).

Прогресс подбора (`x/6`, `x/10`) приходит от сервера и виден в `matchmaking` статуса.
В `tools/candidates.js` следующий бот по умолчанию ждёт назначения матча предыдущему
(`--max-queued 1`): [`docs/MATCHMAKING.md`](docs/MATCHMAKING.md).

Полный список команд и параметров — [`docs/COMMANDS.md`](docs/COMMANDS.md); статусы
функций — `node Program.js features`.

Важное правило проекта: успешная отправка пакета не считается выполненным действием.
Если сервер не подтвердил, вы получите `confirmed: false`, отказ или таймаут. Заявки,
регионы и встроенные боты: [`docs/REQUESTS.md`](docs/REQUESTS.md). Непроверенные команды
помечены экспериментальными и требуют `--experimental`.

## Nulls Connect

Привязка игрового аккаунта к identity на `connect.nulls.gg`: PIN на e-mail, bearer-токен,
bind по JWT из `LoginOk`.

```sh
node tools/connect.js pin --email you@example.com
node tools/connect.js confirm --email you@example.com --pin 1234
node tools/connect.js bind --account accounts/bot-1.json     # привязать
node tools/connect.js links
node tools/connect.js unbind --account accounts/bot-1.json   # отвязать
node Program.js login --account accounts/bot-1.json --connect-bind  # привязать сразу при входе
```

Токен хранится в `.runtime/connect.json` с правами `0600` и не попадает в git.
`--connect-bind` необязателен: без bind-токена или bearer шаг пропускается, вход остаётся
успешным. Полный цикл, переменные окружения и таблица ошибок:
[`docs/CONNECT.md`](docs/CONNECT.md).

## Свои скрипты

Скрипты можно держать вне репозитория и копировать в `tools/`: они подключают модули
клиента относительными путями. Контракт совместимости — что гарантируется, а что может
измениться — [`docs/SCRIPTS.md`](docs/SCRIPTS.md).

```sh
cp /sdcard/nulls-tools/*.js ~/nulls-headless-client/tools/
cd ~/nulls-headless-client
node tools/club-rush.js help
```

В репозитории уже есть `tools/fleet.js` (флот), `tools/connect.js` (Nulls Connect),
`tools/candidates.js` (регистрация кандидатов с бюджетом памяти), `tools/proxy-watch.js`
(сбор рабочих прокси), `tools/test-session.js` (ограниченный интеграционный тест).

## Обновление под новый APK

```sh
node Program.js update --check
node Program.js update --account accounts/offline-bot.json
node Program.js update --watch --interval 1800 --account accounts/offline-bot.json
node Program.js update --rollback
```

Обновление читает установленный APK и серверный fingerprint, изменения применяются после
проверки `LoginOk` и `Home`. Нужен существующий **отключённый** аккаунт: блокировка не
даст двум сессиям войти одновременно. Для APK есть `--apk PATH`, `--split-apk PATH`, для
ресурсов — `--no-apk`; извлечение требует python и aapt2. Скрипт не скачивает игру.
Смена криптографии в следующем major может потребовать правок кода — совместимость с v70
не гарантируется.

Как обновить `config.json` и блок лицензии вручную: [`docs/APK-UPDATE.md`](docs/APK-UPDATE.md).

## Автообновление лицензии

Блок лицензии (`client-license.bin`, запись APK Signing Block `0x544e3713`) обновляется
из зеркала [`bs-apk-mirror`](https://github.com/Patrick-9936/bs-apk-mirror) без скачивания
APK целиком: читаются только `latest.json` и два HTTP Range-окна (ZIP EOCD + signing block).
Метаданные последнего скачанного APK кэшируются в `.runtime/license-meta.json`
(`apk.sha256`, версия/сборка, размер и sha блока, `updatedAt`); если sha из `latest.json`
совпадает с кэшем и `client-license.bin` на диске не менялся, Range-запросы не делаются.

```sh
node tools/update-license.js --json              # проверить, ничего не писать
node tools/update-license.js --check             # код 0 — свежая, 1 — устарела, 2 — ошибка
node tools/update-license.js --write             # скачать и атомарно записать блок
node tools/update-license.js --write --if-stale  # авто-режим: без лишних Range, 0 при недоступном зеркале
node tools/update-license.js --timeout 10000 --mirror URL --url URL --force
sh tools/update-license.sh                       # обёртка для cron с логом .runtime/update-license.log
```

Пример cron (Termux `crond`, ежедневно в 04:00):

```cron
0 4 * * * /data/data/com.termux/files/home/nulls-tools/client/tools/update-license.sh
```

`tools/update-license.sh` пишет сводку в `.runtime/update-license.log` (последние ~500 строк),
возвращает 0 при свежей/обновлённой лицензии или недоступном зеркале и ненулевой код только
при реальной ошибке. В `package.json` есть `npm run license:update`, `license:check`,
`license:auto`, `license:auto:sh`.

**Вход с автоподменой.** Для CLI-команд `login` и `create-account` перед подключением
проверяется кэш: если метаданные отсутствуют/не совпадают с файлом или блок невалиден,
лицензия обновляется до входа; если сервер отвечает `LoginFailed error=8/11` (блок не от
этой сборки/устарел), клиент сам скачивает свежий блок, пишет его атомарно и **один раз**
повторяет вход. В лог идёт `[license] updated 696 B (sha …) from mirror` или
`[license] update failed: …`. Библиотечный `Client` и юнит-тесты сеть не трогают.

Управление:

- `config.json` → `"autoUpdateLicense": false` (или `--no-auto-license`, или
  `NULLS_AUTO_UPDATE_LICENSE=0`) отключает автоподмену; `--auto-update` включает явно;
- `NULLS_LICENSE_MIRROR` — другое зеркало `latest.json`, `NULLS_LICENSE_TIMEOUT_MS` /
  `config.licenseUpdateTimeoutMs` / `--timeout` — таймаут запросов;
- `--json` печатает один объект результата: `ok`, `status` (`fresh|updated|available|offline|error`),
  `changed`, `wrote`, `cached`, `skippedNetwork`, `licence_size`, `licence_head`, `mirror`, `error`.

### Своя лицензия: файл, APK, установленная игра, папка

Автообновление из публичного зеркала по умолчанию **выключено** (`config.autoUpdateLicense: false`)
и никогда не перезаписывает пользовательский источник. Лицензию можно взять откуда угодно:

```sh
# готовый блок 0x544e3713 (файл .bin, 695/696/1295 Б и др.) — файл не изменяется
node Program.js login --account accounts/bot.json --license-file /sdcard/nulls-license-1.bin

# папка с блоками (*.bin): локальный пул, блок на аккаунт, burn+следующий при LoginFailed 8/11
node Program.js login --account accounts/bot.json --license-dir ./licences

# вырезать лицензию из APK (signing block, читается только хвост APK, не весь 1.36 ГБ)
node Program.js login --account accounts/bot.json --license-apk /sdcard/nb_70.877_release_27b91f81.apk

# вырезать из установленной на этом Android Null's Brawl (pm path daniillnull.nulls.brawlstars)
node Program.js login --account accounts/bot.json --license-installed
```

- `--license-file PATH` (синоним `--license-path`) — если передан файл, он читается как есть
  (валидируется раскладка `60+len1+len2`), в лог идёт `[license] using file … (not overwritten)`;
  при `LoginFailed error=8` клиент **не перезаписывает** файл, а пишет причину и предлагает
  `--license-file/--license-apk/--license-installed/--license-dir/--license-pool`. Если путь —
  папка, работает как `--license-dir`.
- `--license-dir DIR` — локальный пул: файлы `*.bin` (любые имена, в т.ч. `nulls-license-1.bin`)
  или `<sha256>.bin` + `index.json`; выбирается детерминированно на аккаунт, кэш в
  `.runtime/licenses/` и `.runtime/license-leases/`, при `error=8/11` блок burn-ится и берётся
  следующий; можно комбинировать с `--license-rotate`.
- `--license-apk APK` / `--license-installed` — вырезают запись `0x544e3713` из signing block
  APK (`utils/LicenseMint.locateLicenceInApk`, seek-only) и сохраняют в
  `.runtime/licenses/{apk,installed}-<sha16>.bin`; исходный APK не меняется.
- Флаг `--auto-update` / env `NULLS_AUTO_UPDATE_LICENSE=1` / `config.autoUpdateLicense: true`
  включает старое автообновление из зеркала, но только для стандартного `client-license.bin`,
  когда не задан свой источник. `--no-auto-license` выключает его принудительно.

## Приватный пул лицензий

Публичный `client-license.bin` (`35183bb4…`) одинаков у всех и лежит в открытом
репозитории; сервер его уже режет (`LoginFailed error=8`). Приватный пул в
`Patrick-9936/nb-fresh` (`licenses/index.json` + `licenses/<sha256>.bin`) даёт каждому
аккаунту отдельный подлинный 696-байтный блок (`0x544e3713`).

```sh
# GitHub API приватного репозитория; токен только из env/config
LICENSE_POOL_TOKEN=$(gh auth token) NULLS_LICENSE_POOL=1 \
  node Program.js login --account accounts/bot-1.json --once --license-pool

# локальная копия пула / .runtime/license-pool
node Program.js login --account accounts/bot-1.json --once --license-pool --license-pool-path .runtime/license-pool

# будущий VPS/Worker: JSON {licenses:[{sha256,url?}]} или прямой 696-байтный ответ
node Program.js login --account accounts/bot-1.json --once --license-pool \
  --license-pool-url https://pool.example/licenses.json

node tools/license-pool-fetch.js list --json       # npm run license:pool:fetch
node tools/license-pool-fetch.js lease --account accounts/bot-1.json --json
```

- Включается `--license-pool`, `config.licensePool` (`true` или объект) или
  `NULLS_LICENSE_POOL=1` (не-булево значение — путь локального пула). По умолчанию
  выключен; `--no-license-pool` выключает явно.
- Флаги/env: `--license-pool-repo` (`LICENSE_POOL_REPO`, default `Patrick-9936/nb-fresh`),
  `--license-pool-dir` (`LICENSE_POOL_DIR`, default `licenses`), `--license-pool-ref`
  (`LICENSE_POOL_REF`, default `main`), `--license-pool-format raw|base64`
  (`LICENSE_POOL_FORMAT`), `--license-pool-url` (`LICENSE_POOL_URL`),
  `--license-pool-path` (`LICENSE_POOL_PATH`), `--license-pool-timeout`
  (`LICENSE_POOL_TIMEOUT_MS`, default 8000), `--license-pool-rotation SEC`
  (`LICENSE_POOL_ROTATION`, `config.licensePoolRotation`), `--license-rotate`.
- Токен: `LICENSE_POOL_TOKEN` → `config.licensePoolToken`/`licensePool.token` →
  `GITHUB_TOKEN` → `GH_TOKEN`. Флага для токена нет; в логи/JSON/ошибки он не
  попадает. Анонимный GitHub API — 60 req/h, с токеном — 5000 req/h; список и блок
  кэшируются, повторный вход того же аккаунта сеть не трогает.
- Аренда детерминированная по ключу аккаунта (`hi`/`lo`, deviceId, путь файла):
  `.runtime/license-leases/<account-key>.json` + `.runtime/licenses/<sha>.bin` (0600).
  Публичный блок (sha локального `client-license.bin`, `35183bb4…` есть и в пуле)
  не арендуется и не переиспользуется, пока жив любой другой блок пула.
  Ротация — `--license-rotate` или TTL (`--license-pool-rotation`). При
  `LoginFailed error=8/11` арендованный блок пишется в
  `.runtime/license-pool-burned.json`, в лог идут
  `[license] block <sha> burned (error=8), leasing next` и
  `[license] leased <sha> from pool …`, затем один повтор входа с другим блоком
  (без циклов). Нет живых блоков — fallback на автообновление зеркала (или исходная
  ошибка); нет токена/сети/пула — предупреждение `[license] pool unavailable: … —
  using local client-license.bin` и вход по локальному блоку.
- `LoginFailed error=8/11` на общем `client-license.bin` (без пула) по-прежнему
  обрабатывается автообновлением из зеркала.

Подробности: [`docs/LICENSE-SOURCE.md`](docs/LICENSE-SOURCE.md) → «Клиентский приватный
пул (0.5.3)», `docs/COMMANDS.md`, `tests/license-pool-client.test.js`.

## Прокси

```sh
node Program.js login --account accounts/bot-1.json --proxy-file proxy.json
node tools/proxy-watch.js --pool-limit 500
```

`proxy.json`: `{"url":"socks5://HOST:PORT"}` или
`{"url":"http://HOST:PORT","username":"USER","password":"PASS"}`. Есть
`--proxy-pool-file working-proxies.json` и сборщик `tools/proxy-watch.js`. Рабочим
считается туннель, получивший корректный `ServerHello` от сервера игры. Трафик устройства
не перенаправляется.

Автоматический самовосстанавливающийся пул (61 публичный список socks5/socks4/http → TCP →
ClientHello/ServerHello, скоринг, ротация per-account, два VPS + merge):

```sh
node tools/proxy-pool.js once
node Program.js login --account accounts/bot-1.json --proxy-pool .runtime/proxies.json --once
node Program.js login --account accounts/bot-1.json --proxy socks5://HOST:PORT --once
```

Подробности: [`docs/PROXY-POOL.md`](docs/PROXY-POOL.md).

## Диагностика

```sh
node Program.js help
node Program.js info
node Program.js features
node Program.js room-code X5AMWKM
node Program.js tag-decode '#GL0J2CPP0'
node Program.js account-info --account accounts/bot-1.json
```

`--dump` сохраняет пакеты в `PacketsDumps/`, включая данные входа: не публикуйте дампы и
токены. Код комнаты раскрывает её ID, но не прошлые и будущие комнаты:
[`docs/ROOM_CODES.md`](docs/ROOM_CODES.md). Возраст в Nulls не подтверждается, `--age`
отклоняется. Supercell ID не реализован, дружба работает по игровому тегу.

Brawl TV: `brawl-tv`, `brawl-tv-channels`, `brawl-tv-next` — [`docs/BRAWL_TV.md`](docs/BRAWL_TV.md).
Ограниченный тест в Codespaces — [`docs/CODESPACES.md`](docs/CODESPACES.md).

## Разработка

```sh
npm ci --ignore-scripts
npm test            # node --test, весь набор
npm run check       # синтаксис + info
npm run lint        # то же, для CI
node Nulls.js --self-test
```

Один тест: `node --test tests/<файл>.test.js`. Стиль — prettier и editorconfig в корне,
правила — `eslint.config.mjs`. Как устроен репозиторий и как добавить команду или пакет:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Как контрибьютить:
[`CONTRIBUTING.md`](CONTRIBUTING.md).

## Сборка релиза

```sh
npm run bundle        # zip + Nulls.js + sha256
npm run bundle:check  # пересобрать в $TMPDIR и сверить с закоммиченным Nulls.js
```

Сборка воспроизводима: `node_modules/.package-lock.json`, npm-кэши и `node_modules/.bin`
в бандл не попадают, отметки времени в zip фиксированы, поэтому архив собирается
байт-в-байт. Содержимое `Nulls.js` CI сверяет по хешу (а не по байтам файла: сам gzip
зависит от версии zlib в системе). Расхождение — красный CI. `Nulls.js` в корне —
готовая сборка, шаблон запуска — `tools/single-file.template`. Тег `vX.Y.Z` запускает
релизный workflow; пошагово — [`docs/RELEASING.md`](docs/RELEASING.md).

## Документация

| Файл | О чём |
|---|---|
| [`docs/COMMANDS.md`](docs/COMMANDS.md) | все команды, флаги, примеры |
| [`docs/REQUESTS.md`](docs/REQUESTS.md) | приглашения, заявки, регионы, встроенные боты |
| [`docs/MATCHMAKING.md`](docs/MATCHMAKING.md) | подбор, очереди, неизвестный исход |
| [`docs/BATTLE_UDP.md`](docs/BATTLE_UDP.md) | кадры боя по UDP и `play` |
| [`docs/BATTLE-LIVE.md`](docs/BATTLE-LIVE.md) | live-разбор `VisionUpdate` v70.877 и проверка `play` |
| [`docs/BRAWL_TV.md`](docs/BRAWL_TV.md) | наблюдение и каналы |
| [`docs/CHALLENGE-20108.md`](docs/CHALLENGE-20108.md) | `20108 executeCode`: разбор и изолированная песочница |
| [`docs/PROXY-POOL.md`](docs/PROXY-POOL.md) | пул прокси: сбор, проверка, ротация |
| [`docs/ROOM_CODES.md`](docs/ROOM_CODES.md) | коды комнат |
| [`docs/TUI.md`](docs/TUI.md) | меню, навигация, формы |
| [`docs/I18N.md`](docs/I18N.md) | языки интерфейса и как добавить свой |
| [`docs/CONNECT.md`](docs/CONNECT.md) | Nulls Connect |
| [`docs/SCRIPTS.md`](docs/SCRIPTS.md) | контракт для внешних скриптов |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | устройство проекта |
| [`docs/VERIFICATION.md`](docs/VERIFICATION.md) | что проверено на живом сервере |
| [`docs/APK-UPDATE.md`](docs/APK-UPDATE.md) | обновление под новый APK |
| [`docs/RELEASING.md`](docs/RELEASING.md) | выпуск версии |
| [`docs/CODESPACES.md`](docs/CODESPACES.md) | ограниченный интеграционный тест |
| [`docs/FLEET.md`](docs/FLEET.md) | флот: статус, команды, лимиты |
| [`docs/WATCH.md`](docs/WATCH.md) | дашборд `watch`, `--json` / `--quiet` |
| [`docs/ACCOUNTS.md`](docs/ACCOUNTS.md) | реестр аккаунтов, `prune`, токены |
| [`docs/ERRORS.md`](docs/ERRORS.md) | коды ошибок для скриптов |
| [`docs/PLATFORMS.md`](docs/PLATFORMS.md) | Windows, Linux, macOS, Android |

## Ограничения

- Игра не запускается: клиент говорит по протоколу, но не рендерит игровой мир.
- Автономный `play` и UDP-управление экспериментальны: отправка инпутов и live-декодер
  проверены на живых кадрах, но влияние на игровой результат (урон, победа) сервером не
  подтверждено; полные тела Projectile/AreaEffect/Item пока эвристические.
- Кадры Brawl TV с `flag1=true` (10 игроков): заголовок/игроки/прямоугольник разбираются,
  список объектов в этом layout не найден.
- `20108 executeCode` эмулирует только leaf-функции ARM64 (`NativeFunction`) по байтам
  `data/libg.so`; сам файл `data/libg.so` не коммитится и в релиз не входит, для эмуляции
  его нужно положить локально из APK.
- Серверные рекомендации клубов и ранжирование — на стороне сервера.
- `Supercell ID`, подтверждение возраста, смена уже заданного ника — не поддерживаются.
- Долгая работа ботов на телефоне упирается в ограничения Android, а не в клиент.

## Лицензия

Код репозитория — MIT ([`LICENSE`](LICENSE)). Права на игру, её ассеты и данные APK
принадлежат правообладателям; `client-license.bin` под MIT не попадает. Проект
неофициальный.
