## [Unreleased]

## [0.6.2] — 2026-12-31

### Исправлено (закрытие рисков ревью issue #18)
- **FD-утечка при hard-timeout 20108**: `Messaging/challengeWorker.js` больше не держит
  долгоживущий `fd` на `data/libg.so` — каждый непрокешированный диапазон
  открывается/читается/закрывается в одном вызове (`finally closeSync`) и кешируется;
  `terminate()` на hard-timeout больше не может оставить открытый дескриптор. Замер:
  холодный челлендж ~320 мс, тёплый ~13–15 мс. Тест
  `tests/challenge-20108-hardening.test.js` (25 hard-timeout + 10 циклов `close()`,
  контроль `/proc/self/fd`) — 3/3.
- **.bss-оверлей привязан к `libg.so` v70.877**: добавлен `data/libg-bss.json`
  (`format: nulls-libg-bss-v1`, `libgSha256`, `libgSize`, `overlaySha256`, `entryCount`);
  воркер проверяет sha256/размер `libg.so`, sha256/размер/число записей оверлея и при
  любом несовпадении **не применяет** оверлей, пишет явное предупреждение
  (`[challenge] [bss-overlay] disabled: libg-sha256-mismatch: libg.so sha mismatch: expected ..., got ...`
  и `workerWarning` в challenge-log) и продолжает работать без него. Формат
  `data/libg-bss.bin.gz` не изменён; `data/libg-bss.json` входит в zip/бандл
  (`tools/package_release.py` проверяет наличие и sha-пины).
- **`NativeFunction` ARM64**: эмулятор расширен ветвлениями/вызовами
  (`b/bl/b.cond/cbz/cbnz/tbz/tbnz/ret/br/blr`), PC-relative литералами и адресами
  (`ldr literal`, `adr/adrp`), загрузками/сохранениями (`ldr/str/ldur/stur` pre/post),
  парными `ldp/stp`, флагами NZCV; лимиты 4096 шагов / глубина вызовов 16. Неподдерживаемая
  инструкция даёт диагностику с адресом и опкодом (`[challenge] [native] ... at libg+0x...`)
  и детерминированный `0`, не ломая таймаут/песочницу.

### Проверка
- `tests/challenge-20108-hardening.test.js` 3/3 (25 hard-timeout + 10 циклов `close()`
  без роста `/proc/self/fd`; sha-mismatch отключает оверлей и пишет warning; ветвления,
  литералы, ADRP и диагностика неподдерживаемого опкода); `tests/challenge-20108.test.js`
  10/10. Полный `npm test`, lint, check, self-test и `package_release.py --check` — в CI.

## [0.6.1] — 2026-12-31

### Исправлено
- **OOM и 60+ воркеров при атаке 20108**: один общий persistent sandbox-воркер на процесс
  (`sharedChallengeWorkers` в `Messaging/Messaging.js`, ключ — пути `libg`/`.bss`),
  прогрев в конструкторе `Messaging`, `unref()` в простое, на каждый `executeCode`
  по-прежнему создаётся свежий `node:vm`-контекст (изоляция и лимиты те же). `close()`
  отменяет только свои pending-вызовы и не убивает общий воркер; hard-timeout 2 с
  уничтожает застрявший воркер, отклоняет его очередь и следующий челлендж поднимает новый.
  `libg.so` больше не копируется в heap каждого воркера (~22 МБ): ленивый reader держит
  один fd, транслирует RVA через ELF `PT_LOAD`, кеширует прочитанные диапазоны и
  накладывает `.bss`-оверлей. Замер на 60 клиентах: ~64–134 МБ RSS и 8 потоков вместо
  >1 ГБ и 60+ воркеров; медиана ответа ~19 мс.
