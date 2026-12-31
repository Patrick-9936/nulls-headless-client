# Миграция Nulls headless client на TypeScript — оценка и план

Дата: 2026-12-31. База: `nulls-060` (v0.6.0, git `de6dbe9`), сверено с копиями на `vps1:~/nulls` и `vps2:~/nulls` (обе 0.6.0, `lib/CLI.js` 1169 строк, `TUI.js` 943, `Program.js` 8 — структура идентична).

## Вердикт

**Да, мигрировать можно — поэтапно, без переписывания всего сразу и без изменения рантайма.**
Код на 100% CommonJS (`require`/`module.exports`), без ESM-конструкций, без TypeScript-специфики; внешних зависимостей три штуки, у всех есть типы; циклов всего два; цель сборки — CJS под Node 20+, что `tsc` умеет из коробки.

Рекомендуемый путь: **(a) `allowJs` + `checkJs` + JSDoc сейчас → (b) `.ts` для новых и листовых модулей с `tsc` в `dist/` (CJS) → адаптация `package_release.py` под `dist/`**. Полный переписывания (c) — не нужен.

## Что измерено

| Область | Файлов `.js` | Строк |
|---|---|---|
| `lib/` (вкл. `lib/resp/`, `lib/locales/`) | 41 | 17 630 |
| `Messaging/` | 16 | 1 955 |
| `Crypto/` | 8 | 1 891 |
| `utils/` | 15 | 3 575 |
| `tools/` | 35 | 9 171 |
| `DataStream/` | 2 | — |
| `Program.js` + `TUI.js` | 2 | 959 |
| `tests/` (`node:test`) | 53 | 13 408 |
| **Ядро (без тестов)** | **119** | **~35 500** |
| Всего `.js` (без `node_modules`) | 196 | 52 938 |

Граф внутренних `require` (скрипт POC `graph.js`): **119 модулей, 32 листовых (без внутренних зависимостей), 2 цикла по 2 узла**:
- `lib/Spectate.js ↔ lib/BrawlTV.js`
- `lib/Play.js ↔ lib/CLI.js`

Для CommonJS это не проблема (частичный `module.exports` на момент цикла), при переносе в `.ts` нужно лишь не включать `strict`-проверку «used before assigned» на этих двух парах.

### Зависимости и типы

| Пакет | Версия | Типы | Комментарий |
|---|---|---|---|
| `blakejs` | ^1.2.1 | свои (`index.d.ts`) | `@types` не нужен |
| `colors` | ^1.4.0 | свои (`index.d.ts`, `safe.d.ts`) | в коде только `require('colors/safe')` в `utils/Debugger.js` (1 файл; try/catch с fallback) |
| `tweetnacl` | ^1.0.3 | свои (`nacl.d.ts` в пакете) | используется в `Crypto/NaClV3.js`, `Crypto/PepperCrypto.js`, `lib/BattleProtocol.js`, `lib/SpectateUdp.js`, `lib/resp/script_watch.js` |
| `@types/node` | — | нужен как devDep | для `node:fs`, `node:path`, `node:test` и т.д. |
| `@types/colors` | — | опционально | не обязателен, т.к. пакет несёт свои типы; на npm есть `1.1.3` |

`@types/tweetnacl` **не существует** (npm отдаёт 404) — и не нужен, типы уже в `tweetnacl/nacl.d.ts`. Все `@types` ставятся только в `devDependencies` и в релиз не попадают (`production_packages()` в `package_release.py` отфильтровывает `dev`/`devOptional`).

### Требования к инструментам

- `typescript` отсутствует на Termux и на `vps1`/`vps2` (там только Node 20.19.2, `npm ls -g` пуст). На `vps2` вообще нет `npm` — только Node; сборка на VPS не обязательна, достаточно собирать на машине релиза/CI и доставлять `dist/` или `Nulls.js`.
- Сеть до npm есть: в POC поставлен `typescript@7.1.2` (актуальный `latest`), `@types/node@26.6.12`, `@types/colors@1.1.3`. Для продакшена безопаснее закрепить `typescript@~5.9.3` (классический tsc, `moduleResolution: node` ещё жив, работает на Node 20) либо `typescript@7.1.2` с `module/moduleResolution: nodenext` (в TS 7 `node10` удалён — конфиг с `"node"` падает с TS5108).
- Рекомендация: `typescript@~5.9.3` в `devDependencies`; POC ниже проверен на 7.1.2 и явно помечает, где нужен `nodenext`.

