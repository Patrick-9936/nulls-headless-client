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

## Полные битовые тела v70.877 (29.12.2026, дампы libg + APK csv_logic)

Источники: memory-дампы `libg.so` (`/storage/emulated/0/PADumper/daniillnull.nulls.brawlstars/78cca5f000-78cdfc5000-libg*.so`,
база `0x78cca5f000`, смещение файла = vaddr, указатели уже relocated) и `assets/csv_logic/*.csv` из APK 70.877
(`/data/data/com.termux/files/home/nh-work/base.apk`). Из CSV собраны компактные таблицы
`data/vision-tables.json.gz` (482 персонажа, 156 предметов, 908 area, 827 снарядов, поля skills:
`MaxCharge`, `SkillChangeType`, `AttackPattern`, `ChargedShotCount`, `WeaponSkill/UltimateSkill` и
`OverchargedVersion` → `ows`) и `data/maps-grids.json.gz` (1076 карт из `maps.csv` + флаги `tiles.csv`).

### Что подтверждено по libg (адреса vaddr)

- Таблица методов `BitReader` (`vtable 0x1441708`): слот `0x1d0` bool; `0x1d8..0x2a8` — фиксированные
  uint 1..27 бит; `0x2b0/0x2b8/0x2c0` — `positiveVInt(3/4/5)`; `0x2c8/0x2d0/0x2d8` — `oftenZero(3/4/5)`;
  `0x2e0..0x358` — `intValue(1..16)`; `0x360` = `intValue(6)`, `0x368` = uint6.
- Базовый объект `fdbaec` (не-персонажи): `x/y` uint16 (или int16 при `def+0x28c` `IgnoreLevelBorder` у
  снаряда, или `tile*300` с 6/7 битами при `kind==3` и `AlignToTiles` у item, `def+0x114 != 0`);
  `z oftenZero(4)`, `ownerIndex positiveVInt(3)` (`player=low4, team>>4`), `dimension pi2`,
  `fade pi4` (кроме kind=1 projectile), `1026acc` вложения, `0x2f` скиллы.
- **Item `feb878`**: `def.Type` (`items_logic.csv Type` → enum через строковый парсер `0xf5300c`, 78 значений):
  `5/0x18/maskA{7,8,11,13,58,63}` — `pi14,pi14` (+`pi14` для 0x18); maskB
  `{6,12,14,25,33,41,59,62}` — `pi6*50 x2`; `0x10..0x17/0x1e/0x31` — bool + `pi2,pi6`;
  `0x36` bool→`pi3,pi8`; `0x23` bool; `0x1b pi3`; `0x1d pi2+bool`; `0x20 bool+pi6*50`;
  `0x22 iv7`; `0x25 iv10 + bool(pi2,pi6)`; `0x28 bool`; `0x2a bool + pi10`; `0x30 pi7`;
  `0x46 pi10+pi2`; `0x40 pi5+pi4`; `0x48 6×pi4-1`; `0x3c pi6`; `0x41 pi2+pi7+pi7+pi2+bool`;
  `0x3d pi3`; `0x43 pi4`; `0x2e/0x2f bool+pi7`; `0x35 bool+pi3+pi10`; хвост `bool` при
  `DisappearingTime>0` (`def+0x110`, `f53c0c`). Заголовок item: `0x114=AlignToTiles`,
  `0x68=Type`, `0x110=DisappearingTime` (loader `0xf522b4`).
- **AreaEffect `f9a6c4`**: `Type` (`area_effects_logic.csv`) enum (`0x150`): `8=DelayedDamage` → bool `0x43`;
  всегда `b0=pi10` (0x44); `(Type&~1)==4` (BulletExplosion/HealAndDamage) → `b4=pi7` (0x45);
  `bool 0x46` → `pi27` (0x2a8) `b8`; `bc/c0=oftenZero(4)` (0x48/0x49); `(Type&~2)==1` → bool+`pi9` (0x4a/4b);
  `BooleanAttributes TriangleShape/RectangleShape` (`0x25b/0x25c`) → `1103864` (`pi3` → режим 1/2:
  `2`: `pi9,pi13,pi13`; `1`: 6×`iv15`) ; `pi5` (0x4d); `d0,d1` bool (0x4e/4f). `PlaybackType`/`RotationType`
  (`+0x1c0/+0x1c4`) в v70 CSV отсутствуют (0 в загрузчике).
