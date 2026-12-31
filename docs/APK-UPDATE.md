# Обновление под новый APK

Практический рецепт: что менять в `config.json`, когда выходит новый APK Nulls
Brawl, откуда берётся каждое поле и как убедиться, что клиент снова входит.

## 1. Откуда берутся поля `config.json`

| Поле | Источник |
| --- | --- |
| `appBinaryVersion` | `versionName` из `aapt2 dump badging base.apk`, формат `X.Y` (например `70.877`) |
| `clientMajor`, `clientMinor`, `clientBuild` | из того же `versionName`: `X` → `clientMajor`, `0` → `clientMinor`, `Y` → `clientBuild` |
| `major`, `minor`, `build` | версия **контента** из серверного fingerprint (`X.Y.Z`), не версия APK |
| `fingerprintHash` | `sha` из того же fingerprint, 40 hex-символов |
| `apkSize` | размер файла `base.apk` в байтах |
| `clientLicensePath` | путь к извлечённому блоку лицензии, обычно `client-license.bin` |
| `protocolVersion`, `keyVersion` | константы ClientHello, вытаскиваются из `libg.so` |
| `serverPublicKeyHex` | публичный ключ сервера, маркер SPK внутри `libg.so` |
| `packetIds` | ID пакетов; при смене протокола их приходится перепроверять |

Автообновление (`node tools/update.js`) меняет ровно этот набор полей
(`appBinaryVersion`, `clientMajor`, `clientMinor`, `clientBuild`, `major`,
`minor`, `build`, `fingerprintHash`, `protocolVersion`, `keyVersion`,
`serverPublicKeyHex`, `apkSize`, `clientLicensePath`) и ничего больше.

## 2. Блок лицензии из APK

Лицензия лежит не в assets, а в APK Signing Block: запись с ID `0x544e3713`.
`tools/extract_update_apk.py` читает ZIP end record, находит signing block,
проверяет размеры и вырезает эту запись в `client-license.bin`.

Фактический формат блока (проверено на 595–741-байтных блоках 70.876/70.877):

- `[0..55]` — 56 непрозрачных байт;
- `[56..57]` — `uint16LE len1`;
- `[58..58+len1-1]` — поле A из `len1` байт;
- `[58+len1..59+len1]` — `uint16LE len2`;
- `[60+len1..конец]` — поле B из `len2` байт;
- итого `60 + len1 + len2` байт.

Для 70.877: `len1=195`, `len2=441`, размер `696`. Старые блоки: 741 (240+441),
622 (220+342), 698 (195+443), 723 (220+443), 597 (195+342), 595 (195+340).
`utils/NullsLicense.apply` проверяет минимум 58 байт и что `len1` не выходит за файл
(совместимое с прежними блоками условие); полную раскладку разбирает
`utils/LicenseMint.parseLayout`.

Важно: содержимое обоих полей аутентифицируется сервером. Свежий блок, скачанный с
`dnull.xyz/latest_bs`, сервер принимает, а любой флип байта в полях A/B даёт
`LoginFailed error=8` (`Null’s Brawl установлен неправильно. Пожалуйста, переустановите
приложение.`), см. раздел «Уникальная лицензия / nb-mint».

Именно структурную проверку делает `utils/NullsLicense.apply`:

```js
if (license.length < 58 || license.readUInt16LE(56) > license.length - 58)
  throw new Error('Invalid installed Nulls APK license block');
```

Дальше там же считается seed входа:

```js
config.loginClientSeed = (config.apkSize ^ 4330295) | 0;
```

`loginClientSeed` в `config.json` не хранится — он пересчитывается при каждом
запуске из `apkSize`. Поэтому `apkSize` обязан быть размером того самого
`base.apk`, из которого взят блок лицензии. Блок и размер — пара: чужой размер
или блок от другой сборки дают отказ сервера.

