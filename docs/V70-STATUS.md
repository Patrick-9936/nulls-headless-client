# v70 (70.877) — рабочее состояние клиента

Актуально на 18.12.2026: `node Program.js login --account accounts/newbot.json` и
`node Program.js create-account --name …` проходят до `state: online` на живом сервере
`brawl.server.dnull.xyz:9339`.

## Как проходит вход

1. `ClientHello` (10100, ver 0): `ModernClientHelloMessage`, версия APK `70.0.877`,
   fingerprint `94289fa5…`, `extra` = 622-байтный блок `client-license.bin` + JSON
   (`features: [memoryClass]`, `connection`, `timestamp`; `modificationIds` не отправляется,
   пока не задан `config.helloModificationIds`).
2. `ServerHello` (20100): 32 байта `u32 24 | 24-байтный token | ffffffff`. Публичный ключ
   сервера берётся из `config.serverPublicKeyHex` (`serverKeyFromHello` в конфиге нет —
   ветки его подмены не активны).
3. `Login` (10101, ver 10): `LegacyLoginMessage`, 34 поля v70. Плейнтекст конверта
   (`loginLayout: "hello"`):

   `[0x18][resp 24][nonce 24][Login body]`

   - `resp = computeResp(token).resp` — детерминированная функция от 24-байтного token
     ServerHello (Wildcat-симуляция). Оракул перенесён в репозиторий:
     `lib/resp/fast_oracle.js` + `fast_vm_sym2.js`, `fast_funcs.js`, `aot_gen_sym.js`,
     `script.json`. Внешних путей (`~/hcls`) больше нет.
   - Контрольный вектор:
     `00112233445566778899aabbccddeeff0011223344556677` →
     `fe332084576872f9f43768f80c6597311b3637ca4df167f9`.
   - `loginNonceRandom: false` — nonce в плейнтексте совпадает с `sendNonce` (24 байта).
   - `box` — `crypto_box` с nonce `blake2b-192(clientPub ‖ serverPk)`; ключевая пара
     клиента генерируется на процесс (фиксированный `clientPrivateKeyHex` не задан).

## Что изменено (18.12.2026)

### deviceId — на аккаунт, а не общая константа

- `loginDeviceIdFixed "25028PC03G"` удалён из конфига и кода.
- При первом входе / `create-account` клиент генерирует `account.deviceId` формата
  `[A-Z0-9]{10}` (как у реального клиента, например `25028PC03G`), сохраняет его в
  JSON аккаунта и дальше использует только его.
- Старые аккаунты без `deviceId` получают его один раз и сохраняют.
- `openDeviceId` и `androidId` по умолчанию остаются пустыми строками (как на чистой
  установке клиента). `idForVendor` = `deviceId`.
- Живая проверка: аккаунт без `deviceId` получил `KP6M2PZ6KA` и вошёл (`online`);
  `create-account --name FreshX` получил `CLKGWB64RK` и вошёл (`online`).

### memoryClass — по памяти устройства

- Ключ `memoryClass` из конфига удалён. `utils/NullsLicense.js` вычисляет класс при
  каждом запуске: `os.totalmem() >= 4 GiB` → `high_memory`, иначе `low_memory`
  (на текущем устройстве 2.72 GiB → `low_memory`).
- Явный `config.memoryClass` через `options.config` всё ещё может переопределить
  значение для отладки.
- Живая проверка: сервер принимает и `low_memory`, и `high_memory` (`online`).

### locale / preferredLanguage — из языка клиента

- Ключи `locale` и `preferredLanguage` удалены из конфига. `lib/Client.js` определяет
  язык через `lib/i18n.js` (`--lang` → `config.uiLanguage` → env → система → `ru`) и
  подставляет пару в Login:

  | язык i18n | locale | preferredLanguage |
  |---|---|---|
  | `ru` | `ru-RU` | `ru` |
  | `en` | `en-US` | `en` |
  | `tr` | `tr-TR` | `tr` |
  | `zh` | `zh-CN` | `zh` |

- Живая проверка (по одной попытке входа): `ru-RU/ru`, `en-US/en`, `tr-TR/tr`,
  `zh-CN/zh` — все `online`. Прежняя пара `ru-KZ/en` тоже принимается. В legacy-раскладке
  на провод уходит `locale`; `preferredLanguage` используется modern-раскладкой.