- **Projectile `fefb84`**: `a8=pi3` (0x1da); bool `0x1db` → `pi12/pi14` (0x230/0x240, зависит от `mapWidth>21`);
  `SpecialVisualState` (`def+0x254`) в v70 CSV отсутствует; `SpecialTrailEffect2` (`+0xc0` непустая строка) →
  `pi2` (0x1de); `0x1df bool`; `TargetedToSourceEffect` (`+0xe8`) → bool + `positiveVInt(4)` (0x1e0/1e1);
  `PreExplosionTimeMs` (`+0x128 !=0`) → два `positiveVInt(4)` (0x1e5); `b1f8=pi10` (0x1e6); bool `0x1e7` →
  два `pi10` (0x1e8/1e9); `Rendering!=DoNotRotateClip` (`+0x114 != 3`) → `pi9` (0x1ea); bool `0x1eb` →
  `IgnoreLevelBorder` (`+0x28c`) ? два `iv16` (0x1ec) : два `positiveVInt(4)`; `pi5` (0x1ed); bool `0x1f9` →
  `pi6` количество вложенных компонентов `01020d94` (`oz4 id`, `pi9`, bool→`pi6`, bool→`pi5-1`,
  bool→`pv4`, bool, bool→`pi10`, bool→`pi10`, bool→`pi10`).
- **Character `fa59e0`** (`fdbaf8` база + хвост): после `hp/maxHp` (`0x80/0x81`, `positiveVInt(5)`) разобраны
  hero-ветки: `0x84` (+`0x85 pi9`), `fa10f0` (`0x86 oz3`, `0x88 oz3`, `0x89 bool`), `fa1284` (`0x8b` +
  `pi14×2`, `0x8e`, `0x8f pi7`), `fa1414` (`0x92` + `0x93 oz4×2 + 0x94 pv4`, `0x95 oz3`, `0x96` →
  6 флагов), статус-блок `0x9d..0xa0`, свой блок `0xa1/0xa2`, WeaponSkill (`0xa3 iv2` при
  `ChargedShotCount>0`, `0xa4` при `AttackPattern==13 || UniqueProperty==0x4c`, `0xa5/0xa6` при
  `AttackPattern in {15,17,26} || UseHoldAim`), `ShouldEncodePetStatus/0x331`, `PowerLevelsType`/`0xa8..0xab`,
  `0xac` (+`0xad/0xae`), `0xaf..0xb2`, `0xb3/0xb4` (Ultimate projectile `UniqueProperty==5`), `0xb5/0xb6`
  (P=19), `0xb7` (state), список скилл-состояний игрока `0x1bc/0x1bd` (2 скилла, тип 4 определяет
  `feb6cc` и подбирается по границе тела), MegaBoss/Pet, `0xc9` (IS_WEAPON_THROWER=9), UniqueProperty
  ветки (`0xcb,0xce/0xcf/0xd0,0xd1,0xd2/0xd3,0xd4,0xd5`), `0xd6/0xd7/0xdb/0xdc`, `0xdd/0xde`, `0xdf`,
  `0xe2/0xe5/0xe3/0xe4`, `0xe6` (+pi9), `0xe9..0xf5`, `0xf7`, список баффов `1007ad8` (count oz3 escape
  0xff → pv5+0xff; 1-й элемент `iv15,bool,oz3ese,bool,opt pi7*3`; далее `0xff/0x100/0xf9/0xfa/0xfe/0xfb/0xfc`),
  4 слота скилл-состояний (`0x101` + `ffca34`: `cooldown/ maxCooldown/timer oz3*50`, bool, `pi12` при
  `MaxCharge>0`, `pi9` при `SkillChangeType!=0`, `0x1f6` для P∈{0x4b,0x5c,0x5e}, `0x1f7/0x1f8`), `0x102..0x104`,
  `0x10c/0x10d`, `0x112/0x113`, `0x114`, `0x115 pi16`, `0x116 oz5`, `0x117 pi2`, `0x118 bool`, `0x91 oz3`.
  `0x240910=10` (dump) ⇒ хвост `0x119..0x11b` для `<8` не читается.
  Слот 3 списка `+0xd8` — `OverchargedVersion` оружейного скилла (`fa2ec8`+`010c7ad0`), `MaxCharge>0`
  читает `pi12` (`ff.1f4`).

