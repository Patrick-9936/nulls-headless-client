# TypeScript в Nulls headless client

Статус на 2026-12-31 (раунд 2): **все исходники переведены на `.ts`** — 172 файла, ~49 600 строк,
весь клиент собирается `tsc` в `dist/` (CommonJS, ES2022) и запускается оттуда. 91 файл
(≈11 600 строк) проходит полную проверку типов без исключений; 81 файл (≈38 000 строк)
перенесён механически и помечен `// @ts-nocheck` — типизация этих модулей ещё не выполнена
(см. раздел «Статус типизации»).

Работа ведётся в отдельной копии `~/nulls-060-ts`, ветка `typescript-migration`; основной
`~/nulls-060` не изменялся, VPS и GitHub не трогались.

## Что сделано

- `typescript@~5.9.3`, `@types/node@^20`, `@types/colors` в `devDependencies`.
  Свои `.d.ts` есть у `blakejs` (`index.d.ts`), `tweetnacl` (`nacl.d.ts`), `colors`
  (`index.d.ts`, `safe.d.ts`); `@types/tweetnacl` на npm не существует и не нужен.
- `tsconfig.json`: `module: commonjs`, `moduleResolution: node`, `target: ES2022`,
  `outDir: dist`, `rootDir: .`, `resolveJsonModule`, `esModuleInterop`, `skipLibCheck`,
  `useDefineForClassFields: false` (объявленные поля классов стираются в emit — поведение
  как в исходном JS). `strict: true`, но для механически перенесённых файлов ослаблены
  `noImplicitAny`, `strictNullChecks`, `useUnknownInCatchVariables`,
  `strictPropertyInitialization`, `strictFunctionTypes`, `noImplicitThis` — их возврат
  идёт пофайлово вместе с `@ts-nocheck` (см. «Дальше»).
- `types/globals.d.ts`: `DebuggerLike` (все методы необязательны — тесты и утилиты
  подменяют `global.Debugger` частичными объектами), `self`, `process.__nullsQuiet`.
- `scripts/copy-assets.js`: копирует в `dist/` рантайм-ассеты (данные, локали, resp-JSON,
  доки для TUI, python/sh-скрипты, шаблон бандла).
- `package.json`: `main: dist/Program.js`, скрипты `build`, `typecheck`, `start`, `check`,
  `test`, `update*`, `fleet`, `feature`, `license*` — все указывают на `dist/`.
- `tools/package_release.py`: собирает релиз из `dist/`, `node_modules` — из корня
  (только production-пакеты из `package-lock.json`); без `dist/` возвращает ошибку.
- `eslint.config.mjs`: `dist/**`, `types/**` в ignores; ESLint проверяет `.js`/`.mjs`,
  `.ts` проверяет `tsc`.

## Статус типизации

| | Файлов | Строк | Примечание |
|---|---|---|---|
| Всего `.ts` (без `types/globals.d.ts`) | 172 | 49 584 | `lib/`, `Messaging/`, `Crypto/`, `utils/`, `DataStream/`, `tools/`, `tests/`, `TUI.ts`, `Program.ts` |
| Без `@ts-nocheck` (проверяются `tsc`) | 91 | 11 614 | в т.ч. все 15 файлов ручного раунда 1 и большинство тестов/сообщений/часть `lib`/`utils`/`Crypto` |
| С `// @ts-nocheck` (типизация впереди) | 81 | 37 970 | перенесены механически; рантайм-код идентичен оригиналу |

Полный список файлов с `@ts-nocheck`:

```sh
cd ~/nulls-060-ts && grep -rl "// @ts-nocheck" --include='*.ts' lib utils Crypto Messaging DataStream tools tests TUI.ts
```

Крупнейшие из них: `lib/BattleVision.ts` (2653), `lib/Actions.ts` (1305), `lib/Resident.ts` (1206),
`lib/CLI.ts` (1169), `lib/Client.ts` (1085), `tools/fleet-run.ts` (1189), `utils/LicensePoolClient.ts` (1037),
`lib/Protocol.ts` (356), `lib/CLI`-зависимый `TUI.ts` (943), `Messaging/Messaging.ts` (781),
`lib/ProxyPool.ts` (614), `lib/Connect.ts` (586), `lib/Fleet.ts` (528), `utils/LicenseUpdater.ts` (575),
`lib/VisionSpectator.ts` (801), `lib/BattleSession.ts` (360), `lib/CandidateRunner.ts` (285),
`lib/CandidateLoop.ts` (114), `Crypto/NaClNative19.ts` (1303, вендорный порт TweetNaCl),
`Messaging/challengeWorker.ts` (535, исполняется в `vm`), `lib/resp/*` (vm-скрипты).

