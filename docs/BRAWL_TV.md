# Brawl TV и наблюдение (v70.877)

Полный сквозной поток: каналы `14700→24700`, следующий боец `14701→24701`, запрос наблюдения `14104`, загрузка `20559`, UDP-подключение `24112`, кадры `24109` по UDP (и запасной вариант по TCP), keepalive `10555 ClientInput` каждые 50 мс, корректное завершение по `24105 SpectateFailed` и `23456 BattleEnd`.

## Команды

```sh
# Список каналов (сервер отдаёт каналы 1/2/3)
node Program.js brawl-tv-channels --account accounts/lic698.json --json

# Текущий игрок канала
node Program.js brawl-tv-next --channel 1 --account accounts/lic698.json --json

# Смотреть Brawl TV (канал или явный тег), 10 секунд по умолчанию
node Program.js brawl-tv --channel 1 --account accounts/lic698.json --seconds 4 --json
node Program.js brawl-tv --tag '#8R88G82L28' --account accounts/lic698.json --seconds 4 --json

# Обычное наблюдение (brawlTv=false)
node Program.js spectate --tag '#2C2LUYQCVL' --account accounts/lic698.json --seconds 4 --json
node Program.js spectate --tag '#2C2LUYQCVL' --brawl-tv --seconds 4 --json
```

`--seconds N` (0–300; `0` = до конца боя, максимум 120 с) задаёт длительность просмотра; `--timeout MS` — ожидание первого ответа на `14104`/первого кадра. `--count N` принимает только `1`: несколько зрителей на один аккаунт не поддерживаются (нужны отдельные аккаунты/сессии). Команды `brawl-tv*` больше не требуют `--experimental`.

Результат (`--json` → `{ok:true,result:{…}}`): `mode`, `stage:"watching"`, `player:{hi,lo,tag}`, `broadcast` (если выбран канал), `loading` (20559), `udp` (`host/port/session/encrypted/state/sent/received/visionUpdates/invalid/serverTick/inputAck`), `vision` (`frames`, `ticks:{first,last}`, `decoded`, `world`, `timeline` по секундам), `stopped` (`seconds|battle-end|failed`), `battleEnd`, `tcpClosed`.

## Провод `14104 StartSpectateMessage` v9 (v70.877)

Текущий `data/libg.so` (v70.877) декодирует/кодирует **три** поля (старая схема v69 без третьего поля роняет TCP-соединение — сервер закрывает сокет сразу после пакета):

- `0x108f460` decoder, `0x108f420` encoder, конструктор `0x108f3bc`:
  1. `LogicLong targetId` (8 байт big-endian, `long(hi,lo)`);
  2. `Boolean brawlTv/afterDeath` (1 байт/бит);
  3. `nullable byte array` — `int32` длина + байты; `-1` (`ffffffff`) = null, максимум 36 байт (`mov w1,#0x24` в декодере).
- Callsite Brawl TV `0x82005c` передаёт `x3 = 0` → null: `…01 ffffffff`.
- Callsites обычного наблюдения `0x933438`, `0x933568` передают необязательный blob (в headless-клиенте `--spectate-data HEX` / null).
- Golden hex: `spectate #…` → `000000000000007b00ffffffff`; `brawl-tv #…` → `000000000000007b01ffffffff`; version `9`.

`24112 UdpConnectionInfoMessage`: `port VInt`, `host String`, `session ByteArray(10)`, `key nullable ByteArray` (`-1` = plaintext; `80` — ключ `UdpCipher` из `lib/SpectateUdp.js`, алгоритм перенесён из laserjs). Живой сервер 28.12.2026 присылал `key = -1` (plaintext); шифрованный путь реализован, но на живом сервере не наблюдался.

`24109 VisionUpdateMessage`: 6 VInt (`tick, inputAck, 0, 0, 1, 0`), бит-флаги (1-й true, 2-й/3-й false), `int32` длина + данные мира. `lib/SpectateUdp.js` разбирает обёртку; `lib/VisionState.js` ведёт статистику кадров/тиков и вызывает внешний декодер, если `lib/BattleProtocol` экспортирует `decodeVision|decodeWorld|visionState|decodeVisionData`.

`14105 HomeLogicStopped` в ответ на `24106` уже отправляет `Client._packet`. TCP-сокет может быть закрыт сервером после перехода на UDP — просмотр продолжается по UDP. Выход — `14107 StopSpectate` при завершении по `--seconds`; при `24105` возвращается ошибка с `details.serverCode`.

## Живая проверка (28.12.2026, v70.877)