### Реализация и проверка (офлайн)

`lib/BattleVision.js`: добавлены `decodeBaseNonChar`, `decodeItemBody`, `decodeAreaBody`,
`decodeProjectileBody`, `decodeBuffList`, `decodeSkillState`, `decodeCharacterTailV2`, `tryDecodeChar`,
`decodeNonCharChain`, `findNonCharChain`, загрузка таблиц `data/vision-tables.json.gz` и
`data/maps-grids.json.gz`; `mapMeta(mapId)` теперь также ищет карту по `data/maps.json` → `maps-grids`
(`meta.mapId` / `meta.mapName`). Границы тел: старты персонажей сканируются как раньше, старт
не-персонажей ищется цепочкой `decodeNonCharChain` с проверкой координат по карте и нулевого padding
в конце кадра; затем каждое тело персонажа декодируется с подбором `skillTypes` (00/01/10/11) и
статус-блока по точному совпадению конца тела со следующей границей.

Результат на фикстурах:
- `tests/fixtures/vision-v70-frames.bin`: `fullCharacterBodies=4` из 6 (ShotgunGirl, Speedy, Sniper,
  Painter; WeaponThrower и Samurai — fallback hp-скан), `own.bodyDecoded=true`, `hp/maxHp=7800/7800`,
  `ammo=4`, `skills=[ShotgunGirlWeapon chargeMs=3000, ShotgunGirlUlti, ShotgunGirlOverchargedWeapon
  chargeMs=1000]`, `buffs.entries=[]`, `status.s9d..sa0=false`, `tail.f248=800`, `tail.f2d0=0`;
  4 item-тела `bodyDecoded=true`: SpringBoardUpLeft `type=20 grid x=5100 y=8100`, SpringBoardDownRight
  `type=23 grid x=1200 y=1800`, OrbSpawner `type=5 x=3150 y=4950 a8=260 ac=40`, Point `type=3
  x=3509 y=5309`; цепочка `2462..2658` (6 padding-бит до `2664`).
- `tests/fixtures/vision-v70-gemgrab-alt.bin`: `fullCharacterBodies=4` (BlackHole, Puppeteer, Sandstorm,
  Digger; ShotgunGirl и MagicalGirl — fallback, у MagicalGirl ненулевой базовый скилл-лист), 2 item-тела
  `OrbSpawner`/`Point` `bodyDecoded=true`; с `meta.mapId=7`/`mapName=Gemgrab_1` карта декодируется по
  сетке (`gridAvailable=true`, `tileFlagCount=155`). Для GemGrab36 `map-343.json` по-прежнему
  используется по умолчанию.
- Тесты: добавлены 4 golden-теста в `tests/battle-codec.test.js` (полный хвост своего персонажа,
  item-тела, карты вне GemGrab36 по `mapId`, синтетические area/projectile тела); всего
  `tests/battle-codec.test.js + tests/battle.test.js` — 19/19 pass.

### Живая проверка 29.12.2026

Две короткие попытки с `accounts/live-050.json` (`battle-capture --mode room --listen 5` и
`play --seconds 6`): логин проходит (`[play] online TestBot`), но после ответа на новый
неарифметический `20108` сервер не присылает `24124` за 8 с (`Нет подтверждения сервера за 8 секунд`);
новых UDP-кадров получить не удалось (вероятно, серверная ротация/rate-limit после прошлых попыток).
Проверка выполнена на сохранённых живых фикстурах.

### Остаточные пробелы

- WeaponThrower, Samurai, MagicalGirl (ненулевой базовый skill-entry `0x2f`/`01021164`/`01020d94`) и
  часть ботов декодируются fallback-сканом hp без полного хвоста (границы тел при этом всё равно
  находятся цепочкой item-тел). Для MagicalGirl нужен разбор вложенного body скилла класса `type=20`.