### Полностью типизированные модули (без `@ts-nocheck`, 91 файл)

- `Program.ts` + `types/globals.d.ts`;
- `DataStream/`: `ByteStream`, `Queue`;
- `lib/`: `AccountLanguage`, `AccountLock`, `Args`, `CandidateLoop`, `ClubContext`, `Errors`,
  `HomeRegion`, `MatchmakingGate`, `Nick`, `Store`, `VisionState`, `resp/asset`,
  `resp/container`, `resp/fast_oracle`;
- `Crypto/` (7 из 8): `AndroidChallengeBridge`, `ModernCrypto`, `NaClV3`,
  `NativeCryptoPrimitives`, `Nonce`, `NullsCrypto`, `PepperCrypto`;
- `Messaging/` (15 из 16): `LogicLaserMessageFactory`, `Messages/Client/*` (AddFriend,
  ChangeName, ClientHello, Login, ModernClientHello, ModernLogin, SetAge, StartSpectate),
  `Messages/Server/*` (HomeReady, LoginFailed, LoginOk, ServerHello, SimpleStatus),
  `challengeWorker` (vm-скрипт, ошибок не даёт);
- `utils/` (7 из 11): `ClubProtocol`, `Debugger`, `HomeAge`, `NullsLicense`, `Platform`,
  `TagCodec`, `TeamCode`;
- `tools/` (14 из 33): `accounts`, `battle-capture`, `battle-room`, `candidates`,
  `club-relay-test`, `connect`, `i18n-check`, `license-pool-fetch`, `practice_session`,
  `relay-probe`, `room-spam-bot`, `room_session`, `test-session`, `update`;
- `tests/` (31 из 53): `accounts`, `battle-play`, `brawl-tv`, `brawltv-login`,
  `challenge-20108`, `challenge-envelope`, `cli-options`, `club-protocol`, `compat-scripts`,
  `hello-wire`, `home-region`, `i18n`, `integration-fleet`, `integrity-gate`, `license-mint`,
  `license-source`, `login-ok`, `matchmaking`, `native-crypto`, `packaging`, `platform`,
  `proxy-pool`, `request-challenge`, `resp-script`, `rtt`, `session-fleet`, `social-requests`,
  `team-brawler`, `team-code`, `team-custom-map`, `watch`.

Точный список проверяемых файлов:

```sh
cd ~/nulls-060-ts && comm -23 <(git ls-files '*.ts' | grep -v '\.d\.ts$' | sort) \
  <(grep -rl "// @ts-nocheck" --include='*.ts' lib utils Crypto Messaging DataStream tools tests TUI.ts Program.ts | sort)
```

### Что было сделано механически (раунд 2)

1. `git mv` всех оставшихся `.js` → `.ts` (включая `TUI.js`, тесты, `tools/`).
2. В файлы без `import`/`export` добавлен `export {};` — иначе TypeScript считает их
   глобальными скриптами и падает на дубликатах имён (`TS2451`). В `Crypto/NaClNative19.ts`
   маркер вынесен наверх, вне IIFE-обёртки.
3. В классы добавлены объявления полей (`prop: any;`) для устранения `TS2339`
   (`useDefineForClassFields: false` → в JS-выводе они не появляются).
4. `new Promise(` без типа → `new Promise<void>(` в местах, где `resolve()` вызывается без аргумента.
5. Параметры `x = {}` → `x: Record<string, any> = {}` (там, где это не ломало деструктуризацию).
6. Ошибки, которые не удалось закрыть механически (81 файл), помечены `// @ts-nocheck`;
   типы-заглушки и `any`-обёртки в сигнатуры не вносились.
7. `lib/CandidateRunner.ts` синхронизирован с исправленной версией из `~/nulls-060` (в старом
   снимке была логика `action-failed`, из-за которой падал `tests/matchmaking.test.js`).

## Сборка и запуск

