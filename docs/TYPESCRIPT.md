# TypeScript в Nulls headless client

Статус на 2026-12-31 (раунд 7): **все исходники — `.ts`** — 172 файла, ~49 600 строк,
весь клиент собирается `tsc` в `dist/` (CommonJS, ES2022) и запускается оттуда.
**171 из 172 файлов (≈48 250 строк) проходят полную проверку типов** без исключений;
единственный оставшийся `// @ts-nocheck` — вендорный `Crypto/NaClNative19.ts` (1305 строк,
порт TweetNaCl, принятое исключение). Тесты (`tests/*.test.ts`, 53 файла) проверяются `tsc`
полностью и исполняются из `dist/tests/`.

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
| Всего `.ts` (без `types/globals.d.ts`) | 172 | 49 586 | `lib/`, `Messaging/`, `Crypto/`, `utils/`, `DataStream/`, `tools/`, `tests/`, `TUI.ts`, `Program.ts` |
| Без `@ts-nocheck` (проверяются `tsc`) | 171 | 48 248 | раунды 1–7: 14 → 91 → 127 → 135 → 141 → 149 → 171 файлов |
| С `// @ts-nocheck` (принятое исключение) | 1 | 1 305 | вендорный `Crypto/NaClNative19.ts` (порт TweetNaCl) |

Динамика: раунд 1 — 14, раунд 2 — 91 (81 `@ts-nocheck`), раунд 3 — 127 (45), раунд 4 — 135 (37),
раунд 5 — 141 (31), раунд 6 — 149 (23), раунд 7 — **171** (`@ts-nocheck`: 81 → 45 → 37 → 31 → 23 → 1).

### Осталось с `@ts-nocheck` (1)

- `Crypto/NaClNative19.ts` — вендорный порт TweetNaCl (1305 строк, IIFE, `var`, public domain).
  Принятое исключение: типизировать вендорный код не планируется, пометка `vendor` сохраняется.

Снято в раунде 7 (22 теста, 23 → 1): `account-region`, `auto-update`, `battle`, `battle-codec`,
`brawltv`, `brawltv-spectator`, `candidates`, `connect`, `connect-cli`, `errors`,
`errors-integration`, `fleet`, `integration-cli`, `integration-login`, `license-pool`,
`license-pool-client`, `license-update`, `profile-social`, `proxy`, `recommended-clubs`,
`resident`, `tui`.
Правки в тестах (без изменения поведения): `(err as any).code` для самодельных кодов ошибок,
`Record<string, any>` для фикстур/моков (`client`, `account`, `bot`, `broadcasts`, `c`),
`new Promise<any>`/`new Promise<void>` для `resolve()` без аргумента, `Map<any, any>` для
`prevEnts`/`ents`/`byName`/`bySha`, `(global as any).fetch`, `async connect(): Promise<any>`
в тестовых наследниках `FakeClient`, `function arg(name, fallback = undefined)`,
`response(status, body = undefined)`, `const server: any`, `const run: any`, `as unknown as typeof fetch`.

**`tsconfig.json` не ужесточался**: `strict: true` с ослабленными `noImplicitAny`,
`strictNullChecks`, `useUnknownInCatchVariables`, `strictPropertyInitialization`,
`strictFunctionTypes`, `noImplicitThis`. Причина: код (и особенно тесты) использует
прагматичные `any`/`Record<string, any>` в динамических местах; включение этих флагов сразу
даст сотни ошибок. Следующий шаг — отдельный strict-проход: `noImplicitAny: true` →
`strictNullChecks: true` → `useUnknownInCatchVariables: true`, с заменой `any` на `unknown`
и сужением типов по файлам.

Точный список:

```sh
cd ~/nulls-060-ts && grep -rl "// @ts-nocheck" --include='*.ts' lib utils Crypto Messaging DataStream tools tests TUI.ts Program.ts | sort
```

### Полностью проверяемые модули (без `@ts-nocheck`, 171 файл)

Весь production-код, кроме вендорного `Crypto/NaClNative19.ts`, и все 53 теста из 53.

- `Program.ts` + `types/globals.d.ts`;
- `DataStream/` (2): `ByteStream`, `Queue`;
- `Crypto/` (7 из 8): `AndroidChallengeBridge`, `ModernCrypto`, `NaClV3`, `NativeCryptoPrimitives`,
  `Nonce`, `NullsCrypto`, `PepperCrypto`;
- `Messaging/` (16 из 16): `Messaging` проверен; `LogicLaserMessageFactory`, `challengeWorker`, `Messages/Client/*`
  (AddFriend, ChangeName, ClientHello, Login, ModernClientHello, ModernLogin, SetAge, StartSpectate),
  `Messages/Server/*` (HomeReady, LoginFailed, LoginOk, ServerHello, SimpleStatus);
- `lib/` (29 из 41): `Decode`, `Spectate` добавлены; всего: `AccountLanguage`, `AccountLock`, `Accounts`, `Args`, `BattleController`,
  `BattleProtocol`, `BattleSession`, `BrawlTV`, `CandidateLoop`, `CandidateRunner`, `ClubContext`,
  `ClubStream`, `Decode`, `Errors`, `Fleet`, `HomeRegion`, `i18n`, `MatchmakingGate`, `Nick`, `Play`,
  `Spectate`,
  `ProxyRotator`, `ProxySources`, `SpectateUdp`, `Store`, `VisionState`, `resp/asset`,
  `resp/container`, `resp/fast_oracle`;