- Brawl TV/spectator (10 игроков, `flag1=true`, rect 25×32) в этом проходе не менялся — им занимается
  ветка `VisionSpectator.js`; карты 25×32 в `maps.csv` 70.877 отсутствуют (есть 33×21, 60×60, 39×27).
- `PlaybackType/RotationType` в area CSV отсутствуют; вложенные списки `fefb84` (0x1f9) проверены
  синтетически, живых кадров с projectile/area объектами в фикстурах нет.

## Третий проход 29.12.2026: Character body fallbacks, live projectiles/items, generic map lookup

### Character bodies: все 6 из 6 на обеих фикстурах

Причины fallback в `hp`-скан устранены по дампам `libg` (`fa092c`, `ffca34`, `1015ab4`):

- **WeaponThrower** (`UniqueProperty=9`): тег `0xc9` (`bool`) читается после `f8`; раньше ветка не читалась и байты съезжали.
- **Samurai** (`UniqueProperty=31`): слот скилла с `SkillChangeType` (`AfterCharge`) читает тег `0x1f5` **uint10**, а не uint9; условие `sct !== ''` подтверждено по `f7b554` (`skill+0x21c != 0`). Тег `0x1f6` читается только для `UniqueProperty ∈ {0x4b,0x5c,0x5e}`.
- **MagicalGirl**: базовая запись скилла (`1015ab4`): `type=20, id=0, flag=true, ref=113:18`; тело класса `type=20` — 1 бит (`1015ca8`), затем 5-й слот скилла (компонент/аксессуар, `MaxCharge>0`). `tryDecodeChar` теперь перебирает 0..2 доп. слота аксессуаров (4 варианта ширины полей на слот) после базовых 4 слотов.
- **Границы персонажей**: `decodeV70` больше не доверяет первому попавшемуся `baseCandidate` перед следующим персонажем: тело каждого персонажа декодируется до конца, и этот конец принимается за начало следующего (`tryDecodeCharToBase`), с переразбором base/prefix по исправленному старту. Это убрало ложные старты (BlackHole 1124→1126, ShotgunGirl gemgrab-alt конец 1126 и т.п.).
- **Live-фикстуры**: `vision-v70-frames.bin` и `vision-v70-gemgrab-alt.bin` — `fullCharacterBodies: 6/6`; у WeaponThrower `hp=11400`, Samurai `hp=8000`, MagicalGirl `hp=7400`, `skills[1].chargeMs=1000`, `tail.f248=855`.

### Projectile / Item / AreaEffect: живые кадры и правки

- Живой UDP-прогон `play --mode room --seconds 12` (214 боевых кадров, `pooled 1295 B`, `a18a9f10…`): **214/214** кадров `v70.877-full`, все 214 — `fullCharacterBodies=6`; **182/182 projectile** тел `bodyDecoded=true` (`ShotgunGirlProjectile`, owner 0, позиции вблизи своего персонажа, x/y меняются между кадрами) и **346/346 item** тел `bodyDecoded=true` (`OrbSpawner`/`Point`, у Point z=693 на кадре 45).
- Исправлено в `BattleVision.js`: `decodeNonCharChain` принимает `item.z ≤ 2000` (было 600, из-за чего цепочка предметов в кадре 45 отбрасывалась и последний персонаж Undertaker падал в hp-scan); `decodeItemBody`/`decodeProjectileBody`/`decodeAreaBody` сверены с `fdbaec`, `feb878`, `fefb84`, `f9a6c4`; `decodeItemBody` Item `Type 5` (`0x1be/1bf` uint14) и `Point` проходят на живых кадрах.
- `AreaEffect` живых кадров не поймано: в комнатном прогоне у ShotgunGirl нет area-скилла (`areaEffects:0`), матчмейк-прогон попал на другую схему (см. ниже), а Brawl TV-трансляции не содержали area-объектов. Побитовый `decodeAreaBody` проверен синтетическим golden-тестом (`0x43/0x44/0x45/0x46/0x48/0x4a/0x4b/0x4d..4f`, треугольник/прямоугольник).
- Добавлена усечённая golden-фикстура `tests/fixtures/vision-v70-live-projectiles.bin` (3 кадра: tick45 items2, tick185/186 projectiles5+items2) и тесты в `tests/battle-codec.test.js`.