## POC (`.runtime/ts-poc/`, продакшн-файлы не тронуты)

Содержимое: `package.json`, `node_modules/` (typescript 7.1.2, @types/node, @types/colors), `src/lib/{Errors,Store,Args}.js`, `src/utils/TagCodec.js` (копии оригиналов), `typed/utils/TagCodec.ts` (типизированный порт), `tsconfig.checkjs.json`, `tsconfig.emit.json`, `tsconfig.ts.json`, `smoke.js`, `graph.js`, `dist/`, `dist-ts/`.

Результаты прогонов:

1. **`checkJs` без типов (strict=false)** по 4 модулям: 15 ошибок, все в `lib/Errors.js` (`Property 'cause'/'kind'/'details' does not exist on type 'object'`); `Store.js`, `Args.js`, `TagCodec.js` — чисто. С `--strict` добавляются 2 ошибки в `Store.js` (`'error' is of type 'unknown'` в catch). Вывод: существующий JS почти проходит `checkJs`, а места, где нужны JSDoc-аннотации, видны точечно.
2. **`emit` из `.js` в `dist/` (allowJs, checkJs=false, `rootDir: src`, `outDir: dist`, `module: nodenext`)**: успешно, `dist/lib/{Args,Errors,Store}.js` + `dist/utils/TagCodec.js`; `node smoke.js` подтвердил побайтовое совпадение результатов с оригиналом (форматирование `Store.write`, `Args.parse`, `TagCodec.describeTag`/`logicLongToTag`).
3. **`.ts` → CJS с `strict: true` и `declaration: true`** (`typed/utils/TagCodec.ts` → `dist-ts/`): компилируется, генерирует `.d.ts`, `smoke.js` подтвердил идентичность поведения. Для файла потребовалась только одна правка типа (`value?: bigint | number`), т.к. оригинал кладёт `BigInt` в поле `value`, которое рядом используется как число.
4. **`graph.js`**: 119 модулей, 32 листа, 2 цикла (см. выше).
5. **`smoke.js`** — итог `POC_SMOKE_OK`.

Команды POC:
```sh
cd ~/nulls-060/.runtime/ts-poc
./node_modules/.bin/tsc -p tsconfig.checkjs.json            # checkJs, 15 ошибок в Errors.js
./node_modules/.bin/tsc -p tsconfig.checkjs.json --strict   # +2 в Store.js
./node_modules/.bin/tsc -p tsconfig.emit.json && ./node_modules/.bin/tsc -p tsconfig.ts.json
node smoke.js                                               # POC_SMOKE_OK
```

## Три варианта и оценка

| | (a) allowJs + checkJs + JSDoc | (b) постепенный `.ts` → `dist/` CJS | (c) полный рерайт на TS |
|---|---|---|---|
| Рантайм | не меняется | не меняется (JS на выходе) | не меняется |
| Что делаем | `tsconfig.checkjs.json`, `// @ts-check`/JSDoc в ключевых модулях, `npm run typecheck` в CI | новые и листовые модули в `.ts`, `tsc` собирает `dist/`, `package_release.py` читает `dist/` | все 119 модулей + 53 теста сразу на TS |
| Объём | ~15 ошибок на 4 модуля; на весь проект ориентировочно 100–250 точечных JSDoc-правок | 32 листа → остальные 87; тесты можно оставить `.js` и запускать из `dist/tests/` | 35k LOC + 13k LOC тестов |
| Срок (один разработчик) | 1–2 дня | фаза 1 (листья + сборка + бандлер) 2–4 дня; фаза 2 (остальное) 1–2 недели | 4–8 недель, высокий риск регрессий |
| Риск | минимальный: `checkJs` только в CI/редакторе, ничего не ломает | средний: ломается упаковка (`Nulls.js`, `--check`), `__dirname`/ассеты, пути тестов | высокий и не оправдан |