```sh
cd ~/nulls-060-ts
npm install --ignore-scripts        # или npm ci --ignore-scripts
npm run build                       # tsc -p tsconfig.json && node scripts/copy-assets.js
npm run typecheck                   # tsc --noEmit, должен быть 0 ошибок
npm run check                       # typecheck + node dist/Program.js info + i18n-check
node dist/Program.js info
node dist/Program.js help
```

`npm start`, `npm test`, `npm run update*`, `npm run fleet`, `npm run license:*` указывают
на `dist/`.

**Важно:** корневые `.ts` — исходники; запускать `node Program.js` из корня нельзя.
Рабочая точка входа — `dist/Program.ts` → `dist/Program.js`.

### Тесты

```sh
node --test --test-concurrency=1 dist/tests/errors.test.js
node --test --test-concurrency=1 dist/tests/cli-options.test.js
node --test --test-concurrency=1 dist/tests/account-region.test.js
node --test --test-concurrency=1 dist/tests/i18n.test.js
node --test --test-concurrency=1 dist/tests/platform.test.js
node --test --test-concurrency=1 dist/tests/license-mint.test.js
node --test --test-concurrency=1 dist/tests/team-code.test.js
node --test --test-concurrency=1 dist/tests/hello-wire.test.js
node --test --test-concurrency=1 dist/tests/native-crypto.test.js
node --test --test-concurrency=1 dist/tests/matchmaking.test.js
```

На телефоне полный `npm test` не запускался (тяжёлые интеграционные и упаковочные тесты).
Прогнано точечно 10 файлов / 85 тестов через `NODE_OPTIONS=--max-old-space-size=256 timeout 45`
— все зелёные. `tests/packaging.test.js` требует собранного `Nulls.js` — отложен.

## Ассеты и `__dirname`

`tsc` копирует в `dist/` только импортированные JSON. Всё, что читается через `fs` и
`path.join(__dirname, ...)`, копирует `scripts/copy-assets.js`:

- `data/**` (кроме `libg.so` и `__pycache__`);
- `docs/features.json`, `docs/protocol-evidence.json`, `docs/TUI.md`, `docs/COMMANDS.md`;
- `config.json`, `package.json`, `client-license.bin`;
- `lib/locales/*.json`, `lib/resp/{resp_fids.json,script.bin,script.new.json}`;
- `tools/{package_release.py,extract_update_apk.py,update-license.sh,single-file.template}`;
- `scripts/**`.

Новый файл, читаемый с диска, нужно добавить в `FILES`/`DIRS` в `scripts/copy-assets.js`.
Структура `dist/` зеркальна корню, поэтому `path.resolve(__dirname, '..')` в `dist/lib/*.js`
даёт `dist/` — при условии, что ассеты скопированы.

## Упаковка (`tools/package_release.py`)

- Источник файлов — `dist/`; `node_modules` — из корня, только production-пакеты
  (`blakejs`, `colors`, `tweetnacl` и транзитивные зависимости).
- Без собранного `dist/` скрипт печатает `{"error": "dist/ не собран: сначала выполните npm run build"}` и выходит с кодом 2.
- Dry-run `collect()` после раунда 2: 244 файла, 4.3 МБ; `.ts` в бандл не попадают.
- На телефоне `npm run bundle` / `--check` не запускались (сборка 18-МБ `Nulls.js` требует
  памяти). На машине с запасом RAM:
  1. `npm run build && python3 tools/package_release.py` — собрать `Nulls.js` и закоммитить;
  2. `node Nulls.js --self-test`;
  3. `python3 tools/package_release.py --check`.
- `tools/single-file.template` не менялся: запускает `Program.js`, `TUI.js`,
  `tools/<name>.js`, `tests/*.test.js` из распакованного `dist/`-корня.

## Ошибки

- `lib/Errors.ts` типизирован: `AppError` (`code`, `kind`, `retryable`, `details`),
  `AppErrorOptions` (добавлено `message?: string`), `isAppError` — type guard,
  `fromFilesystem(error: unknown, details)`; тексты сообщений не менялись.
- `lib/Store.ts`: `read<T>(file, fallback): T`; ошибки ФС/парсинга прежние.
- Остальные сообщения об ошибках сохранены дословно (их проверяют тесты).

## Подводные камни

1. **`@ts-nocheck`**: 81 файл ждёт типизации. Снимать по одному, начиная с листьев
   (`lib/resp/*`, затем `utils/*` → `Crypto/NaClNative19.ts` не трогать / оставить
   вендорным, `Messaging/challengeWorker.ts` — оставить), затем `lib/*` и `tools/*`.