Текущий блок в поставке 0.5.1 — 696 байт из `nb_70.877_release_27b91f81.apk`
(head `be722f11`); сервер отвергает прежние блоки 741/698/622 байт с
`LoginFailed error=8/11`. Блок обновляется не только вручную: см. `tools/update-license.js`
ниже и раздел «Автообновление лицензии» в `README.md` / `docs/COMMANDS.md`.

## 3. Инструменты в репозитории

- `tools/extract_update_apk.py` — читает `base.apk` и optional ARM64-сплит,
  достаёт `libg.so`, `assets/fingerprint.json` и блок лицензии. Требует
  `aapt2` в `PATH`, проверяет имя пакета (`daniillnull.nulls.brawlstars`),
  пишет `client-license.bin` и отдаёт JSON с `appVersion`, `apkSize`,
  `licensePath`.
- `tools/update.js` → `utils/AutoUpdate.js` — весь цикл: блокировка
  `.updates/update.lock`, чтение APK, кандидат конфига, серверный fingerprint,
  проверка входа, атомарная запись `config.json`, бэкап в `.updates/backups/`.
- `utils/UpdateTransport.js` — ClientHello/Login по TCP, fingerprint-проба и
  проверка `LoginOk` + `OwnHomeData`.
- `utils/FingerprintProbe.js` — разбор ответа `status=7`: версия контента и
  `sha`, при сжатом fingerprint — `zlib.inflateSync`.
- `utils/LibgInspector.js` — SPK-ключ и константы hello из `libg.so`.
- `tools/update-license.js` → `utils/LicenseUpdater.js` — автообновление только блока
  лицензии из зеркала `bs-apk-mirror` через HTTP Range: `--check`, `--write`,
  `--if-stale`, `--json`, `--timeout`, кэш `.runtime/license-meta.json`, атомарная запись.
  `tools/update-license.sh` — cron-обёртка с логом `.runtime/update-license.log`.
  CLI `login`/`create-account` обновляет блок сам (до входа при устаревшем кэше и после
  `LoginFailed error=8/11` с одним повтором); отключается `autoUpdateLicense: false`,
  `--no-auto-license` или `NULLS_AUTO_UPDATE_LICENSE=0`. Переменные `NULLS_LICENSE_MIRROR`
  и `NULLS_LICENSE_TIMEOUT_MS` переопределяют зеркало и таймаут. Подробности — `docs/COMMANDS.md`.
- `tools/mint-license.js` → `utils/LicenseMint.js` — экспериментальный минтинг уникального
  блока (Node-порт `~/bin/nb-mint.py` для клиентской лицензии): флип `--bytes N` байт только
  в opaque-областях с сохранением `len1`/`len2`, `--in/--out/--count/--seed/--deterministic/
  --per-account/--apk/--verify/--dry-run/--json`, детерминированные блоки в
  `.runtime/licenses/<account-key>.bin`. **Живой сервер отвергает такие мутации с
  `LoginFailed error=8`** — инструмент и интеграция в CLI оставлены выключенными по
  умолчанию; см. раздел «Уникальная лицензия / nb-mint».
- `data/libg.so` — локальный исследовательский артефакт (ARM64-библиотека из APK): в git
  и релизный zip/`Nulls.js` он не входит. Для эмуляции `NativeFunction`/чтения памяти в
  песочнице `20108` положите его в `data/libg.so` рядом с корнем проекта; без файла
  числовые ридеры возвращают нули. Юнит-тесты используют синтетическую заглушку и от
  `data/libg.so` не зависят.

## Уникальная лицензия / nb-mint

`~/bin/nb-mint.py` патчит APK in-place: находит в APK Signing Block запись
`0x544e3713`, флипает `N` случайных байт в её значении и печатает новый SHA-256 APK
(V2-подпись RSA этот custom-pair не покрывает, поэтому APK остаётся устанавливаемым).
Для клиентской лицензии сделано то же самое: `tools/mint-license.js` +
`utils/LicenseMint.js`.

### Откуда берётся блок и почему он разный при каждом скачивании