Дополнительно: смешанный режим (b) позволяет `tsc` с `allowJs: true` держать несмигрированные `.js` в том же `dist/`, поэтому переводить можно по одному модулю без «большого взрыва».

## Рекомендуемый план

### Фаза 0 — типизация без изменения рантайма (1–2 дня)

1. `npm i -D typescript@~5.9.3 @types/node` (плюс `@types/colors` опционально). Обновить `package-lock.json` (`npm ci --ignore-scripts` в CI уже есть).
2. `tsconfig.json` (единый, с профилями через `tsconfig.checkjs.json` / `tsconfig.build.json`):

```jsonc
// tsconfig.json — общий знаменатель (фаза 0: только проверка)
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "moduleResolution": "node",   // для TS 7 заменить на "nodenext" + "module": "nodenext"
    "lib": ["ES2022"],
    "types": ["node"],
    "allowJs": true,
    "checkJs": true,
    "noEmit": true,
    "strict": false,              // включать по модулю, не глобально
    "noImplicitAny": false,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "rootDir": ".",
    "outDir": "dist"
  },
  "include": ["lib/**/*", "Messaging/**/*", "Crypto/**/*", "utils/**/*", "tools/**/*", "DataStream/**/*", "tests/**/*", "types/**/*", "Program.js", "TUI.js"],
  "exclude": ["node_modules", "dist", ".runtime", "Nulls.js", "lib/resp/*.bin"]
}
```

3. `types/globals.d.ts` — описать `global.Debugger` (его ставят `utils/Debugger.js` и `TUI.js`, читают `Messaging/Messages/Server/LoginOkMessage.js`, `lib/Accounts.js`, `lib/CLI.js`):

```ts
export {};
declare global {
  // eslint-disable-next-line no-var
  var Debugger:
    | {
        warn: (...args: unknown[]) => void;
        info: (...args: unknown[]) => void;
        error: (...args: unknown[]) => void;
        fatal: (...args: unknown[]) => never;
      }
    | undefined;
}
```

4. Точечные JSDoc в местах ошибок (`lib/Errors.js`: `@param {Record<string, any>} [options]`, `lib/Store.js`: `/** @type {NodeJS.ErrnoException} */ (error)`).
5. Скрипт `"typecheck": "tsc -p tsconfig.json"`, шаг в CI после `npm run check`.

### Фаза 1 — сборка `dist/` и первые `.ts`-модули (2–4 дня)

1. `tsconfig.build.json`: `allowJs: true`, `checkJs: false`, `noEmit: false`, `outDir: "dist"`, `rootDir: "."`, `declaration": false`; `include` — весь рантайм + `tests/**/*` (тесты можно оставить `.js` — они зеркалируются в `dist/tests/` и `require('../lib/...')` внутри `dist/` разрешается в собранные `.js`).
2. `scripts/copy-assets.js` (или шаг в `package_release.py`): копирует в `dist/` то, что `tsc` не эмитит:
   - `data/**` (вкл. `.gz`, `libg.so` — но `data/libg.so` gitignored, в релиз не идёт);
   - `config.json`, `package.json`, `client-license.bin`, `docs/features.json`, `docs/protocol-evidence.json`, `docs/TUI.md`, `docs/COMMANDS.md`;
   - `lib/resp/*.json`, `*.bin` (`script.new.json`, `script.bin`, `resp_fids.json`, `script.diff.json`), `lib/locales/**` (если `i18n` читает их с диска);
   - `tools/*.py`, `tools/*.sh`, `tools/single-file.template`, `scripts/*.py` — вызываются через `ROOT`.
