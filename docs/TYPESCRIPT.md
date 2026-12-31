# TypeScript в Nulls headless client

Статус на 2026-12-31: **миграция начата и собрана вертикальным срезом** — весь клиент
компилируется в `dist/` и запускается оттуда, 14 ключевых модулей переведены на `.ts`
со `strict: true`, остальные пока остаются `.js` и компилируются через `allowJs`.

Это отдельная рабочая копия (`~/nulls-060-ts`, ветка `typescript-migration`), основной
`~/nulls-060` не изменялся.

## Что сделано

- `typescript@~5.9.3`, `@types/node@^20`, `@types/colors` в `devDependencies`.
- `tsconfig.json`: `strict: true` для `.ts`, `allowJs: true` для непереведённых `.js`,
  `checkJs: false`, `module: commonjs`, `moduleResolution: node`, `target: ES2022`,
  `outDir: dist`, `resolveJsonModule: true`, `esModuleInterop: true`.
- `types/globals.d.ts`: типы для `global.Debugger`, `self` и `process.__nullsQuiet`.
- `scripts/copy-assets.js`: копирует в `dist/` рантайм-ассеты, которые `tsc` не эмитит.
- `package.json`: `main: dist/Program.js`, новые скрипты `build`, `typecheck`, `start`,
  `check`, `test`, `update*`, `fleet`, `license*` — все указывают на `dist/`.
- `tools/package_release.py`: бандлер собирает релиз из `dist/` (ассеты приложения),
  `node_modules` — из корня репозитория (только production-пакеты из `package-lock.json`).
- `eslint.config.mjs`: `dist/**` добавлен в ignores (`.ts` проверяет `tsc`, не ESLint).

### Переведённые модули (`.ts`, `strict: true`)

| Файл | Строк | Что внутри |
|---|---|---|
| `types/globals.d.ts` | — | глобальные декларации |
| `Program.ts` | 13 | точка входа, обработка `exitCode`/`kind` |
| `lib/Errors.ts` | 186 | `AppError`, каталог кодов, `wrap`, `fromFilesystem`, санитайзер логов |
| `lib/Store.ts` | 45 | `read<T>` / `write`, атомарная запись JSON |
| `lib/Args.ts` | 77 | разбор argv, булевы флаги, camelCase опций |
| `lib/AccountLanguage.ts` | 240 | справочник языков и стран, `resolve/fromAccount/apply` |
| `lib/HomeRegion.ts` | 88 | поиск страны/хоста в HomeData по якорю и сканом |
| `lib/Nick.ts` | 112 | генератор ников |
| `lib/MatchmakingGate.ts` | 27 | очередь `acquire/occupy/release` |
| `utils/TagCodec.ts` | 103 | тег ↔ encodedId ↔ LogicLong ↔ decimal |
| `utils/TeamCode.ts` | 28 | комнатные коды `X...` (base31) |
| `utils/Debugger.ts` | 29 | установка `global.Debugger`, fallback без `colors` |
| `DataStream/Queue.ts` | 28 | буфер сокета |
| `DataStream/ByteStream.ts` | 188 | VInt/int/строки/bool-биты протокола |
| `tools/update.ts` | 6 | обёртка над `utils/AutoUpdate` |

Итог: **14 `.ts`-файлов, ~1 240 строк** (без `types/globals.d.ts`). Поведение сверено
с оригиналом: `TagCodec`/`Store`/`Args` — smoke-тестами POC, остальное — тестами из
`dist/tests/` (`account-region`, `errors`, `cli-options`, `i18n`, `platform`, `license-mint`:
73 теста, 0 падений).

### Что осталось `.js` (104 файла в `lib/ utils/ Crypto/ Messaging/ DataStream/ tools/` + `TUI.js`)

- `lib/`: `Accounts`, `Actions`, `BattleController`, `BattleProtocol`, `BattleSession`,
  `BattleVision`, `BrawlTV`, `CLI`, `CandidateLoop`, `CandidateRunner`, `Client`,
  `ClubContext`, `ClubStream`, `Connect`, `Decode`, `Fleet`, `HomeRegion`(готов),
  `Play`, `Protocol`, `ProxyPool`, `ProxyRotator`, `ProxySources`, `Resident`, `Spectate`,
  `SpectateUdp`, `VisionState`, `VisionSpectator`, `i18n`, `lib/locales/*`, `lib/resp/*`;