### Чистка

- Удалён `console.error`-хук `NB_DEBUG_PLAIN` из `Crypto/ModernCrypto.js`.
- Удалены probe-хуки `traceInbound` / `traceOutbound` из `Messaging/Messaging.js`.
- Удалена запись `runtime-dumps/login-failed-*.bin` из `LoginFailedMessage.js`.
- В `config.json` удалены отработавшие ключи: `androidId`, `loginContentFp`
  (fallback — `fingerprintHash`, значение то же), `loginFlagB` (равен дефолту `false`),
  `helloModificationIds` (теперь по умолчанию поле `modificationIds` в hello JSON отсутствует;
  ключ можно задать вручную для совместимости/тестов), `memoryClass`,
  `locale`, `preferredLanguage`, `loginDeviceIdFixed`, `loginOpenDeviceId`,
  `loginAndroidIdValue`. `build` возвращён к `23` (content-версия `70.877.23`).

## Быстрый путь при смене скрипта (0.4.3)

Если `script-check` увидел новый скрипт Wildcat (`sourceHash` не совпадает с `script.bin`),
раньше включался интерпретатор (`useAot:false`) — ~41–43 с на токен, что на грани окна
сессии сервера. Теперь:

1. `script-check` сохраняет `lib/resp/script.new.json` и `lib/resp/script.diff.json`
   (лёгкий структурный диф без запуска VM):
   - атомы добавленные/удалённые + `notable`-строки (`LoginMessage::encode`,
     `ClientHelloMessage::encode`, `someBytesField`, `modificationIds`, `setLicense`,
     `features`, `timestamp`, `detonations`, `buildings`, любые `*::*`);
   - функции добавленные/удалённые/изменённые (`bc`, `cpool`, сигнатура);
   - `respChanged` — затронуты ли функции пути `resp` (`lib/resp/resp_fids.json`:
     entry `ca`/`oa`, root, init, hand- и трассированные функции симуляции);
   - короткая сводка попадает в `warning` и в строку `Change scope: …` инструкций.
2. `script_watch` ищет `lib/resp/script.dynamic.bin`; если его `sourceHash`/`aotHash`
   совпадают с fetched-скриптом и есть `aotSource`, выбирается `runtime: 'dynamic-aot'`
   (AOT + fast-функции), и `resp` считается за ~1 с. Иначе — прежний интерпретатор
   (`runtime: 'fetched-vm'`), а предупреждение прямо говорит запустить rebuild.
3. Пересборка динамического ассета одной командой (из чекаута, где есть `scripts/`):

   ```sh
   node Program.js resp-rebuild [--aot file.js] [--fast file.js] [--source file.json] [--out file.bin]
   # или напрямую:
   python3 scripts/build_resp_aot.py lib/resp/script.new.json --out lib/resp/script.dynamic.bin
   ```

   - `scripts/build_resp_aot.py` вызывает `scripts/resp_aot_base.py` +
     `scripts/resp_aot_sym.py` (AOT-генератор из `~/hcls/work`, путь к JSON теперь
     параметризован через `RESP_SCRIPT_JSON`), генерирует AOT для всех компилируемых
     функций (на вендоренном скрипте: 599 скомпилировано, 8 unsupported → VM-fallback)
     и пакует `script.dynamic.bin` тем же `scripts/pack_resp_asset.js` (NRX1).
   - hand-written `fastSource` переиспользуется, только если байткод всех его fid и
     root-функция (раскладка `__ROOTCELLS`) не изменились; иначе `fastSource`
     отбрасывается и работают сгенерированные AOT-функции.
   - `scripts/pack_resp_asset.js` больше не тащит вендоренный `raw`, если его hash не равен
     `sourceHash` (раньше падал на `sourceHash does not match --raw`).
   - После пересборки `script-check`/логин автоматически берут `script.dynamic.bin`,
     пока hash совпадает; интерпретатор не запускается.
4. Оракул создаётся лениво: `checkScript` больше не строит движок заранее (только парсит
   данные, пишет diff и проверяет наличие dynamic-ассета); `createOracleFromData(data, hash,
   {useAot:true, aotSource, fastSource, aotHash})`/`createOracleFromDynamicAsset(asset)`
   доступны для явного вызова, `runBytecode` тоже подхватывает dynamic-ассет по hash.