3. Первые кандидаты на `.ts` (листья, 32 шт.): `DataStream/Queue.js`, `utils/TagCodec.js`, `utils/TeamCode.js`, `utils/Nonce`-соседи, `lib/Errors.js`, `lib/Args.js`, `lib/Store.js`, `lib/i18n.js`, `lib/Nick.js`, `lib/HomeRegion.js`, `lib/MatchmakingGate.js`, `lib/AccountLanguage.js`, `tools/warmup.js` и т.п. Крипто-модули (`Crypto/*`) лучше оставить `.js` до фазы 2: `Crypto/NaClNative19.js` — вендорный порт TweetNaCl (в ESLint исключён из `no-var`), `Crypto/AndroidChallengeBridge.js` и `Messaging/challengeWorker.js` — намеренно «сырой» JS для `vm`/`new Function`.
4. **Адаптация упаковки** `tools/package_release.py`:
   - сейчас `DIRECTORIES = {'Crypto','DataStream','Messaging','utils','lib','data','tools','tests','node_modules','.devcontainer'}`, `FILES = {'Program.js','TUI.js','package.json','package-lock.json','config.json','client-license.bin','.gitignore'}`, а `tracked_files()` берёт только файлы из `git ls-files`; `verify_zip()` жёстко проверяет `lib/Client.js`, наличие `tests/` и ровно `DOC_FILES` в `docs/`.
   - после перехода на `dist/`: упаковывать `dist/` как корень релиза (те же `DIRECTORIES`/`FILES`/`DOC_FILES`/`verify_zip`, но `root = dist`, а `node_modules` — из корня репозитория). `nulls.js`-баннер `bundle:check` сравнивает хэш собранного контента с закоммиченным `Nulls.js` — после первой миграции `Nulls.js` (18 МБ, закоммичен) и `Nulls.js.sha256` нужно пересобрать: `npm run build && npm run bundle`, затем закоммитить.
   - `tools/single-file.template` запускает `Program.js`, `TUI.js`, `tools/<name>.js` и `tests/*.test.js` из распакованной папки. Если `dist/Program.js` — эмит `tsc` (или тонкая JS-обёртка `require('./lib/CLI').main()`), шаблон менять почти не нужно. `--self-test` проверяет все `file.path.endsWith('.js')` — на `dist/` работает как раньше.
   - `verify_zip` проверяет `f'{prefix}/lib/Client.js' in names` — при полностью `.ts`-миграции в `dist/lib/Client.js` всё равно будет `.js` (эмит), проверка сохраняется.
5. Скрипты `package.json`: `check` сейчас — цепочка `node --check <js-файлы>`; заменить на `tsc -p tsconfig.json` + `node Program.js info` (после перехода на `dist/` — `node dist/Program.js info`), `test` → `node --test --test-concurrency=1 dist/tests/*.test.js` (или оставить корневые тесты, пока они не тронуты; см. риск ниже).

### Фаза 2 — остальные модули (1–2 недели)