Оба зеркала качают один и тот же APK по цепочке
`https://dnull.xyz/latest_bs` → `302` →
`https://tempweb.nullsusercontent.com/fpapk/nb_70.877_release_27b91f81.apk`:

- `Patrick-9936/bs-apk-mirror` (public, `.github/workflows/fetch.yml`): резолвит
  редирект, качает APK с браузерным User-Agent, проверяет ZIP-магию и
  `AndroidManifest.xml`, считает SHA-256/размер, публикует GitHub Release `v<version>` и
  коммитит `latest.json`/`HASHES`. Запуск по расписанию `0 4 * * *` и вручную.
- `Patrick-9936/nb-fresh` (private, `.github/workflows/fetch.yml`): то же самое, только
  Release без `latest.json`; в истории был `sigblock.yml` (коммит `791d74f`, удалён в
  `4822b39`), который вырезал 8-килобайтный signing block в `sigblock.bin` и публиковал
  Release `sigblock-latest` — его убрали как ненужный.

Размер APK неизменен (`1360688785`), но SHA-256 меняется при каждом скачивании. История
`latest.json` в `bs-apk-mirror`: 15 разных SHA за 15 запусков (`30b8de0…`, `d93bd8e…`,
…, `3306caec…`, `41cf7018…`). Побайтовое сравнение signing block трёх скачиваний одной
сборки 70.877:

| Источник | SHA-256 APK | SHA-256 блока 696 B | head |
| --- | --- | --- | --- |
| локальный `nb_70.877_release_27b91f81.apk` (`latest.json` 12:36 UTC) | `3306caec…` | `35183bb4…` | `be722f11` |
| Release `bs-apk-mirror` `v70.877` (20:14 UTC) | `41cf7018…` | `18f4013e…` | `91c45035` |
| Release `nb-fresh` `v70.877` (21:19 UTC) | `d704d3ed…` | `4aae76c2…` | `9dc8dbb6` |

Signing block во всех трёх — ровно 8192 байта, записи: `0x7109871a` (V2-подпись, 1014 B),
`0x504b4453` (source stamp, 4608 B), `0x544e3713` (лицензия, 696 B), `0x42726577`
(padding, 1794 B нулей). Первые три записи и padding побайтно совпадают; различается
только запись `0x544e3713`. Внутри неё из 696 байт совпадают лишь 4 байта — оба поля
длины: `c3 00` (`195`) по смещению 56 и `b9 01` (`441`) по смещению 253. Остальные 692
байта (56-байтный заголовок, поле A, поле B) у каждого скачивания свои.

Вывод: `dnull.xyz` генерирует свежий лицензионный блок на каждое скачивание APK (та же
раскладка, случайное содержимое). Сервер проверяет подлинность содержимого блока, а не
только структуру.

### Живая проверка (2026-12-29, 22:20–22:22 UTC)

Сохранённый аккаунт (`xktyfb4-helper`, временная копия, `--no-auto-license`):

1. Минт из `client-license.bin` (1 флип, позиция 61 в поле A, `seed` из per-account):
   `20100 ServerHello` → `10101 Login` → `20103 LoginFailed error=8`
   («Null’s Brawl установлен неправильно. Пожалуйста, переустановите приложение.»).
2. Минт с флипом последнего байта (позиция 695, поле B, XOR `0x5a`): тот же
   `20103 LoginFailed error=8`.
3. Подлинный свежий блок из Release `nb-fresh` (`4aae76c2c4ead39b…`, без изменений):
   `20100` → `20104 LoginOk` (`account=0:281379512`), `24101 OwnHomeData`, `state=online`.

Итог: **мутация байтов блока не проходит вход** — сервер отвечает `error=8`, поэтому
использовать `nb-mint`-подход для клиентской лицензии нельзя. Ошибка явная (`error=8`), а
не «молчаливое» закрытие TCP; подлинный свежий блок входит сразу. Значит, молчание сервера
после Login — это IP/Integrity-gate cooldown, а не общий fingerprint лицензии: общий
подлинный блок сервер принимает, а испорченный отвергает с `error=8`.