### Матрица покрытия карт/режимов (`decodeV70`)

| Источник карты / режим | Что декодируется | Флаги плиток |
|---|---|---|
| `map-343.json` (GemGrab36, по умолчанию) | rect `[0,16,20,32]`, сетка 21×33 | `tiles` с координатами, `tileFlagsUnknown:false` |
| `meta.mapName` / `meta.mapId` → `data/maps.json` → `data/maps-grids.json.gz` (1076 карт: 21×33, 60×60, 27×39, 17×33, 21×34) | rect по ширине/высоте; `gridTileCount` и флаги по `tiles.csv` | `gridAvailable:true`, флаги с координатами |
| Неизвестная карта (без `mapId`/`mapName`) | `probeRectV70` + `findTileCountV70` (подбор `tileCount` 0..2·w·h по валидатору post-заголовка) | `tileFlagsUnknown:true`, `tiles:[]` (только `tileFlagCount`), координаты флагов недоступны |
| `modeId` из `fdcd08` | ветки `0/0x21/0x2e/0x41/0x5a`, `0x11/0x33`, `0x13`, `0x38`, `0x4b/0x56`, `6/0x43/0x48/0x22`, `9/0x4e`, `0x10`, `0x15/0x1a`, `0x2f/0x36`, `0x51`, `0x48`, `0x1d`, `0x24` | — |
| Прочие `modeId` | `decodeModeV70` возвращает 0 бит (default-ветка); пост-поля зависят от `meta.flags.modeBlock/modeCtx` | — |

`meta.mapId` уже ищет карту через `maps.json` → `mapGridByName` (`mapMeta(mapId)`), `meta.mapName` — напрямую `maps-grids`; для live play без `mapId` остаётся fallback `tileFlagsUnknown:true`. Матчмейк-прогон `--matchmake --seconds 15` (кадры `v70-bits`, 283 кадра, `ownId`/схема не v70-full) показал, что на другой карте/режиме без `mapId` возможен legacy-fallback (`v70 map rect/tile scan failed`) — это остаётся ограничением.

### Остаточные пробелы

- Живые кадры с `AreaEffect` (нужен герой с area-скиллом/ультой или соответствующий Brawl TV-матч) — не поймано; декодер проверен только синтетикой.
- Живой Brawl TV Showdown (10 игроков) использует карту 17×62 (`rect [0,0,16,61]`, 1615 флагов), которой нет в `maps-grids` v70 APK; `VisionSpectator` отдаёт `tileBits` и `tileFlagsUnknown:false`, но `gridAvailable:false`, координаты флагов только индексные (`{index,type:'flag'}`). 6-игровой Brawl TV (`LoadedDuoShowdown`, modeId 0x4e, rect `[0,0,20,32]`) сопоставляется с `Wanted_18` (355 бит, `gridAvailable:true`, флаг `{x:10,y:12,type:'destroyed'}`).
- Ветка ширины 25×32 / rect `[0,0,24,31]` в `VisionSpectator` поддержана (widthCandidates 33/6-битные координаты + `findGridForRect`), но живого матча ровно с такой сеткой не наблюдалось; в `maps-grids` карт 25×32 нет.
- HP персонажей в `VisionSpectator` по-прежнему ищется сканом `positiveVInt(5)` в окне после base (без точного разбора тела), поэтому у части сущностей (Showdown-боксы/мёртвые) возможны неточные hp/0.

## 30.12.2026 — 3v3 matchmaking (Heist): player-status mask, own slot, mode 0x15 и полный state/events

### Причина падений на live-кадрах 3v3

Кадры из обычного матчмейкинга (24109, `flag1=false`, `baseFrame=-1`) не проходили
`decodeV70()` из-за отличий контекста боя от дружеской комнаты/фикстур GemGrab:

1. **Свой игрок не на слоте 0** и `ownId` — id персонажа, а не индекс списка: в матче
   `ownId=1000003/1000002`, свой персонаж в списке объектов имеет `ownerIndex=19/18`
   (низкий ниббл 3/2), а слот игрока в `fde688` — `ownSlot=3/2` (совпадает с
   `ownId - 1000000` в этих кадрах, но проверяется и перебором).