Замеры (устройство 2.7 GB, `--max-old-space-size=700`): пересборка `resp-rebuild` из
`script.new.json` ~5.3 с (Python-генерация ~3 с + pack); динамический AOT-оракул на
пропатченном FNV-константе (`fid 333 cpool[0]`) — загрузка 58 мс, init 253 мс, полный
`computeResp` 0.97 с (ответ отличается от вендоренного); интерпретатор — ~41–43 с.
Ограничения: `scripts/` не входит в `Nulls.js`-бандл (dev-only), поэтому `resp-rebuild`
запускается из исходного чекаута; при изменении unsupported-функций (8 шт.) соответствующие
fid выполняются интерпретатором.

## Integrity-гейт в Login (str178, +0x178) — 26.12.2026

Настоящий `Login` (10101) от v70-клиента несёт в поле `[22]` (`+0x178`, `str178`)
строку из `libg`: `safetynet or google play integrity api feature not declared`
(ветка Play Integrity / SafetyNet; тело в этом случае — 253 байта). Node-клиент писал
туда пустую строку (`''`) — это значение было в `LoginMessage.js:45`. Сервер теперь
пропускает вход только при валидном attestation-поле: и `''`, и эта строка ошибки
отклоняются, причём отказ приходит не `LoginFailed` (20103), а молчаливым закрытием
соединения (FIN/RST) сразу после `Login`. Каждая такая попытка сжигает IP источника.

### str178 — опциональный параметр

`Messaging/Messages/Client/LoginMessage.js` читает `+0x178` по приоритету:

1. `account.integrityToken` (JSON аккаунта)
2. `config.loginIntegrity` (JSON конфига; CLI-алиас `--login-integrity`)
3. `config.loginStr178` (JSON конфига; CLI-алиас `--login-str178`)
4. `''` — значение по умолчанию, поведение на проводе не изменилось

Ключи opt-in: без них тело `Login` побайтно прежнее (пустая строка `+0x178`).

### Защита от сжигания IP

В `lib/Client.js` на пути входа добавлен гейт для `login`:

- Если `Login` отправлен, а сокет закрылся (FIN/RST) без `LoginOk` (20104) и без
  `LoginFailed` (20103), клиент считает это отказом Integrity-гейта и **останавливается
  после одной попытки**: `state: blocked`, ошибка
  `login rejected — IP may be burned by the new Integrity gate; do not retry from the same IP`,
  `details.reason = 'login-rejected-silent'`. Это срабатывает до ротации прокси и до
  `reconnect`, поэтому `login` больше не переподключается автоматически (раньше
  `reconnect: !options.once && command === 'login'` крутил ретраи и сжигал IP).
- `loginRetry=0` по умолчанию. Явно разрешить дополнительные попытки:
  `--login-retry N`, `config.loginRetry` или env `NULLS_LOGIN_RETRY` (0…10; `true` = 1).
  Счётчик отказов сбрасывается после `LoginOk` и при явном `client.reconnect()`.
- Не затронуты: переподключение после успешного `LoginOk` (в т.ч. `nickname changed` /
  `verify age`), путь `LoginFailed 3` (`account-not-found` → пересоздание гостя в CLI) и
  весь остальной login-механизм/`resp`-оракул.

### Значения поля

- В репозитории нет ни одного захваченного валидного Integrity-токена (в `libg` только
  строка ошибки `safetynet or google play integrity api feature not declared` и
  `getAppAttestationResposeToken`). Поэтому проверить, принимает ли сервер реальный
  токен, нечем; живые тесты на основном IP не запускались (риск сжечь IP), а строка
  ошибки и `''` уже подтверждены как отклоняемые. Точный формат ожидаемого значения —
  предмет параллельного реверса гейта.
- Поиск по репозиторию: `integrity`/`safetynet`/`attestation` встречались только в
  комментарии `Crypto/NullsCrypto.js:4` («no official-game SDK attestation»); строка
  ошибки лежит в `data/libg.so` (и упоминается в этой документации).

## Ключи config.json (оставлены)

