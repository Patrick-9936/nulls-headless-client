# Команды

Основная форма: `node Program.js COMMAND --account accounts/bot-1.json OPTIONS`.
Для работающего бота: `node tools/fleet.js command --bot 1 --action COMMAND OPTIONS`.
`--all` выполняет команду на каждом боте последовательно. Параметры с пробелами и теги с `#` заключайте в кавычки. `--timeout 10000` — 10 секунд. `--dry-run` показывает формирование пакета без подключения.

## Аккаунт и друзья

| Команда | Параметры / результат |
|---|---|
| create-account | `--name 'Бот' [--region KZ] [--lang tr] --account accounts/new.json --once`; отдельный новый файл, регион и язык применяются после входа и сохраняются в аккаунт (`country`, `region`, `countryVerified`, `lang`, `locale`, `preferredLanguage`) |
| login | повторный вход, без `--once` удерживает сессию; `--lang tr` меняет язык аккаунта на этот и последующие входы; `--region KZ` применяет регион |
| account-region | `--region US` / `--country KZ` / `Kazakhstan` / `125` / `14:125` `[--lang tr]` `[--no-verify]`; 12998 → 24178/0, затем сверка страны в Home; страна/регион/язык сохраняются в файл аккаунта; алиас — `set-region` |
| set-region | алиас `account-region`; можно позиционно: `set-region KZ` или `--country Turkey --lang tr` |
| account-lang | `--lang tr` / `--lang tr-TR` / позиционно `account-lang tr`; сохраняет `lang`/`locale`/`preferredLanguage`, переподключается с новым Login locale для применения в текущей сессии (`--no-verify` — только сохранить); алиас — `set-lang` |
| set-lang | алиас `account-lang` |
| account-info | публичный тег, имя, сохранённый клуб без токена |
| friend | `--tag '#TAG'`; отправить заявку по игровому тегу |
| accept-friend | `--tag '#TAG'`; проверяет relationship=4 |
| decline-friend | `--tag '#TAG'`; отклонить заявку, проверяет отсутствие в списке |
| remove-friend | `--tag '#TAG'`; удалить друга |
| friends | полный серверный список |
| friends-online | только явно подтверждённые онлайн, неизвестные учитываются отдельно |
| top | рейтинг игроков: `--type 0 [--local] [--brawler 16:0]`; теги, места, очки |
| spectate | `--tag '#TAG' [--brawl-tv] [--channel ID] [--seconds N]`; цель в бою, 14104 v9 (третий nullable byte-array; для Brawl TV — null) + 20559/24112 + UDP `24109 VisionUpdate` + keepalive 10555, выход по 24105/23456/`--seconds` |
| stop-spectate | остановка наблюдения и повторный вход с подтверждением Home |
| brawl-tv | `[--channel ID]` / `--tag '#TAG' [--seconds N]`; полный поток наблюдения Brawl TV (TV-флаг true), live-разбор `VisionUpdate` |
| brawl-tv-channels | список каналов Brawl TV, ответ 24700 |
| brawl-tv-next | `--channel ID`; следующий игрок/поток канала, ответ 24701 |

Подробности Brawl TV: [BRAWL_TV.md](BRAWL_TV.md). Для `spectate` есть флаг `--brawl-tv`; старое имя `--after-death` сохранено для совместимости.

### Регион и язык аккаунта

```sh
node Program.js create-account --account accounts/tr-bot.json --name 'TRBot' --region TR --lang tr --once
node Program.js account-region --account accounts/bot-1.json --region KZ --lang ru --once
node Program.js set-region --account accounts/bot-1.json --country Turkey --lang tr --once
node Program.js account-lang --account accounts/bot-1.json --lang tr --once
node Program.js create-account --account accounts/new.json --name 'Бот' --region KE --once
```

`--region` и `--country` равнозначны и принимают код страны (`KZ`, `KE`, `TR`), `DisplayName` (`Kazakhstan`, `Turkey`), индекс (`125`) или ссылку `14:N` (`14:239`). Неизвестное значение даёт ошибку со списком стран; каталог — `node Program.js regions`. Позиционная форма `set-region KZ` тоже работает.

`--lang` задаёт язык бота/аккаунта: короткий код (`tr`, `ru`, `en`, `zh`, `kk`, `uk`, `de`, `fr`, `es`, `pt`, `az`, `uz`, `ky`, `tg`, `ar`, `id`, `ja`, `ko`, … — полный список в `lib/AccountLanguage.js`) или тег локали (`tr-TR`, `ru_RU`). Язык сохраняется в файл аккаунта как `lang`, `locale` и `preferredLanguage`; при следующем входе `Client` берёт его из аккаунта (явный `--lang` важнее сохранённого). В legacy-раскладке Login на провод уходит `locale` (`tr-TR`), в modern — `preferredLanguage`; отдельного пакета смены языка нет — язык применяется при Login/переподключении. Если у языка есть каталог интерфейса (`ru`, `en`, `tr`, `zh`), он же становится языком CLI/TUI; для остальных (`kk`, `uk`, …) интерфейс остаётся на прежнем языке, а бот получает свой `locale`.
`account-lang` (алиас `set-lang`) сохраняет язык и, если клиент уже онлайн, переподключается, чтобы новый Login locale сразу ушёл на сервер; `--no-verify` только сохраняет файл. При запуске CLI с `--lang` новый язык уже уходит в первом Login, поэтому `account-lang` возвращает `note: "Язык уже применён..."` и не делает лишний reconnect.

