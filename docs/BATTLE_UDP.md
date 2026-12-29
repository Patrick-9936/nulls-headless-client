# UDP-подключение к бою

В 0.2.3 добавлен UDP-канал Nulls v69.252: разбор подключения из 24112, 10-байтовый идентификатор сессии, входящие VisionUpdate 24109 и нейтральные ClientInput 10555. Подключение считается установленным после корректного кадра именно этой сессии, а не после создания сокета или отправки первого пакета. Проверено на живом обычном матче: серверные тики росли, затем получен BattleEnd и начат следующий подбор.

```sh
node tools/candidates.js start --initial 1 --max 1 --name 'МойБот' --battle-transport udp --minutes 30
node tools/candidates.js status
node tools/candidates.js stop
```

Режим включается явно: `--battle-transport udp`. Этот параметр поддерживают одиночный CLI, fleet, candidates и test-session. Для candidates с прокси добавьте `--proxy-pool working-proxies.json`; для одиночного CLI и fleet — `--proxy-pool-file working-proxies.json`. Без настроенного прокси используется прямой UDP.

Для прокси нужен SOCKS5 с поддержкой UDP ASSOCIATE. Рабочий TCP CONNECT не подтверждает поддержку UDP; HTTP CONNECT не переносит этот канал. При использовании пула клиент проверяет несколько SOCKS5-прокси, сохраняя TCP-сессию аккаунта. Подтверждённые UDP-прокси хранятся отдельно в `.runtime/udp-proxies.json`. Общие настройки сети устройства не меняются.

В статусе candidates поле `udp` содержит `state`, число отправленных пакетов `sent`, принятых `received`, корректных кадров `visionUpdates`, последний серверный тик `serverTick` и время `lastVisionAt`. `active` означает получение кадра боя. Фаза цикла `battle` появляется после кадра текущей сессии. `inputAck: -1` не трактуется как подтверждение команд управления.

Клиент посылает нейтральные пакеты с подтверждением полученных кадров. Движение, атаки, выбор целей и автоматическое прохождение боя ещё не реализованы. Получение VisionUpdate не доказывает, что бот двигался, наносил урон или выиграл матч. Завершение засчитывается только по серверному BattleEndMessage, после которого выполняется новый подбор.

При отсутствии кадров 10 секунд UDP-сессия закрывается и проверяется новое подключение. UDP закрывается также при завершении боя, отключении аккаунта и остановке процесса. Повреждённые пакеты, чужие идентификаторы сессии и фрагментированные SOCKS5-датаграммы отклоняются. Шифрованные параметры UDP из другой версии протокола явно отклоняются; текущие проверенные подключения передавали пустые параметры шифрования.