- `24700`: каналы `1,2,3` (пустые title/description). `24701` канал 1: `live:true`, игрок `#908JC09L8P`, `marker:0`.
- `brawl-tv --channel 1 --seconds 4`: `20559` (2621 байт), `24112` (`155.212.214.233:3724`, session `c8be6482…`, `key=-1`), UDP active: `sent:69, received:67, visionUpdates:67, invalid:0`, тики `3→69`, размер кадров ~1135 байт, `stopped:"seconds"`, `tcpClosed` не мешает.
- `spectate --tag '#2C2LUYQCVL' --seconds 3` (brawlTv=false): UDP `155.212.214.233:3724`, `visionUpdates:45`, тики `1171→1215`, `stopped:"seconds"`.
- Первый live-прогон до исправления `14104` (9 байт без `ffffffff`): сервер закрывал TCP сразу после пакета; после добавления nullable byte array `20559`/`24112` пришли штатно.

## Ограничения

- Обычные (`flag1=false`) кадры декодирует `BattleVision.decode`; spectator/Brawl TV кадры (`flag1=true`) — `lib/VisionSpectator.js` через `VisionState` (см. раздел 29.12.2026). Не-персонажи в spectator-кадрах отдаются метаданными (`classIndex/dataRef/instance/id`), их битовые тела по таблицам классов не разбираются; HP персонажей ищется сканом `positiveVInt(5)` в ~130 битах после base, поэтому в Showdown не привязан к base-HP (power cubes).
- `--count > 1` не реализован (один зритель на аккаунт).
- Внешние видеопотоки `24701 live:false` возвращают `stage:"external-stream"` без плеера.

Тесты: `tests/brawl-tv.test.js`, `tests/brawltv.test.js`, `tests/brawltv-spectator.test.js`, `tests/brawltv-login.test.js` (golden hex `14104`, разбор `24112`/`24109`, локальный UDP-сокет, mock `spectate`, spectator-декодер на `tests/fixtures/vision-v70-brawltv.bin`, silent-login cooldown).

## 29.12.2026 — причина silent login и схема spectator-кадров

### `login rejected silently` в `brawl-tv`

- `brawl-tv` логинится тем же `lib/Client.js` → `Messaging` путём, что `login`/`play`: те же `ClientHello`/`Login` v10, тот же `accounts/live-050.json` token, без `--use-token` и без отличий в hello. Отдельного «TV-логина» нет.
- Доказательства из `.runtime`: `last-rejected.json` от `2026-12-28T18:02:39.610Z` с `reason:"silent-close"`; `challenge-log.jsonl` показывает 7 успешных входов с 16:41 по 17:58 UTC и **ни одной записи `recv20108` в 18:02**; `tv2.err` — `sent type=10101` и сразу закрытие без `20103/20104/20108`. То есть сервер закрыл TCP сразу после `Login` (rate-limit / IP-burn), а не сломался Wildcat-скрипт. Через 50 минут (18:53–18:59 UTC) тот же аккаунт снова получил `20104 LoginOk` + `24101 OwnHomeData`.
- Исправление:
  - текст ошибки теперь прямо говорит: сервер закрыл TCP после `Login`, это серверный IP/Integrity-gate cooldown, не ошибка Wildcat-скрипта; по-прежнему `do not retry from the same IP`;
  - в `.runtime/last-rejected.json` пишутся `afterLogin:true`, `stage`, `elapsedMs`;
  - после silent-close создаётся `.runtime/login-cooldown.json` (по умолчанию 120000 мс; `--login-cooldown-ms N`, `config.loginCooldownMs`, `NULLS_LOGIN_COOLDOWN_MS`, `0` отключает) — повторный вход с того же IP в окне cooldown падает сразу с понятной ошибкой `login paused: Ns cooldown ...`, не открывая сокет и не сжигая IP ещё раз;
  - авто-ретраев по-прежнему нет (`loginRetry=0`), ручной `--login-retry N` работает как раньше;
  - TV-запросы `24700/24701` после таймаута один раз повторяются, если за время ожидания пришёл и был отвечен `20108` (сервер игнорирует запрос, отправленный до `10321`).

### Spectator-ветка `flag1=true` (libg v70.877)

Разобрано по дампам `PADumper/.../78cca5f000-78cdfc5000-libg_fix.so` и сохранённой схеме прошлых Brawl TV прогонов (21:59–22:02):