| ключ | зачем |
|---|---|
| `host`, `port` | адрес сервера `brawl.server.dnull.xyz:9339` |
| `appBinaryVersion` | версия APK `70.877` для `info`/обновлений |
| `fingerprintHash` | SHA1 контента в ClientHello и поле #6 Login |
| `major`, `minor`, `build` | content-версия `70.877.23` для `info`/AutoUpdate; на провод Login/Hello идут `client*` |
| `protocolVersion`, `keyVersion` | int 2 и 60 в ClientHello |
| `serverPublicKeyHex` | публичный ключ сервера для `box` |
| `cryptoMode` | `nulls-native19` — выбор `NullsCrypto`, проверяется в `Client` |
| `loginLayout` | `hello` — рабочая раскладка плейнтекста `[0x18][resp][nonce][body]` |
| `loginEncoder` | `legacy` — 34-полевой `LoginMessage` v70 (совпадает с дефолтом) |
| `deviceType`, `appStore` | int 2 и 2 в ClientHello |
| `promonPadSize` | 0; `NullsCrypto` принудительно ставит 0, ключ оставлен из origin/main |
| `uiLanguage` | `auto` — язык интерфейса; из него выводятся `locale`/`preferredLanguage` |
| `storefrontCountryCode`, `storefrontId` | пустые; поля modern-login, оставлены для совместимости |
| `postLoginDelayMs` | задержка пост-логин действий (1200 мс) |
| `usePackedHeaderVersion` | `false` — формат заголовка кадров |
| `packetIds` | id пакетов v70: `clientHello 10100`, `login 10101`, `serverHello 20100`, `loginFailed 20103`, `loginOk 20104` (+ candidates), `ownHomeData 24101` (+ candidates), друг/спектейт-пакеты |
| `notes` | человекочитаемые заметки о конфиге |
| `bootstrapKeyVersion`, `bootstrapProtocolVersion` | metadata bootstrap из origin/main, в логине не участвуют |
| `clientMajor 70`, `clientMinor 0`, `clientBuild 877` | версия APK на проводе: ClientHello `70,0,877` и Login `70,1,877` |
| `loginHeaderVersion` | 10 — версия кадра Login |
| `defaultAge` | `null` — заглушка совместимости (возраст в этом входе не отправляется) |
| `appPackage` | `daniillnull.nulls.brawlstars`, используется обновлением |
| `apkSize` | 1360688785 — seed `apkSize ^ 4330295` и проверка лицензии |
| `clientLicensePath` | путь к 622-байтному `client-license.bin` |
| `loginSeed` | 1364747686 (`apkSize ^ 4330295`) — VInt-поле +0x138 тела Login |
| `loginConnectionValue` | 32767 (`0x7fff`) — int-поле +0x13c тела Login |
| `loginCompressedBytesBase64` | zlib-байты для nullable byte array +0x170 тела Login |
| `loginNonceRandom` | `false` — nonce в плейнтексте = `sendNonce` (нужно рабочему конверту) |
| `loginIntegrity` / `loginStr178` | опционально (по умолчанию не заданы → `+0x178` = `''`); attestation-строка Play Integrity для поля `[22]` Login; см. раздел «Integrity-гейт» |
| `loginRetry` | опционально, по умолчанию `0` — число дополнительных попыток входа после молчаливого закрытия сокета; также `--login-retry N` и env `NULLS_LOGIN_RETRY` |

## Проверки

- `node --check` для `lib/Client.js`, `Messaging/Messaging.js`,
  `Crypto/ModernCrypto.js`, `utils/NullsLicense.js`,
  `Messaging/Messages/Client/LoginMessage.js`,
  `Messaging/Messages/Server/LoginFailedMessage.js`, `lib/resp/*` — без ошибок.
- Оракул из `lib/resp` даёт контрольный вектор (выше) без обращения к `~/hcls`.
- Живые входы: `login --account accounts/newbot.json --lang ru` → `state: online`
  (`#9LJU09GJQL`); `create-account --name FreshX --lang en` → `state: online`
  (`#9LJU28Q8G0`, сгенерированный `deviceId: CLKGWB64RK`).
- Тесты: на `origin/main` — 283 теста, 282 pass, 1 skip, 0 fail. В рабочем дереве
  280 pass, 2 fail, 1 skip; оба падения — устаревшие ассерты `tests/hello-wire.test.js`
  (`features: ['high_memory']` и `connectionValue: 1448`), не обновлённые под рабочий
  v70-конфиг; в этот коммит тесты не входили.