### Инструмент и интеграция (выключено по умолчанию)

`tools/mint-license.js` (npm `license:mint`):

```sh
node tools/mint-license.js --in client-license.bin --out /tmp/x.bin --bytes 2 \
  --seed 00112233 --verify --json      # детерминированный блок и проверка NullsLicense
node tools/mint-license.js --count 5 --json            # 5 уникальных блоков
node tools/mint-license.js --deterministic             # seed из sha256(base)
node tools/mint-license.js --per-account accounts/bot-1.json
node tools/mint-license.js --apk base.apk --bytes 1    # in-place патч signing block (как nb-mint.py)
```

- `--out` по умолчанию — `.runtime/minted-client-license-<sha8>.bin` под `--root`
  (исходный `client-license.bin` не перезаписывается); `--dry-run` ничего не пишет;
  `--verify` прогоняет `NullsLicense.validateLicenseBuffer` и `apply(...).createHelloExtra()`.
- `--per-account` детерминированно выводит seed из `account-key` (sha256 относительного
  пути аккаунта + `hi|lo|deviceId|openDeviceId|androidId`) и sha256 базового блока, пишет
  `.runtime/licenses/<account-key>.bin` (режим `0600`) и переиспользует файл, пока базовый
  блок не обновился.
- `--apk` меняет только opaque-байты записи `0x544e3713` через `r+/writeSync` без чтения
  всего APK; `--sha256` дополнительно считает SHA-256 всего файла.

Интеграция в CLI (`lib/CLI.js`): `config.mintLicense` (или `uniqueLicense`), флаг
`--mint-license` / `--no-mint-license`, `--mint-license-bytes N`, env
`NULLS_MINT_LICENSE=1/0`. Если включено, перед созданием `Client` вызывается
`prepareMintedLicense`: per-account блок пишется в `.runtime/licenses/`, в сессионный
`config.clientLicensePath` подставляется относительный путь к нему, в лог идёт
`[license] minted|reused per-account …`; при неподдерживаемой раскладке — предупреждение
`[license] mint skipped: …` и откат на общий `client-license.bin`. **По умолчанию
выключено** (`config.json` без `mintLicense`), потому что живой сервер отвергает
мутированные блоки с `error=8`; включать только для экспериментов/оффлайн-тестов.

Если всё же нужен уникальный *подлинный* блок: его даёт только новое скачивание APK с
`dnull.xyz/latest_bs` (или новый запуск workflow `bs-apk-mirror`/`nb-fresh`). `tempweb`
не поддерживает Range (`accept-ranges: none`), так что без полного скачивания APK
свежий блок не получить; Release ассеты GitHub Range поддерживают, но содержат один
подлинный блок на запуск workflow. `tools/update-license.js`/`LicenseUpdater.fetchLicence`
умеют достать блок из Release по Range (`--url`), `tools/extract_update_apk.py` — из
локального APK. Тесты: `tests/license-mint.test.js` (раскладка, детерминизм, CLI,
per-account, APK-вариант).

Полный разбор HTTP-проб (13 запросов), структуры блока, текущего пула подлинных
696-байтных блоков (3 шт.: `35183bb4…`, `18f4013e…`, `4aae76c2…`) и рекомендация по
приватному пулу — в `docs/LICENSE-SOURCE.md`.

## 4. Порядок обновления

1. Поставить новый APK на устройство (или положить файлы рядом) и проверить,
   что видит апдейтер:

   ```sh
   node tools/update.js --check
   ```

   `--check` ничего не пишет: печатает `status: update-available|up-to-date`,
   версии APK и контента и список изменившихся полей.

2. Если APK не установлен, указать файлы явно:

   ```sh
   node tools/update.js --check \
     --apk /path/base.apk \
     --split-apk /path/split_config.arm64_v8a.apk
   ```

   `--split-apk` нужен, когда `libg.so` лежит в сплите, а не в base.