Пакет 12998 (`account-region`) несёт только `DataReference` класса 14: VInt класс + VInt индекс. Ответ 24178 — VInt код + `DataReference`. После кода 0 и совпавшей ссылки клиент перезапрашивает Home и сверяет страну: в ответе `countryVerified` и `homeCountry`; в файл аккаунта пишутся `country`, `region`, `countryVerified`, а при `--lang` — ещё `lang`, `locale`, `preferredLanguage`. В ответе также `regionChanged`, `previousCountry`, `language`, `locale`, `languageChanged`. `--no-verify` отключает сверку; `--verify` заставляет переподключиться даже постоянного бота fleet (по умолчанию fleet не переподключается, чтобы не обрывать сессию). Код отказа сервера попадает в текст ошибки. Неизвестный язык даёт ошибку со списком кодов.

`LoginOk.countryCode` — страна по IP: после смены региона она остаётся прежней (в живой проверке `RU`). Ориентироваться на неё нельзя; фактическая страна аккаунта — в HomeData рядом с хостом региона. Язык сервер в Home не эхо-кает — подтверждение это успешный онлайн-вход с новым `locale` и сохранённые поля аккаунта. `create-account --region/--lang` и `login --region/--lang` применяют и проверяют значения сами после подтверждения ника/Home; `play --region` также применяет регион после входа.

Живая проверка v70.877 (31.12.2026, временные гости): `create-account --region TR --lang tr` → 24178 `14:239`/0, Home `TR`, `countryVerified:true`, `lang:"tr"`; `create-account --region KZ --lang ru` → Home `KZ`, `locale:"ru-RU"`; `account-region --region KZ --lang ru` на TR-аккаунте → `previousCountry:"TR"`, `regionChanged:true`, Home `KZ`, `language:"ru"`, в файле `country:"KZ"`, `region:14:125`, `lang:"ru"`; `set-region --country Turkey --lang tr` → обратно Home `TR`, `regionChanged:true`; `account-lang --lang ru` → `language:"ru"`, `locale:"ru-RU"`, аккаунт сохранён.

## Клуб

| Команда | Параметры |
|---|---|
| create-club | `--club-name 'Название'` `[--region TR]` (по умолчанию — страна аккаунта из Home/аккаунта, не жёстко KZ); проверяет регион в 24301/24399: `region`, `requestedRegion`, `country`, `secondaryName`, `regionVerified` |
| join-club | `--club-tag '#TAG'`; в результате `region`/`country`/`club.region` выводятся из `24399` (`region` или `secondaryName`) |
| leave-club | без параметров |
| club-info | `--club-tag '#TAG'` или текущий клуб |
| club-members | список участников, теги, роли |
| club-online | участники и полученные данные присутствия; данные могут отсутствовать |
| club-chat | `--text 'Привет'`; проверяет эхо серверного сообщения |
| club-stream | разобранная серверная лента текущей сессии; `--refresh` для переподключения |
| club-requests | ожидающие заявки с текстом и ID записи |
| club-request | `--club-tag "#TAG" --text "Заявка"`; текст обязателен |
| club-answer | `--tag "#TAG" --accept=true\|false` или `--entry-id hi:lo` |
| club-description | `--description 'Текст'` |
| club-trophies | `--required-trophies 10000`; произвольные значения сервер может нормализовать |
| club-settings | `--description TEXT --type 1 --required-trophies 0 --family-friendly false [--region TR|--country TR|14:239|239]`; type: 1 открытый, 2 по приглашению, 3 закрытый |
| club-promote / club-demote | `--tag '#TAG'`; порядок member → senior → vice → president |
| club-role | `--tag '#TAG' --role member|senior|vice|president`; президентство требует явного выбора |
| club-kick | `--tag '#TAG' [--text 'Причина']` |

Изменения требуют полномочий аккаунта. Настройки сначала читаются, остальные поля сохраняются. Порог 0 и 10000 проверен; 200 сервер не применил. `--badge 8:N` и `--region` (код страны `TR`/`KZ`/`KE`, `DisplayName`, индекс или `14:N`) проверяются по свежему ответу 24301; каталоги: `club-badges` и `regions`. При изменении других полей прочитанная страна клуба сохраняется.