- `Messaging/`: `Messaging.js`, `LogicLaserMessageFactory.js`, `challengeWorker.js`,
  `Messages/**`;
- `Crypto/`: все 8 файлов (в т.ч. вендорный `NaClNative19.js` — его лучше оставить `.js`);
- `utils/`: `AutoUpdate`, `ClubProtocol`, `FingerprintProbe`, `HomeAge`, `LibgInspector`,
  `LicenseMint`, `LicensePoolClient`, `LicenseUpdater`, `NullsLicense`, `Platform`,
  `ProxyConnect`, `UpdateTransport`;
- `DataStream/`: переведён полностью;
- `tools/`: все, кроме `update.ts`;
- `TUI.js`; тесты `tests/*.test.js` (53 файла, 13 408 строк) — остаются JS и запускаются из `dist/tests/`.

Порядок следующей миграции (по слоям зависимостей):
1. `lib/i18n`, `lib/Decode`, `lib/HomeRegion`-соседи, `utils/Platform`, `utils/NullsLicense`,
   `utils/License*`, `DataStream` уже готов;
2. `Crypto/*` (кроме `NaClNative19.js`), `Messaging/*` (кроме `challengeWorker.js` — он
   исполняется в `vm` и правит `globalThis`);
3. `lib/Client`, `lib/Connect`, `lib/CLI`, `lib/Actions`, `lib/Play`, `TUI.js`;
4. `tools/*` и тесты; после этого — `allowJs: false` по всем каталогам.

## Сборка и запуск

```sh
cd ~/nulls-060-ts
npm install --ignore-scripts        # или npm ci --ignore-scripts
npm run build                       # tsc -p tsconfig.json && node scripts/copy-assets.js
npm run typecheck                   # tsc --noEmit
node dist/Program.js info           # проверка запуска из dist/
node dist/Program.js help
node dist/tools/i18n-check.js
```

`npm start`, `npm test`, `npm run check`, `npm run update*`, `npm run fleet`,
`npm run license:*` уже переведены на `dist/`.

**Важно:** корневые `.js` в дереве — исходники для `tsc`; запускать клиент из корня
(`node Program.js`) нельзя, потому что переведённые модули существуют только в
компилируемом виде (`dist/lib/Store.js` и т.д.). Рабочая точка входа — `dist/Program.js`.

### Тесты

Тесты — обычный JS, компилируются в `dist/tests/` и запускаются оттуда:

```sh
npm test                                        # весь набор: node --test dist/tests/*.test.js
node --test --test-concurrency=1 dist/tests/errors.test.js
node --test --test-concurrency=1 dist/tests/cli-options.test.js
node --test --test-concurrency=1 dist/tests/account-region.test.js
node --test --test-concurrency=1 dist/tests/i18n.test.js
node --test --test-concurrency=1 dist/tests/platform.test.js
node --test --test-concurrency=1 dist/tests/license-mint.test.js
```

На телефоне полный набор не гонялся (тяжёлые интеграционные и упаковочные тесты);
прогнаны точечно 6 файлов / 73 теста — все зелёные. `tests/packaging.test.js`
ожидает `Nulls.js` и `dist/`-сборку — его прогон отложен до сборки бандла.

## Ассеты и `__dirname`

`tsc` копирует в `dist/` только импортированные JSON (`data/regions.json`,
`data/brawlers.json`, `data/team-errors.json`, `package.json`, `config.json`,
`docs/*.json`). Всё, что читается через `fs` и `path.join(__dirname, ...)`, копирует
`scripts/copy-assets.js`:

- `data/**` (кроме `libg.so` и `__pycache__`);
- `docs/features.json`, `docs/protocol-evidence.json`, `docs/TUI.md`, `docs/COMMANDS.md`;
- `config.json`, `package.json`, `client-license.bin`;
- `lib/locales/*.json`, `lib/resp/{resp_fids.json,script.bin,script.new.json}`;
- `tools/{package_release.py,extract_update_apk.py,update-license.sh,single-file.template}`;
- `scripts/**`.

Если новый модуль читает новый файл с диска — добавьте его в `FILES`/`DIRS` в
`scripts/copy-assets.js`, иначе в `dist/` его не будет. `lib/resp/script.new.json`
генерируется `scripts/pack_resp_asset.js` и в git не входит — при чистом клоне
`copy-assets.js` предупредит о пропуске, это нормально.

## Упаковка (`tools/package_release.py`)

