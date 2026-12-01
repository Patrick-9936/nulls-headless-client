# Notes for the next agent

Read `docs/V70-HANDOFF.md` first — it is the authoritative state of the v70 login
work, with every verified number and the exact next task. `docs/V70-STATUS.md`
is only a pointer.

---

## Окружение

```
Termux на Android, shell = sh (не bash), /tmp отсутствует → $TMPDIR
нет rg → grep; инструменты: adb, node, python3, r2, decomp (r2+r2ghidra), clang
второй телефон с игрой доступен по adb-over-tcp, порт меняется при каждом рестарте
```

Устройство с игрой:

```
adb connect 10.191.58.24:<PORT>       # порт спрашивать у владельца / adb devices
adb -s 10.191.58.24:<PORT> shell ...
```

Экран телефона засыпает и открывает шторку — это главный источник ложных
«игра не запустилась». Порядок действий:

```sh
D=10.191.58.24:PORT
adb -s $D shell input keyevent 224          # разбудить
adb -s $D shell input swipe 540 1800 540 600 200
adb -s $D shell am force-stop org.nb.container
adb -s $D shell am start -n org.nb.container/.LaunchActivity
# кнопка «ОТКРЫТЬ ИГРУ»: координаты зависят от rotation
#   rotation=1 (landscape): tap 1199 691
#   rotation=0 (portrait):  tap 540 1309
adb -s $D shell uiautomator dump /sdcard/u.xml >/dev/null 2>&1; grep -o 'rotation="[0-9]"' /sdcard/u.xml
```

`uiautomator dump` периодически отдаёт `null root node` — тогда `screencap`
и смотреть глазами, координаты считать по картинке.

---

## Контейнер и Frida-агент

```
пакет хоста      org.nb.container          (приложение-контейнер)
пакет гостя      daniillnull.nulls.brawlstars
агент            tools/container-agent.js   (в репозитории; рабочая копия ~/nb-loader/container/mod/agent.js)
логи             /sdcard/Android/data/org.nb.container/files/boot.log
```

Раскатка без пересборки:

```sh
cd ~/nb-loader
ADB_SERIAL=10.191.58.24:PORT sh tools/push-mod.sh
```

Скрипт кладёт `agent.js` в три места (SD-карта, `files/`, blackbox-путь гостя)
и печатает размеры. Gadget подхватывает скрипт при старте процесса — то есть
нужен рестарт игры, «на горячую» он в живом процессе не перезагружается.

Как понять, что всё встало:

```sh
adb -s $D shell 'tail -20 /sdcard/Android/data/org.nb.container/files/boot.log'
```

В логе должны быть строки вида `[PID] vXXX armed`, затем `OUT type=...`.

---

## Frida: грабли, на которые уже наступали

Frida 17:

- `Module.findExportByName` **удалён**. Использовать
  `Module.getGlobalExportByName(name)` либо
  `Process.getModuleByName('libc.so').findExportByName(name)`.
- Файловые API: `new File(path, 'ab'|'wb')`, `.write(Uint8Array)`, `.close()`.
  `require` недоступен, runtime = v8.

Никогда не делать этого внутри хука на `memcpy`/`write`:

- `Memory.scanSync` — рекурсия через аллокатор, гость падает с SIGTRAP;
- чтение по произвольному указателю (`ptr.readByteArray`), если диапазон не
  проверен — SIGSEGV на краю маппинга.

Правильно:

```js
const r = Process.findRangeByAddress(p);
if (!r || p.compare(r.base) < 0 || p.add(n).compare(r.base.add(r.size)) > 0) return;
```

Отделять сетевые дескрипторы от файловых:

```js
const fstat = new NativeFunction(Module.getGlobalExportByName('fstat'), 'int', ['int', 'pointer']);
const buf = Memory.alloc(256);
fstat(fd, buf);
const isSock = (buf.add(16).readU32() & 0xF000) === 0xC000;   // arm64: st_mode на +16
```

`read()`/`recv()` в Android общие для файлов, поэтому без этой проверки в лог
попадает мусор из APK (`PK\x03\x04`) и JS-логов (`__global`).

Полезные крюки, проверенные на этой сборке (RVA в `libg.so` 70.877):

```
0x104befc  TitanLoginMessage::encode   obj+8 = ByteStream (buf +0x38, len +0x28, pos +0x14)
0x805f24   приём кадра; args[0] = conn (conn+0x1b8 nonce, +0x1e8 key64, +0x208 csk)
0x6acc98   AEAD-примитив сессии
0x829aa8   адрес возврата из encode (середина большой рутины)
0x962ec0   ClientHelloMessage::encode
```