Сервер клуба хранит регион в `24301/24399` как `secondaryName` (код страны, например `TR`/`KZ`), а `region` DataReference обычно пустой (`null`); клиент сверяет оба поля. Регион клуба задаётся при создании (`create-club --region TR`; по умолчанию страна аккаунта) и на живом v70.877 меняется через `club-settings --region/--country` (`14316` → `24316`/свежий `24301 secondaryName:"KZ"`, `regionApplied:true`). Если конкретный сервер/клуб регион не меняет, `club-settings` не врёт: возвращает `confirmed:true, regionApplied:false` и `warning` — тогда регион нужно задавать при создании клуба (`create-club --region KZ`); уже созданный клуб с неподтверждённой сменой региона клиент пересоздать/перенести автоматически не может (это отдельные серверные операции).

## Лобби, карта и подбор

| Команда | Параметры |
|---|---|
| create-room | `--type 0` обычная команда или `--type 1` дружеская |
| join-room | `--code X...` |
| leave-room | выйти из лобби |
| team-info | последнее состояние этой онлайн-сессии, участники/бойцы/карта/код |
| chat | `--text 'Привет'` в лобби |
| team-kick | `--tag '#TAG'`; проверяет отсутствие участника |
| team-map | `--map 'ИмяИзКаталога'` (или `--location 15:N`); при неизвестной карте/режиме печатает похожие имена и список `node Program.js modes` |
| team-mode | `--mode BrawlBall`; выбирает карту этого режима из каталога |
| team-location | `--location 15:N [--modifiers 1,2]` |
| modes | `--mode BrawlBall`; каталог 468 карт из APK, доступность зависит от сервера |
| ready / unready | состояние готовности своего участника |
| matchmake | обычный подбор: `stage: queued` после 20405, `loading` после пакетов загрузки |
| equip-brawler | `--brawler 16:5` (или имя/`16000005`) `[--code X...] [--loadout 0]` — выбор бойца: выходит из комнаты (`14353` v23), шлёт `LogicSelectCharacterCommand` 525 (14102 v9: DataReference(16,index)+int8 loadout), возвращается по коду и проверяет `brawler` в 24124 |
| buy-brawler | `--brawler 16:5` (имя/`16000005`) `[--timeout 2500]` — покупка: `LogicPurchaseBrawlerCommand` 560 в 14102 v9 (DataReference(16,index)); `24129` — отказ с кодом, подтверждение — обновление состояния 24101/24124/24125; формат из libg v70.877, живая покупка не проверялась |
| level-up-brawler | `--brawler 16:5` `[--flag true] [--timeout 2500]` — прокачка: `LogicLevelUpCommand` 520 в 14102 v9 (DataReference(16,index)+bool); живьём не проверялась |
| team-brawler | `--experimental --brawler Gunslinger` (имя из `data/brawlers.json`, `16000005` или `16:5`) `[--slot 0]`; 14375, подтверждение по TeamData |
| cancel-matchmake | отменить активный подбор; подтверждение 20406 |

`team-info` и `join-room` разбирают и дружеские комнаты с пользовательской картой (флаг настроек в `24124`): `team.members` заполняется, а параметры карты лежат в `team.settings` / `team.customMap` (`mapId`, `name`, `references` режима/окружения, `creator`/`creatorName`, `version`, `blob` с длиной, zlib-потоком и распакованной сеткой, `extraPairs`, `unknownFields: 0`). Хвост v70 (`extraFlag`, `extraField`, `extraList`) читается после `modifiers`; старые ответы без настроек разбираются прежним путём. Проверено на захваченном `24124` комнаты `X4DCCS3` (`tests/fixtures/team-custom-map.bin`).