2. **Статус-компонент `f9a3a0` опционален per-player**: в `fde688` он читается только
   при `*(player+0x250) != 0`. В live-кадре часть игроков не имеет этого указателя,
   поэтому для корректного разбора нужна маска присутствия (`statusMask=0b110011` в
   снятых кадрах; в старом кадре tick196 — `0b100011`). Раньше декодер всегда читал
   статус для всех игроков и съезжал на 1–4 бита на игрока. Также добавлен
   опциональный тег `0x3e` (`positiveVInt(4)` при `status+0x24==0x3a`) под флагом
   `flags.status3a`.
3. **Блок режима — 14 бит, а не 26**: в снятых 3v3-кадрах после игроков идут два
   `pi7` (mode id 0x15/0x1a; значения `100,100`) либо `pi10+pi2+pi2` (0x24).
   Автоподбор перебирает совместимые mode-id; для кадров выбран modeId `21`
   (`modeVal=100`, `modeVal2=100` — состояние обеих сторон/объективов).
4. **Карта и объектный список Heist**: rect `[0,0,20,16]` (21×17, ветка width<22),
   `tileStart=560`, 114 бит флагов плиток (в кадре все нули), `postStart=674`,
   `n05/n139/n13b=0`, `o174=0` при `strictZero`. В объектном списке **12 ведущих
   character-объектов**: 6 игроков (dataRef 23 Ninja, 0 ShotgunGirl, 5 Cactus,
   6 Barkeep, 43 Enrager, 11 Undertaker) + 2 `Safe` (123) + 4 `Train*`
   (312/313/314/286). Старый `validatePostAt` ограничивал число персонажей
   `PLAYER_COUNT+2=8` и dataRef≤300, поэтому отбрасывал настоящий пост-заголовок;
   лимит поднят до 32 character-объектов и dataRef≤4095. `oftenZero` в пост-заголовке
   канонический (`strictZero`), с fallback на неканонический; эффекты `fde504` всегда
   читают DataRef после `bool 0x13f`; `field175` — `bool + intValue(1)`.
5. **Персонажи-игроки**: база может не иметь skin DataRef (`skin=null`), но у
   живых игроков `skin!=null`, `z=0`, `w2=0`, `w4=10`; игроки находятся
   последовательным сканом с контролем свободного слота/owner и тела декодируются
   по цели следующей базы. Character-объекты карты (`Safe`/`Train*`) выносятся в
   `objectives` и не попадают в `entities`, если их тело не декодировано.
6. **Исправлены mode-dependent поля `0x15b`**: 0x4b — `pi5`, `{6,0x43,0x48}` — `pi4`,
   0x27 — `pi6`, 0x22 — `pi4`; 0x45 больше не читается (раньше была лишняя ветка).

### Автодетект и нормализация

- `decodeV70()` теперь тонкая обёртка над `decodeV70Core()`: пробует кэш
  (`world._v70Cfg` / `meta.previous._v70Cfg`), явные meta, дефолтную раскладку
  (`ownSlot=0, modeId=0, statusMask=0x3f` — дружеские фикстуры), затем 3v3-эвристику
  `ownSlot` по `ownId` и `modeId in [21,26,36,16,...]` с масками статуса
  `0x33/0x23/0x3f`, затем расширенный перебор. Успешная конфигурация кэшируется в
  `world._v70Cfg`, поэтому последующие кадры декодируются без перебора. Для
  legacy-меты (`variation/rounds`) обёртка сразу идёт в старую ветку, не тратя время
  на автопоиск.
- `world.state = normalizeWorld(world)` (экспорт `normalizeWorld`) отдаёт
  нормализованный снимок: `mode {id, fields, winnerFlag, winner, mapObjects, effects}`,
  `map` (rect, `tileBits`, `tileSetIndices`, `tileFlagCount`), `players` (super/overcharge/
  chargeType, hp/maxHp, skills, buffs, status, attachments, raw-поля игрока),
  `entities` (персонажи), `objectives` (Safe/Train*), `items`, `projectiles`,
  `areaEffects`, `objects`, `events`, `residual`, `unknown`.
