# v70 (70.877) — рабочее состояние клиента

Актуально на 18.12.2026: `node Program.js login --account accounts/newbot.json` и
`node Program.js create-account --name …` проходят до `state: online` на живом сервере
`brawl.server.dnull.xyz:9339`.

## Как проходит вход

1. `ClientHello` (10100, ver 0): `ModernClientHelloMessage`, версия APK `70.0.877`,
   fingerprint `94289fa5…`, `extra` = 622-байтный блок `client-license.bin` + JSON
   (`features: [memoryClass]`, `connection`, `modificationIds`, `timestamp`).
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
  `helloModificationIds` (дефолт `[]` принят сервером: вход `online`), `memoryClass`,
  `locale`, `preferredLanguage`, `loginDeviceIdFixed`, `loginOpenDeviceId`,
  `loginAndroidIdValue`. `build` возвращён к `23` (content-версия `70.877.23`).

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
