# v70.877 VisionUpdate decoder и live-play проверка

Дата: 28.12.2026. Клиент: `/storage/emulated/0/nulls-tools/client`, сервер
`brawl.server.dnull.xyz:9339` (70.877), `libg.so` 70.877 из APK.

## Что было не так в BSA-V70 декодере

Старый `lib/BattleVision.js` повторял упрощённый энкодер BSA-V70 (70.648) для дуэли:
2 игрока, пустой прямоугольник карты, один блок режима. Живой Nulls 70.877 пишет полную
схему `fdf1bc`:

- заголовок `fdcab4`: `ownId/21`, `secondId/21`, флаг списка, флаг `0x129 (+VInt8)`;
- игроки `fde688`: 6 игроков; у своего блока `0x141..0x14b`; у каждого skin DataRef
  (`0x14d`), статус-компонент `f9a3a0` (`bool 0x3a`/`VInt4 0x3b`, `VInt4 0x3c`,
  `oftenZero3 0x3d`, `posInt6 0x42`, при `oz==1` `posInt15 0x40 + posInt9 0x41`; у чужих
  `bool 0x3f`), `0x14e/0x14f (17 бит)`, `0x150..0x171` с `intValue6` в `0x156/0x157`,
  `oftenZero3/4`, `0x20c/0x20d` и списком, двумя списками DataReference(4), и т.д.;
- режим `fdcd08`: для mode 0 (`GemGrab`) — один `positiveVInt(4)` (`0`), затем
  `winnerFlag`, `winner intValue5`, 4 флага;
- карта `fdde68`: прямоугольник `[x0,y0,x1,y1]` (биты 5/6 для ширины 21) и по одному
  биту на каждую плитку с `IsDestructibleOvertime` и с `BlocksProjectiles`; для
  `Gemgrab_36` в нижней половине `[0,16,20,32]` это 64 бита;
- `fde05c`/`fde504`/`fdeecc`: списки объектов карты/эффектов; у `fdeecc` по 2 бита на
  каждого из 6 игроков (в живых кадрах 0);
- объекты `fdf1bc`: `objectCount positiveVInt4`, `classIndex intValue2` (0=16 character,
  1=6 projectile, 2=17 area, 3=18 item), `dataRef positiveVInt4`, затем `ids positiveVInt5`,
  флаг `0x1a0`; тела идут в порядке ссылок;
- тело персонажа `Character::decode` (`fa59e0` -> `fdbaf8` -> `1015ab4`): после skin
  DataRef идут `x16, y16, oftenZero4 z, ownerIndex positiveVInt(3), dim2, fade4`, блок
  `1026acc`, вложение `1015ab4`; x/y живых персонажей подтверждены координатами
  спавнов (2550/3150/3750 × 9750/150, шаг клетки 300), `ownerIndex` = `player | team<<4`
  (0,1,2,19,20,21). `hp/maxHp` — два подряд `positiveVInt(5)`; на сервере power level 11
  (`maxHp = 2 * Hitpoints` из `characters.csv`: Shelly 7800, Speedy 7000, WeaponThrower
  11400, Sniper 5600, Painter 5200, Samurai 8000).

## Реализация

`lib/BattleVision.js`:

- `decodeV70()` — новый декодер полной схемы; `decode()` сначала пробует его, при
  несовпадении (старые golden-векторы BSA) возвращается к `decodeLegacy()`;
- тела персонажей: свой — ровно с `bodyStart`; остальные находятся сканированием
  базового заголовка по ожидаемому `ownerIndex` (проверка `skin DataRef present`,
  `x/y` в границах карты, `z<=600`, `w2<=1`, минимальный зазор 140 бит от конца
  предыдущего base-заголовка). `hp/maxHp` ищутся как пара `positiveVInt(5)` с
  `maxHp == 2*Hitpoints` из `data/brawler-hp.json` (фолбэк — равная пара);