- Источник файлов приложения — `dist/`; `node_modules` — из корня (production-пакеты).
- Если `dist/` не собран, скрипт вернёт `{"error": "dist/ не собран: сначала выполните npm run build"}`.
- `.ts`-исходники в бандл не попадают (в `dist/` их нет).
- `python3 tools/package_release.py` и `--check` на телефоне не запускались (сборка
  18-МБ `Nulls.js` требует памяти); после переноса на машину с запасом RAM нужно:
  1. `npm run build && python3 tools/package_release.py` — пересобрать `Nulls.js`
     (в этой копии он не закоммичен) и закоммитить;
  2. проверить `node Nulls.js --self-test` и `python3 tools/package_release.py --check`.
- `tools/single-file.template` не менялся: он запускает `Program.js`, `TUI.js`,
  `tools/<name>.js` и `tests/*.test.js` из распакованного `dist/`-корня.

## Ошибки

- `lib/Errors.ts` типизирован: `AppError` (`code`, `kind`, `retryable`, `details`),
  `AppErrorOptions` (добавлено поле `message?: string`, которое `wrap` уже использовал),
  `isAppError` — type guard, `fromFilesystem(error: unknown, details)`.
- `lib/Store.ts`: `read<T>(file, fallback): T` — вызывающий код получает тип fallback;
  ошибки ФС/парсинга не изменились (STORE_CORRUPT / PERMISSION_DENIED / FILESYSTEM_ERROR).
- `utils/TeamCode.ts`, `utils/TagCodec.ts`, `lib/HomeRegion.ts` — сообщения об ошибках
  сохранены дословно (их проверяют тесты).
- В `DataStream/ByteStream.ts` `set(obj)` принимает `number | ArrayLike<number> | null`.
- `utils/Debugger.ts` присваивает `globalThis.Debugger` через приведение: имя `Debugger`
  уже занято `namespace Debugger` из `@types/node` (`node:inspector`), поэтому прямая
  запись в `global.Debugger` не проходит проверку типов.

## Подводные камни

1. **`global.Debugger`**: тип объявлен в `types/globals.d.ts` как `var Debugger: DebuggerLike | undefined`.
   Если глобальное объявление начнёт конфликтовать с `@types/node`, используйте
   `(globalThis as unknown as { Debugger: DebuggerLike }).Debugger = ...` (как в `utils/Debugger.ts`).
2. **Динамические `require`**: `lib/Resident.js` (хуки из рантайма), `tools/fleet-run.js`
   (`require.resolve` по пути из рантайма), `tools/warmup.js` (`path.join(ROOT, 'lib/Client')`),
   `lib/CLI.js` (`require('../lib/resp/script_watch.js')`). Пока эти файлы `.js` — работают
   из `dist/` как раньше; при переводе на `.ts` динамические пути оставлять `require(...)`.
3. **Вендорный и vm-код**: `Crypto/NaClNative19.js` (порт TweetNaCl, `var`), `Messaging/challengeWorker.js`
   (правит `globalThis.Atomics/SharedArrayBuffer/WebAssembly/console`, ставит `NativeFunction`/`Interceptor`),
   `lib/resp/fast_vm_sym2.js`, `lib/resp/asset.js` — не переводить или переводить последними.
4. **Циклы**: `lib/Spectate.js ↔ lib/BrawlTV.js`, `lib/Play.js ↔ lib/CLI.js` — для CommonJS
   допустимы; в TS-версиях использовать `import ... = require(...)` и не включать
   `no-use-before-define`.
5. **`node --check`**: старый `npm run check` проверял синтаксис `.js` по списку; заменён
   на `tsc --noEmit` + `node dist/Program.js info` + `node dist/tools/i18n-check.js`.
6. **ESLint**: проверяет `.js`/`.mjs`; `.ts` не линтуется (нужен `@typescript-eslint`,
   в devDependencies не добавлялся).
7. **Fleet/VPS**: копии на VPS не трогались и не опрашивались; для раскатки достаточно
   собрать `dist/` (или `Nulls.js`) на машине сборки и доставить артефакт — рантайму
   нужен только Node 20+, `typescript` в рантайме не требуется.
8. **`lib/resp/script.diff.json`, `data/libg.so`** — локальные/gitignored файлы, в `dist/` не копируются.

## Команды

```sh
# полная сборка и проверка
npm run build
npm run typecheck
node dist/Program.js info
node --test --test-concurrency=1 dist/tests/errors.test.js

# проверка собранного дерева
npm run lint
node dist/tools/i18n-check.js
```