- По одному модулю: переименовать `X.js` → `X.ts`, добавить типы экспортов/параметров, `strict` включать пофайлово (`// @ts-nocheck` на время для крупных: `lib/CLI.js` 1169 строк, `TUI.js` 943, `lib/Client.js`, `lib/Actions.js`).
- Циклы `Spectate ↔ BrawlTV`, `Play ↔ CLI`: оставить как есть; в TS для них достаточно `import = require(...)` или обычных `require` (если файл остаётся `.js`).
- `lib/CLI.js` строка 53: `target.Debugger = quiet ? ...` — типизировать через `types/globals.d.ts`; `TUI.js` 348/871/928 переприсваивает `global.Debugger` — там же.
- `globalThis.Debugger?.warn?.(...)` в `LoginOkMessage.js` — после объявления `var Debugger` в `globals.d.ts` ошибок не даёт.
- JSON-импорты: `require('../data/regions.json')` (`lib/Actions.js`, `lib/CandidateRunner.js`, `lib/ClubContext.js`), `require('../data/brawlers.json')` (`lib/Protocol.js`), `require('../data/team-errors.json')` (`lib/Client.js`), `require('../package.json')` (`TUI.js`, `lib/CLI.js`, `lib/Connect.js`) — с `resolveJsonModule: true` работают; `tsc` копирует импортированные JSON в `outDir`. Файлы, читаемые через `fs.readFileSync(path.join(__dirname,'..','data',...))` (`lib/BattleVision.js` и др.), `tsc` не копирует — их обязан покрыть `copy-assets`.
- `__dirname`/`ROOT`: в `dist/` структура зеркальна (`dist/lib`, `dist/utils`, `dist/Messaging`, `dist/data`, `dist/docs`), поэтому `path.resolve(__dirname,'..')` в `dist/lib/CLI.js` даёт `dist/`, и все пути работают при условии, что `copy-assets` положил туда `data/`, `docs/`, `config.json`, `package.json`, `lib/resp/*`. `Messaging/Messaging.js:17` (`path.join(__dirname,'challengeWorker.js')`) требует, чтобы `challengeWorker.js` был в `dist/Messaging/` — он попадёт туда через `allowJs`-эмит, пока остаётся `.js`.
- Динамические `require`:
  - `lib/Resident.js:290` — `require(path.resolve(this.root, hook))`: пользовательские хуки из рантайма, к сборке не относятся;
  - `tools/fleet-run.js:263-265` — `require.resolve(file)` + `require(file)`: file — путь из рантайма;
  - `tools/warmup.js:25-30` — `require(path.join(ROOT, 'lib/Client'))` и т.п.: `ROOT = path.resolve(__dirname,'..')`; после сборки в `dist/tools/warmup.js` `ROOT` = `dist/`, поэтому резолв попадёт в `dist/lib/Client.js` — работает, если `warmup.js` собран в `dist/tools/`;
  - `lib/CLI.js:838` — `require('../lib/resp/script_watch.js')`: файл должен быть в `dist/lib/resp/`; лучше оставить его `.js` до фазы 2.

### Фаза 3 (опционально) — полный TS

- Убрать `allowJs`, включить `strict: true`, `declaration` для публичных модулей, заменить `global.Debugger` на импортируемый модуль логгера, типизировать тесты (`@types/node` + `node:test`), перевести `eslint.config.mjs` на `**/*.ts` с `@typescript-eslint/parser` (или оставить ESLint только на `.js`/`.mjs`, а `.ts` проверять `tsc --noEmit`).

## Подводные камни (сводно)