- `24109` (`0x106cf10`): 6 VInt (`tick, baseFrame, handledInputs, ?, viewers, hash`), `flag1` → `+0xac`; `0x10aee2c` (onVisionUpdate) кладёт `viewers` в `battle+0x144`, `flag1` в `battle+0x14d`, `tick` в `battle+0x150`. Мировой битстрим во всех кадрах читает одна и та же цепочка `0xfdf1bc` (`0xfdcab4` header → `0xfde688` players → `0xfdcd08` mode → `0xfdde68` tiles → `0xfde05c`/`0xfde504`/`0xfdeecc` → object list → `0xfa59e0` Character::decode). Отдельной «replay» схемы нет; отличия даёт контекст боя:
  1. заголовок: `ownId=0`, `secondId=0`, `headerFlag=false`, `hFlag2=false`; `fde688` получает 10 игроков, ни один не совпадает с `ownId` → все блоки игроков читаются non-own веткой (то же число бит, что в обычном бою, но без own-полей);
  2. Showdown (`modeId` sentinel 1): `fdcd08` не читает ни одного бита режима; в `fdeecc` используется дефолтная ширина `positiveVInt(3)`; в `fdf1bc` опциональное поле тега `0x174` (`func_0x01109198(battle+0x128)`) **не читается** — пост-заголовок начинается сразу с пяти компактных `oftenZero` нулей (`n05,n139,n13b,o172,o173` = биты `11111`);
  3. карта: ветка `mapWidth < 22` даёт 5 бит на x и 6 на y; прямоугольник наблюдаемых кадров — `[0,0,16,61]` (17×62 тайла, не `[0,0,24,31]`: 24×31 получается при ошибочном 6/6-разборе и не вмещает 1871 бит флагов);
  4. `fdde68` читает 2 булевых условия на тайл; в живом Showdown-кадре это **1871 бит** флагов (из максимума 17·62·2=2108), пост-заголовок начинается на `tileStart+1871`; сервер пишет нули `oftenZero` компактным битом `1`, поэтому скан с неканоническим нулём (6/5 бит) давал ложное совпадение `N=1836`, попадавшее в тот же object list;
  5. object list: `oc=positiveVInt(4)`, ref = `intValue(2)` класс + `positiveVInt(4)` **индекс в таблице класса** (`11027c0` → `f38c94`), ids = `positiveVInt(5)`. Индексы не-персонажей выходят за старый лимит 300: в кадре встречались `600, 964, 1013`, `tailFlag=false`; ведущих персонажей было 9 (10-й в этот тик без сущности), затем 3 projectile и item;
  6. Character base (`fa59e0` → `fdbaf8`): `x/y` читаются слотом `0x250` (`10fc554` = `positiveInt(16)`) либо, при `data+0x304 == 0x0d`, слотом `0x358` (`1100f9c` = `intValue(16)`, знак + 16 бит). В кадре Roller (`skin=417`) дал `x=4612, y=17621` на карте 17×62 именно в signed-ветке; обычный positiveInt давал `9225` (вне карты). После base `hp/maxHp` (`positiveVInt(5)`) лежат в ~55–80 битах; в Showdown maxHp зависит от power cubes, поэтому hp-скан не привязан к таблице base HP.

Реализация: `lib/VisionSpectator.js` (самостоятельный декодер, `BattleVision.js` не тронут). `lib/VisionState.js` направляет сюда кадры при `meta.brawlTv`, `meta.spectator` или `wrapper.flags.flag1=true`; при ошибке возвращает `decoded:false` с текстом ошибки. Результат: `{decoded:true, format:'v70.877-spectator', players:10, entities, objects, projectiles, items, map:{rect,tileFlagCount}, events}`.

Golden-фикстура: `tests/fixtures/vision-v70-brawltv.bin` (2 кадра, 24109 wrapper `flag1=true`) — **синтетическая**, построена по восстановленной схеме (10 non-own игроков, Showdown modeId 1, rect `[0,0,16,61]`, 1871 бит плиток, 9 персонажей + 3 projectile (dataRef 600/1013) + item, signed/unsigned координаты, hp/maxHp). Проверено: `worldDecoded:true`, 10 игроков, 9 сущностей, 13 объектов, координаты/HP обновляются, события `move`/`damage`.

### Живой статус 29.12.2026 (18:52–18:59 UTC)

