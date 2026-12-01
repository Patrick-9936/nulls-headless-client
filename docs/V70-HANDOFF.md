# v70 headless login — handoff

Этот файл заменяет собой историю сессий. Всё, что проверено, лежит здесь с
числами. Всё, что осталось, описано в конце как задача для следующего агента.

## Статус одной строкой

Клиент **байт в байт совпадает** с живой игрой по телу, hello, размеру кадра и
крипте, ходит на правильный сервер, отправляет логин в нужный момент — и сервер
всё равно молча закрывает соединение. Игра с теми же данными получает `LoginOk`.

## Что такое эти файлы

```
tools/login.js              единственная точка входа: hello → ServerHello → login
tools/send-burst.js         burst-режимы: hello+login одним сегментом (--after:
                            предвычисленный логин сразу по ServerHello)
tools/login-probe.js        отладочная проба (свипы форм plaintext, метрики)
tools/container-agent.js    Frida-агент для контейнера (запускать в игре)
tools/fixtures/v70-live/    живые кадры и восстановленные данные (см. ниже)
tools/v70-engine/           эмулятор libg64.so: seal/open примитивы v70
```

## Подтверждённые факты

### 1. Сервер и последовательность

Перехват `connect()` в живом процессе игры:

```
GET http://wildcat-api.royalegame.win/v2/script/daniillnull.nulls.brawlstars/70.877/release?client_pk=<cpk>
    -> 138555 B
connect 135.125.37.166:9339      <- рабочий сервер (НЕ nb.nullsproxy.com)
OUT 10100 len=777 ver=0          <- ClientHello
OUT 10101 len=332 ver=10         <- Login
```

`config.host` исправлен на `135.125.37.166`. Других кадров до логина нет
(проверено с фильтром `S_IFSOCK`, буфер истории на каждый fd).

### 2. Тело логина — byte-exact

Профиль `v70live` в `Messaging/Messages/Client/LoginMessage.js` воспроизводит
235-байтовое тело живой игры, `Buffer.compare` = 0. Раскладка:

```
int32 hi | int32 lo | str passToken
int32 70 | int32 1 | int32 877 | str contentFp(40 hex)
str deviceModel | byte 1 | VInt 17 | str locale | str "13"
byte 1 | int32 dataRef | str androidId(16)
byte 0 | str openDeviceId("") | int32 conn 1388 | VInt seed | str "70.877"
+ 70 B хвоста (пустой zlib + паддинг)
```

### 3. Plaintext кадра — восстановлен расшифровкой

```
284 B = [u8 0x18][24 B][24 B][235 B тело]
```

Первые два 24-байтовых блока — **клиентские** per-session значения:

```
блок 2 == conn+0x1b8                  (проверено)
блок 1 != ServerHello nonce           (проверено на живой сессии)
блок 1 не найден: ни в conn 0..0x600, ни в окне сокет-буфера,
                  ни в аргументах 0x829aa8, ни в копиях через memcpy
```

### 4. Крипта — совпадает с игрой

```
nonce шифрования = blake2b(cpk || server_pk)   (доказано от обратного:
                                                zeros/ones не расшифровывают)
K                = derive_K(csk, server_pk)     (совпал)
keystream        = engine._stream(...)
MAC              = engine._mac(ct, streamed[:32])   (совпал на 3 сессиях)
```

Ключ берётся из `conn+0x208` (32 байта), проверяется оракулом
`X25519_base(csk) == cpk`.

### 5. Что исключено измерениями

```
ключ самой игры (её csk+cpk)              SILENT
A/B из живой сессии                       SILENT
свежий аккаунт                            SILENT
аккаунт с устройства                      SILENT
burst одним TCP-сегментом                 SILENT
логин сразу по ServerHello (микросекунды) SILENT
wildcat worker внутри процесса игры, ok   SILENT
fetch скрипта под наш cpk + логин сразу   SILENT
сеть/IP (одна /64), часы (синхронно)      исключено
```

## Что осталось (задача следующего агента)

Сервер принимает логин только от той TCP-сессии, которую открыла игра.
Единственный непроверенный слой — нативная привязка внутри `libg` (70.877).

