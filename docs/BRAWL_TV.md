# Brawl TV и наблюдение (v70.877)

Полный сквозной поток: каналы `14700→24700`, следующий боец `14701→24701`, запрос наблюдения `14104`, загрузка `20559`, UDP-подключение `24112`, кадры `24109` по UDP (и запасной вариант по TCP), keepalive `10555 ClientInput` каждые 50 мс, корректное завершение по `24105 SpectateFailed` и `23456 BattleEnd`.

## Команды

```sh
# Список каналов (сервер отдаёт каналы 1/2/3)
node Program.js brawl-tv-channels --account accounts/lic698.json --json

# Текущий игрок канала
node Program.js brawl-tv-next --channel 1 --account accounts/lic698.json --json

# Смотреть Brawl TV (канал или явный тег), 10 секунд по умолчанию
node Program.js brawl-tv --channel 1 --account accounts/lic698.json --seconds 4 --json
node Program.js brawl-tv --tag '#8R88G82L28' --account accounts/lic698.json --seconds 4 --json

# Обычное наблюдение (brawlTv=false)
node Program.js spectate --tag '#2C2LUYQCVL' --account accounts/lic698.json --seconds 4 --json
node Program.js spectate --tag '#2C2LUYQCVL' --brawl-tv --seconds 4 --json
```

`--seconds N` (0–300; `0` = до конца боя, максимум 120 с) задаёт длительность просмотра; `--timeout MS` — ожидание первого ответа на `14104`/первого кадра. `--count N` принимает только `1`: несколько зрителей на один аккаунт не поддерживаются (нужны отдельные аккаунты/сессии). Команды `brawl-tv*` больше не требуют `--experimental`.

Результат (`--json` → `{ok:true,result:{…}}`): `mode`, `stage:"watching"`, `player:{hi,lo,tag}`, `broadcast` (если выбран канал), `loading` (20559), `udp` (`host/port/session/encrypted/state/sent/received/visionUpdates/invalid/serverTick/inputAck`), `vision` (`frames`, `ticks:{first,last}`, `decoded`, `world`, `timeline` по секундам), `stopped` (`seconds|battle-end|failed`), `battleEnd`, `tcpClosed`.

## Провод `14104 StartSpectateMessage` v9 (v70.877)

Текущий `data/libg.so` (v70.877) декодирует/кодирует **три** поля (старая схема v69 без третьего поля роняет TCP-соединение — сервер закрывает сокет сразу после пакета):

- `0x108f460` decoder, `0x108f420` encoder, конструктор `0x108f3bc`:
  1. `LogicLong targetId` (8 байт big-endian, `long(hi,lo)`);
  2. `Boolean brawlTv/afterDeath` (1 байт/бит);
  3. `nullable byte array` — `int32` длина + байты; `-1` (`ffffffff`) = null, максимум 36 байт (`mov w1,#0x24` в декодере).
- Callsite Brawl TV `0x82005c` передаёт `x3 = 0` → null: `…01 ffffffff`.
- Callsites обычного наблюдения `0x933438`, `0x933568` передают необязательный blob (в headless-клиенте `--spectate-data HEX` / null).
- Golden hex: `spectate #…` → `000000000000007b00ffffffff`; `brawl-tv #…` → `000000000000007b01ffffffff`; version `9`.

`24112 UdpConnectionInfoMessage`: `port VInt`, `host String`, `session ByteArray(10)`, `key nullable ByteArray` (`-1` = plaintext; `80` — ключ `UdpCipher` из `lib/SpectateUdp.js`, алгоритм перенесён из laserjs). Живой сервер 28.12.2026 присылал `key = -1` (plaintext); шифрованный путь реализован, но на живом сервере не наблюдался.

`24109 VisionUpdateMessage`: 6 VInt (`tick, inputAck, 0, 0, 1, 0`), бит-флаги (1-й true, 2-й/3-й false), `int32` длина + данные мира. `lib/SpectateUdp.js` разбирает обёртку; `lib/VisionState.js` ведёт статистику кадров/тиков и вызывает внешний декодер, если `lib/BattleProtocol` экспортирует `decodeVision|decodeWorld|visionState|decodeVisionData`.

`14105 HomeLogicStopped` в ответ на `24106` уже отправляет `Client._packet`. TCP-сокет может быть закрыт сервером после перехода на UDP — просмотр продолжается по UDP. Выход — `14107 StopSpectate` при завершении по `--seconds`; при `24105` возвращается ошибка с `details.serverCode`.

## Живая проверка (28.12.2026, v70.877)

- `24700`: каналы `1,2,3` (пустые title/description). `24701` канал 1: `live:true`, игрок `#908JC09L8P`, `marker:0`.
- `brawl-tv --channel 1 --seconds 4`: `20559` (2621 байт), `24112` (`155.212.214.233:3724`, session `c8be6482…`, `key=-1`), UDP active: `sent:69, received:67, visionUpdates:67, invalid:0`, тики `3→69`, размер кадров ~1135 байт, `stopped:"seconds"`, `tcpClosed` не мешает.
- `spectate --tag '#2C2LUYQCVL' --seconds 3` (brawlTv=false): UDP `155.212.214.233:3724`, `visionUpdates:45`, тики `1171→1215`, `stopped:"seconds"`.
- Первый live-прогон до исправления `14104` (9 байт без `ffffffff`): сервер закрывал TCP сразу после пакета; после добавления nullable byte array `20559`/`24112` пришли штатно.

## Ограничения

- Декодер данных мира `24109` (бит-поток компонентов v70) в этом модуле не реализован: `vision.decoded=false`, `entities=[]`, `world` содержит тик/транспорт/размер/`headHex`. Если другой агент добавит декодер в `BattleProtocol`, `VisionState` подхватит его автоматически; иначе нужен отдельный порт бит-стрима компонентов.
- `--count > 1` не реализован (один зритель на аккаунт).
- Внешние видеопотоки `24701 live:false` возвращают `stage:"external-stream"` без плеера.

Тесты: `tests/brawl-tv.test.js`, `tests/brawltv.test.js` (golden hex `14104`, разбор `24112`/`24109`, локальный UDP-сокет сессии, mock-поток `spectate` с `24105`/`23456`).