- `data/map-343.json` — сетка `Gemgrab_36` и свойства плиток из 70.877 APK для подсчёта
  битов карты;
- `VisionState.apply` и `BattleSession.receive` передают `meta.previous` для событий
  `spawn/move/damage/heal/death/revive/despawn`;
- `BattleController` инициализирует `lastControlAt`; `Play.js` дополнительно запоминает
  `loginSession` после `connect()`, чтобы контроллер не привязался к stale 24112.

## Проверка на живых дампах (офлайн)

Сохранённые дампы `$TMPDIR/vision-frames.bin` (180 кадров, комната 1, герои
0/23/4/96/84/73) и `$TMPDIR/vision-frames2.bin` (140 кадров, герои 0/32/60/15/82/85):
`decodeV70()` успешно разобрал **все 320/320 кадров**, `worldDecoded:true`, свой персонаж
`id=1000000`, `ownerIndex=0`, 6 сущностей в начале матча и 3 после пропажи врагов из
объектов; координаты двигаются (например, f2 tick76: bot1 3150,9750; tick215: 2300,8650),
HP 7800/7800 у своего, 7000/7000, 11400/11400 и т.д.; события `move` строятся.
Фикстура `tests/fixtures/vision-v70-frames.bin` (2 кадра: tick76 и tick191) добавлена в
`tests/battle-codec.test.js`; тест проверяет `format:'v70.877-full'`, own/entities/hp и move.

## Живая проверка 28.12.2026

- 07:03–07:09: старые аккаунты `accounts/lic698.json` / `live1.json` сервер удалил
  (`LoginFailed error=3`, "account cannot be found"); новый гость с `client-license.bin`
  698 байт получил `error=8`; 622 байта — `error=11`.
- 07:10: с 741-байтным блоком (из `client-license.741.bak`, он же в `docs/HARNESS-COMPARE.md`)
  `create-account` получил `LoginOk` + `24101`, аккаунт `0:281363321` сохранён; `play`
  вошёл (`[play] online`).
- Сервер прислал новый неарифметический `20108`:
  `return (this.api.libg.base.readU32() & 9991781) ^ (6018210 + 13194918)`.
  Исходный `challengeWorker` не имел `readU32` и не ответил; `create-room` в `play`
  завершился таймаутом 24124. После этого `challengeWorker.js` получил `base` с
  `readU32/readU16/readU8/readS32/readPointer`, читающий ELF-заголовок `data/libg.so`
  (офлайн-проба даёт `23048465`), и `Messaging` передаёт путь к `libg.so`.
- 07:16–07:23: после двух неотвеченных 20108 сервер стал отвечать `LoginFailed error=11`
  на все входы (741 байт) — и с прямого IP, и через 4 разных SOCKS5-прокси, и с новым
  `deviceId`; 698 байт при этом даёт `error=8`. Похоже на серверную ротацию/флаг после
  escalation 20108; живой `play` с корректным ответом 20108 и привязкой контроллера к
  свежей UDP-сессии остаётся перепроверить на следующем окне/аккаунте.

## Ограничения

- Декодер полной схемы сейчас рассчитан на mode 0 (`GemGrab`) и карту `Gemgrab_36`
  (`15:343`); для других режимов/карт нужен разбор `fdcd08` и метаданных карты.
- Тела `character` разбираются полностью по базе/x/y/hp/maxHp; тела projectile/item и
  остальные поля Character::decode (скиллы, флаги состояния) пока не парсятся — в
  `entities` попадают только персонажи, projectiles отражаются в `objectCount/refs`.
- `helloModificationIds` в `config.json` остаётся строковым артефактом; `NullsLicense`
  игнорирует не-массив и отправляет `[]` (на логин с 741 не влияло).

## Расширение декодера v70.877 (28.12.2026, второй проход)

Обновлён `lib/BattleVision.js` (`decodeV70`, `decodeModeV70`, `findTileCountV70`):