- `utils/` (15 из 16): `LicensePoolClient` добавлен; всего: `AutoUpdate`, `ClubProtocol`, `Debugger`, `FingerprintProbe`, `HomeAge`,
  `LibgInspector`, `LicenseMint`, `LicenseUpdater`, `NullsLicense`, `Platform`, `ProxyConnect`,
  `TagCodec`, `TeamCode`, `UpdateTransport` (остался `LicensePoolClient`);
- `tools/` (35 из 35 — все): `accounts`, `battle-capture`, `battle-room`, `brawler-buy`, `brawler-setup`,
  `candidates`, `club-ai`, `club-relay-test`, `connect`, `duo-bot`, `duo-race`, `fleet`, `fleet-run`,
  `i18n-check`, `license-pool-fetch`, `live-proxy-race`, `live-proxy-run`, `mint-license`,
  `practice_session`, `proxy-pool`, `proxy-run`, `proxy-validate`, `relay-probe`, `room-spam-bot`,
  `room_session`, `test-session`, `update`, `update-license`, `warmup`, `watch`, `check-accounts`,
  `create-many`, `license-pool`, `proxy-race-run`, `proxy-watch`;
- `tests/` (31 из 53).

### Раунд 3 — снятие `@ts-nocheck` (19 → 45 файлов осталось)

Снято 36 `@ts-nocheck` (раунд 2: 81 → 45) без изменения поведения:

- `utils/`: `AutoUpdate`, `UpdateTransport`, `FingerprintProbe`, `LibgInspector`, `LicenseMint`,
  `ProxyConnect`, `LicenseUpdater` — аннотации параметров (`Record<string, any> = {}`), поля классов,
  `new Promise<void>`, типы результатов;
- `lib/`: `ProxyRotator`, `BattleProtocol`, `Play`, `SpectateUdp`, `ProxySources`, `i18n`,
  `BrawlTV`, `Accounts`, `Fleet`, `BattleController`, `BattleSession`, `ClubStream`, `CandidateRunner`
  — поля классов (`this.X =` больше не ошибка), `closed` в `UdpCipher`, `setStatus` с дефолтом;
- `tools/`: `brawler-buy`, `brawler-setup`, `duo-bot`, `duo-race`, `fleet`, `fleet-run`,
  `live-proxy-race`, `live-proxy-run`, `mint-license`, `proxy-pool`, `proxy-run`, `proxy-validate`,
  `update-license`, `warmup`, `watch`, `club-ai` — `arg(name, fallback = undefined)`,
  `Record<string, any>` для опций, `Promise<void>`, типы результатов `runOnce`;
- `tools/proxy-watch` возвращён под `@ts-nocheck`: в CJS-модуле есть `return` на верхнем уровне
  (в TS-модуле это ошибка `TS1108`), нужна обёртка в `main()`.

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
- `scripts/**`;
- `tests/fixtures/**` (бинарные фикстуры тестов; без них падали `battle-codec` и `profile-social` из `dist/`).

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

## Дальше (порядок снятия оставшихся 45 `@ts-nocheck`)

1. Тесты (22 файла, по 1–5 ошибок): `errors`, `errors-integration`, `connect-cli`, `brawltv`,
   `auto-update`, `battle`, `candidates`, `fleet`, `proxy`, `license-pool` — `(err as any).code`,
   `new Promise<void>`, `Record<string, any>` для моков; затем `account-region`, `battle-codec`,
   `license-pool-client`, `license-update`, `tui`.
2. `utils/LicensePoolClient.ts` (51 ошибка) — `httpGet`/`leaseBlock`/`resolveConfig` уже с
   `Record<string, any>`, осталось: результаты-объекты, `catch (error)` → `error.code`.
3. `lib/Decode.ts` (31), `lib/Spectate.ts` (25), `lib/Connect.ts` (38), `lib/ProxyPool.ts` (78),
   `Messaging/Messaging.ts` (57) — типы результатов функций и `EventEmitter`-события.
4. `tools/`: `check-accounts`, `create-many`, `license-pool`, `proxy-race-run`; `proxy-watch`
   обернуть верхнеуровневый код в `main()`.
5. `lib/Protocol.ts` (85), `lib/VisionSpectator.ts` (124), `lib/Client.ts` (47), `lib/CLI.ts` (67),
   `lib/Resident.ts` (105), `lib/Actions.ts` (134), `lib/BattleVision.ts` (600 — поля классов и
   сканирование буферов), `TUI.ts` (33).
6. `Crypto/NaClNative19.ts` — вендорный код, оставить с `@ts-nocheck` и пометкой `vendor`.
7. После снятия всех `@ts-nocheck` — вернуть `noImplicitAny: true`, `strictNullChecks: true`,
   `useUnknownInCatchVariables: true` и остальные strict-флаги в `tsconfig.json`.

## Команды

```sh
cd ~/nulls-060-ts
npm run build && npm run typecheck && npm run check
node --test --test-concurrency=1 dist/tests/errors.test.js
grep -rl "// @ts-nocheck" --include='*.ts' lib utils Crypto Messaging DataStream tools tests TUI.ts
```