Полезные адреса (ARM64 RVA в `libg64.so`, 22 401 968 B):

```
0x104befc   TitanLoginMessage::encode  (Body в ByteStream: obj+8;
                                        buf +0x38, size +0x28, pos +0x14)
0x829aa8    адрес возврата из encode (середина большой рутины;
            r2 сливает её в 0x6acc18..0xbc1068, пролога рядом нет)
0x6acc98    AEAD-примитив сессии (в живом прогоне видит только первый кадр)
0x805f24    приём кадра; args[0] = conn (conn+0x1b8 nonce, +0x1e8 key64,
            +0x208 scalar/csk)
0x8056ec    seal (по докам), 0x805b88 — второй вариант
0x826ed8    blake2b компрессор
0x962ec0    ClientHelloMessage::encode
```

План:

1. Найти настоящее начало функции, содержащей `0x829aa8` (скан назад по
   прологу `stp x29, x30, [sp, #-N]!`, либо по адресам `bl` на неё).
2. Внутри найти место, где пишется `0x18` и следующие 48 байт перед телом.
3. Понять, что заполняет эти 48 байт, и не читает ли сервер что-то ещё
   (идентификатор сессии, метку процесса, сокет-опции).
4. Отдельно проверить гипотезу «сервер привязывает сессию к самому факту
   запуска игры»: если да, headless-вход невозможен в принципе, и это надо
   зафиксировать в этом файле.

## Как проверять быстро

```sh
# один логин (правильный сервер уже в config.json)
node tools/login.js accounts/<acc>.json --timeout 12000

# мгновенный логин по ServerHello
node tools/send-burst.js accounts/<acc>.json --after

# расшифровать живой кадр (нужен LIBG64_PATH)
LIBG64_PATH=~/libg64.so python3 - <<'PY'
import sys,hashlib,json
sys.path.insert(0,'tools/v70-engine'); import engine
raw=open('tools/fixtures/v70-live/login-q-339.bin','rb').read()[7:]
cpk,mac,ct=raw[:32],raw[32:48],raw[48:]
conn=open('tools/fixtures/v70-live/conn-lo-512.bin','rb').read()+open('tools/fixtures/v70-live/conn-hi-512.bin','rb').read()
csk=conn[0x208:0x228]
K=engine.derive_K(csk,bytes.fromhex(json.load(open('config.json'))['serverPublicKeyHex']))
nonce=hashlib.blake2b(cpk+bytes.fromhex(json.load(open('config.json'))['serverPublicKeyHex']),digest_size=24).digest()
ks=engine._stream(bytes(32+len(ct)),nonce[16:24],K)[32:]
print(bytes(a^b for a,b in zip(ct,ks)).hex())
PY
```

## Фикстуры

```
hello-live-784.bin      ClientHello живой игры (7 B заголовок + 777 B тело)
login-live-339.bin      Login живой игры (7 + 332)
login-q-339.bin         второй Login (сессия q)
login-plain-284.bin     расшифрованный plaintext: [0x18][24][24][body]
conn-lo/hi-512.bin      conn+0x000..0x400 сессии q (csk на 0x208)
in-stream-server.bin    входящий поток игры: ServerHello, LoginOk, домашка
```

## История (кратко)

Раньше считалось, что блокирует `clientData` в теле и что логин привязан к
ServerHello-nonce. Оба утверждения **опровергнуты**: тело игры не содержит
clientData и совпадает с нашим, а расшифровка показала, что nonce шифрования —
статический `blake2b(cpk||spk)`, а не серверный.

Практический итог: клиент готов, вход упирается в серверную/нативную привязку
сессии, а не в протокол.
## Реплей на правильном сервере (перепроверено)

Раньше вывод «логин привязан к TCP-сессии» делался реплеем, который, как
выяснилось позже, шёл на `nb.nullsproxy.com`. Тест переделан на настоящем
сервере игры `135.125.37.166:9339` с кадрами из `tools/fixtures/v70-live/`:

```
sending: 10100(777) 10101(332)
server frames received: 20100(32)
result: closed
```

То есть подлинные кадры самой игры, отправленные отдельным соединением на
правильный сервер, тоже не принимаются. Вывод подтверждён, а не унаследован.