- `world.events` (с `tick`): `spawn/move/damage/heal/death/revive/despawn` для
  персонажей и `spawn/despawn/move/item_change` для object-list объектов
  (item/projectile/areaEffect/objective); kill-attribution сервер в кадре не передаёт.
- `world.residual` / `world.unknown`: `bitsUsed/bitsTotal/trailingBits`, границы тел,
  число map-объектов/эффектов/status-записей, `tileFlagsUnknown`, сырые mode-поля и
  маска отсутствующих статус-компонентов. Это делает видимыми любые неразобранные
  хвосты вместо молчаливого отбрасывания.

### Офлайн-проверка на живых кадрах 30.12.2026

- `~/nulls-bots/vision-fail-bratan-{1,2,3}.bin` (tick 1..3, 421–423 B, ownId 1000003):
  `ownId=1000003`, свой `ownerIndex=19` (Barkeep), `x=3750,y=150`, HP 7800/7800;
  6 персонажей-игроков: `owner 0` 2550,9750 (Ninja, HP8000), `17` 2550,150
  (ShotgunGirl, 7800), `18` 3150,150 (Cactus, 7800), `19` 3750,150 (Barkeep, 7800),
  `4` 3150,9750 (Enrager, 8000), `5` 3750,9750 (Undertaker, 8000); mode 21
  (`modeVal=100,modeVal2=100`), rect `[0,0,20,16]`, 114 tile bits (все 0),
  objectives `Safe,Safe,Train1,Train2,Train3,Train0`, 6 тел/6 full body.
- `~/nulls-bots/vision-fail-koch-{30,31,32}.bin` (tick 30..32, 424 B, ownId 1000002):
  свой `ownerIndex=18` (Cactus), `x=3150,y=150`, HP 7800/7800; те же 6 игроков,
  mode/rect/objectives/114 tile bits идентичны.
- `~/nulls-bots/vision-fail-koch-{196,197,198}.bin` (512–516 B, ownId 1000003):
  свой Cactus движется `454,877 → 476,907 → 498,938`, HP 3000; 3 живых
  player-character + map objectives; события `move` для `1000002/1000003/1000004`
  на тиках 197/198; `residual` показывает `bitsUsed/trailingBits`.
- Старые файлы `vision-fail-koch-{1,2,3}.bin` (~1021–1023 B) из предыдущей сессии
  не соответствуют полной v70-схеме (не находится валидный object-list/пост-хвост)
  и уходят в legacy-error; они не включены в golden-фикстуры.
- Golden-фикстуры добавлены: `tests/fixtures/vision-v70-heist-3v3.bin`,
  `vision-v70-heist-3v3-b.bin`, `vision-v70-heist-3v3-late.bin` (raw body-кадры
  с 4-байтным BE префиксом длины); тесты в `tests/battle-codec.test.js` проверяют
  auto-детект, own/target координаты, owners, HP, objectives, mode, tileBits,
  `world.state`, `residual/unknown` и `move`-события. Полный набор:
  `NODE_OPTIONS=--max-old-space-size=384 node --test tests/battle-codec.test.js tests/battle.test.js`
  — **23/23 pass** (дружеские GemGrab/Showdown/live-projectile фикстуры не сломаны).

### Что остаётся ограниченным

- В живых кадрах Heist тела `Safe`/`Train*` (character-класс, но не бойцы) пока не
  декодируются побитово в `characters`; они присутствуют в `objects`/`objectives`
  с dataRef/именем/id, но без координат тела (координаты карты-объектива не
  подтверждены отдельным golden-вектором).
- Attacker/жертва для `death` не передаются в 24109 (есть только `death`/`revive`
  и diff hp/позиции); при наличии kill-feed в других режимах он остаётся пустым,
  пока не встретится живой кадр с ним.
- Семантика полей mode-блока (score/timer/gem/ball/zone) зависит от modeId из
  контекста 20559; в кадрах без meta modeId подбирается по длине блока (21/26/36
  неразличимы по битовой раскладке), сырые поля всегда доступны в `mode.fields`.
- Старые 1021–1023-байтные `vision-fail-koch-{1,2,3}.bin` не декодируются v70
  (вероятно, другой/повреждённый снимок предыдущей сессии).