Формат игры восстановлен из предоставленной native-библиотеки, функции 0xf84db0, 0xae8538, 0xae88a0, 0xf28534, 0xf499a4 и 0xf4b4b4. Сокеты используют [Node.js dgram](https://nodejs.org/api/dgram.html), прокси — [SOCKS5 UDP по RFC 1928](https://www.rfc-editor.org/rfc/rfc1928#section-7). Токены аккаунта и идентификаторы UDP-сессий в архив не включены.

## 0.4.7 — VisionUpdate, ClientInput v70 и play

### Заголовок 24109 v70

Проверено по libg v70.877 (`0x106cf10`, `0x106ce20`) и живым кадрам 28.12.2026:

`tick VInt, baseFrame VInt (-1 = полный кадр), handledInputs VInt, ? VInt, viewers VInt, hash VInt,`
`3 бита флагов (flag1, isFragment [+VInt descriptor], flag3 [+2 VInt]), byte-array (int32 BE length + payload)`.

Поле `inputAck` в `BattleSession.status()` теперь берётся из `handledInputs` (третий VInt), а не из `baseFrame`.
Живой 24112 на Nulls v70.877 приходит с пустым ключом (`ffffffff`); 80-байтный ключ поддержан
`BattleProtocol.UdpCipher` (XSalsa20-Poly1305, совместим с laserjs UdpCipher: 4-байтный LE tag + secretbox
без 12 ведущих нулей; nonce = base XOR tag по кругу) и проверен round-trip тестом.

### Декодер состояния

`lib/BattleVision.js` — побитовый LSB-first декодер (BitReader + world state):
- заголовок, блоки игроков (superCharge/overcharge/hero/alive/pin), блок режима, прямоугольник карты,
  kill feed, список объектов (data reference класс+инстанс) и тела `Character`/`Projectile`;
- результат: `{decoded, ownId, own, players, map, killFeed, entities, events, bitsUsed, bitsTotal}`;
- `Character`: `id`, `instance`, `dataRef`, `x/y/z`, `ownerIndex`, `team`, `playerIndex`, `attackAngle`,
  `angle`, `state`, `hp`, `maxHp`, `alive`, `skills`;
- `Projectile`: `x/y/z`, `ownerIndex`, `state`, `progress`, `angle`, `launch`, `startX/startY`;
- `events` при передаче `meta.previous`: `spawn`, `move`, `damage`, `heal`, `death`, `revive`, `despawn`.
- `BattleProtocol.decodeVisionData/decodeWorld/decodeVision` экспортируют декодер (его подхватывает `lib/VisionState.js`).

Формат сверен с открытым эталонным энкодером BSA-V70 (MIT, v70.648, `Logic::gameObjects/character/projectile`)
и закрыт golden-векторами `tests/battle-codec.test.js`. Для живого Nulls 70.877 добавлен полный декодер
`decodeV70()` (ветки `fdcab4/fde688/fdcd08/fdf1bc/fdde68/fde05c/fde504/fdeecc`, базовый
`Character::decode 0xfa59e0`): 6 игроков, mode 0 GemGrab, карта `Gemgrab_36`, 64 бита флагов плиток,
список объектов, свой персонаж `1000000` + до 6 персонажей с `x/y/z/owner/team/hp/maxHp/alive`, события
`move/damage/...` через `meta.previous`. Старый BSA-декодер оставлен как `decodeLegacy()` и fallback.
Проверено на всех 320 живых кадрах (`vision-frames*.bin`): `worldDecoded:true`, сущности и HP
разбираются, координаты обновляются; golden-фикстура `tests/fixtures/vision-v70-frames.bin` в тестах.
Подробности и живой статус (включая новый 20108 `libg.base.readU32` и серверный `error=11` после
escalation) — в `docs/BATTLE-LIVE.md`.

### ClientInput (10555) v70 — поля и типы

Заголовок: `tick[14], ack+1[14], 0[10], sequence[13], 0[10]×4, count[5]`.
Каждый input (проверено по libg `0x106ae0c` encode / `0x106b024` decode и `BSA-V70/Message/Receive/Battle/ClientInput.cpp`):

| Поле | Биты | Примечание |
|---|---|---|
| index | 15 | монотонный, сервер игнорирует `index <= handledInput` |
| type | 5 | `ClientInputType` |
| x, y | signed15 | знак(1: +) + модуль 15; для атаки — вектор прицела, для движения — целевые координаты |
| extra | signed15 | третий signed15 (по умолчанию 0) |
| flag1, autoAttack, flag3 | 1×3 | autoAttack = второй бит |
| type 0/1/18 | bool + 10 | есть ли skill instance id (10 бит) |
| type 2 | 9 + 10 | `moveAngle` (0..511), `stick` (0..1023; 0 = стоп) |
| type 9 | 5 | `emoteIndex` (пин, было 3 бита в старом коде — исправлено на 5) |
| type 15 | 9 + 9 | spray id1, id2 |
| type 11/21 | VInt3 | positiveVIntMax255 |
| type 16 | 9 + 3 | |
| type 23 | 3 | |
| autoAttack tail | bool [+14] | флаг цели и 14-битный instance id цели |
| tail | signed15 | завершающее поле (0) |

Типы: 0 Attack, 1 Ulti (super), 2 Movement, 3 StopMovement, 4 EndBattle, 5/6 UltiEnable/Disable,
7 CarryableAim, 8 Accessory (гаджет), 9 Emote, 10 ControlledProjectileStopWithStick,
11 ToggleEditing, 12 LeaveFromBattle, 13 StopHoldSkill, 14 StartHoldSkill, 15 Spray,
16, 17 Overcharge (гиперзаряд), 18, 21, 23. (genebrawl-public `ClientInputType` + libg v70 switch).

Хелперы `BattleSession`: `move(x,y,{angle,stick})`, `moveBy(dx,dy)`, `stop()`, `attack(dx,dy,{autoAttack,autoAttackTarget})`,
`attackAngle(deg)`, `super(dx,dy)`, `superAngle(deg)`, `gadget(dx,dy)`, `emote(pin)`, `spray(id,id2)`,
`hypercharge()/overcharge()`, `startSuperAim()/stopSuperAim()`, `rpc(dx,dy)`. Очередь неподтверждённых
инпутов переотправляется каждые 50 мс и очищается по `handledInputs` из 24109.

### CLI play и контроллер

`lib/BattleController.js` — на каждом vision-кадре идёт к waypoint (или к ближайшему врагу), целится и
атакует ближайшего живого врага, при готовой ульте жмёт super; опционально gadget/emote/hypercharge/spray.
`--blind` включает детерминированный обход, если мир не декодируется (проверка приёма вводов сервером).

```sh
node Program.js play --account accounts/bot.json --seconds 15 [--code ROOM] [--matchmake] \
  [--waypoint 2500,4500] [--emote 3 --gadget --hypercharge --spray 0] [--blind] [--json]
```

Живая проверка 28.12.2026 (4 сессии по 5–8 с): вход, создание комнаты type=1, 6 ботов, ready → 20559 +
24112, UDP-сессия active (135–276 кадров, tick растёт, 0 invalid), 24112 без ключа; на 5-й сессии
исправлена привязка контроллера к свежей bаttle-сессии после login-24112. Координаты персонажа в
живых кадрах 70.877 не подтверждены из-за неполного декодера полной схемы (см. выше). Golden-тесты:
`NODE_OPTIONS=--max-old-space-size=384 node --test tests/battle-codec.test.js`.

### Brawl TV / spectator 24109 (`flag1=true`)

- `flag1` из обёртки `24109` (`0x106cf10` → `+0xac`) не переключает схему мира: `0x10aee2c` кладёт его в `battle+0x14d` (UI/флаг наблюдателя), а `0xfdf1bc` всегда читает одну цепочку. Отличия spectator-кадра — контекст: `ownId=0`, 10 non-own игроков (`0xfde688`), Showdown modeId 1 (`0xfdcd08` = 0 бит), пропуск опционального тега `0x174` в `0xfdf1bc`, ветка карты `mapWidth<22` (x 5 бит / y 6 бит) → rect `[0,0,16,61]` (17×62), 1871 бит флагов `0xfdde68`, индексы dataRef до 4095 (projectile 600/964/1013), `tailFlag=false`, и signed `intValue(16)` координаты (`0xfdbaf8`, слот `0x358`/`0x1100f9c`) для data class `0x0d`.
- Декодер: `lib/VisionSpectator.js` (вызывается из `lib/VisionState.js` при `brawlTv`/`spectator`/`flags.flag1`), возвращает `format:'v70.877-spectator'`, 10 players, entities/objects/projectiles/items, map/tileCount, events. Подробности и живой статус — `docs/BRAWL_TV.md`.

## 0.5.5 — `play`: пул лицензий, auto-room matchmake, привязка к свежей UDP-сессии

- `lib/Play.js` сам арендует блок из приватного пула (`--license-pool`,
  `--license-pool-path`, `--license-pool-url`; токен `LICENSE_POOL_TOKEN`) или берёт
  локальный блок `--license-path FILE`; явный путь/URL пула включает пул без
  дополнительного `--license-pool`. Аренда идёт через `LicensePoolClient`/`preparePoolLease`,
  при `LoginFailed 8/11` — `reLeaseAfterBurn` + повторный вход на новом блоке
  (`connectWithRecovery`). В отчёт попадает `license {source,pooled,sha256,bytes,reused,rotated}`
  без токена и путей к приватным данным.
- `--matchmake` без команды сам создаёт комнату `type 0` (`create-room`), затем шлёт
  `ready` (14355) и ждёт свежие `20559`/`24112`. `--code`, `--practice` и дружеская
  комната (`--room-type 1`) с `team-bot` также проходят через единый `ready` и ожидание
  боевого эндпоинта.
- Привязка контроллера: `24112`, пришедший при входе/создании комнаты до `ready`,
  запоминается в baseline и игнорируется. Если после `ready` пришло несколько `24112`
  (гонка загрузки/старый матч), контроллер и метрики перепривязываются к **самому
  свежему** `24112`, чья 10-байтная UDP-сессия совпадает с `client.battleSession`;
  старый контроллер останавливается (`bindings` в отчёте). Кадры и `inputAck` считаются
  только по привязанной сессии.
- Контроллер учитывает команды: союзники (`e.team === own.team`) не выбираются целью,
  супер ищет свой блок игрока (`players.find(p => p.own)` / `playerIndex`), а `--force-super`
  (и `--blind`) шлют супер для проверки приёма инпута, даже если заряд ещё не набран.
- Отчёт `play` дополнен `loading20559`, `queued20405`, `bindings`, `endpoint {host,port,session,encrypted}`,
  `license`, `own {id,x,y,hp,maxHp,alive,team,ownerIndex}`, `ownStart`, `ownMoved`,
  `characters`, `projectiles`, `areaEffects`, `framesWithAck`.

### Живая проверка 29.12.2026 (пул `nb-fresh`, свежий блок 1295 B)

Команда (аккаунт — временная копия `accounts/live-050.json` в `$TMPDIR`):

```sh
LICENSE_POOL_TOKEN=$(gh auth token) node Program.js play \
  --account "$TMPDIR/live-050-play.json" --seconds 15 --matchmake --battle-wait 30 \
  --gadget --emote 1 --hypercharge --spray 2 --force-super \
  --license-pool --license-rotate --quiet --json
```

- **Matchmake-прогон** (29.12 18:59–19:01, `--matchmake --seconds 15 --battle-wait 30
  --gadget --emote 1 --hypercharge --spray 2 --force-super --license-pool --license-rotate`):
  `create-room type 0` → ready → `20405` (10 обновлений очереди) → `20559` (1) → `24112`
  → UDP active (`encrypted:false`, `session 39d7c1b8e041453beb6c`, `bindings:1`,
  139 кадров/15 с, `invalid:0`, `license 5dc778b9…`, 1295 B, `pooled:true rotated:true`).
  Это подтверждает auto-room type 0, очередь 20405→20559→24112 и привязку к свежей
  UDP-сессии. На этой matchmake-карте кадры не декодировались v70-декодером и уходили
  в legacy-fallback (см. ограничения), поэтому полный прогон контроллера снят в
  дружеской комнате.
- **Полный бой, дружеская комната** (29.12 19:02–19:03, `--seconds 15 --battle-wait 15
  --gadget --emote 1 --hypercharge --spray 2 --force-super --license-pool --license-rotate`):
  блок пула `e031ba5c…` (1295 B, `pooled:true rotated:true`), `loading20559:3`,
  `battleStarted:true`, `bindings:2` (промежуточный `24112` перекрыт самым свежим,
  контроллер перепривязан), `endpoint 162.19.89.234:27750 session 0c6e4f94cf74bdcc0555`,
  `24112` без ключа (`encrypted:false`).
  UDP: `state:active`, `sent:169`, `received:273`, `visionUpdates:273`, `invalid:0`,
  `serverTick:275`, `pendingInputs:3`. Мир: `visionFrames:273`, `decodedFrames:273`,
  `worldDecoded:true`, `worldError:null`, 5 персонажей (`entities:5`), `own`:
  `id 1000000, ownerIndex 0, team 0, alive:true, hp 278/7800` (получил урон, но жив).
  Координаты своего персонажа изменились: `(2550, 9750)` → `(1975, 6408)`,
  `ownMoved:true`. Сервер подтверждал инпуты: `inputAck:94` (`framesWithAck:273`).
  Контроллер: `worlds:273, moves:33, attacks:30, supers:14, gadgets:9, emotes:4,
  hypercharges:4, sprays:3, blindMoves:0` — все типы инпутов `10555` ушли и были
  подтверждены сервером без разрыва UDP. Проекций/зон в этом бою не было
  (`projectiles:0, areaEffects:0`).
- **Ограничение декодера (не в `Play.js`)**: на нормальной matchmake-карте текущая
  рабочая копия `lib/BattleVision.js` (другой агент) не проходит v70-разбор и падает
  в legacy-fallback с `TR is not defined` (в `decodeCharacter` остался отладочный
  `TR(...)` без объявления). В дружеской комнате v70-разбор проходит 273/273 кадра.
  После исправления декодера matchmake-бой должен декодироваться той же привязкой
  контроллера без изменений в `Play.js`.

## 0.5.7 — устойчивость UDP-боя, `23456` re-ready, защита координат

- `BattleSession` санитизирует все `ClientInput` в `queueInput`: `x/y/extra/tail` клампятся в
  `[-32767, 32767]`, нечисловые/`NaN`/`Infinity` значения заменяются на `0`; `moveAngle` 0..511,
  `stick` 0..1023, `emoteIndex` 0..31, `sprayId/2` 0..511, `skillInstanceId` 0..1023,
  `autoAttackTarget` 0..16383, `editValue/cardIndex` 0..255. Хелперы `move/moveBy/attack/super/
  gadget/emote/spray/hypercharge` больше не бросают исключений на мусорных координатах.
  `send()` ловит ошибки кодирования/сокета и закрывает сессию через `fail()`, не роняя процесс из
  `setInterval`.
- Входящий `23456` по UDP помечает сессию `battleEnded` и эмитит `end`; контроллер снимает
  таймеры слепого обхода. `--blind` больше не запускает параллельный цикл инпутов, если мир
  успел декодироваться (`gotOwn`), и останавливается при первом валидном мире.
- `Play` считает `battleEnds`, останавливает контроллер/метрики на `23456` (TCP или UDP) и
  через 500 мс повторно шлёт `ready`, если процесс ещё в комнате/подборе (`reready`,
  `rereadyErrors`); следующий свежий `24112` перепривязывается к новой UDP-сессии. `Play`
  использует тот же путь восстановления, что `login`: при `LoginFailed 3` (удалённый аккаунт)
  создаётся новый гость с тем же ником и запуск продолжается.
- В отчёт `play` добавлены `battleEnds`, `reready`, `rereadyErrors`; `udp.battleEnded`.
  `--license-file`/`--license-dir` работают без публичного `client-license.bin`: файл — прямой
  блок, папка — локальный пул с lease/rotate/burn.

### Живая проверка 30.12.2026 (UTC 29.12 22:57–23:01)

Аккаунт — временная копия `accounts/live-050.json` в `$TMPDIR` (сервер вернул `LoginFailed 3`,
гость пересоздан под тем же ником `TestBot`; Koch/Bratan не трогались); блоки — свежие
1295-байтные из `/storage/emulated/0/licenses/`.

- **Дружеская комната, боты + все действия** (`--seconds 15 --waypoint 2500,9500 --gadget
  --emote 1 --hypercharge --spray 2 --force-super --license-file .../b6e352b6…bin`):
  лицензия `source:file, pooled:false, 1295 B`; `mode:room`, `loading20559:2`, `bindings:2`
  (промежуточный `24112` перекрыт свежим), endpoint `162.19.89.234:27750` session
  `200f5f11fa99a8ccc3d7`, `encrypted:false`. UDP: `state:active`, `sent:163`, `received:280`,
  `visionUpdates:280`, `invalid:0`, `inputAck:88`, `framesWithAck:280`, `error:null`.
  Мир: `decodedFrames:279/280`, `worldDecoded:true`, `entities:3`, `characters:3`,
  `ownStart (2550,9750)` → `own (2500,9500)`, `ownMoved:true`, `hp 7800/7800, alive:true`.
  Контроллер: `worlds:279, moves:30, attacks:30, supers:14, gadgets:10, emotes:4,
  hypercharges:4, sprays:3, blindMoves:0` — все типы инпутов ушли и подтверждены сервером.
- **Matchmake, локальный пул `/storage/emulated/0/licenses` с `--license-rotate`**
  (`--seconds 15 --battle-wait 55 --matchmake --gadget --emote 1 --hypercharge --spray 2
  --force-super`): пул арендовал и ротировал свежий блок `134ed6bcf878…` (`1295 B`,
  `pooled:true, reused:false, rotated:true`), `create-room type 0` → ready →
  `queued20405:2` → `loading20559:1` → свежий `24112` (`bindings:1`, endpoint
  `57.128.192.60:21000` session `e8760257a8569e05d2f3`, `encrypted:false`) → UDP active:
  `sent:287, received:284, visionUpdates:284, invalid:0, serverTick:284, inputAck:5,
  framesWithAck:284, error:null`. Это подтверждает auto-room, очередь 20405→20559→24112,
  привязку к свежей сессии и стабильный UDP без разрывов 15 с.
- **Ограничение (вне файлов этой задачи)**: на matchmake-карте (3v3, 6 игроков) текущий
  `lib/BattleVision.js` не проходит v70-разбор: `decodedFrames:49/284`,
  `worldError:"Vision map tile metadata required for non-empty rectangle"`, legacy-fallback
  отдаёт bogus-своего `id 1000000, x 4096, y 264, hp 0/2, alive:false, entities:1,
  characters:1`, поэтому контроллер не двигается/не атакует (`moves:0, attacks:0`), хотя
  gadget/emote/hypercharge/spray уходят и `inputAck` равен 5. Это ровно та ветка 3v3-кадров,
  которую параллельно правит агент декодера в `lib/BattleVision.js`/`lib/Decode.js`; после
  его коммита `Play.js` не требует изменений — нужен только rebase и повторный matchmake-прогон.

### Тесты

Добавлены лёгкие тесты: санитизация координат и кодирование очереди без исключений,
UDP `23456` → `end`/`battleEnded`, повторный `ready` после `23456` с перепривязкой новой сессии,
`--blind` не дублирует инпуты при декодированном мире, `--license-file` в отчёте `play`.