---

## Дампер и реверс

Локальная копия нативной библиотеки: `~/libg64.so` (22 401 968 B, v70.877).
Есть также `~/lightapk/lib/arm64-v8a/libg.so`, `~/wc-run/glibs/` (с зависимостями).

Декомпиляция (см. `~/.config/opencode/AGENTS.md`):

```sh
decomp -l ~/libg64.so                 # список функций
decomp -q ~/libg64.so 0x829aa8        # C-код без цветов
decomp -a ~/libg64.so main            # с полным анализом (долго)
```

`r2` напрямую — только точечно, без `aaa` на 22 МБ:

```sh
r2 -q -e scr.color=0 -e anal.timeout=120 -c "af @ 0x829aa8; afi @ 0x829aa8" ~/libg64.so
r2 -q -e scr.color=0 -c "s 0x829aa8; pd 90" ~/libg64.so
```

Осторожно: r2 сливает этот код в один блок `0x6acc18..0xbc1068`, `af` даёт
`size=5325904`. Линейный дизасм от середины функции читать бесполезно — искать
пролог (`stp x29, x30, [sp, #-N]!`) сканом назад.

Эмулятор крипты: `tools/v70-engine/` (Unicorn + libg64.so).

```sh
LIBG64_PATH=~/libg64.so python3 tools/v70-engine/engine_cli.py seal  <csk> <spk> <plain|""> 
LIBG64_PATH=~/libg64.so python3 tools/v70-engine/engine_cli.py sealn <csk> <spk> <K> <nonce24> <plain>
LIBG64_PATH=~/libg64.so python3 tools/v70-engine/engine_cli.py derivek <csk> <spk>
```

`derivek` ~55 с, `sealk`/`sealn` ~3 с (K валиден только для своего `csk`).

Wildcat headless (проверено, отдаёт `ok:true`, хуков не ставит):

```sh
cd ~/wc-run
chmod 400 classes.dex game.dex
ANDROID_ROOT=/system ANDROID_ART_ROOT=/apex/com.android.art \
ANDROID_I18N_ROOT=/apex/com.android.i18n ANDROID_TZDATA_ROOT=/apex/com.android.tzdata \
ANDROID_DATA=$PWD/adata dalvikvm -Djava.library.path=$PWD/libs -Dwc.libs=$PWD/libs \
  -cp classes.dex:game.dex xyz.daniillnull.WildCat $PWD/adata
```

Выборка скрипта per-cpk:

```sh
node tools/wildcat-fetch.js <cpk_hex> out.bin      # 138555 B, magic 00021d37
```

---

## Проверки, которыми ловится правда

Оракул ключа (секунды):

```js
const n = require('tweetnacl');
Buffer.from(n.scalarMult.base(csk)).equals(cpk)   // true → csk верный
```

Расшифровка живого кадра — рецепт в `docs/V70-HANDOFF.md` (там же фикстуры).

Что считать сигналом сервера:

```
ServerHello (20100)        соединение принято
LoginOk (20104)            вход выполнен
LoginFailed (20103, код)   тело разобралось, отказ по смыслу
тихое закрытие             отказ на уровне сессии/конверта
```

---

## Предупреждения по опыту

- Реплей фикстуры проверять **на том же хосте, что игра** (`135.125.37.166`).
  Первый тест реплея случайно шёл на `nb.nullsproxy.com` — вывод «сервер
  привязывает логин к сессии» потом всё равно подтвердился на правильном
  хосте, но проверять надо было сразу там.
- `TIMEOUT` в probe часто артефакт: `execFileSync` блокирует event loop на
  время seal, и таймер сокета срабатывает сразу после отправки. Лечится
  переустановкой `socket.setTimeout(0); socket.setTimeout(timeout)` после send.
- `Messaging` должен отправлять **результат** `encode()`: у профиля `v70live`
  хвостовой блок приклеивается после `ByteStream`, и `getBytes()` его теряет.
- Widcat `meow` в отдельном процессе: `patchedWords=0`, ни один хук в libg не
  ставится. В процессе игры worker отдаёт `ok:true`, но на вход это не влияет.

## Точки входа

```sh
node tools/login.js <account.json> --timeout 12000
node tools/send-burst.js <account.json>              # hello+login одним сегментом
node tools/send-burst.js <account.json> --after      # логин сразу по ServerHello
```