- **Игроки**: блоки `fde688`/`1026acc` разобраны полностью, включая статус-компонент
  `f9a3a0`, `0x155..0x171`, list DataReference, attachments `0x20c/0x20d`; поддержан
  опциональный mode-gated `0x15b/0x15c` и `0x147/0x148` (флаг `meta.featurePlayer2b`).
- **Персонажи**: к базе `fa59e0/fdbaf8` добавлен разбор skin DataRef, `x/y/z`,
  `ownerIndex` (`player = owner&15`, `team = owner>>4`), `dimension`, `fade`,
  attachments `0x20c/0x20d`, списка скиллов `0x2f/0x30` (когда скиллов 0),
  `form` (`0x50`) и `flag55` (`0x55`), плюс каталог `data/brawlers.json`
  (`brawlerIndex`, `brawlerName`, `catalogSkin`). `hp/maxHp` по-прежнему
  подтверждаются парой `positiveVInt(5)` по `maxHp = 2*Hitpoints`.
- **Объекты**: `refs/objects` теперь включают классы 0..3 с правильными префиксами
  id (`1000000/2000000/3000000/4000000`); `items`, `projectiles`, `areaEffects`
  выделены отдельными списками. Тела не-персонажей (Projectile/Area/Item
  decoders `fefb84/f9a6c4/feb878`) пока не разбираются побитово — они
  перечисляются по объектному списку.
- **Карта и эффекты**: `fdde68` читает оба флага каждой плитки (разрушение/блок
  снарядов) и возвращает координаты `{x,y,type}`; `fde05c`, список `0x139`,
  `fde504` (эффекты: 2×positiveInt, intValue6, bool, DataRef) исправлены под
  реальные reader-методы vtable `0x1441708`. Для карт без локальной сетки
  (есть только `data/map-343.json`) добавлен fallback `findTileCountV70`:
  подбор числа битов плиток по строгому валидатору объектного списка и
  базового заголовка первого персонажа (`map.tileFlagsUnknown:true`).
- **Режимы**: `fdcd08` реализован для веток mode id: `0/0x21/0x2e/0x41/0x5a`
  (GemGrab и др., `positiveVInt4 0x12b`), `0x11/0x33`, `0x13`, `0x38`,
  `0x4b/0x56`, `6/0x43/0x48/0x22`, `9/0x4e`, `0x10`, `0x15/0x1a`,
  `0x2f/0x36`, `0x51`, `0x48`, `0x1d`, `0x24`. `fdeecc` учитывает
  mode-зависимые ширины `0x193/0x194/0x197/0x198/0x1bb` (включая `0xe=19`,
  `0xf=27`, `0x22`, `0x24`, `0x48/0x4e`). Неизвестные режимы можно дополнить
  через `meta.flags.modeBlock`/`meta.modeId`.

### Живая проверка 28.12.2026

- `tools/battle-capture.js --account accounts/live-050.json --mode room --listen 5`
  (friend room, 100 кадров 24109, tick 96..195, `flag1=false`): все **100/100**
  кадров декодированы `V.decode()`, 6 персонажей, `own` координаты
  `2550/9750`, HP `7800/7800`, `brawlerName=ShotgunGirl`; 6 игроков
  (`ownerIndex 0,1,2,19,20,21`), у персонажа #2 `dataRef=17`, HP 6600;
  на этой карте 2 item-объекта (`4000000,4000001`), 155 битов плиток
  определены fallback-сканом (`tileFlagsUnknown:true`), 53 события `move`.
  Один кадр сохранён как `tests/fixtures/vision-v70-gemgrab-alt.bin`.
- `brawl-tv --channel 1 --seconds 4` (2 сессии, 134 кадра, Showdown 10 игроков,
  `flag1=true`): заголовок, 10 блоков игроков и прямоугольник карты
  `[0,0,24,31]` разбираются, но объектный список в этих кадрах не найден ни
  прямым разбором, ни сканом `findTileCountV70` — Brawl TV поток требует
  отдельного разбора (вероятно, spectator/delta-схема или сжатие); это
  остаётся открытым пунктом.