3. Применить изменения (полная проверка входа требует сохранённого аккаунта):

   ```sh
   node tools/update.js --account accounts/bot-1.json
   ```

   Апдейтер сам сделает бэкап `config.json`, проверит ClientHello, LoginOk и
   OwnHomeData и только потом запишет конфиг. При любой ошибке конфиг остаётся
   прежним.

4. Если APK лежит на устройстве, но обновлять конфиг вручную удобнее, шаги те
   же, что делает апдейтер:

   - `appBinaryVersion` — `versionName` из `aapt2 dump badging base.apk`;
   - `clientMajor`/`clientMinor`/`clientBuild` — `X`/`0`/`Y` из него же;
   - `apkSize` — `stat -c %s base.apk` (на Termux `stat -c %s`);
   - `client-license.bin` — заново вырезать блок `0x544e3713` и положить рядом
     с `config.json`, `clientLicensePath` оставить относительным;
   - `major`/`minor`/`build` и `fingerprintHash` — из ответа fingerprint-пробы
     (`node tools/update.js --check` печатает их в отчёте);
   - `protocolVersion`/`keyVersion`/`serverPublicKeyHex` — обновить, если
     `libg.so` изменился;
   - `packetIds` — если после обновления сервер молчит или отвечает не теми
     ID, сверить карту в `PROTOCOL-MAP.md` и `docs/protocol-evidence.json`.

5. Пересобрать бандл, потому что `Nulls.js` хранит копию исходников и
   `config.json`. В архив и бандл попадают только отслеживаемые git файлы и
   production-зависимости (`blakejs`, `colors`, `tweetnacl`); devDependencies
   (`eslint`, `globals`, `prettier`) и локальные ignored-артефакты (`data/libg.so`,
   `*.bak`, дампы) в релиз не идут:

   ```sh
   npm run bundle
   npm run bundle:check
   ```

6. Проверить:

   ```sh
   node Program.js info
   node Program.js features
   npm run lint
   node Nulls.js --self-test
   node Program.js login --account accounts/bot-1.json
   ```

   `info` показывает версию, хост, `appBinaryVersion` и версию контента;
   `features` — что реально проверено; `lint` — eslint без ошибок;
   `--self-test` — целостность бандла; `login` — живой вход.

## 5. Типовые ошибки

| Симптом | Причина и что делать |
| --- | --- |
| `LoginFailed error=8` | Блок лицензии не от этой сборки, `apkSize` не совпадает с APK, либо байты блока изменены (флип → `error=8`: сервер аутентифицирует содержимое, см. «Уникальная лицензия / nb-mint»). Перевырезать `client-license.bin` из свежего APK/зеркала и выставить размер base APK. |
| `LoginFailed error=…` сразу на ClientHello | Несовпадение `appBinaryVersion`, `keyVersion` или `protocolVersion` с сервером. Сверить с fingerprint-пробой и `libg.so`. |
| Сервер молчит, таймаут после ClientHello | Устаревшие `packetIds` (сменился протокол) или неверный `cryptoMode`; проверить карту пакетов. |
| `Invalid installed Nulls APK license block` | Файл короче 58 байт либо длина хвоста по смещению 56 больше остатка файла. |
| `APK package does not match this client` | В `--apk` указан не тот APK (ожидается `daniillnull.nulls.brawlstars`). |
| `Update probe` вернул код, отличный от 7 | Сервер отверг пробу: скорее всего, установлен более новый APK, чем поддерживает клиент, или протокол ещё не разобран. |
| `installedOlder: true` | Установленный APK старее текущего конфига — обновление не применяется, это защита от отката. |
| `config.json changed during verification` | Конфиг правили во время проверки; повторить запуск. |

## NOTICE

Обновление работает с материалами игры (APK, `libg.so`, блок лицензии,
fingerprint), права на которые принадлежат правообладателям; MIT из `LICENSE`
их не покрывает. Проект неофициальный и не связан с Supercell и Nulls Brawl.