- Вход `brawl-tv --account accounts/live-050.json` работает: `20104 LoginOk` → `24101 OwnHomeData` → `20105 FriendList`; `20108` Wildcat challenge приходит после Home, `10321` отвечается за ~0.35 с.
- Сервер в этот период **не отвечал на `14700` (24700) и `14701` (24701)** даже после ответа `10321` и повторной отправки запроса (каналы 1/2/3, timeout 6–15 с). Свежий живой захват кадров/`20559` получить не удалось; старые дампы `live-tv*.frames.bin` из `$TMPDIR` потеряны при рестарте окружения. Поэтому live-верификация `brawl-tv --channel 1 --seconds 5` упирается в отсутствие ответа `24701`, а не в логин или декодер; при возобновлении ответов сервера `VisionState` уже отдаёт spectator-мир через `VisionSpectator`.
- `brawl-tv` без `--channel` теперь опрашивает каналы из `24700` по порядку и выбирает первый живой (`24701 available && live`), пропуская мёртвые и внешние; если живых нет, возвращает `stage:"external-stream"` для первого доступного внешнего потока. `--channel N` проверяет только указанный канал.

## 29.12.2026 — живые захваты Brawl TV, две схемы и tile flags

Сервер снова отвечал на `24700/24701` (канал 1, две трансляции). Сохранены и разобраны живые кадры `$TMPDIR/cap-tv*.bin` (затем усечены в golden-фикстуры):

- **Showdown 10 игроков** (`cap-tv2.bin`, 32 кадра, tick 133..164, 1143 B/кадр, `20559` 1768 B, viewer=3):
  - `fdcab4`: ownId=0, secondId=0, headerFlag=false; `fde688`: 10 non-own блоков игроков; mode block `fdcd08` 0 бит; frame fields 11 бит; rect `[0,0,16,61]` (категория width<22: x 5 бит, y 6 бит), `tileStart=719`, `tileFlagCount=1615`, `postStart=2334`.
  - `fdf1bc`: в объектном списке 30 объектов: 10 игроков (dataRef 1,16,72,38,65,57,45,72,74,76) + 12 `LootBox` (dataRef 129) + 8 item-объектов (69,69,68,68,67,67,66,66); `ids` 0..21 и 0..7; `parsePost` принимает `chars ≤ playerCount+30` (Showdown-боксы — это characters).
  - `VisionSpectator` теперь декодирует 21 сущность (10 игроков + 11–12 боксов; один бокс не находится сканом), 8 items, 30 refs; карта 17×62, `tileFlagCount=1615`, `tileBits` (биты флагов, 4 установленных), но самой карты 17×62 нет в `maps-grids` APK → `gridAvailable:false`.
  - Усечённая фикстура: `tests/fixtures/vision-v70-brawltv-live.bin` (2 кадра), тест в `tests/brawltv-spectator.test.js`.
- **LoadedDuoShowdown / 6 игроков** (`cap-tv.bin`, 147 кадров, tick 550..696, 413–531 B/кадр, `20559` 1397 B, viewer=1):
  - 6 non-own игроков (`20559` первый int=6), mode block 0 бит, rect `[0,0,20,32]` (21×33), `tileStart=534`, `tileFlagCount=355`, `postStart≈889`, 5 живых characters + 3 item (dataRef 128), `modeId`-поведение как у `0x4e` (тег `0x1bb` uint7 на игрока в `fdeecc`).
  - `findGridForRect` находит единственную карту 21×33 с 355 флагами — `Wanted_18`; `tileFlags=[{x:10,y:12,type:'destroyed'}]`, `gridAvailable:true`.
  - Усечённая фикстура: `tests/fixtures/vision-v70-brawltv-live6.bin` (2 кадра), тест в `tests/brawltv-spectator.test.js`.
- **Правки декодера**:
  - `fde504` effects: после `bool 0x13f` всегда читается DataRef `0x140` (`bool + pv4`), а не только при `fl=true`; `f175` — `bool + intValue(1)`, а не oftenZero(4).
  - `validatePostAt` сначала ищет канонические compact-zero заголовки (`strictZero:true`), затем fallback на неканонические (`strictZero:false`) — это нужно для `LoadedDuoShowdown` (нулевые часто-Zero поля записаны не compact-битом).
  - Автоподбор варианта `VisionSpectator.decode`: при неудаче дефолта (`playerCount=10, modeId=1`) пробуются `(10/1, 6/0x4e, 6/1, 10/0x4e, 8/0x4e, 6/6, 10/6)` с кэшем последнего успешного — `VisionState` без дополнительной меты декодирует оба живых типа.
  - `decodeTileFlags`: читает `tileCount` бит из `tileStart`, возвращает `tileBits`; при найденной `maps-grids`-сетке разворачивает биты в координаты `{x,y,type}` (`destroyed`/`blocksProjectiles`), иначе отдаёт индексные `{index,type:'flag'}`; `map.gridAvailable/matchedMap/grid` заполняются.
  - Синтетическая golden-фикстура `vision-v70-brawltv.bin` по-прежнему проходит (`tileFlagsUnknown:false`, `tileBits.length=1871`).