Выбор бойца в лобби — `team-brawler --experimental --brawler <id|16:N|имя>`: пакет 14375 (int32 слот + int32 числовой id бойца), подтверждение берётся из 24124 TeamData. Имена берутся из `data/brawlers.json` (`Gunslinger`, `BullDude`, …). Живьём выбор в лобби не подтверждён: в лобби из двух аккаунтов сервер принимает 14375 молча, но `brawler` в TeamData не меняет — подробности в [REQUESTS.md](REQUESTS.md#проверка-в-активном-лобби-из-двух-аккаунтов-21112026). В обычной команде одинаковые бойцы запрещены (сервер отвечает 24129 с кодом 17). Карты каталога могут отсутствовать в текущей ротации. Дружеский старт проверен двумя ботами, обычная очередь и отмена одним. Бот не управляет персонажем в самом матче.

## Бой по UDP и автономный `play`

`--battle-transport udp` включает боевой UDP-канал (SOCKS5 или напрямую). Входящие
`24109 VisionUpdate` v70.877 разбираются в `lib/BattleVision.js` (`own`, игроки,
сущности, события), шифрование `UdpCipher` — XSalsa20-Poly1305 из `24112`. Хелперы
`BattleSession`: `move/moveBy/stop/attack/attackAngle/super/superAngle/gadget/emote/
spray/hypercharge/overcharge`; очередь неподтверждённых инпутов сверяется по
`handledInputs`. Подробности: [BATTLE_UDP.md](BATTLE_UDP.md), [BATTLE-LIVE.md](BATTLE-LIVE.md).

```sh
node Program.js play --account accounts/bot.json --seconds 20 --matchmake --license-pool
node Program.js play --account accounts/bot.json --seconds 15 --matchmake \
  --gadget --emote 1 --hypercharge --spray 2 --license-pool-path .runtime/license-pool
node Program.js play --account accounts/bot.json --seconds 10 --waypoint 2700,9000 \
  --gadget --emote 1 --hypercharge --spray 2 --license-file /storage/emulated/0/licenses/block.bin
node Program.js play --account accounts/bot.json --seconds 15 --matchmake --license-dir /storage/emulated/0/licenses --license-rotate
node Program.js play --account accounts/bot.json --code X5AMWKM --blind --no-super
```

| Флаг `play` | Поведение |
|---|---|
| `--account FILE` / `--name NICK` | существующий аккаунт или новый гость |
| `--seconds N` | длительность боя, по умолчанию 20 (минимум 1) |
| `--matchmake` / `--code X...` / `--practice` | обычный подбор (соло автоматически создаёт комнату type 0) / вход в комнату по коду / тренировка; по умолчанию создаётся дружеская комната (`--room-type`, по умолчанию 1) с ботами |
| `--license-pool` / `--license-pool-path DIR` | арендовать свежий блок из приватного пула (`LICENSE_POOL_TOKEN`); явный `--license-pool-path`/`--license-pool-url` включает пул сам |
| `--license-file FILE` / `--license-path FILE` | локальный блок лицензии для этого запуска (приоритетнее общего `client-license.bin`) |
| `--license-dir DIR` | папка `*.bin` как локальный пул: lease/rotate/burn без GitHub-токена |
| `--waypoint x,y` | цель движения; без неё — ближайший враг или центр карты `2400,4500` |
| `--gadget`, `--emote N`, `--hypercharge`, `--spray N` | периодические UDP-инпуты `10555` (гаджет/супер/эмоция/спрей/гиперзаряд) |
| `--blind` | слать движение без `VisionUpdate` (fallback, если кадры ещё не пришли) |
| `--no-attack`, `--no-super`, `--attack-interval MS`, `--control-interval MS` | управление автоатакой/супером и периодами; `--force-super` шлёт супер периодически даже без заряда (проверка приёма инпута) |
| `--battle-wait SEC` | ожидание `24112` после ready, по умолчанию 12 |
| `--quiet` | скрыть предупреждения `[w]`/`[warn]` |

Команда возвращает JSON-отчёт: `mode`, `battleStarted`, `loading20559`, `endpoint`
(`host/port/session/encrypted`), `license {source,pooled,sha256,bytes,reused,rotated}`,
`seconds`, `visionFrames`, `decodedFrames`, `worldDecoded`, `worldError`,
`own {id,x,y,hp,maxHp,alive,team,ownerIndex}`, `ownStart`, `ownMoved`, `entities`,
`battleEnds`, `reready`, `rereadyErrors` (повторный `ready` после `23456`, если остаёмся в комнате),
`characters`, `projectiles`, `areaEffects`, `inputAck`, `framesWithAck`, `bindings`,
`controller {worlds, moves, attacks, supers, gadgets, emotes, hypercharges, sprays,
blindMoves}`, `udp`. Контроллер привязывается только к свежей UDP-сессии из нового
`24112` (stale `24112`, полученный при входе, игнорируется); после `ready`/`matchmake`
ожидаются `20559` и `24112`. Отправка инпутов и live-декодер проверены на живых кадрах;
игровой результат (урон/победа) сервером не подтверждён — команда считается экспериментальной.

## Приглашения в лобби

`team-invite --tag '#TAG'` проверяет принятую дружбу либо членство в вашем клубе и ждёт появления приглашения в серверном состоянии. Игрок должен быть онлайн и принимать приглашения.

`accept-invite [--tag '#ОТПРАВИТЕЛЬ'] [--code X...] [--spectator]` принимает последнее подходящее входящее приглашение. `decline-invite` с теми же параметрами отклоняет его. `invite-answer --accept=true|false` — общая форма. Если входящего пакета в сессии нет, укажите `--code`. Решение кодируется 1/2, передаётся ID комнаты. Для подтверждения отказа владелец должен быть другим ботом того же fleet; иначе результат отправки не выдаётся за подтверждение сервером.

## Заявки, события, статусы и боты

Рабочие команды: `team-request --code X... --tag "#ВЛАДЕЛЕЦ"`, `team-cancel-request`, `team-request-answer --tag "#ИГРОК" --accept=true|false`, `team-cancel-invite --tag "#ИГРОК"`, `team-event --event ID --slot N --modifier 0 [--flag true] [--extra -1]` (14362 v23, 5 полей), `team-status --status N`, `team-bot --slot N --disabled=true|false`. Подробные условия и сценарии: [REQUESTS.md](REQUESTS.md).

`invitations` показывает полученные приглашения текущей сессии.

## Экспериментальные действия

Требуют `--experimental`: `club-invite --tag "#TAG"`, `team-advertise --type N`, `practice`, `player-status --status N --extra N`, старый `team-answer --response N --extra N`. Для первых четырёх отправка проверена, требуемый результат пока не получен. Они не объявлены работающими. `player-status` проверяет ответ у онлайн-друга того же fleet. Используйте `team-status` для статуса участника лобби и `accept-invite`/`decline-invite` для приглашений.

## Локальные утилиты

`features` — статусы функций; `info` — версия и сервер; `tag-decode '#TAG'` — ID тега; `tag-encode --high 0 --low 48610317` — тег ID; `room-code --code X5AMWKM` — ID комнаты; `room-code --high 0 --low 2939074` — код. Эти утилиты не проверяют существование объектов.

Fleet: `start`, `run` (на переднем плане), `status`, `stop`, `command`, `retry`, `pause`, `resume`. `--count 3 --first 1 --name-prefix Bot --concurrency 3 --club-tag '#TAG'`. Ограничение count 1–100, concurrency 1–20. Для сохранённых аккаунтов не удаляйте accounts JSON. Отдельный процесс с тем же аккаунтом блокируется.

## Лицензия и автообновление

**Своя лицензия (не перезаписывается):**

| Флаг | Поведение |
|---|---|
| `--license-file PATH` (синоним `--license-path`) | файл блока `0x544e3713` (любая длина, валидируется `60+len1+len2`); если PATH — папка, работает как `--license-dir`; при `error=8` файл не перезаписывается |
| `--license-dir DIR` | папка `*.bin` (любые имена) или `<sha>.bin`+`index.json` → локальный пул: lease на аккаунт, burn+следующий при `error=8/11`, `--license-rotate` |
| `--license-apk FILE` | вырезать лицензию из APK (seek-only по хвосту, не читая 1.36 ГБ) → `.runtime/licenses/apk-<sha16>.bin` |
| `--license-installed` | вырезать из установленной Null's Brawl (`pm path daniillnull.nulls.brawlstars`) → `.runtime/licenses/installed-<sha16>.bin` |

Автообновление из зеркала по умолчанию **выключено** (`config.autoUpdateLicense: false`) и никогда не перезаписывает свой источник; включить для стандартного `client-license.bin` — `--auto-update`, `NULLS_AUTO_UPDATE_LICENSE=1` или `config.autoUpdateLicense: true`.

`--license-pool` работает для всех сетевых команд (`login`, `create-account`, `create-room`, `join-room`, `play`, `brawl-tv`, `spectate`, …), а не только для входа. Общий публичный `client-license.bin` сервер может заблокировать (`LoginFailed error=8`) — используйте приватный пул (`LICENSE_POOL_TOKEN`).

```sh
node tools/update-license.js --json              # статус без записи
node tools/update-license.js --check             # 0 свежая, 1 устарела, 2 ошибка/зеркало недоступно
node tools/update-license.js --write             # атомарно записать client-license.bin
node tools/update-license.js --write --if-stale  # cron-режим: кэш Range, 0 при недоступном зеркале
node tools/update-license.js --force --write     # игнорировать кэш и перечитать signing block
sh tools/update-license.sh                       # лог .runtime/update-license.log
```

Зеркало по умолчанию — `latest.json` из `bs-apk-mirror` (raw.githubusercontent.com). Блок
лицензии достаётся HTTP Range-запросами из APK Signing Block (`0x544e3713`), полный APK не
скачивается. `--mirror URL` меняет зеркало, `--url URL` — прямой APK, `--timeout MS` —
таймаут запроса, `--out FILE`/`--root DIR` — путь и корень проекта. Метаданные
(`apk.sha256`, версия/сборка, размер/head/sha блока, `updatedAt`) лежат в
`.runtime/license-meta.json`; совпадение sha с `latest.json` и файлом пропускает Range-чтение.
Запись только атомарная (`tmp` + `rename`, режим `0600`). Недоступное зеркало в `--if-stale`
даёт `status=offline` и код 0; в `--check` — код 2.

| Флаг `tools/update-license.js` | Поведение |
|---|---|
| `--json` | один JSON-объект (`ok`, `status`: `fresh` / `updated` / `available` / `offline` / `error`, `changed`, `wrote`, `cached`, `skippedNetwork`, `licence_size`, `licence_head`, `mirror`, `error`) |
| `--check` | ничего не пишет; коды выхода 0 свежая, 1 устарела, 2 ошибка/зеркало недоступно |
| `--write` | скачать блок и атомарно записать `--out` (по умолчанию `client-license.bin`) |
| `--if-stale` | авто-режим для cron: пропустить Range при совпадении кэша, вернуть 0 при недоступном зеркале |
| `--force` | игнорировать `.runtime/license-meta.json` и перечитать signing block |
| `--timeout MS` | таймаут одного запроса, по умолчанию 15000 |
| `--mirror URL` / `--url URL` | зеркало `latest.json` / прямой APK вместо зеркала |
| `--out FILE` / `--root DIR` | путь блока относительно корня и корень проекта |

NPM-скрипты: `npm run license:update`, `license:check`, `license:auto`, `license:auto:sh`.
Переменные окружения: `NULLS_LICENSE_MIRROR` (зеркало), `NULLS_LICENSE_TIMEOUT_MS`
(таймаут), `NULLS_AUTO_UPDATE_LICENSE=0|1` (автоподмена при входе).

Cron (Termux `crond`, ежедневно 04:00):

```cron
0 4 * * * /data/data/com.termux/files/home/nulls-tools/client/tools/update-license.sh
```

Вход (`login`/`create-account`) сам обновляет лицензию: до входа — если кэш отсутствует/
не совпадает или блок невалиден; после `LoginFailed error=8/11` — принудительно из зеркала
и один повтор входа. Логи: `[license] updated 696 B (sha …) from mirror` /
`[license] update failed: …`. Отключается `"autoUpdateLicense": false` в `config.json`,
флагом `--no-auto-license` или `NULLS_AUTO_UPDATE_LICENSE=0`; `--auto-update` включает явно.
`NULLS_LICENSE_MIRROR` переопределяет зеркало, `NULLS_LICENSE_TIMEOUT_MS` — таймаут.
Подробности: `README.md` → «Автообновление лицензии», `tests/license-update.test.js`.

### Приватный пул лицензий (0.5.3)

Публичный `client-license.bin` одинаков у всех и лежит в открытом репозитории — его
стоит считать рискованным/публичным. Приватный пул (`Patrick-9936/nb-fresh`,
`licenses/<sha256>.bin` + `licenses/index.json`) выдаёт аккаунту отдельный подлинный
блок. Пул по умолчанию выключен.

```sh
LICENSE_POOL_TOKEN=$(gh auth token) NULLS_LICENSE_POOL=1 \
  node Program.js login --account accounts/bot-1.json --once --license-pool
LICENSE_POOL_TOKEN=... node Program.js login --account accounts/bot-1.json --once \
  --license-pool --license-rotate
node Program.js login --account accounts/bot-1.json --once --license-pool --license-pool-path .runtime/license-pool
node Program.js login --account accounts/bot-1.json --once --license-pool \
  --license-pool-url https://pool.example/licenses.json
node tools/license-pool-fetch.js list --json
node tools/license-pool-fetch.js lease --account accounts/bot-1.json --json
node tools/license-pool-fetch.js burn --sha <sha256> --reason "LoginFailed error=8"
npm run license:pool:fetch
```

| Флаг CLI (`login`/`create-account`) | Поведение |
|---|---|
| `--license-pool` / `--no-license-pool` | включить/выключить пул (также `config.licensePool: true|{...}`, `NULLS_LICENSE_POOL=1` или путь) |
| `--license-rotate` | игнорировать кэш и арендовать следующий блок |
| `--license-pool-repo OWNER/NAME` | GitHub repo (default `Patrick-9936/nb-fresh`, env `LICENSE_POOL_REPO`) |
| `--license-pool-dir DIR` | каталог в repo (default `licenses`, env `LICENSE_POOL_DIR`) |
| `--license-pool-ref REF` | git ref (default `main`, env `LICENSE_POOL_REF`) |
| `--license-pool-format raw\|base64` | формат GitHub contents API (default `raw`, env `LICENSE_POOL_FORMAT`) |
| `--license-pool-url URL` | HTTP-пул (JSON `{licenses:[{sha256,url?}]}` или прямой блок 696 B, env `LICENSE_POOL_URL`) |
| `--license-pool-path DIR` | локальный каталог пула или `file://` URL (env `LICENSE_POOL_PATH`; `NULLS_LICENSE_POOL=/path` тоже работает) |
| `--license-pool-timeout MS` | таймаут сети, default 8000 (env `LICENSE_POOL_TIMEOUT_MS`) |
| `--license-pool-rotation SEC` | возраст lease в секундах до ротации; `true` — каждый вход (env `LICENSE_POOL_ROTATION`, `config.licensePoolRotation`) |

Токен берётся из `LICENSE_POOL_TOKEN`, затем `config.licensePoolToken`/`licensePool.token`,
затем `GITHUB_TOKEN`/`GH_TOKEN`; флага для токена нет, в логи/JSON он не попадает.
Токен нужен только для приватного GitHub API (анонимно 60 req/h, с токеном 5000 req/h).
Публичный блок (sha локального `client-license.bin`, например `35183bb4…`) из пула не
арендуется и не переиспользуется, пока жив любой другой блок.
Состояние: `.runtime/license-leases/<account-key>.json`, `.runtime/licenses/<sha>.bin`
(режим `0600`), `.runtime/license-pool-burned.json`. Повторный вход того же аккаунта
переиспользует блок из кэша без сети; при недоступном пуле/без токена — предупреждение
`[license] pool unavailable: … — using local client-license.bin` и fallback на локальный
блок. При `LoginFailed error=8/11` на арендованном блоке: `[license] block <sha> burned
(error=8), leasing next`, следующий lease и один повтор входа (без циклов); если живых
блоков нет — fallback на автообновление зеркала при `autoLicense`, иначе исходная ошибка.
Подробности: `docs/LICENSE-SOURCE.md` → «Клиентский приватный пул (0.5.3)»,
`tests/license-pool-client.test.js`.

## Рекомендованные клубы

```sh
node Program.js club-recommendations --account accounts/bot-1.json --once
node Program.js club-recommendations --account accounts/bot-1.json --once --region TR --lang tr
node Program.js club-recommendations --account accounts/bot-1.json --once --all-regions
node Program.js club-recommendations --account accounts/bot-1.json --once --no-verify-region
```

Запрос 14303 version 9 с `VInt(0)`, ответ 24304 (до 50 клубов). В libg v70.877 (`encoder 0x10518c8`, `decoder 0x10518f4`, `typeGetter 0x1051924`, version 9) у 14303 ровно одно поле — VInt в `+0x90`, конструктор `0x1051934` обнуляет его; поля региона/страны/языка в запросе нет. В 24304 `region` всегда `null`, `secondaryName` пустой, а `type` у всех `1` (не настоящий join-тип); реальная страна клуба есть только в ответе `club-info` (14302 v11 → 24301) в `secondaryName` (`RU`/`TR`/`KZ`/…), язык — только в названии/описании клуба. Поэтому серверный фильтр по региону невозможен, и фильтрация выполняется клиентом.

По умолчанию действие берёт страну аккаунта (`Home`/`account.country`) и его язык (`account.lang` / `locale`, иначе язык по умолчанию для страны), проверяет каждый клуб через `club-info` (параллельно до 4 запросов, таймаут 8 с; при 50 клубах это один пакет 14303 + до 50 пакетов 14302) и оставляет клубы своей страны и языка в порядке сервера. Проверенные страна/язык/тип кешируются на 24 ч в `.runtime/club-regions.json` (tag → country/language/type/at), поэтому повторные запуски и другие боты не дёргают 50 `club-info` заново. Клуб без подтверждённой страны при включённом фильтре отбрасывается (`unknownRegion`), клуб с известным языком, отличным от целевого, — тоже; язык `unknown` считается отдельно. `--all-regions` возвращает прежний нефильтрованный список без проверки (если вместе с `--lang` — фильтрует только по языку); `--no-verify-region` отключает проверку и фильтр с предупреждением. `--region XX`/`--country XX` показывают клубы указанной страны (язык по умолчанию — язык этой страны или `--lang`), `--lang XX` — фильтр по языку.

Ответ: `clubs` (отфильтрованные, в порядке сервера; у каждого `country`, `language`, `languageSource`, `regionVerified`, `verified`, `verifiedType`), `country`, `region`, `language`, `locale`, `totalBeforeFilter`, `filteredOut`, `filteredByRegion`, `filteredByLanguage`, `verifiedCount`, `cachedCount`, `unknownRegion`, `unknownLanguage`, `counts {total, byCountry, byLanguage}`; при пустом результате — `note` с подсказкой `--all-regions`. Наличие клуба в списке не подтверждает возможность вступления: используйте join-club отдельно.

Живая проверка 31.12.2026 (v70.877, временные гости TR/TR-язык и KZ/RU-язык): сервер вернул по 50 клубов, список между запросами менялся, но в обоих случаях 38 клубов были страны `RU`. TR/tr-аккаунт: по странам `RU:38, TR:1, UA:2, CN:1, BY:1, CD:1, MD:1, US:1, AS:1, FI:1, JP:1, EE:1`; по языкам `ru:46, tr:1, zh:1, el:1, unknown:1`; фильтр оставил 1 TR-клуб (`#GQ0099CVL` «test»), `filteredOut:49` (49 по региону, 0 по языку), `verifiedCount:50`; `--region RU --lang ru` дал 37 клубов, `--region KZ --lang ru` — 0. KZ/ru-аккаунт (свежий список): `RU:38, AQ:1, CN:1, IO:1, MD:1, BY:1, AO:1, CD:1, AS:1, US:1, FI:1, JP:1, EE:1`; по языкам `ru:47, zh:1, el:1, unknown:1`; фильтр KZ/ru оставил 0 (`filteredOut:50`, подсказка `--all-regions`), `--region TR --lang tr` — 0, `--region RU --lang ru` — 37. Названия клубов сервер не локализует по `locale` (русские/смешанные имена в обоих случаях); язык клуба определяется клиентом по тексту названия/описания. Во время TR-сессии пришёл новый неарифметический 20108-challenge: sandbox его обработал (10321 отправлен), запрос 14303 повторён и успешно завершён.

## Резидент (автономное поведение)

`resident` — долгоживущий режим: аккаунт сам вступает в клуб/выходит, пишет в клубный и командный чат, принимает приглашения, заявки и дружбу, выбирает «Кандидатов дня» (событие слота 12) или событие ротации. Паузы 2–60 с, seeded RNG на бота, бэкофф при ошибках/лимитах.

```sh
node Program.js resident --account accounts/bot-1.json
node Program.js resident --accounts accounts/a.json,accounts/b.json --minutes 10 --min-delay 2 --max-delay 60 --theme mix
node Program.js resident --account accounts/bot-1.json --dry-run --json
```

Флаги: `--minutes` (по умолчанию 60, `0` — до сигнала), `--min-delay`/`--max-delay` (секунды), `--seed`, `--theme ru|en|mix`, `--typo-rate`, `--leave-after`, `--event-cooldown`, `--invite-accept-rate`, `--club-tag`, `--club-any-region` (разрешить чужие регион/язык; по умолчанию Resident выбирает только клубы страны и языка аккаунта), `--actions chat,club,social,event,battle`, `--matchmake`, `--battle-hook FILE`, `--max-actions`. Подробности, таблица пакетов и что такое «Кандидаты дня»: [RESIDENT.md](RESIDENT.md).

## Машинный вывод и живой дашборд

Глобальные флаги работают с любой командой.

| Флаг | Поведение |
| --- | --- |
| `--json` | ровно один JSON-объект `{"ok":true,"result":…}` в stdout, без баннеров и подсказок; ошибка — `{"ok":false,"error":{"message","code?"}}` в stderr; код 2 для ошибок аргументов, иначе 1; `confirmed:false` — тоже код 2, `error.code="unconfirmed"` |
| `--json=false` | вернуть обычный pretty-JSON (для обёрток и скриптов) |
| `--quiet` | подавить подсказки, предупреждения `client.on('warning')` и строки `Debugger` (он становится no-op); результат и ошибки остаются |

Флаги вынимаются из `argv` до `lib/Args.js`, следующий аргумент не съедается.

| Команда | Назначение |
| --- | --- |
| `node Program.js watch` | живой дашборд флота: перерисовка раз в `--interval`, без интерактива |
| `watch --once` | один кадр и выход |
| `watch --json` | один кадр объектом (равносильно `--once`) |
| `watch --interval 2000 --log-lines 5 --bots 1:13 --no-color` | период, хвост `fleet.log`, фильтр ботов, без ANSI |

Дашборд читает `fleet-status.json`, `fleet.pid`, `fleet.log`, `accounts/index.json` и
`.runtime/results`; отсутствие файлов и «флот не запущен» показываются явно. Подробности:
[WATCH.md](WATCH.md). Реестр аккаунтов и `prune`: [ACCOUNTS.md](ACCOUNTS.md). Коды ошибок
для скриптов: [ERRORS.md](ERRORS.md).

## Nulls Connect: привязка после входа

`--connect-bind` — необязательный флаг для `login` и `create-account`. После успешного входа клиент берёт bind-token из `LoginOk` (`bindToken.token` в файле аккаунта) и bearer из `--connect-token` или `.runtime/connect.json`, затем вызывает `Connect.bind`. В JSON-ответе появляется поле `connectBind`:

- `{"ok": true, "status": 200, "data": {...}}` — привязка выполнена;
- `{"skipped": true, "reason": "no-bind-token" | "no-bearer" | "http" | "network" | "timeout" | "validation"}` — шаг пропущен; вход остаётся успешным (`confirmed` не меняется), предупреждение идёт в stderr.

```sh
node Program.js login --account accounts/bot-1.json --connect-bind
node Program.js login --account accounts/bot-1.json --connect-bind --connect-token <bearer>
```

Без флага поведение прежнее и сеть для Connect не нужна; при отсутствии bearer или bind-token сеть тоже не трогается. Ни bearer, ни bind-token не печатаются — только статус/причина (в `--dry-run`: `[скрыто, N символов]`).

### Отвязка аккаунта

```sh
node tools/connect.js unbind --account accounts/bot-1.json
node tools/connect.js unbind --bind-token <jwt> --token <bearer>
```

`GET /games/unbind?bind_token=…&game=laser` с Bearer; при 404/405 — один POST-fallback. Если отвергнуты оба (404/405/501), команда завершается ошибкой `CONNECT_UNSUPPORTED` («сервер не поддерживает отвязку»), код выхода 1. Endpoint на живом upstream не подтверждён.