1. **Единый бандл и `Nulls.js`**: `tools/package_release.py` — allowlist по `DIRECTORIES`/`FILES`/`DOC_FILES`, копирует только `git ls-files`, детерминирован (mtime=0, сортировка POSIX-путей, production-пакеты из `package-lock.json`). Он собирает корень репозитория, а не `dist/`; после появления `dist/` бандлер надо переключить на `dist` как корень либо включить `dist` в `DIRECTORIES` (тогда `--check` начнёт сравнивать другое содержимое и `Nulls.js` придётся пересобрать и закоммитить). CI (`ci.yml`, `release.yml`) запускает `npm ci --ignore-scripts`, `npm test`, `npm run check`, `npm run lint`, `node Nulls.js --self-test`, `python3 tools/package_release.py --check` — во все эти шаги надо добавить `npm run build`.
2. **`Nulls.js` в git**: 18 МБ, `Nulls.js.sha256` в `.gitignore` (но файл есть в дереве). После миграции хэш контента изменится — это ожидаемо; `--check` печатает `changed`, пока не пересоберёшь и не закоммитишь.
3. **`npm run check`** проверяет синтаксис `node --check` по жёсткому списку `.js` — для `.ts` не подходит, нужна замена на `tsc`. `tools/i18n-check.js` и `node Program.js info` остаются.
4. **`node --test tests/*.test.js`**: 53 теста на `node:test` с относительными `require('../lib/...')` и `require.resolve` + `delete require.cache` (например, `tests/brawltv-login.test.js`, `tests/integrity-gate.test.js`, `tests/errors.test.js`). Если исходники переехали в `.ts`, тесты должны исполняться из `dist/tests/` (или путь в `require` должен указывать на `dist/`). Вариант без боли: собрать тесты `allowJs` в `dist/tests/` и поменять `npm test` на `node --test --test-concurrency=1 dist/tests/*.test.js`.
5. **ESLint flat config** покрывает `**/*.js`/`**/*.cjs` и `**/*.mjs`; `.ts` он игнорирует (не ошибка, но и не линтер). `globals.node` + `Debugger: 'readonly'` уже описаны. Если добавлять `.ts`, понадобится `@typescript-eslint/parser` + `@typescript-eslint/eslint-plugin` (новые devDeps).
6. **`global.Debugger` / `globalThis.Debugger`**: без `types/globals.d.ts` `tsc` ругается на `Debugger` в `LoginOkMessage.js` и `Accounts.js`, а `global.Debugger = ...` в `TUI.js`/`CLI.js` — на несовпадение типа. Объявлять через `var` (не `const`) в `declare global`.
7. **Вендорный и vm-код**: `Crypto/NaClNative19.js` (порт TweetNaCl, `var`), `Messaging/challengeWorker.js` (выполняется в `vm`/`new Function`, правит `globalThis.Atomics/SharedArrayBuffer/WebAssembly/console`, ставит `NativeFunction`/`Interceptor`/`$armv8_armv7`), `lib/resp/asset.js`, `lib/resp/fast_vm_sym2.js`, `lib/resp/script_diff.js` — держать `.js`/`allowJs` как можно дольше; типизировать их бессмысленно и рискованно.
8. **`lib/Actions.js:915,927`** `require('../data/regions.json')` внутри функций; `lib/ClubContext.js:10` — ленивый `require('../data/regions.json')`. С `allowJs`/`resolveJsonModule` ок; при переносе в `.ts` использовать `import regions = require('../data/regions.json')`.
9. **Node на VPS**: 20.19.2; `tsc` — только build-time инструмент, рантайм остаётся CJS ES2022. На `vps2` нет `npm` — там пересборка невозможна, доставлять готовый `dist/`/`Nulls.js` (или собирать на `vps1`, где npm есть и сеть до registry работает: `npm view typescript version` → 7.1.2).
10. **`lib/resp/script.new.json`** в `.gitignore` (генерируется `scripts/pack_resp_asset.js` / `tools/build_resp_aot.py`); в релиз идёт `script.bin`/`script.json` из `lib/resp/` — не потерять при копировании ассетов.
11. **`DataStream/ByteStream.js`** — используется почти всеми (45 require), но это не проблема: он лист и кандидат №1 на `.ts`.

## Команды (после внедрения)

```sh
# devDeps
npm i -D typescript@~5.9.3 @types/node @types/colors

# проверка типов без эмита (фаза 0)
npx tsc -p tsconfig.checkjs.json

# сборка dist/ (фаза 1+)
npx tsc -p tsconfig.build.json && node scripts/copy-assets.js

# тесты и проверки
node --test --test-concurrency=1 dist/tests/*.test.js
npm run lint
node dist/Program.js info
node Nulls.js --self-test

# релиз (после адаптации package_release.py на dist/)
python3 tools/package_release.py
python3 tools/package_release.py --check
```

## Итог

- Сейчас: включить `checkJs` + `types/globals.d.ts` + `@types/node` — 1–2 дня, нулевой риск, сразу ловит ошибки вроде `Errors.js`/`Store.js`.
- Затем: `tsc` → `dist/` (CJS, зеркальная структура), листовые модули в `.ts`, тесты и ассеты — в `dist/`; `package_release.py` переключить на `dist/` и пересобрать `Nulls.js`. Фаза 1 — 2–4 дня, фаза 2 — 1–2 недели.
- Полный рерайт (c) не нужен. Главные риски — не типы, а упаковка (`Nulls.js`, `--check`, allowlist), пути `__dirname`/`ROOT` и тесты, которые надо запускать из `dist/`.
- POC в `.runtime/ts-poc/` подтверждает: `checkJs` работает, `.js` и `.ts` компилируются в CJS с идентичным поведением (`POC_SMOKE_OK`), `typescript` доступен через npm (проверено 7.1.2; для продакшена рекомендуется закрепить `~5.9.3`).
