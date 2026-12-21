# Проверка клиента для Nulls Brawl v70.877

Актуально на 0.4.3 (21.12.2026).

## Целевая сборка

Официальный APK: package `daniillnull.nulls.brawlstars`, versionName `70.877`, размер
1 360 688 785 байт. Сервер: `brawl.server.dnull.xyz:9339`.

В `config.json`: клиентская версия `70.0.877`, content-версия `70.877.23`, fingerprint
`94289fa5c1e91af23bf80e317b2f698bec9ec1df` (получен от сервера в `LoginFailed`), ключ
сервера `656AA590…0E8656`. `client-license.bin` — 622-байтовая запись APK Signing Block
(`id 0x544e3713`) из установленного APK.

## Проверено на живом сервере

| Проверка | Результат |
|---|---|
| `ClientHello` (10100, ver 0) | принят, `ServerHello` 32 Б (`u32 24 \| token 24 \| ffffffff`) |
| `Login` (10101, ver 10) | принят, `20104 LoginOk` + `24101 OwnHomeData` |
| `node Program.js login --account …` | `state: online` |
| `node Program.js create-account --name …` | новый гость, `state: online`, выдан `passToken` |
| `node Program.js script-check` | `status: ok`, хеш скрипта совпадает с вендоренным |
| `node Program.js resp-rebuild` | AOT для нового скрипта (~1 с вместо ~41 с интерпретатора) |

## Как проходит вход (кратко)

1. `ClientHello`: `extra` = лицензионный блок + JSON (`features: [memoryClass]`,
   `connection`, `timestamp`).
2. `ServerHello`: 24-байтный токен.
3. `Login`: плейнтекст `[0x18][resp 24][nonce 24][body]`, где `resp` — детерминированная
   функция токена (`lib/resp/`, разобранный Wildcat-скрипт), `body` — 34 поля v70.
   Контрольный вектор: `00112233445566778899aabbccddeeff0011223344556677` →
   `fe332084576872f9f43768f80c6597311b3637ca4df167f9`.

## Ограничения

- порядок байтов `resp`/`body` привязан к текущей версии скрипта Wildcat; при его смене
  `script-check` предупредит, а `resp-rebuild` пересоберёт AOT;
- при обновлении игры (`70.878+`) меняются fingerprint, лицензия и, возможно, раскладка
  полей — потребуется обновление метаданных;
- голосовой чат, Supercell ID, подтверждение возраста не поддерживаются.