2. **`global.Debugger`**: тип в `types/globals.d.ts`; в `utils/Debugger.ts` присваивание
   идёт через приведение (`globalThis as unknown as { Debugger: DebuggerLike }`), т.к.
   имя `Debugger` занято `namespace Debugger` из `@types/node`.
3. **Динамические `require`**: `lib/Resident.ts` (хуки из рантайма), `tools/fleet-run.ts`
   (`require.resolve`), `tools/warmup.ts` (`path.join(ROOT, 'lib/Client')`),
   `lib/CLI.ts` (`require('../lib/resp/script_watch.js')`) — пути оставлены как есть,
   в `dist/` они резолвятся в скомпилированные `.js`.
4. **Вендорный и vm-код**: `Crypto/NaClNative19.ts` (порт TweetNaCl, IIFE, `export {}`
   вынесен над обёрткой), `Messaging/challengeWorker.ts` (правит `globalThis.Atomics`,
   `SharedArrayBuffer`, `WebAssembly`, `console`, ставит `NativeFunction`/`Interceptor`),
   `lib/resp/fast_vm_sym2.ts`, `lib/resp/asset.ts` — типизировать последними или оставить
   с `@ts-nocheck`.
5. **`export {};` в каждом модуле**: TS добавляет `"use strict"; Object.defineProperty(exports, "__esModule", ...)`
   в скомпилированные файлы. Поведение проверено тестами; при переносе нового модуля без
   `import`/`export` не забывайте добавлять `export {};`.
6. **Циклы**: `lib/Spectate.ts ↔ lib/BrawlTV.ts`, `lib/Play.ts ↔ lib/CLI.ts` — для CommonJS
   допустимы; в TS-версиях использовать `import ... = require(...)`.
7. **`node --check`**: старый `npm run check` заменён на `tsc --noEmit` +
   `node dist/Program.js info` + `node dist/tools/i18n-check.js`.
8. **ESLint**: проверяет `.js`/`.mjs`; `.ts` не линтуется (нужен `@typescript-eslint`, в
   devDependencies не добавлялся).
9. **VPS**: копии на VPS не трогались; для раскатки достаточно собрать `dist/` или `Nulls.js`
   на машине сборки — рантайму нужен только Node 20+, `typescript` в рантайме не требуется.
10. **`lib/resp/script.diff.json`, `data/libg.so`** — локальные/gitignored файлы, в `dist/` не копируются.

## Дальше (порядок снятия `@ts-nocheck`)

1. `utils/`: `AutoUpdate`, `UpdateTransport`, `FingerprintProbe`, `LibgInspector`, `LicenseMint`,
   `ProxyConnect` — по 2–14 ошибок на файл (пропущенные поля объектов, `unknown` после
   `JSON.parse`, `new Promise<void>`).
2. `lib/`: `Protocol`, `Decode`, `i18n`, `ProxySources`, `Accounts`, `ClubContext`, `ClubStream`,
   `BrawlTV`, `BattleController`, `BattleProtocol`, `BattleSession`, `CandidateLoop`,
   `CandidateRunner`, `Play`, `Spectate`, `SpectateUdp`, `VisionState`, `VisionSpectator`,
   `Fleet`, `ProxyPool`, `ProxyRotator`, `Connect`.
3. `Messaging/`: `Messaging`, `challengeWorker` (оставить), сообщения (`LoginFailedMessage`,
   `SimpleStatusMessage` — 1–4 ошибки).
4. `lib/Client`, `lib/CLI`, `lib/Actions`, `lib/Resident`, `lib/BattleVision` (крупные,
   `BattleVision` — 600 ошибок: сканирование буферов и `this`-поля).
5. `TUI.ts`, `tools/*`, тесты; после снятия всех `@ts-nocheck` — вернуть
   `noImplicitAny`/`strictNullChecks` в `tsconfig.json` и включить `checkJs` не нужно.

## Команды

```sh
cd ~/nulls-060-ts
npm run build && npm run typecheck && npm run check
node --test --test-concurrency=1 dist/tests/errors.test.js
grep -rl "// @ts-nocheck" --include='*.ts' lib utils Crypto Messaging DataStream tools tests TUI.ts
```