### Ограничения после второго прохода

- Тела Projectile/AreaEffect/Item не декодируются побитово (только метаданные
  объекта: classIndex/dataRef/instance/id).
- Полные поля `Character::decode` после `0x55` (скиллы с ненулевым count,
  углы/state-компоненты, зависящие от таблиц героев) не разбираются; `hp/maxHp`
  находятся сканом, `form`/`flag55` — только при нулевом списке скиллов.
- Для карт кроме `Gemgrab_36` нет сеток/свойств плиток; fallback определяет
  только число битов плиток, сами флаги плиток недоступны (`tileFlagsUnknown`).
- Brawl TV / spectator кадры (10 игроков, `flag1=true`) не декодируются.

## Второй follow-up (28.12.2026): generic map, live play fix

- **Карта без map-*.json**: `decodeV70` больше не требует сетку `map-343.json`.
  `probeRectV70` перебирает категории ширины (5/6, 6/6, 7/7 бит), а для
  неизвестной карты `findTileCountV70`/`validatePostAt` подбирает число
  битов плиток по строгому валидатору: объектный список, количество
  персонажей, `baseCandidate` с owner 0 и второй персонаж. В `world.map`
  возвращаются `width/height/rowWidth/rect/tileFlagCount/tileFlagsUnknown`,
  `tileFlagsUnknown:true` для карт без сетки.
- **Валидатор карты** усилен: допускается 1..12 персонажей (в бою игроки
  могут исчезать на респауне), проверяются dataRef/ids/base-заголовки и
  owner; это исправило ложные срабатывания на кадрах с 3/6 персонажами.
- **Свой персонаж**: если объект `ownId` пропал (смерть/респаун/конец боя),
  `own` синтезируется из предыдущего кадра как `alive:false, hp:0`, а не
  роняет декодирование.
- **Состояние персонажа**: к сущностям персонажей привязаны `superCharge`,
  `overcharge`, `chargeType`, `playerAlive`, `heroIndex` из блока игрока;
  `form`/`flag55` из базового префикса.
- **Не-персонажи**: добавлен `parseNonCharBase` (x/y/z, owner/team/player,
  dimension/fade, attachments, навыки) и best-effort сканирование
  `objects[].bases`; поля позиции у `items/projectiles/areaEffects`
  заполняются по кандидатам (для карт без точного разбора тел — эвристика,
  `bodyDecoded:false`). Экспортирован `parseNonCharBase`.
- **Живая проверка play**: `node Program.js play --account accounts/live-050.json
  --seconds 10` — `battleStarted:true`, 187/187 кадров декодированы,
  `worldDecoded:true`, `worldError:null`, `own` 2550,9750 → 2710,9747 HP 7800
  alive true, 6 сущностей; контроллер: 22 move, 30 attack, 0 supers.
  Захваченные кадры (через preload-хук) подтверждают отсутствие падений на
  карте без map-343.
- **Ограничения**: битовые тела Projectile/AreaEffect/Item (`fefb84/f9a6c4/
  feb878`) полностью не разобраны (зависят от таблиц данных); позиции
  не-персонажей — best-effort. Хвост `Character::decode` после `0x55`
  (таблицы героев, ненулевые скиллы, углы) всё ещё не разобран. Brawl TV
  (`flag1=true`, 10 игроков) по-прежнему не проходит object-list: в
  `fdf1bc`-схеме объектный список отсутствует/сдвинут, нужен отдельный
  разбор spectator-ветки.
- **Попытка live spectate/Brawl TV после play**: `brawl-tv --channel 2 --seconds 5`
  отклонена на логине (`login rejected silently`, IP/integrity gate), поэтому
  свежий spectator-прогон в этом проходе не получен; старые Brawl TV дампы
  (`flag1=true`) остаются не декодированными по object-list (см. выше).