- **20108 challenge loop (issue #18, неарифметический челлендж)**: воркер транслирует
  RVA `libg.so` через ELF `PT_LOAD` (сегменты после первого не identity-mapped) и
  накладывает детерминированный runtime-`.bss` оверлей `data/libg-bss.bin.gz`
  (5017 ненулевых u32, одинаковых в трёх runtime-дампах v70.877). `readByteArray`
  указателей читает байты `libg`, а не только scratch-память. Для payload `len=1438`
  ответ исправлен с `310878304` на ожидаемый `14146`; регрессия —
  `tests/fixtures/challenge-20108-1438.json` + `tests/challenge-20108.test.js`.
  Повтор всех 541 пойманных `recv20108` из живого лога: 541/541 `execOk`, 0 таймаутов,
  min 10 мс / медиана 19 мс / p95 63 мс / max 222 мс (было 230–6332 мс и 16 таймаутов).
  Подробности — `docs/CHALLENGE-20108.md` §7.
- **`docs/scripts/fieldb-analyze.js` (audit/license helper)**: лимит размера блока
  поднят с 1024 до 8192 байт, чтобы разбирать новые блоки лицензии 1295 Б
  (`60 + len1 195 + len2 1040`).

### Проверка
- `tests/challenge-20108.test.js` 10/10 (включая фикстуру `len=1438` → `14146` и
  тёплый ответ воркера < 500 мс); `license-source`/`license-mint`/`license-update` 27/27;
  полный `npm test`, `npm run lint`, `npm run check`, `node Nulls.js --self-test` и
  `package_release.py --check` — в CI на GitHub runner.

## [0.6.0] — 2026-12-31

### Обновлено
- **Wildcat-скрипт вендорен** (`lib/resp/script.bin`, `lib/resp/asset.js`):
  `script.bin` обновлён с `7f079345…` (607 funcs / 1865 atoms / root 606) до
  `0a2a3702…` (610 funcs / 1875 atoms / root 609) с пересобранным AOT
  (599 compiled, 11 unsupported → VM-fallback; `fastSource` отброшен, т.к.
  изменились hand-fids и root closure) и исходным raw-контейнером. Добавлены
  `executeCode`-раннер/native send/валидатор+диспетчер, атомы
  `scope/executeCode/code/send/bindings/libg/libc/challenge`; `20108` использует
  `executeCode` и отвечает через `10321`, hello `features` содержит `challenge`.
  Контрольный `resp` не изменился (`fe332084…`). `script-check` теперь
  `status: ok` / `changed: false`. `encodeAssetBuffer` больше не дублирует
  `sourceHash` внутри `data`. Подробности — `docs/SCRIPT-CHECK-2026-12-31.md`.

### Добавлено
- **Язык бота/аккаунта и лёгкая смена региона** (`lib/AccountLanguage.js`, `lib/ClubContext.js`,
  `lib/Client.js`, `lib/Actions.js`, `lib/CLI.js`, `lib/Args.js`, `lib/Protocol.js`, `lib/Play.js`):
  - Язык аккаунта (`lang`/`locale`/`preferredLanguage`) сохраняется в файл аккаунта:
    `create-account --lang tr`, `login --lang tr`, `account-region/--lang`, новый
    `account-lang` (алиас `set-lang`) с `--lang tr|tr-TR|kk|…`; `Client` использует
    язык аккаунта в Login (legacy `locale`, modern `preferredLanguage`) и переживает
    переподключение. `--lang` принимает коды из `lib/AccountLanguage.js` (ru/en/tr/zh/kk/uk/…);
    если каталога интерфейса для кода нет, CLI/TUI остаётся на прежнем языке.
  - `account-region` теперь понимает `--country XX`, алиас `set-region`, позиционный
    регион (`set-region KZ`) и совмещённый `--lang`; возвращает `previousCountry`,
    `regionChanged`, `language`, `locale`, `preferredLanguage`, `languageChanged`;
    страна/регион/язык сохраняются в аккаунт, `publicAccount` показывает `lang/locale/countryVerified`.
  - `login --region XX` и `play --region XX/--lang XX` применяют и сохраняют настройки;
    `set-region`/`set-lang`/`account-lang` добавлены в CLI/TUI/`docs/features.json`.
  - `ClubContext` централизует разбор региона (`KZ`/`Kazakhstan`/`125`/`14:125`),
    страну клуба из `24301/24399` (`secondaryName`) и языковой контекст клуба
    (письменность/словарь названия/описания + язык страны по умолчанию).
- **Фильтрация рекомендаций клубов по стране и языку бота** (`lib/Actions.js`, `lib/Resident.js`):
  - `club-recommendations` по умолчанию проверяет клубы через `club-info` (14302 v11 →
    24301, конкурентность 4, таймаут, кеш `.runtime/club-regions.json` на 24 ч) и
    оставляет только клубы страны и языка аккаунта в порядке сервера; флаги
    `--region/--country XX`, `--lang XX`, `--all-regions` (старый нефильтрованный
    список), `--no-verify-region`; поля `totalBeforeFilter`, `filteredOut`,
    `filteredByRegion`, `filteredByLanguage`, `verifiedCount`, `cachedCount`,
    `unknownRegion`, `unknownLanguage`, `counts {byCountry, byLanguage}`, `country`,
    `region`, `language`, `locale`, `note`; клубы обогащены `country`, `language`,
    `languageSource`, `regionVerified`, `verified`, `verifiedType`.
  - `Resident.doClubJoin` запрашивает рекомендации с `region`/`lang` аккаунта,
    пропускает кандидатов с подтверждённой чужой страной/языком (или неизвестной
    страной) и использует предпроверенные `verifiedType/country/language` из
    отфильтрованного ответа; флаг `--club-any-region` / `resident.allowForeignClubs`
    возвращает прежнее поведение (чужие клубы разрешены).
  - В `libg` v70.877 у 14303 одно VInt-поле (`+0x90`, конструктор обнуляет), полей
    региона/языка нет — серверный фильтр невозможен; 24304 отдаёт `region:null`,
    пустой `secondaryName` и фиктивный `type:1`.
- **Документация**: `docs/COMMANDS.md` (регион/язык, `club-recommendations`, вывод),
  `docs/RESIDENT.md` (`--club-any-region`, фильтр), `docs/I18N.md`, `docs/ACCOUNTS.md`.

### Проверка
- Живой сервер v70.877 (31.12.2026, временные гости): `create-account --region TR --lang tr`
  → Home TR, `countryVerified:true`, `lang:tr`; `create-account --region KZ --lang ru`
  → Home KZ, `locale:ru-RU`; `account-region --region KZ --lang ru` на TR-аккаунте →
  `previousCountry:TR`, `regionChanged:true`, Home KZ, `lang:ru` в файле;
  `set-region --country Turkey --lang tr` → Home TR; `account-lang --lang ru` →
  `lang:ru`, `locale:ru-RU`.
- Рекомендации: TR/tr-аккаунт — из 50 клубов сервера стран `RU:38, TR:1, UA:2, CN:1,
  BY:1, CD:1, MD:1, US:1, AS:1, FI:1, JP:1, EE:1`, языков `ru:46, tr:1, zh:1, el:1,
  unknown:1`; фильтр оставил 1 TR-клуб (`filteredOut:49`), `--region RU --lang ru` — 37,
  `--region KZ --lang ru` — 0. KZ/ru-аккаунт (другой список из 50) — `RU:38, AQ:1, CN:1,
  IO:1, MD:1, BY:1, AO:1, CD:1, AS:1, US:1, FI:1, JP:1, EE:1`, языков `ru:47, zh:1, el:1,
  unknown:1`; фильтр KZ/ru оставил 0 (`filteredOut:50`, подсказка `--all-regions`),
  `--region RU --lang ru` — 37. Сервер список по региону/языку не фильтрует и имена не
  локализует; новый неарифметический 20108-challenge обработан sandbox, 14303 повторён успешно.
- Тесты: `recommended-clubs` 10/10, `resident` 18/18, `account-region` 20/20,
  `home-region`, `club-protocol`, `social-requests`; `node --check` затронутых файлов,
  `node tools/i18n-check.js`.

### Исправлено
- **Рекомендованные клубы и связанные клубные команды (v70.877)**:
  - `club-info` (14302) уходил с version 0 и игнорировался сервером: добавлена запись
    `14302` в `docs/protocol-evidence.json` (version 11 по libg v70.877), живой ответ
    24301 теперь разбирается; это же чинит `club-members`, `club-online`,
    `club-settings` и `Resident.clubMembers`.
  - `join-club` при отказе сервера получает 24333 (например код 43 для клуба с заявками)
    и больше не висит до таймаута: 24333 включён в ошибки, `details.serverCode/clubCode`
    заполняются.
  - `Resident.doClubJoin` не доверяет полю `type` из 24304 (сервер отдаёт там `1` даже
    для клубов с реальным `type:2`): кандидаты сверяются через `club-info`, открытые
    идут первыми, для подтверждённого не-open клуба сразу шлётся `club-request`;
    `clubMembers` читает `members` из `{club:{members}}`.
  - Фикстура `tests/fixtures/recommended-clubs.bin` обновлена живым ответом 24304
    (50 клубов), добавлена `club-info-v70-live.bin`; тесты `recommended-clubs` и
    `resident` дополнены.
- **Аудит клиента (локальные фиксы + документация):**
  - `team-event` (14362) v70.877: 5 полей (`event, slot, modifier, bool flag, VInt extra`),
    `--flag false|0|no|off` кодируется как `false`; `level-up-brawler` — то же для bool.
  - `tools/brawler-setup.js`: валидация `--brawler` через `Protocol.brawlerIndex`
    (имя/`16:N`/число), понятные русские ошибки, добавлен `--level-up` (520);
    `docs/native/14362-v70.877.txt` — раскладка из `libg.so`.
  - `lib/AccountLock.js`: live-lock того же PID не считается устаревшим.
  - `lib/CandidateRunner.js`: подготовка при ошибке оставляет `idle`, `requesting`
    в watchdog, ошибка matchmake после `cycle.begin()` не сбрасывает резерв gate.
  - `Messaging/`, `TUI`, `lib/{Actions,Client,CLI,Fleet,Resident,Proxy*,Battle*,Spectate*,VisionState}`,
    `tools/` — исправления реконнекта, ошибок, парсинга, очистка `utils/ProcessMatch.js`;
    обновлены `docs/COMMANDS.md`, `docs/REQUESTS.md`, `docs/RESIDENT.md`, `docs/features.json`,
    `docs/protocol-evidence.json`, локали; добавлен план TS-миграции `docs/TYPESCRIPT-MIGRATION.md`.

## [0.5.9] — 2026-12-31

### Исправлено
- **Глобальный login-cooldown блокировал все аккаунты**: `.runtime/login-cooldown.json` был один на
  процесс/машину — один молчаливый обрыв после `Login` (сгоревший прокси) писал общий cooldown и
  останавливал все клиенты с тем же `root` до его истечения (0 соединений в движке с 60 аккаунтами).
  Теперь кулдаун per-proxy/per-account: `.runtime/login-cooldowns.json` (`proxy:<url>` /
  `direct:<accountKey>`), старый общий файл не читается; при пуле прокси `_handleProxyFailure`
  помечает сгоревший прокси плохим и переключает на следующий, остальные аккаунты работают.
  `--login-cooldown-ms 0` / `NULLS_LOGIN_COOLDOWN_MS=0` по-прежнему отключает.
- **`play --matchmake` после stale-команды/таймаута `24124`**: перед матчмейком `leave-room`
  получает 8 с, а `create-room` при ответе «You are already in a team», таймауте `24124` или
  гонке с `20108` один раз очищает комнату (`leave-room`) и повторяет `create-room`; затем
  отправляет `ready`/ждёт `20405 → 20559 → 24112`. Проверено: после `leave-room` матчмейк
  создаёт type 0 комнату и получает `20405`, без `Нет подтверждения сервера ... 24124`.
- **Регион аккаунта и клуба** (`lib/Actions.js`, `lib/Args.js`, `lib/Client.js`):
  - `create-account --region XX` и `account-region --region XX` сохраняют подтверждённые
    `country`, `region` и `countryVerified` в файл аккаунта; `LoginOk/Home` также обновляет
    `account.country`. `--verify`/`--no-verify` теперь настоящие булевы флаги CLI (раньше парсер
    требовал для них значение).
  - `create-club` без `--region` берёт страну из `homeRegion` или сохранённого `account.country`
    (не жёстко KZ); после 24399 читает 24301 и сверяет регион (`requestedRegion`, `region`,
    `country`, `secondaryName`, `regionVerified`), понимая, что сервер отдаёт страну клуба в
    `secondaryName` (`TR`/`KZ`), а `region` DataReference может быть `null`.
  - `club-settings --region` принимает код страны/`DisplayName`/индекс/`14:N` (раньше `TR`
    падал как нечисло), берёт регион по умолчанию из клуба/аккаунта, подтверждает изменение по
    24301 и при игнорировании сервером возвращает `regionApplied:false` + `warning`.
  - `join-club` показывает эффективный регион клуба из `24399` (`region`, `country`, `club.region`).
- Тесты: `account-region`, `home-region`, `club-protocol` (+ регрессии на флаги, сохранение
  региона, default-регион клуба, `secondaryName`, `club-settings --region`, `join-club`).
- Live v70.877: `create-account --region TR` → `24178` `14:239/0`, Home `TR`,
  `countryVerified:true`; `account-region --region KZ` → Home `KZ`, `countryVerified:true`;
  `create-club --region TR` → `24301 secondaryName:"TR"`; `club-settings --region KZ` →
  `24301 secondaryName:"KZ"`.

## [0.5.8] — 2026-12-30

### Добавлено / исправлено
- **Декодер 3v3-матчей `24109`** (`lib/BattleVision.js`): авто-детект `ownSlot` (в матчмейкинге свой слот не 0), опциональный status-компонент игрока (`statusMask`), 14-битный mode-блок Heist (`modeVal 100/100`, режимы 21/26/36), 12 ведущих character-объектов (6 игроков + Safe×2 + Train0..3), исправлены `oftenZero`/эффекты/`field175`/`0x15b` (0x27 = pi6), лимиты DataRef 4095 и character 32. Добавлены `normalizeWorld()`/`world.state` и расширенные события `spawn/despawn/move/damage/heal/death/revive/item_change`, счётчик неразобранных битов. Фикстуры `vision-v70-heist-3v3*.bin`, тесты 23/23; live-кадры 3v3 декодируются (own 1000003/1000002, HP 7800, entities 6, Heist-цели).
- **Кастомные комнаты `Decode.team`**: разбор настроек пользовательской карты (`mapId`, имя, DataReference, zlib-карта, автор, версия, пары) и v70-хвостов (`extraFlag/extraField/extraList`); фикстура `team-custom-map.bin`, тесты 30/30.
- **Регионы**: `create-account --region`/`account-region` сохраняют `country/region/countryVerified`; регион клуба читается из `secondaryName` (`TR`/`KZ`) в `create-club`/`join-club`/`club-settings`, дефолт = страна аккаунта; `club-settings --region` подтверждает смену; `--verify/--no-verify` — булевы флаги.
- **UDP-бои**: санитизация `ClientInput`, обработка `23456` (battleEnded + повторный ready), `--blind` останавливается при валидном мире, восстановление удалённого гостя (`LoginFailed 3`); live друг-комната: 279/280 кадров, ownMoved, inputAck 88, действия (moves 30/attacks 30/supers 14/gadgets 10/emotes 4/hypercharges 4/sprays 3); matchmake-прогон с пулом без разрывов.
- `equip-brawler` (0.5.7): смена бойца через `525` вне комнаты с возвратом по коду и проверкой `TeamData`.

## [0.5.7] — 2026-12-30

### Добавлено
- **Смена бойца `equip-brawler`** (`lib/Actions.js`): `--brawler 16:N` (или имя/`16000000+N`)
  `[--code X...]`. Команда выходит из комнаты (`14353` v23), отправляет `LogicSelectCharacterCommand`
  525 в `EndClientTurn 14102 v9` (`DataReference(16,index) + int8 0`), возвращается в комнату и
  проверяет `brawler` в `TeamData 24124`. Live: Коч → `16:5`, Братан → `16:6`; боты снова в комнате
  с разными бойцами, `ready` подтверждён.
- Тесты: `cli-options`/`battle`/`battle-play` 19/19.

### Известные ограничения
- Покупка бойца `560 LogicPurchaseBrawler` рвёт соединение при отправке текущим payload; прокачка
  `520`, гаджеты/звёздные силы/гиперзаряд/баффи/снаряжение через `EndClientTurn` live не подтверждены
  — в 0.5.7 не включены.

## [0.5.6] — 2026-12-29

### Добавлено
- **Свои источники лицензии**: `--license-file PATH` (синоним `--license-path`; файл или папка),
  `--license-dir DIR` (локальный пул `*.bin` с любыми именами, lease на аккаунт, burn+следующий
  при `error=8/11`), `--license-apk FILE` (вырезать `0x544e3713` из APK seek-only в
  `.runtime/licenses/apk-<sha16>.bin`), `--license-installed` (из установленной Null's Brawl через
  `pm path daniillnull.nulls.brawlstars` → `.runtime/licenses/installed-<sha16>.bin`).
  `lib/CLI.js` (`resolveExplicitLicense`), `lib/Play.js`, `utils/LicensePoolClient.js`
  (локальная папка с произвольными `*.bin`). Исходный файл/APK никогда не изменяется;
  при `LoginFailed error=8` явный блок не перезаписывается, в лог идёт причина и подсказка.
- **Автообновление из публичного зеркала выключено по умолчанию** (`config.autoUpdateLicense: false`):
  `LicenseFailed 8` больше не подтягивает общий мёртвый блок из `bs-apk-mirror` и не затирает
  пользовательскую лицензию; `--auto-update` / `NULLS_AUTO_UPDATE_LICENSE=1` / config:true
  включают его только для стандартного `client-license.bin` без своего источника.
- **UDP-бои в `play`**: полноценный вход в матч с пуловым/локальным блоком (`--license-pool`,
  `--license-pool-path/url`, `--license-path`), `--matchmake` с авто `create-room type 0` и
  привязкой к свежему `24112` (игнор старых сессий, перепривязка контроллера), командный фильтр
  врагов, супер по своему игроку, `--force-super`. Live: 273/273 кадров, свой персонаж жив,
  координаты `(2550,9750)→(1975,6408)`, `inputAck 94`, `moves 33 / attacks 30 / supers 14 /
  gadgets 9 / emotes 4 / hypercharges 4 / sprays 3`.
- **Декодер v70.877**: полные тела всех 6 персонажей (`fullCharacterBodies=6/6`), live-проверка
  182 projectile и 346 item-тел, `VisionSpectator` для Brawl TV (10 игроков Showdown 17×62 и
  6 игроков LoadedDuoShowdown 21×33, `tileBits`/`gridAvailable`), таблицы карт; фикстуры
  `vision-v70-live-projectiles.bin`, `vision-v70-brawltv-live*.bin`.
- Тесты: `tests/license-source.test.js`, `tests/battle-play.test.js`, `battle-codec`/`battle`/
  `brawltv*` 35/35, `license-*` 36/36.

## [0.5.5] — 2026-12-29

### Исправлено
- **`matchmake` без команды**: `matchmake` и `play --matchmake` теперь автоматически создают обычную комнату
  (`create-room --type 0`), если клиент не в команде — раньше `14355` (`ready`) вне тимы сервер молча
  игнорировал (иногда присылая `24111 AvailableServerCommand`), и команда падала в таймаут 20 с.
  Live: `12541 → 20108 answered → 24124 → 14355 → 20405 (1/6) → 20559 → 24112`, `stage: loading`.
- **Новая раскладка лицензии 1295 Б**: свежие скачивания APK отдают блок `60 + len1 195 + len2 1040`
  (`field A` тот же `cf-main`, `field B` 1040 Б); сервер принимает и 1295 Б, и старые 695/696 Б.
  Проверено live: `LoginOk`, `create-account`, `create-room`/`join-room`, `chat`, `club` на новых блоках.
- **Приватный пул лицензий**: 52 подлинных блока в `Patrick-9936/nb-fresh` (31×695/696 + 21×1295);
  `--license-pool` работает для всех сетевых команд; харвест-артефакты в `ci-tools` шифруются
  (RSA-OAEP+AES) и удаляются после расшифровки. Публичный общий `client-license.bin` сервер режет
  `LoginFailed error=8` — используйте `--license-pool` / `LICENSE_POOL_TOKEN`.

## [0.5.3] — 2026-12-29

### Добавлено
- **`--license-pool` для всех команд** (`lib/CLI.js`): пул применяется не только к `login`/`create-account`, но и к `create-room`/`join-room`/`play`/`brawl-tv` и остальным — раньше они уходили с общим `client-license.bin`.
- **Проверка 29.12 на живом сервере**: общий публичный блок `35183bb4…` сервер отвергает `LoginFailed error=8`; свежий блок из приватного `nb-fresh` (`55ffa8e1…`, `--license-pool`) входит `LoginOk`. `create-room` с пуловым блоком получает ответ сервера (`24129`/`24124`: «You are already in a team» — аккаунт `live-050` завис в команде с прошлых попыток; `leave-room` вернул `24125 confirmed`, но `create-room` всё ещё видит команду — открытый вопрос).
- **Клиент приватного пула лицензий** (`utils/LicensePoolClient.js`,
  `tools/license-pool-fetch.js`, npm `license:pool:fetch`/`license:pool:lease`):
  три источника — GitHub contents API приватного `Patrick-9936/nb-fresh`
  (`licenses/index.json` + `licenses/<sha256>.bin`, raw или base64, токен из
  `LICENSE_POOL_TOKEN`/`config.licensePoolToken`/`GITHUB_TOKEN`), generic HTTP-пул
  (`LICENSE_POOL_URL`: JSON `{licenses:[{sha256,url?}]}` или прямой 696-байтный
  блок) и локальный каталог (`--license-pool-path`/`file://`/`NULLS_LICENSE_POOL=/path`,
  включая `meta.json` от `tools/license-pool.js`).
- **Детерминированная аренда на аккаунт**: ключ `LicenseMint.accountKeyFor`,
  выбор по `sha256("nulls-license-pool-pick-v1|<accountKey>|<generation>") % N`
  из отсортированных блоков; lease `.runtime/license-leases/<account-key>.json`,
  блок `.runtime/licenses/<sha>.bin` (0600), файловая блокировка на аккаунт,
  проверка sha256 и раскладки `60+len1+len2`, кэш без сети на повторном входе.
  Ротация: `--license-rotate` и TTL `--license-pool-rotation`/`licensePoolRotation`.
- **Burn + переаренда**: `LoginFailed error=8/11` на арендованном блоке пишет
  его в `.runtime/license-pool-burned.json`, логирует `[license] block <sha>
  burned (error=8), leasing next`, арендует следующий блок и один раз повторяет
  вход (через `connectWithRecovery`); при исчерпании пула — fallback на
  автообновление зеркала (если включено), иначе исходная ошибка. Циклов нет.
- **Fallback без пула/токена/сети**: модуль никогда не вешает и не роняет вход;
  предупреждение `[license] pool unavailable: … — using local client-license.bin`,
  затем прежний путь (автообновление/минтинг/общий блок). Пул по умолчанию
  выключен; включается `--license-pool`, `config.licensePool`,
  `NULLS_LICENSE_POOL=1`. Токен в argv не принимается флагом и маскируется в
  логах/ошибках/JSON; `--dry-run` скрывает `licensePoolToken`.
- **CLI**: флаги `--license-pool`, `--no-license-pool`, `--license-rotate`,
  `--license-pool-repo`, `--license-pool-dir`, `--license-pool-ref`,
  `--license-pool-format`, `--license-pool-url`, `--license-pool-path`,
  `--license-pool-timeout`, `--license-pool-rotation` в `lib/Args.js`/`lib/CLI.js`;
  пул приоритетнее минтинга; при полученном lease автообновление публичного
  блока до входа не запускается.
- **Документация**: `docs/LICENSE-SOURCE.md` → «Клиентский приватный пул (0.5.3)»
  (использование, источники, лимиты GitHub API 60/5000 req/h, кэш, burn),
  `docs/COMMANDS.md`, `README.md`. Публичный `client-license.bin` помечен как
  рискованный/публичный; пока он остаётся fallback-путём.
- **Тесты**: `tests/license-pool-client.test.js` — локальный HTTP-мок GitHub
  API (base64/raw + листинг без index.json) и URL-пула (JSON/raw/base64),
  локальный каталог и `file://`, `meta.json`, детерминизм/кэш/ротация/TTL,
  burn + re-lease через `connectWithRecovery` (один ретрай, без циклов),
  fallback без токена/offline, отсутствие утечки токена, `NullsLicense.apply`
  на арендованном 696-байтном блоке, `tools/license-pool-fetch.js`.

## [0.5.2] — 2026-12-29

### Добавлено
- **Полные битовые тела v70.877** (`lib/BattleVision.js` + `data/vision-tables.json.gz`,
  `data/maps-grids.json.gz`): Character tail (hero-ветки, статус-блок, own-блок, weapon-skill,
  список скиллов, баффы, 4 слота состояний с `cooldowns/timers`, `MaxCharge`, `SkillChangeType`,
  `OverchargedVersion`), Item (`items_logic.csv` типы), AreaEffect (`area_effects_logic.csv`),
  Projectile (`SpecialTrailEffect2`, `PreExplosionTimeMs`, `IgnoreLevelBorder`, компоненты).
  Таблицы: 156 items, 908 areas, 827 projectiles, 1076 карт с флагами тайлов (`maps.csv`+`tiles.csv`);
  фикстуры: свой персонаж `bodyDecoded:true`, `hp/maxHp=7800/7800`, `ammo=4`, скиллы, 4 item-тела.
- **Brawl TV / спектейт v70.877**: `lib/VisionSpectator.js` (`format:'v70.877-spectator'`) для кадров
  `flag1=true` (10 игроков, Showdown, карта 17×62, 1871 tile-бит, 9 character-объектов, координаты
  `data+0x304==0x0d` как signed16); `Spectate.js` без `--channel` сам выбирает живой канал.
- **Диагноз `login rejected silently`**: сервер рвёт TCP сразу после `Login` при IP-кулдауне /
  Integrity gate (не Wildcat); `lib/Client.js` пишет `.runtime/login-cooldown.json` (120 с по
  умолчанию, `--login-cooldown-ms`/env, `0` отключает), отказывает без открытия сокета, пишет
  стадию/время в `.runtime/last-rejected.json`, честный текст ошибки.
- **Устойчивость к серии `20108`**: `Client.request()` ждёт окно первого челленджа после `login`,
  ставит эпохи начала/конца, отменяет waiter и повторяет запрос до `challengeRetries+1` попыток
  (`challengeGraceMs`/`challengeRetries`), не ретраит серверный отказ; `tests/request-challenge.test.js`.
- **Проверка Wildcat-скрипта**: `docs/SCRIPT-CHECK-2026-12-29.md` — `sourceHash 0a2a3702…` не менялся,
  эскалированные `20108` генерируются сервером независимо от скрипта.
- **`data/libg.so`** добавлен в git (22 МБ), чтобы `api.libg.base.readU32()`/`NativeFunction`
  работали в собранном `Nulls.js`/zip, а не только локально.
- **Лёгкая доставка лицензии**: зеркало `bs-apk-mirror` теперь вырезает из уже скачанного на
  раннере APK 696-байтный блок `0x544e3713` и публикует `client-license.bin` + пул `licenses/`,
  а в `latest.json` — `license_url/license_sha256/license_size`. `utils/LicenseUpdater.js` сначала
  тянет 696 байт raw-файлом (fallback — Range по APK). Ноль лишних прогонов раннеров и гигабайт
  трафика на клиента.
- **Экспериментальный минтинг уникальной лицензии**: `utils/LicenseMint.js` +
  `tools/mint-license.js` (npm `license:mint`). Разобрана раскладка блока `0x544e3713`:
  56 opaque-байт заголовка, `uint16LE len1` по +56, поле A (`len1`), `uint16LE len2` по
  `58+len1`, поле B (`len2`); итого `60 + len1 + len2` (70.877: 195+441=696; старые
  622/741/698/723/597/595 раскладываются так же). Минт: `--in/--out/--count/--bytes/
  --seed/--deterministic/--per-account/--apk/--verify/--dry-run/--json`; флипы только в
  opaque-областях, детерминированный per-account блок в `.runtime/licenses/<account-key>.bin`
  (reuse, пересчёт при смене base), APK-вариант патчит signing block in-place без чтения
  всего 1.36 ГБ APK. `utils/NullsLicense.js` экспортирует `validateLicenseBuffer`.
- **Интеграция в CLI (выключена по умолчанию)**: `config.mintLicense`/`uniqueLicense`,
  `--mint-license`/`--no-mint-license`, `--mint-license-bytes`, `NULLS_MINT_LICENSE`.
  `prepareMintedLicense` создаёт/переиспользует per-account блок и подставляет
  `clientLicensePath` в сессионный конфиг; при неподдерживаемой раскладке — предупреждение
  и откат на общий блок. `lib/Args.js` знает новые булевы флаги.
- **Тесты** `tests/license-mint.test.js`: раскладка, детерминизм/уникальность, CLI roundtrip
  и коды выхода, `--dry-run/--count/--deterministic`, per-account reuse и смена base,
  CLI-хелперы и сессионный конфиг с `NullsLicense.apply`, APK-вариант на синтетическом
  signing block.
- **Документация** `docs/APK-UPDATE.md` («Уникальная лицензия / nb-mint»): источники
  `Patrick-9936/bs-apk-mirror` и `Patrick-9936/nb-fresh`, ежедневная смена SHA-256 APK при
  неизменном размере, три скачивания 70.877 — различается только запись `0x544e3713`
  (692 из 696 байт случайны, совпадают только длины 195/441), живая проверка 2026-12-29:
  флип байта 61 и байта 695 → `LoginFailed error=8`, подлинный свежий блок из `nb-fresh`
  → `LoginOk (0:281379512)`. Вывод: сервер аутентифицирует лицензию, бит-флип не проходит
  вход; инструмент оставлен выключенным, общий подлинный блок сервер принимает.

### Известные ограничения
- WeaponThrower/Samurai/MagicalGirl и часть ботов пока декодируются через hp-scan (границы тела
  находятся по цепочке предметов).
- Нет live-кадров с projectile/area-объектами — эти тела проверены синтетикой и layout из libg.
- Brawl TV карта 25×32 отсутствует в APK `maps.csv` (декодер спектатора отдельный).
- Уникальный *подлинный* блок лицензии можно получить только новым скачиванием APK/запуском
  зеркала (`dnull.xyz/latest_bs` без Range); бит-флип сервер отвергает `error=8`.

## [0.5.1] — 2026-12-28

### Добавлено
- **Эмуляция эскалированного `20108`**: песочница понимает `$armv8_armv7(a, b)` (выбор арки: ARM64 → `a`,
  ARMv7 → `b`), `NativeFunction(ptr, ret, args)` с мини-эмулятором ARM64 leaf-функций по реальным
  байтам `data/libg.so` (MOVZ/MOVN/MOVK, ADD/SUB, logical shifted register, MADD/MSUB, RET), а также
  `Process`, `Module`, `Memory`, `Interceptor`, `NativeCallback`, `NativePointer`, `$bindings`.
  Обфусцированные `eval`-челленджи (`libg.base.readU32()`, `NativeFunction(base.add(0xbc050c), ...)`)
  отвечаются корректно; фикстуры в `tests/fixtures/challenge-20108-escalated.json`.
- **Полный декодер `24109` v70.877**: произвольные карты без `map-343.json` (подбор разрядности
  прямоугольника и проверка tile-битов), `own`-фолбэк при отсутствии объекта, `superCharge`,
  `overcharge`, `chargeType`, `playerAlive`, `heroIndex`, `form`, `flag55`, `items`/`projectiles`/
  `areaEffects` с кандидатными базами, режимы GemGrab/Showdown/BrawlBall/HotZone/Knockout/Heist/
  Bounty/Siege/Duels и др. Live `play --seconds 10`: 187/187 кадров, `own` жив, координаты
  сменились `(2550,9750) → (2710,9747)`, контроллер `moves: 22`, `attacks: 30`.
- **Автообновление лицензии для cron и входа**: `utils/LicenseUpdater.js` + `tools/update-license.js`
  (`--write`, `--if-stale`, `--check`, `--json`, `--force`, `--timeout MS`, `--mirror URL`,
  `--url URL`, `--out FILE`, `--root DIR`). Кэш метаданных `.runtime/license-meta.json` (`apk.sha256`,
  версия/сборка, размер/head/sha блока, `updatedAt`): при совпадении sha с `latest.json` и файлом
  Range-запросы к APK не выполняются. Запись `client-license.bin` атомарная (`tmp` + `rename`,
  `0600`), 302-редиректы зеркала/APK поддерживаются, недоступное зеркало и таймаут возвращаются
  как `status: offline` без исключения. Коды выхода `--check`: 0 свежая, 1 устарела, 2 ошибка;
  `--if-stale` при недоступном зеркале — 0.
- **Cron-обёртка** `tools/update-license.sh` (POSIX sh/Termux): `--write --if-stale`, лог
  `.runtime/update-license.log` (ротация ~500 строк), пример `0 4 * * *` в `docs/COMMANDS.md` и
  README («Автообновление лицензии»). npm-скрипты `license:check`, `license:auto`, `license:auto:sh`.
- **Автоподмена лицензии при входе** (`lib/CLI.js`): для `login`/`create-account` перед подключением
  обновляет блок, если кэш отсутствует/не совпадает с файлом или блок невалиден; на
  `LoginFailed error=8/11` принудительно перечитывает блок из зеркала, пишет атомарно и один раз
  повторяет вход. Логи `[license] updated N B (sha …) from mirror` / `[license] update failed: …`.
  Флаг `config.autoUpdateLicense` (default `true` в `config.json`, только CLI), отключение —
  `--no-auto-license` или `NULLS_AUTO_UPDATE_LICENSE=0`, зеркало — `NULLS_LICENSE_MIRROR`,
  таймаут — `licenseUpdateTimeoutMs` / `NULLS_LICENSE_TIMEOUT_MS`. Библиотечный `Client` не изменён.
- **Тесты** `tests/license-update.test.js`: синтетический APK/Signing Block, локальный HTTP-мок с
  Range/302/503/таймаутом, проверка атомарной записи, кэша и staleness, коды выхода CLI,
  `connectWithRecovery` (8/11, ошибка зеркала, отсутствие цикла, account-not-found).
- `client-license.bin` обновлён до 696-байтного блока из `nb_70.877_release_27b91f81.apk`
  (head `be722f11`); прежние 741/698/622 байт сервер отвергал с `error=8/11`.

### Известные ограничения
- Полные битовые тела Projectile/AreaEffect/Item и хвост Character (hero-table-зависимые ветки,
  скиллы/патроны) пока эвристические (`bodyDecoded:false`) — нужны игровые таблицы по `dataRef`.
- Кадры Brawl TV (`flag1=true`, 10 игроков): заголовок/игроки/прямоугольник разбираются, список
  объектов в этом layout не найден.

## [0.5.0] — 2026-12-28

### Добавлено
- **Brawl TV и спектейт end-to-end**: `brawl-tv-channels`, `brawl-tv-next`, `brawl-tv --channel N --seconds N`,
  `spectate --tag '#TAG' [--brawl-tv] [--seconds N]`. `14104 StartSpectateMessage` v70.877 несёт третий
  nullable byte-array (Brawl TV передаёт `null`), после `20559`/`24112` клиент держит UDP-сессию
  (`10555` каждые 50 мс) и принимает `24109 VisionUpdate`; `24105 SpectateFailed` и `23456 BattleEnd`
  обрабатываются. `lib/Spectate.js`, `lib/SpectateUdp.js`, `lib/VisionState.js`, `lib/BrawlTV.js`.
- **UDP-бои v70.877**: полный разбор `ClientInput` (`10555`) по `libg` — `x/y` signed15, `emoteIndex`
  5 бит, типы `attack/super/move/stop/gadget/emote/spray/hypercharge` и tail'ы для move/spray/VInt3;
  хелперы `move/moveBy/stop/attack/attackAngle/super/superAngle/gadget/emote/spray/hypercharge/overcharge`
  в `BattleSession`, очередь неподтверждённых инпутов по `handledInputs`.
- **Шифрование UDP**: `UdpCipher` (XSalsa20-Poly1305, 80 байт ключа из `24112`: key32 + in/out nonce,
  4-байтный LE tag) портирован из `justflyne/laserjs` (MIT); пустой ключ (`-1`) — plaintext-путь.
- **Декодер `24109 VisionUpdate` v70.877**: `lib/BattleVision.js` (`decodeV70` + запасной legacy-декодер
  по BSA-V70) — свой персонаж, игроки, сущности (id, ownerIndex/team, x/y/z, hp/maxHp, alive), события
  `move/damage/heal/death/revive/spawn/despawn`. Проверено на 320 живых кадрах.
- **Автономный игрок**: `node Program.js play --account <file> [--seconds N] [--matchmake] [--waypoint x,y]
  [--gadget] [--emote N] [--hypercharge] [--spray N] [--blind]` — контроллер движения/атаки/супера
  (`lib/BattleController.js`, `lib/Play.js`); связка с актуальной `24112`-сессией.
- **Песочница `20108 executeCode`**: отдельный `worker_threads` + `node:vm` (таймаут 1 с / kill 2 с,
  лимит кучи 48 МБ, без `require`/`process`/`Buffer`/`WebAssembly`); форма `api = {bindings, libg, libc, send}`;
  `api.libg.base.readU32/readU16/readU8/readS32/readPointer` читают `data/libg.so`; лог и алерт
  `[challenge] NON-ARITHMETIC CODE` на любой не-арифметический код.
- Документация: `docs/CHALLENGE-20108.md`, `docs/BATTLE-LIVE.md`, обновлены `docs/BATTLE_UDP.md`,
  `docs/BRAWL_TV.md`, `docs/COMMANDS.md`, `docs/features.json`.

### Исправлено
- `client-license.bin` — 741-байтный блок (698/622 байт сервер отвергает: `error=8`/`error=11`).
- `brawl-tv*` больше не скрыты за `--experimental`; `CLI.js` корректно закрывает клиент после просмотра.

### Известные ограничения
- Декодер v70.877 покрывает режим 0 (GemGrab) и тела Character; Projectile/Item и остальные режимы/карты пока нет.
- `play` на живом матче не перепроверен после эскалации `20108` (`libg.base.readU32`) и серии `error=11`.
- Шифрованный UDP-путь реализован, но live Nulls пока отдаёт пустой ключ.

## [0.4.6] — 2026-12-28

### Исправлено
- **Регион клуба**: `create-club --region TR` (или `14:239`), по умолчанию — страна аккаунта
  (`homeRegion.country`), а не жёсткий KZ `14:125`, из-за которого все созданные клубы
  получали Казахстан и не были видны в турецком клиенте (issue #15).
- `club-settings --region`: возвращает фактический `region` и предупреждение, если сервер
  не применил смену через 14316 (регион задаётся при создании клуба).

## [0.4.5] — 2026-12-28

### Добавлено
- **Автообновление лицензии** (`node tools/update-license.js [--write]`): берёт последний APK из
  зеркала `bs-apk-mirror`, через HTTP Range читает только ZIP-хвост (EOCD) и APK Signing Block
  (`0x544e3713`) и пишет `client-license.bin` без скачивания 1.36 ГБ. В клиенте — 698-байтный
  блок из `nb_70.877_release_27b91f81.apk` (старый 622-байтный сервер отвергал с `error=11`).
- **Ответ на Wildcat challenge**: хелло `features: ["challenge", memoryClass]` + `modificationIds`;
  непустой `20108` (`executeCode`/`scheduleTasks`) исполняется в песочнице (`new Function`), ответ
  уходит `10321 AttributionEventMessage` (v9). Лог в `.runtime/challenge-log.jsonl`.
- `script_watch`/`container`: новый маркер контейнера (`071823e5`), `resp-rebuild` собирает AOT
  под обновлённый скрипт (`lib/resp/script.dynamic.bin`).
- Команда `resident` (автономные действия аккаунтов) и прокси-пул (`tools/proxy-pool.js`,
  `--proxy-pool`), документация `docs/PROXY-POOL.md`, `docs/RESIDENT.md`.
- Боевой UDP-протокол: правки `lib/BattleProtocol.js` / `lib/BattleSession.js`.
- **Регион клуба**: `create-club --region TR` (по умолчанию — страна аккаунта, а не жёсткий KZ 14:125);
  `club-settings --region` теперь возвращает фактический `region` и предупреждение, если сервер не применил смену.

### Исправлено
- **Командный чат (14049)**: версия кадра `0` → `23` (libg v70, encoder `0x1056d10`). Сообщения в чат команды/лобби снова доходят.
- **Клубная лента (24311)**: добавлен разбор записи типа 9 (v70) в `lib/ClubStream.js` — `club-stream` больше не падает на новых записях.
- `docs/protocol-evidence.json`: запись `14049` (encoder/decoder/typeGetter/version 23).

## [0.4.4] — 2026-12-25

### Исправлено
- **Командный чат (14049)**: версия кадра `0` → `23` (libg v70, encoder `0x1056d10`). Сообщения в чат команды/лобби снова доходят.
- **Клубная лента (24311)**: добавлен разбор записи типа 9 (v70) в `lib/ClubStream.js` — `club-stream` больше не падает на новых записях.
- `docs/protocol-evidence.json`: запись `14049` (encoder/decoder/typeGetter/version 23).

## [0.4.3] — 2026-12-19

### Добавлено
- **Быстрый AOT для изменившегося скрипта**: `node Program.js resp-rebuild [--aot … --fast …]`
  (обёртка над `scripts/build_resp_aot.py`, `resp_aot_base.py`, `resp_aot_sym.py`) генерирует
  AOT из `lib/resp/script.new.json` и пакует `lib/resp/script.dynamic.bin` с `sourceHash`/
  `aotHash` нового скрипта. `script_watch`/`fast_oracle`/`runBytecode` подхватывают dynamic-ассет
  при совпадении hash: `resp` считается за ~1 с вместо ~41 с интерпретатора. Ручные
  fast-функции переиспользуются только при неизменном байткоде их fid и root-функции.
- **Диф изменений скрипта**: `script-check` при смене пишет `lib/resp/script.diff.json` — атомы
  добавленные/удалённые (с `notable`-строками вроде `LoginMessage::encode`, `modificationIds`,
  `setLicense`), функции добавленные/удалённые/изменённые и флаг `respLogicChanged` по набору
  функций пути `resp`; краткая сводка попадает в предупреждение (`Change scope: …`).
- `createOracleFromData(data, hash, { useAot, aotSource, fastSource, aotHash })` и
  `createOracleFromDynamicAsset(asset)`.

### Изменено
- **Генератор ников (`lib/Nick.js`)** для новых гостей: несколько схем (одно слово, слипшиеся
  два, leet, цифры внутри, редкое подчёркивание), сленг и игровые клички, почти без цифр в конце.
  Старый шаблон «Слово+Животное+1234» убран.
- `utils/NullsLicense.js`: поле `modificationIds` больше не отправляется в hello JSON по
  умолчанию; включается только при `config.helloModificationIds !== undefined`.
- `script_watch`: оракул создаётся лениво (при логине), `script-check` не запускает VM/AOT;
  `scripts/pack_resp_asset.js` не подставляет вендоренный `raw` при несовпадении hash.


### Исправлено
- **Восстановление после удаления аккаунта.** Сервер может ответить `LoginFailed 3`
  («аккаунт не найден»): клиент сохраняет ник, сбрасывает идентичность и автоматически
  регистрирует нового гостя вместо падения.
- **Ограничение создания аккаунтов (`LoginFailed 1`).** Если сервер ограничил регистрацию,
  клиент сообщает об этом прямо («подождите 10–30 минут»), а не выводит код.

## [0.4.1] — 2026-12-18

### Добавлено
- **Сторож скрипта Wildcat** (`node Program.js script-check`): `/check`, скачивание и расшифровка
  скрипта, снятие маски, сравнение sha256 с вендоренным; предупреждение и `script.new.json` при смене.
- **Рантайм-оракул** (`createOracleFromBytecode` / `runBytecode`): `resp` можно считать из свежего
  скачанного скрипта, а не только из вшитого.
- Диагностика тихого отказа логина: `20103` с незнакомым кодом или закрытие после `10101` →
  сообщение и `.runtime/last-rejected.json`.

### Изменено
- Оракул упакован в бинарный `lib/resp/script.bin` (`asset.js`, `container.js`); открытые
  `script.json` / `aot_gen_sym.js` / `fast_funcs.js` убраны из дерева.

## [0.4.0] — 2026-12-18

### Добавлено
- **Вход на v70.877 работает**: логин и регистрация гостя проходят, сервер выдаёт
  `20104 LoginOk`, `24101` дома и уводит в онлайн.
- **`resp` = f(токен ServerHello)**: 24-байтовое поле в плейнтексте логина вычисляется
  вендоренным оракулом (`lib/resp/`, из разобранного Wildcat-скрипта: XOR шести LE u32
  токена с шестью FNV-1a-32 от детерминированной симуляции). Считает ~0.9 с.
- **Device ID на аккаунт**: вместо общей константы генерируется `[A-Z0-9]{10}` и
  сохраняется в `accounts/*.json`; старые аккаунты получают свой при первом входе.
- **`memoryClass` из `os.totalmem()`** и **`locale`/`preferredLanguage` из языка клиента**
  (`ru→ru-RU`, `en→en-US`, `tr→tr-TR`, `zh→zh-CN`).

### Изменено
- `config.json`: `loginLayout: "hello"`, `loginSeed` = `apkSize ^ 4330295`, `loginConnectionValue 32767`,
  `loginCompressedBytesBase64`, `loginNonceRandom: false`, `build: 23`, fingerprint `94289fa5…`.
- `Messaging/Messaging.js`: логин собирает `resp` оракулом; убран отладочный мусор.
- `Crypto/ModernCrypto.js`: `loginNonceRandom`, фиксированный ключ, варианты nonce.
- `utils/NullsLicense.js`: `helloFeatures`/`helloConnection`/`helloModificationIds`,
  лицензия — 622-байтовый APK signing block entry (`id 0x544e3713`).
- Убраны `bootstrapContentHash`, `androidId`, `loginContentFp`, `loginFlagB` и прочие
  экспериментальные ключи.

### Исправлено
- `serverKeyFromHello: "full32"` больше не подменяет публичный ключ сервера; без этого
  сервер не мог открыть `10101` и молча закрывал соединение.
- Тесты `tests/hello-wire.test.js` приведены к живым формам v70.

## [0.3.4] — 2026-11-21

### Добавлено
- **Brawler по имени**: `team-brawler --brawler Gunslinger` (или `16:N`, или число) —
  имя ищется в `data/brawlers.json` без учёта регистра, неизвестное — с подсказками.
- **HomeRegion по якорю**: страна и хост в HomeData читаются строго за уникальной
  16-байтовой подписью (`+16`), а не побайтовым сканом. Скан оставлен фолбэком с
  лимитом 64 кандидата; результат содержит `method: 'anchor'|'scan'`.
  Живые фикстуры: `tests/fixtures/home-region-live-{kz,us}.bin`, 13 тестов.
- **Connect**: код `CONNECT_NOT_LINKED` отделён от `CONNECT_UNSUPPORTED`; на живом
  upstream `/games/unbind` отсутствует (404 как у несуществующего маршрута, в отличие от
  `/games/bind` с 403 «not authenticated») — таблица фактических ответов в `docs/CONNECT.md`.

### Изменено
- **Сборка**: из бандла исключены `docs/native/` и документация, которую не читает
  рантайм; входят только `docs/features.json`, `docs/protocol-evidence.json`,
  `docs/TUI.md`, `docs/COMMANDS.md`. `tests/` **остаются** — `node Nulls.js --test`
  работает из одного файла.
  `Nulls.js`: 1 127 018 → 812 952 Б (−28 %), zip: 729 953 → 498 274 Б (−32 %).
- `team-brawler`: живые пробы в лобби из двух аккаунтов (4 лобби, перебор 145 id)
  показали, что сервер разбирает 14375 (8-байтовый payload не рвёт соединение), но
  `brawler` в TeamData не меняет и ответ не присылает. Статус остаётся `experimental`;
  отрицательный случай подтверждён: одинаковые бойцы → `24129` код 17.

### Проверено
- `npm test` — 283 теста; `node Nulls.js --test` из собранного файла — 281 тест,
  278 pass, 3 skip; `npm run lint`, `prettier --check`, `bundle:check`, `--self-test`.
- Живой сервер: 14375 принят молча, 14355 при одинаковых бойцах → 24129/17,
  24124 приходит на `team-status`; `/games/unbind` отсутствует на upstream.


## [0.3.3] — 2026-11-21

### Добавлено
- **`team-brawler`**: выбор бойца в лобби — пакет **14375** (`int32 slot` + `int32` числовой id
  бойца), восстановлен по libg (`encode 0xf35ba8`, отправка из колбэка выбора `0x9c3864`).
  Команда помечена экспериментальной: раскладка подтверждена бинарём, но живой сервер на
  пробу не ответил — подробности и все попытки в `docs/REQUESTS.md` и
  `docs/native/team-brawler-native.txt`.
- **Nulls Connect**: `unbind` (`GET /games/unbind`, POST-fallback, `CONNECT_UNSUPPORTED` если
  upstream не поддерживает), `--connect-bind` для `login`/`create-account` (необязательный
  шаг: без bind-токена или bearer пропускается, вход не ломается), `links --json` и
  единая проверка всех `--json`-форм.
- **RTT**: `client.rttMs` / `rttSamples` из пары «запрос → совпавший ответ» (окно 50),
  `slot.rttMs`, `metrics.avgRttMs` и `metrics.rttSamples` в статусе флота.
- `docs/native/team-brawler-factory.md`, `docs/native/team-brawler-callsites.md` — разбор
  фабрики сообщений и call-site'ов из libg.

### Изменено
- `tools/fleet.js`/`watch`: `avgRttMs` рисуется, `0 мс` — валидный замер.
- `docs/COMMANDS.md`: разделы про `--connect-bind`, `unbind`, `watch`, `--json`/`--quiet`.
- `tests/session-fleet.test.js`: проверка `team-brawler` переведена с исключения на
  эталонные байты 14375.

### Проверено
- `npm test` — 261+ тест, `npm run lint` (eslint 0 ошибок), `prettier --check`,
  `node Nulls.js --self-test`, `bundle:check`.
- Живой сервер: 14375 принят молча (ни ошибки, ни обновления TeamData), 14354/14357/14364/14369
  рвут соединение; регион и Connect-bind проверены ранее.

## [0.3.2] — 2026-11-21

### Исправлено
- **Регион аккаунта работает**: `create-account --region KZ` применяет страну при
  регистрации, `account-region` меняет её у существующего аккаунта. Подтверждение идёт
  по ответу `24178` и по стране в HomeData (`lib/HomeRegion.js`), а не по
  `LoginOk.countryCode` — там гео по IP, оно остаётся `RU`. Формат запроса не менялся:
  `12998` — это `DataReference` класса 14, проверено дизассемблером и четырьмя живыми
  гостями (KZ, US, KE).
- `lib/Fleet.js`: `slot.joined` сравнивался с функцией `Protocol.target` вместо реальной
  цели — всегда был `false` после входа в клуб.
- `failedTotal` во флоте считал один сбой 2–3 раза; теперь единственная точка смены
  статуса (`setStatus`) и один инкремент на инцидент.
- `tools/watch.js`: `--bots` не работал из-за двойной нормализации; `--once` без
  значения вешал цикл, а `--once --json` съедал флаг; `avgLoginMs: 0` считался
  «нет данных».
- `lib/Accounts.js`: `upsert` больше не делает полный синхронный скан аккаунтов в
  обработчике события; отложенная запись реестра сохраняется при остановке флота.
- `lib/Fleet.js`: `readdirSync` каталога команд без `try` и потеря результата при
  удалённом `.runtime/commands`.

### Добавлено
- `node Program.js watch` — живой дашборд флота (`fleet-status.json`, `fleet.pid`,
  `fleet.log`, реестр, последние результаты команд): `--once`, `--interval`,
  `--log-lines`, `--bots first:count`, `--no-color`, `--json`. `docs/WATCH.md`.
- Глобальные `--json` / `--quiet` / `--json=false` для любой команды; ошибки в stderr
  JSON, коды выхода 1/2.
- Реестр аккаунтов: `lib/Accounts.js`, `accounts/index.json` (`0600`, без токенов),
  `tools/accounts.js` (`list`, `show`, `refresh`, `prune`, `stats`, `cleanup`),
  `docs/ACCOUNTS.md`.
- Метрики флота в `fleet-status.json`: `uptimeSec`, `loggedInTotal`, `failedTotal`,
  `avgLoginMs`, `p95LoginMs`, счётчики команд, `lastCommandAt`.
- Ротация `fleet.log` (5 МБ × 3, `--log-max-bytes`, `--log-keep`) и очистка `.runtime`
  (results старше часа, зависшие `.processing`, `*.tmp-*` и `*.lock` старше суток).
- Контракт ошибок: `lib/Errors.js` (`AppError`, `code`, `kind`, `retryable`, `details`,
  `toJSON` с маскировкой секретов), внедрён в Store, Accounts, Connect, Protocol,
  Actions, Client, Fleet, CLI, AccountLock, Platform, ProxyConnect, NullsLicense;
  `docs/ERRORS.md`.
- Точная раскладка хвоста `LoginOk`: `VInt tokenBlobMode` + `i32 tokenBlobLength` +
  blob (`u32 LE tokenRawLength` + zlib-JWT). Подтверждено декодером libg и восемью
  живыми входами; «VInt 1365/1366» был артефактом чтения со сдвигом.
- eslint 9 в `devDependencies`, `npm run lint` = `eslint .`; сборка кладёт в бандл
  только production-зависимости из `package-lock.json` (1250 файлов dev-дерева
  исключено; без фильтра `Nulls.js` был бы ~12,6 МБ).
- Тесты: `tests/account-region.test.js`, `tests/errors.test.js`,
  `tests/errors-integration.test.js`, `tests/packaging.test.js`,
  `tests/integration-{cli,fleet,login}.test.js`, дополнены fleet/accounts/watch/tui/i18n.

### Удалено
- `TcpSocket/Connection.js` — мёртвая обёртка без единого `require`.
- `docs/test-results.json` — устаревший снимок 0.2.7.

### Проверено
- `npm test`, `npm run lint` (eslint 0 ошибок), `prettier --check .`,
  `node Nulls.js --self-test`, `python3 tools/package_release.py --check`.
- Живой сервер: регион KZ/US/KE на новых гостях, bind-token в `LoginOk`, вход с
  привязкой Connect.

## [0.3.1] — 2026-11-21

### Добавлено
- Авто-выбор языка интерфейса: `uiLanguage: "auto"` в `config.json`, определение по
  `NULLS_LANG` / `LC_ALL` / `LC_MESSAGES` / `LANG`, затем по системной локали Node
  (`Intl`), потом `ru`. `node Program.js lang` показывает язык, режим и источник,
  `node Program.js lang auto` возвращает авто-режим, `lang <код>` фиксирует язык;
  в `info` добавлены `languageMode` и `languageSource`.
- TUI: управление в vim-стиле (`j`/`k`, `g`/`G`), `tab`/`shift+tab` по 10 пунктов,
  набор номера пункта цифрами с подтверждением по `enter`, `backspace` для сброса,
  справка по `?`, обрезка строк по ширине терминала с учётом CJK.
- Точная раскладка `LoginOk` 69.252 (`nulls-69`): плоские 32-битные id и строки,
  bind-token Nulls Connect лежит в zlib-потоке в конце пакета. Снято с живого
  сервера, закреплено обезличенными фикстурами `tests/fixtures/login-ok-69*.bin` и
  `tests/login-ok.test.js`; таблица смещений — в `docs/CONNECT.md` и `PROTOCOL-MAP.md`.
- `utils/Platform.js`: `isAndroid/isWindows/isMac/isLinux`, `pythonCommand`,
  `wakeLock`, `supportsApkUpdate`, `fileModeSecure`; `docs/PLATFORMS.md` — что работает
  на Windows, Linux, macOS и Android.
- `docs/FLEET.md` — контракт `fleet-status.json`, команды, лимиты и состояния.

### Изменено
- `lib/Fleet.js` оптимизирован: статус пишется не чаще 2 раз в секунду с heartbeat
  раз в 30 с и пропуском неизменившегося содержимого (было — запись на каждое
  изменение состояния каждого бота); очередь запуска на курсорах вместо двух полных
  поисков; `command --all` выполняет действия параллельно (`commandConcurrency`, по
  умолчанию 8) с сохранением порядка результатов; команды захватываются через
  `rename` в `.processing`, зависшие файлы чистятся через 10 минут; `stop()` делает
  финальный flush.
- `tools/fleet.js`: wake-lock только на Android через `Platform`, права на PID-файл
  через `fileModeSecure`, понятное сообщение при чужом процессе.
- `utils/AutoUpdate.js`: Python ищется как `python3` или `python`, APK-путь под
  платформенным гейтом, `path.sep` вместо `/`, обработка `SIGBREAK` на Windows.
- `tests/connect.test.js` учитывает третий фолбэк раскладки (`nulls-69`).

### Проверено
- `npm test`: 132/132, `node tools/i18n-check.js`: 248 ключей, `node Nulls.js --self-test`.
- Два живых `LoginOk` 69.252: раскладка разбирается полностью, bind-token находится,
  `pid` в claims совпадает с `accountId.lo`; живой вход сохраняет `bindToken` в аккаунт.
- 100 изменений состояния флота → 2 записи статуса за 2 с; `command --all` по 20 ботам
  за 169 мс вместо ~1000 мс.

## [0.3.0] — 2026-11-21

### Добавлено
- `Nulls Connect`: `lib/Connect.js` — PIN на e-mail, bearer-токен, привязка игрового
  аккаунта через bind-token из `LoginOk`; `tools/connect.js` с командами `pin`, `confirm`,
  `bind`, `links`, `token`, `status`, `logout`; `docs/CONNECT.md`; 10 тестов на мок-`fetch`.
  Токен хранится в `.runtime/connect.json` с правами `0600`, в логи попадает только
  замаскированный e-mail.
- `LoginOkMessage` извлекает `bindToken`, а ошибки декодирования собирает в
  `decodeErrors` с одной строкой в лог вместо двух молчаливых `catch`.
- Локализация интерфейса: `lib/i18n.js` и каталоги `lib/locales/{ru,en,tr,zh}.json`
  (233 ключа), флаг `--lang`, команда `node Program.js lang [код]`, переключатель языка
  в TUI, `tools/i18n-check.js` для сверки каталогов, `tests/i18n.test.js`,
  `docs/I18N.md`. `locale` уходит в legacy-логин, `preferredLanguage` — только в
  modern, `uiLanguage` хранит выбор интерфейса.
- Контракт совместимости для внешних скриптов: `tests/compat-scripts.test.js`
  проверяет `lib/Args`, `lib/Client`, `lib/Actions`, `lib/Protocol`, `lib/Store`,
  `utils/TagCodec`, `utils/NullsLicense`, `utils/ProxyConnect` и
  `ModernClientHelloMessage` — то, на чём держатся скрипты из `/sdcard/nulls-tools`.
- `docs/ARCHITECTURE.md` — устройство репозитория, путь пакета, жизненный цикл сессии,
  как добавить команду или пакет; `docs/SCRIPTS.md` — что гарантируется внешним
  скриптам; `CONTRIBUTING.md` — окружение, стиль и требования к PR.
- `prettier`, `.editorconfig` и `eslint.config.mjs` в корне; скрипты `format`,
  `format:check`, `lint:eslint`.
- CI-матрица на Node 20, 22 и 24: `npm ci --ignore-scripts`, `npm test`,
  `npm run check`, `npm run lint`, `node Nulls.js --self-test`.
- Отдельная CI-задача `bundle`: `npm run bundle:check` и полная пересборка с
  `git diff --exit-code -- Nulls.js`, чтобы закоммиченный бандл не расходился
  с исходниками.
- Релизный workflow `.github/workflows/release.yml`: по тегу `v*` и вручную,
  прогоняет тесты и проверки, собирает zip и `Nulls.js`, проверяет контрольные
  суммы и публикует GitHub Release через `gh`, подставляя тело из `CHANGELOG.md`.
- `LICENSE` (MIT) с блоком NOTICE: проект неофициальный, права на игру и её
  ассеты принадлежат правообладателям, `client-license.bin` и данные APK под
  MIT не попадают.
- `docs/RELEASING.md` — порядок выпуска версии и откат релиза.
- `docs/APK-UPDATE.md` — обновление клиента под новый APK: поля `config.json`,
  блок лицензии, seed, инструменты и типовые ошибки.
- Метаданные в `package.json`: `engines.node >= 20`, `license`, `repository`,
  `homepage`, `bugs`, `keywords`, `author`; скрипты `lint`, `bundle`,
  `bundle:check`.
- В `.gitignore`: `dist/`, `release-notes.md`, `*.tmp-*`, `coverage/`,
  `.DS_Store`, `.idea/`, `.vscode/`, `.eslintcache`.

### Изменено
- Сборка релиза воспроизводима: `npm run bundle` больше не включает
  `node_modules/.package-lock.json` и npm-кэши, а zip собирается с фиксированными
  отметками времени, поэтому архив получается байт-в-байт. Бандл сверяется по
  хешу содержимого: сам gzip-поток зависит от версии zlib и может отличаться
  между ARM и x64 при идентичных исходниках.
- `tools/package_release.py` получил режим `--check`: собирает zip и бандл во
  временную папку и сравнивает sha256 с закоммиченным `Nulls.js`, ничего не
  перезаписывая; при расхождении возвращает код 1 и печатает список
  отличающихся файлов.
- `CHANGELOG-0.2.7.md` переименован в `CHANGELOG.md` и стал полным журналом
  проекта.
- `README.md` переписан: таблица возможностей, три способа запуска, языки,
  Nulls Connect, контракт внешних скриптов, обновление по APK и индекс
  документации.
- `lib/CLI.js` берёт версию из `package.json` вместо константы, help и сообщения
  об ошибках переведены на каталоги локализации.
- `config.json`: добавлены `locale`, `uiLanguage`; `preferredLanguage` не менялся.
- `lib/CandidateLoop.js` и `utils/HomeAge.js` больше не глотают ошибки молча:
  причина уходит в `Debugger.warn`, ожидаемые ошибки перебора отфильтрованы.
- Весь JS отформатирован prettier (`printWidth` 120), `npm run lint` теперь
  запускает полный `npm run check`.

## [0.2.7] — 2026-11-18

### Добавлено
- `TUI.js` и `docs/TUI.md` в исходники: меню раньше было только внутри бандла.
- `Nulls.js` собирается в репозитории тем же `tools/package_release.py`, что и архив.

### Исправлено
- Вход: в выпуске блок лицензии `client-license.bin` на 595 байт из PR #1. С прежним блоком на 723 байта сервер отвечает `LoginFailed error=8`.

### Проверено
- `npm test`: 82/82, `npm run check`: чисто, `node Nulls.js --self-test`: ok, 331 файл.
- Живой вход на 69.252, Home, список друзей.

## [0.2.6] — предыдущий выпуск

### Добавлено
- Аккаунты, клубы, лобби и флот ботов в headless-клиенте.
- Скрипты `fleet`, `update`, `features` и проверки протокола в `tools/`.

### Проверено
- Живые проверки входа и списка друзей; условия и отказы сервера описаны в
  `docs/VERIFICATION.md`. Точные даты и полный список правок этого выпуска не
  сохранились в репозитории — он попал сюда только как точка отсчёта для 0.2.7.