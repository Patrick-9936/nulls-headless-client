# v70 login — настоящий блокер: Wildcat anti-cheat (не крипта)

> **Исторический документ.** Актуальное состояние v70 — в [`V70-HANDOFF.md`](V70-HANDOFF.md). Файл оставлен как след реверса: его выводы и формулировки могут быть устаревшими.

## Итог сессии (на телефоне, против живого сервера)

1. **Крипта логина РЕШЕНА.** `tools/v70-engine/` (эмулятор libg64.so в Unicorn)
   воспроизводит реальный seal байт-в-байт. Ключ сервера `656AA5…` — зашит в
   lib (подтверждено: seal игнорирует переданный pk, берёт встроенный).
2. **Настоящий игровой сервер — `nb.nullsproxy.com`** (→ 62.233.36.73/.74), а НЕ
   `brawl.server.dnull.xyz` (= 135.125.37.166, устаревший). Config.host исправлен.
3. **Логин всё равно молча дропается** при полном совпадении: крипта, сервер,
   версия 70.877, fingerprint 7a43eaf, ClientHello (реальные байты), структура
   `[VInt len][body][clientNonce]`, реальный аккаунт, 6 раскладок plaintext,
   burst — ВСЁ молчит. Сервер отвечает LoginFailed(код) на плохой ClientHello,
   но на наш валидный логин — тихий FIN.

## Причина (из pcap реального клиента)

Реальный клиент ПЕРЕД логином делает:
```
GET https://wildcat-api.royalegame.win/v2/script/daniillnull.nulls.brawlstars/70.877/release?client_pk=<32-байтный pubkey>
→ 200, application/octet-stream, 138555 байт бинарного «скрипта»
```
Это **Wildcat anti-cheat**: сервер отдаёт пер-сессионную ПОЛИМОРФНУЮ 138КБ
программу, которую `libwildcat.so` (8.7 МБ, в APK) исполняет и выдаёт integrity-
токен. Токен кладётся в блоб ClientHello (реальный блоб = 599 байт бинарь + JSON
`{"features":…,"timestamp":…,"modificationIds":[…]}`) и валидируется игровым
сервером при логине. Наш клиент шлёт статический `client-license.bin` → сервер
видит невалидный токен → молча рвёт логин.

Домены в деле: `wildcat-api.royalegame.win` (выдаёт скрипт), `nb.nullsproxy.com`
(игровой сервер), `profiles.dnull.xyz`, `ext.nulls.gg`, `sentry.dnull.xyz`.

## Что это значит

«Ошибка 10101» для headless-клиента — это НЕ баг крипты (крипту мы вскрыли), а
**целевая анти-бот защита**. Чтобы залогиниться, клиент обязан:
1. Сгенерировать wildcat-ключ, скачать 138КБ скрипт с wildcat-api.
2. Исполнить его через `libwildcat.so` (нативно на устройстве или в эмуляторе) →
   integrity-токен.
3. Положить токен в блоб ClientHello.

Путь реален (запустить libwildcat на телефоне, как это делает
`AndroidChallengeBridge` через app_process, либо эмулировать в Unicorn), но это
отдельная большая задача по реверсу анти-чита, и сервер может менять VM/скрипт.

---

## Разбор Wildcat (сессия продолжение) — что делает скрипт

Из прошлого реверса (`~/nulls-client-scripts/brawl-69.252/`, Frida-дамп QuickJS
`/bs-new-epoch.js`, 212 функций, читаемый JS) установлен механизм Wildcat. v70-
скрипт (`~/wildcat_script_v70.bin`, 138555 Б) зашифрован (заголовок `00021d37`),
но механика v70 та же:

1. **ClientHello-блоб = `license || JSON`** (патч `ClientHelloMessage::encode`,
   make_138). JSON = `{features:[high/low_memory по getMemory()≷3400], timestamp:
   Date.now(), connection:"Keep-Alive", modificationIds:[...]}`. `license` —
   СТАТИЧНЫЙ бинарь из APK (`lib/vmprot/…`, парсится как ZIP/подготовленный .so),
   один на версию.
2. **LoginMessage-патч (make_139)** пишет только `apkSize ^ 4330295` (seed) в
   объект по смещению `+0x138` перед encode. `config.apkSize` у нас ВЕРНЫЙ
   (= размер base.apk 1360688785 → seed 1364747686).
3. **`wildcat_js_request({type:"setLicense", clientData})`** — нативный мост в
   libwildcat/NTTitan: отдаёт `clientData` (из APK) и получает `modificationIds`.

### Подтверждённые факты на живом сервере (62.233.36.73 / nb.nullsproxy.com)

- Реальный клиент логинится: `ClientHello(815) → ServerHello(32) → Login(332) →
  LoginOk(562)`, затем игровые кадры. Клиент шлёт ClientHello+Login+сообщения
  ОДНИМ залпом (до ServerHello).
- Наш `client-license.bin` (595 Б) ≠ реальный license (599 Б, `daab21d8…`).
  Реальный сохранён в `client-license.bin.v70real`.
- Тест «реальный ClientHello (реальный license) + наш engine-логин» → всё равно
  тихий дроп. Значит license — не единственная проблема; **тело логина** тоже не
  совпадает байт-в-байт (наши профили native70/libwire/legacy69 дают 261/252/269 Б,
  реальное тело ≈ 258 Б — ни один не сходится точно).

### Что нужно для рабочего логина (оставшееся)

Собрать ТОЧНЫЙ ClientHello-блоб и тело логина как у реального клиента. Надёжный
путь — прогнать связку libg.so + libwildcat.so (нативно на устройстве через
app_process/dlopen, как `AndroidChallengeBridge`, либо в эмуляторе/Codespace) на
138КБ скрипте, снять готовые `license`/`clientData` и тело `Login::encode`.
Адрес `Login::encode` для v70 в native-bindings отсутствует (там v69 `0xf2bc3c`);
его надо заново найти по vtable (getMessageType → `mov w0,#0x2775`).

## 2026-11-26 — Gate confirmed empirically; wildcat-api reachable over HTTP

Reversed the exact v70 `LoginMessage::encode` (RVA 0x104befc, 34 fields) and fixed
two real bugs: accountId is a LogicLong (writeVInt hi/lo, not two Int32s — the old
code desynced the whole body) and the +0x138 seed is a VInt = `apkSize^4330295`.
Precomputed beforenm K for a fixed csk so the engine seal runs the fast ~3s
stream+MAC path. ClientHello is now byte-identical (815) to the captured real one
(real 599B license + high_memory + real modificationId).

Result: ServerHello is received, but Login (10101) is closed by the server
immediately across EVERY crypto framing (raw/snonce/hello/snonce_sk32/sk32/rnonce)
and body profile. Rejection happens before login-content decode => a server-side
gate on the connection's client_pk, not body/crypto. Both seal functions
(0x8056ec engine's, and 0x805b88) share the same crypto core, so the seal choice
is not the cause.

### wildcat-api is reachable over HTTP (not HTTPS) from here
URL template (from libwildcat strings):
  http://wildcat-api.royalegame.win/v2/script/<pkg>/<version>/<build_type>?client_pk=<cpk_hex>
  (https fallback host: wildcat-api.dnull.xyz)
  build_type enum: release|debug|integration|prerelease|alpha|beta|nightly|release_candidate

Working request:
  GET /v2/script/daniillnull.nulls.brawlstars/70.877/release?client_pk=<cpk>
  -> HTTP 200, 138555 bytes, header magic 00021d37, encrypted body.
The script is PER-CPK (two cpks -> same size, same magic, different body).

Fetching the script (registering the cpk) is NOT sufficient: login is still
dropped. => the server requires the script to be EXECUTED so it produces a
cpk-bound license/clientData token embedded in ClientHello. The static APK
license fails because it is bound to a different cpk.

### libwildcat architecture (v70, lib/arm64-v8a/libwildcat.so, 10685496 B)
Frida-Gum (gum_interceptor, Interceptor, NativeFunction, Module/Memory) + QuickJS
(JS_Eval/bigint) + OpenSSL (AES, blake2). Entry points:
  Java_xyz_daniillnull_WildCat_meow / _meow_legacy   (JNI: game calls this to run)
  wildcat_js_get_signed_script / _size               (returns the signed script)
  wildcat_js_request                                 (native bridge: setLicense, clientData)
  wildcat_release_blocking, wildcat_js_get_data_path

### Next: execute the per-cpk script to get license/clientData for our cpk
Options: (A) drive libwildcat natively via app_process/JNI (call meow, hook
wildcat_js_request to capture setLicense/clientData); (B) decrypt the 00021d37
script and run the QuickJS in a standalone VM with shimmed Gum APIs backed by
libg; (C) emulate libwildcat in Unicorn. Then embed the produced license/clientData
in ClientHello and retry login (all other pieces are in place).

## 2026-11-26 (cont.) — License is STATIC; the gate is clientData

Compared the 599B license blob embedded in ClientHello across two real captures
with DIFFERENT client_pks (3106.. and 38BE..): the 599 bytes are BYTE-IDENTICAL
(and equal to client-license.bin.v70real). => the license is static per-version,
NOT cpk-bound. Our ClientHello license is already correct, so ClientHello is not
the blocker.

From the v69 decompiled wildcat script (make_112 / make_115), the script reads
base.apk (apkSize = its SEEK_END size = 1360688785, matches config) and produces
{license, clientData, apkSize}:
- license   = the raw 599B blob (what ClientHello carries; static).
- clientData = JSON.parse( nacl.box.open(ct, nonce, pk, SK) ) where the blob is
    [0:32]=ephemeral pk, [32:56]=nonce(24), [56:58]=u16 LE ct length,
    [58:58+len]=crypto_box ciphertext; SK = a hardcoded module secret key
    (make_0 refs[16]). Standard tweetnacl box.open.

clientData belongs in the LOGIN body byte-array field at obj +0x170 (field #25,
writeBytes / writeOptionalByteArray). Our client currently sends null there,
which is almost certainly why every login is dropped after ServerHello.

### Concrete remaining task (no full script execution needed if SK is static)
1. Recover the hardcoded box secret key SK (make_0 refs[16]) — it is in the
   constant pool, not a plain literal in the readable JS; check
   bs-new-epoch.reconstructed.js / wildcat-bytecode / wildcat-functions.json,
   or decrypt+inspect the v70 script (it is fetchable per-cpk over HTTP).
2. clientData = JSON.parse(nacl.box.open(blob[58:58+len], blob[32:56],
   blob[0:32], SK)) using client-license.bin.v70real as the blob.
3. Set LoginMessage field #25 (+0x170) = the clientData bytes (likely the JSON
   UTF-8, or a re-serialized form) instead of null; retry login.
If SK or the format differs in v70, fall back to executing the fetched 138KB
script via libwildcat (Java_xyz_daniillnull_WildCat_meow, JNI, app_process) and
capture setLicense/clientData from wildcat_js_request.

## 2026-11-27 — clientData is behind the v70 custom crypto; client is ready

Verified the v69 module secret key ("zt" = make_0 refs[16]) does NOT decrypt the
v70 599B blob (ctlen=195) with standard nacl.box_open — all candidate 32-byte
constants fail. The v70 secret lives in the v70 script, which is itself encrypted
with the v70 CUSTOM crypto (not standard NaCl): crypto_box_seal_open / box_open
of the fetched 138555B script (magic 00021d37) with csk=0x11 all fail. So both the
clientData key and the script are behind the same v70 wall.

=> Obtaining clientData requires executing libwildcat (or reversing the custom
script-decrypt). Everything else is done:
- tools/wildcat-fetch.js: fetches the per-cpk script over HTTP (works).
- LoginMessage field #25 (+0x170) now reads config.loginClientDataBase64 /
  account.loginClientDataBase64 and writes it as the login byte array. Set this
  to the base64 clientData and login should pass (all other pieces verified).

### To get clientData (static, same for every cpk):
Option A (native, this phone is arm64): app_process + a Java class
`xyz.daniillnull.WildCat` declaring the native `meow`; System.load libwildcat.so
(+ libg64.so); call meow(script, cpk, pkg, dataPath...) and capture the bytes the
script passes to `wildcat_js_request` (setLicense / clientData). meow ABI:
Java_xyz_daniillnull_WildCat_meow(JNIEnv, jobject, A,B,C,D) converts A..D via the
JNI helper at libwildcat:0x571368.
Option B: recover the v70 script-decrypt (custom primitives from libg: stream
0x830028, mac 0x8262c0; key derived from csk + wildcat server key), decrypt the
138555B script to QuickJS bytecode, read the module secret + clientData blob, and
reproduce make_115 (nacl.box.open of the 599B blob) in Node.

## 2026-11-27 — Native execution entry fully mapped (worker ABI)

libwildcat is a Rust lib (Frida-Gum + QuickJS + OpenSSL), NO JNI_OnLoad (Gum
init runs via .init_array / lazily inside the worker). meow is a thin wrapper:
  Java_..._meow(JNIEnv,jobject, A,B,C,D jstrings)
    -> GetStringUTFChars each (A..D)
    -> ret = worker 0x56e304(A,B,C,D)      // 4× char*, returns char* (JSON)
    -> NewStringUTF(ret); ReleaseStringUTFChars; return jstring
The worker 0x56e304(arg1,arg2,arg3,arg4) (debug-named arg1..arg4) returns a
STATUS json: {"ok":bool,"details":s,"error_code_primary":i,"error_code_fallback":i,
"error_code_cache":i}. The license/clientData are NOT in the return — the running
script delivers them via wildcat_js_request (exported) into globals at
~0xa3c428/0xa3c430; the host reads them back.

=> 0x56e304 is callable natively (4 C strings, no JVM). A harness: dlopen
libg64.so then libwildcat.so (runs .init_array), resolve worker = base + 0x56e304
(base via dladdr of exported wildcat_js_request), call it with the 4 args (the
cpk/package/version/data-path config — exact order still to pin from 0x56ffc4),
and intercept wildcat_js_request to capture setLicense/clientData. Risks: Gum
self-instrumentation/anti-debug, Rust panics, needs a writable data dir and
network (HTTP wildcat-api works). This is a real native build, not a quick step.

## 2026-11-27 (cont.) — Empirical eliminations; wildcat does NOT touch login encode

Built tools/login-fasttest.js: pre-seals the login envelope OFFLINE (raw framing,
nonce independent of ServerHello) and sends it 0ms after ServerHello, with frame
parsing of the reply. Findings:
- Timing is NOT the gate: instant login still closed ~150ms later (active reject,
  not a window timeout).
- Real account (bot-1, lo=280654299, 20-char token) also rejected (~159ms).
- Login crypto target is correct: seal 0x8056ec embeds 656AA5 = serverPublicKeyHex
  (the real client's key); server-open uses matching secret. Flag 0x150bab8 picks
  0x8056ec (login/box) vs 0x805b88 (session/secretbox, extra key arg).
- Wildcat does NOT hook libg LoginMessage::encode (0x104befc) in a headless run:
  the encode prologue is byte-identical before vs after running the wildcat script
  (hookchk.c). So the login body needs no wildcat injection; +0x170 is likely empty
  in real logins too. The earlier clientData->+0x170 hypothesis is effectively ruled out.

Net: ClientHello is accepted (ServerHello received), but Login (10101) is actively
rejected within ~150ms across every framing (raw/snonce/hello/…), both accounts,
instant or delayed. Crypto/hello/account/timing eliminated. Remaining unknown is the
exact Login plaintext framing + body bytes vs the real client, which black-box
probing can't resolve (the real login body is encrypted and undecryptable without
the client's csk).

### Definitive next step (platform is ready)
Both libg.so and libwildcat.so load headless on-device (see wildcat-harness). Drive
libg's OWN login path to get a byte-exact login: construct/populate a LoginMessage via
libg and call encode (0x104befc) to capture the exact body, and/or call libg's seal
(0x8056ec caller 0xbbee68) to seal it — guaranteeing a login identical to the real
client's, bypassing all JS-side reconstruction. This needs C++ object construction
(the 34 fields at known offsets) but removes every remaining guess.

## 2026-11-27 (final) — Server can't distinguish our login from garbage

Discriminator test (tools/login-fasttest.js style): a random 311-byte Login and a
correctly pre-sealed Login produce IDENTICAL server behaviour — ServerHello, then
the socket closes ~150ms after Login with NO reply, for both. Also tested: real
account (bot-1), all plaintext framings, instant vs delayed send, field#6 variants
(fingerprint/empty/invalid). All identical.

Interpretation: the server does not get far enough to tell a valid Login from
garbage. Combined with: crypto is faithful (engine == libg seal 0x8056ec, embeds
656AA5 = the real client key), ClientHello is accepted (ServerHello received),
license is static+correct, wildcat does NOT patch LoginMessage::encode headless —
the remaining explanation is a connection/cpk-level gate: the server only accepts a
Login whose client_pk has completed the full in-game WildCat flow (the script runs
inside the live game with libg, under the game's Java handler / Gum interceptors).
Fetching the per-cpk script over HTTP is not enough; there is no HTTP POST-back, so
the attestation is produced and consumed inside the game process.

### Bottom line
A headless login for an arbitrary fresh cpk is gated by WildCat attestation that is
produced only by the full game runtime (libwildcat script + libg + the game's Java
handler). We have PROVEN the pieces run headless on-device (libwildcat worker
executes the per-cpk script: ok:true; libg loads with the APK libs), but wiring the
complete attestation (Java handler `request(String):String` + Gum interceptors on
libg driving a real login) is a full game-runtime reconstruction — the genuine
remaining work, and large.

## 2026-11-27 — Conclusive: worker installs ZERO libg hooks

hookdiff.c: snapshot libg's full executable region (20 MB), run the wildcat worker
(with libg loaded), diff. Result: 0 changed bytes. So the script's top-level runs
(ok:true) but installs NO Gum interceptors on libg. Also confirmed: meow_legacy ==
worker(NULL, pkg, ver, build) — same single worker, no separate executor.

Therefore attestation/hook-install is gated on the INTERACTIVE game runtime: the
script talks to the game's Java handler (static `request(String):String`, class @
libwildcat:0xf8f65; globals 0xa3c428=JavaVM, 0xa3c430=jclass) and is driven by the
game (which answers the script's requests and calls the right triggers) before it
installs hooks or emits a token. Login crypto is confirmed crypto_box 0x8056ec (cpk
is in the envelope; secretbox 0x805b88 is for post-login session msgs).

### Firm conclusion
The 10101 gate is WildCat attestation that only the full game runtime produces: it
requires the game's Java-side NTTitan `request()` protocol answering the script, not
just running libwildcat + libg. Reproducing it headless = reverse-engineering and
reimplementing that Java-side request/response protocol so the script completes —
a distinct, large RE effort beyond the (already substantial) native work done here.

PROVEN REUSABLE (tools/wildcat-harness): libwildcat runs headless; worker executes
the per-cpk script; libg loads with APK libs; both run together; no libg patching
occurs without the game's interactive handler. These remove all guesswork about
WHERE the wall is.

## 2026-11-27 — Full decompile achieved; attestation = runtime-keyed Ed25519 sign

Decompiled all 540 functions of the v70 script (qjsdis.py + dumpfn.py). The login
attestation path:
- func[465] "seeds": reads brawl70.877armv8_prepared_flattened_gp_key_lsb.so via a
  module object `0x88[filename]`, constructs a signer from it. The file is NOT on
  disk and NOT a mapped file — its name is only a JS string in the script heap, so
  the content is produced at runtime by the script's `0x88` resolver (prepared +
  flattened + LSB-steganographic key material, ultimately from lib/vmprot/).
- func[185]: ClientHello hook handler (reads field descriptors someBytesField@
  ClientHelloMessage / someBytesLengthField@ClientHelloMessage, getMemory, offset
  0x220), func[505]: config with clientData + login field 0x140, func[121]: the
  crypto_sign + writeByteArray signer.

=> The 10101 gate is a per-session Ed25519 signature whose key is generated from
runtime-prepared file material (not a static constant). Reproducing it headlessly
requires either (a) analyzing the obfuscated (minified + control-flow-flattened)
decompiled logic AND replicating the gp_key preparation, or (b) running the full
game runtime (libg + the game's Java request() handler + driving the login hook).

### What is DONE and reusable
- Working headless libwildcat execution (worker runs the per-cpk script).
- Working QuickJS BC-2 decompiler for the v70 script (all 540 funcs, atoms resolved).
- Complete mechanism map of the attestation and its inputs.
All structural unknowns removed; remaining work is the (large) reimplementation.

## 2026-11-27 — Attestation traced to root (reconstructed JS, make_464)

Readable-JS trace of the login-hook setup (make_464):
  e = <Gum-like API>;  e["0x88"] = Module accessor (by name/address string).
  gpmod = e["0x88"]["brawl70.877armv8_prepared_flattened_gp_key_lsb.so"]; // loaded module
  signer = new Signer(gpmod, "require", ["require","id"], ...);           // reads LSB key from module bytes
  loginEnc = e["0x88"]["LoginMessage::encode"];                           // resolved native addr
  ... Interceptor on loginEnc; handler crypto_sign + writeByteArray.

=> The gp_key is the LSB-embedded key inside a LOADED module (the "prepared
flattened" .so). That .so is produced by NATIVE game code from lib/vmprot/
(libNBS.a.do) at startup and dlopen'd into the app's private dir — it is not
present in a headless libwildcat run, so the signer setup no-ops (no hooks).

### Definitive scope of the remaining work
A working headless login requires BOTH:
  (1) reversing the native game code that prepares+flattens the gp_key .so from
      vmprot material (libg/libNBS), to regenerate the key from the APK, AND
  (2) extracting the exact signed-message + target field from the obfuscated
      (control-flow-flattened) script handlers.
This is a large native+script RE project against a purpose-built anti-cheat, not
an in-session finish. All structural unknowns are removed and the full tooling
(headless exec, decompiler, readable-JS pipeline) is committed.

## 2026-11-27 — vmprot source examined (libNBS.a.do, license.uuid); gate re-confirmed

User-provided sources in /storage/emulated/0/nulls-tools/:
- license.uuid = c65ace0e-6173-484c-ac04-9a093ff56270 (36B)
- libNBS.a.do = 6-byte JPEG-disguise prefix (ff d8 ff fe 01 10) + an ET_DYN
  aarch64 ELF (libNBS.so, 817009B, string "signature_strips"). But it is a
  static-archive-derived ELF with NO usable .dynamic -> dlopen fails
  (".dynamic section header was not found"). The "prepared flattened
  gp_key_lsb.so" is a NATIVE custom transform of this (flatten + LSB-embed the
  gp_key), loaded by the game's own loader, not a stock .so.
- patch-license.js (prior work): randomizes client-license.bin payload after the
  58-byte header; server does anti-replay on the license block.

Tests from these:
- A FRESH unique license block (header kept, payload randomized) was accepted at
  ClientHello (ServerHello) but Login still closed ~147ms. => license anti-replay
  is NOT the Login gate.
- Preloading libNBS.so under the gp_key name fails to dlopen (no .dynamic); worker
  still ok:true but installs NO libg hooks. => the signer needs the real prepared
  gp_key module + the game-side trigger; neither exists headless.

Confirmed gate: per-session Ed25519 signature in the Login, keyed from a gp_key
that only exists after the game's native "prepare+flatten+LSB-embed" of libNBS and
is signed by control-flow-flattened script run under the game's Gum/JNI context.

## 2026-11-27 — Reference client comparison + crypto/replay rulings (decisive)

Compared against the live-verified reference client in /storage/emulated/0/nulls-tools/client:
- Same server key (656AA5…); host nb.nullsproxy.com and brawl.server.dnull.xyz
  behave identically (same backend). Host is not the gate.
- Reference client crypto = `nulls-native19` (NullsCrypto.js): challengeResponse =
  the echoed 24-byte ServerHello value; comment: "Verified against Null's 69.252:
  Salsa19 … and NO official-game SDK attestation." So v69 logged in with NO
  attestation and STANDARD (tweetnacl) crypto.
- v70 changed the client crypto: libg's real seal is a CUSTOM box (engine
  reproduces it; tweetnacl box/secretbox do NOT match it, and K is a custom-derived
  key — no simple hash of X25519(sk,spk) reproduces it). Added engine `sealn`
  (nonce override) to seal against the ServerHello nonce.

Empirical rulings this session (all → silent close ~140ms, server gives no oracle):
- Fresh unique license block: accepted at ClientHello, Login still dropped.
- Login body content (null / rand64 / rand256 at +0x170): identical outcome.
- Envelope nonce = snonce, blake2b(snonce|cpk|spk), blake2b(cpk|spk|snonce),
  blake2b(snonce), blake2b(cpk|spk): all dropped.
- Plaintext trailing 24 = snonce vs random: both dropped.
- FRESH cpk/K (brand-new X25519 key, 6-min derive, never sent before): dropped.
  => NOT cpk anti-replay; NOT a nonce/plaintext-shape problem.

The reference client's V70-STATUS.md independently reached the same wall: server
silently FINs every 10101 after one RTT, replaying the REAL client's captured
login also fails, 32 body combinations / all layouts / both hosts / frame vers
0–30 tried, and it concludes the only way forward is to capture the DECRYPTED
login from the live client (needs runtime instrumentation = root/Frida).

Convergent conclusion: the v70 gate is a content requirement the headless client
cannot synthesize — the wildcat `clientData`/attestation at Login +0x170, newly
required in v70 (v69 needed none), which depends on the live game runtime
(natively-prepared gp_key + obfuscated signer). Crypto, body structure, server,
host, license, nonce and replay are all now ruled out as the cause.

## 2026-11-27 (cont.) — WildCat.meow runs headless in ART; login-sign is NOT in meow

BREAKTHROUGH: the game's real anti-cheat entry Java_xyz_daniillnull_WildCat_meow
runs headless in the device's ART (dalvikvm/app_process64), no root:
  meow(dataPath, "daniillnull.nulls.brawlstars", "70.877", "release")
    -> {"ok": true, "details":{"error_code_primary":0, ...}}
Harness: tools/wildcat-art-runner/ (read-only dex via d8; game classes.dex for
ModificationLoader; libg loaded from a lib/arm64 layout so the script's
"(libgdir)/../../base.apk" resolves to the real apk).

DEFINITIVE: a bare meow does NOT do the login work. Verified across: correct
apk-relative layout, libg loaded from the REAL install path
(/data/app/~~…/lib/arm64/libg.so, apk at ../../base.apk, all world-readable),
process-name spoof via app_process --nice-name=daniillnull.nulls.brawlstars, and
45 s waits. In every case:
  - 0 libg .text patches (memory-vs-file diff of both r-xp segments) => NO hooks.
  - no gp_key / prepared / libNBS module in any process map.
  - no "WildcatProcessInvader" portal child forked.
  - releaseBlocking fires with null; request() (setLicense/getHostnamePreference)
    is NEVER called => the script bails before its main logic (the gp_key step).
  - libwildcat uses raw syscalls (LD_PRELOAD openat sees the apk/libNBS/.so reads
    not at all) — anti-interposition.

make_138 symbol map confirms LoginMessage::encode RVA = 0x104befc (alt 0xe464e8),
seed field = +0x138, and the gp_key is LOADED (e["0x88"][name]), not created by
the script. make_139 "boxFix" = crypto_sign over the login, keyed by the
fromSeed(gp_key) Ed25519 seed; the seed derivation (make_244/make_276) is
control-flow-flattened AND atom-obfuscated.

Conclusion: the login signature installs+fires only inside the full game login
flow (libg/NTTitan), which a different-uid headless process can run meow from but
cannot drive end-to-end without the game's native init (Context/assets) or
defeating the anti-tamper. The only runtime-independent path left is extracting the
gp_key seed from the apk's libNBS by reverse-engineering the obfuscated signer — a
large RE task. The ART harness is the foundation for driving the login flow next.

---

## 2026-11-28 — BREAKTHROUGH: runnable decompile + seed handler executed in isolation

Pivoted to extracting the gp_key seed statically by making the QuickJS-bytecode
decompile **executable** and running just the login-sign handler.

### Tooling fixes (wc-decomp/recover-wildcat.py)
Lowered the ops the reconstructor had dropped, so the decompile runs:
- `push_const8/const/const16 [bytecode X]` → `make_<child>([refs])` (closure creation;
  these were ~2300 of the 3469 "emit_op fail").
- Added: nip, nip1, dup1, dup3, rot3l/4l/5l, to_propkey, iterator_get_value_done,
  await(sync no-op), private_symbol, delete_var, fclosure(stub), rest, invalid(throw).
- `atom()` always emits valid JSON; unresolved const/push → `undefined`.
- Function entry: size args/locals arrays to the **max index used** (QuickJS uses
  arg/loc slots beyond the declared count), and **seed the operand stack with the
  call arguments** (`stack = slice(arguments)`) — QuickJS frame convention.
- Result: 2966 → ~600 remaining fails, all in dead crypto-data regions (opcode
  `invalid` is "never emitted" = disassembler misalignment on ~212 data funcs).
- `FOLD=0 OUTJS=bs-new-epoch.exec.js python3 recover_exec.py` → **unfolded, exact-order,
  executable** build (2.1 MB). `.exec.lenient.js` = same with `read()` returning a
  sentinel instead of throwing on TDZ, for full-trace runs.

### The seed handler
- func#464 "seeds" sets up the Signer and installs the hook on `LoginMessage::encode`;
  its child **func#466** (reconstructs 100% clean) is the handler that reads+signs.
- `createScript(env).createFunction(466, captures)` runs func#466 in isolation — no
  device, no init, no game. captures = func#464's [zi, Ms=gp_key module, Gt=API, Xi,
  Yt, bs]; globals needed: `is`, `rs`, `seek`.
- **Extracted access map** (wc runner: /usr/tmp/wcrun/runner2.js on .exec.lenient.js):
  ```
  loc0 = ctx (hookArg[-1][0]; callable resolver)
  G    = ctx.<pre106>                              // WildCat/Frida API
  b1 = loc0( G["0x88"]["pointers"] ).0xba5d84()    // read #1 (symbol "pointers")
  b2 = loc0( G["0x88"]["0xC0"]     ).0xba5d84()    // read #2 (0xC0)
       → "bad n size" (null/size), "wood">3 (len), is()/rs() build, "invalid seed:" validate
  ```
- Carved module (prepared_flattened_gp_key_lsb.carved.so, 706160 B, flattened ELF,
  1×PT_LOAD filesz 0xac670): **offset 0xC0 is inside .dynsym** — a symbol entry
  st_value=0x1a0 (JNI_OnLoad) st_size=0xa8. So the seed is read from the module's own
  symbol/code region, NOT the JPEG pixels (why the blind JPEG/DCT sweep failed).

### Remaining gap
Model ~5 native API primitives (`loc0(x)` resolve, `0xba5d84` read length, `wood` size,
`is`/`rs` transform) — registered in libwildcat.so (10.6 MB, rebranded Frida-Gum). Then
the runner emits the actual 32-byte seed; confirm via `tools/login-signsweep.js` live.

### 2026-11-28 (cont) — core-dump decode: it's a 6-SEED signature
Ran the headless `wc-run` meow harness: returns `Success` but installs NO hooks
(bails before the login-sign handler), leaving a 50MB `core` with libwildcat's
**decrypted** QuickJS atom table. Scanning the core for the self-validating keypair:
not present (bailed before derivation). But the core decodes the obfuscated API:
- The obfuscated "method names" (`0xba5d84`, `0xc169a0`, …) are **libg addresses**;
  `e`/`apkSize`["0x88"][addrOrName] = NativeFunction/resolver. Real Frida methods
  (`readByteArray`, `isNull`, `readPointer`) and tweetnacl (`crypto_sign`, `fromSeed`,
  `seedLength`, `bad seed size`) are all present. `rs` = `ptr()`.
- **`LoginMessage::encode` @ libg 0xe464e8**, `ClientHelloMessage::encode` @ 0x962ec0,
  signer tag **`boxFix`**, and `'pointers,someField@LoginMessage'` (→ "pointers" is a
  LoginMessage field the handler reads).
- **KEY: `'expected 6 seeds plus optional options, got'` / `'expected 6 seeds, got'`** —
  the login signature is a **custom 6-seed scheme**, NOT a single tweetnacl seed. This
  is why every single-seed live test (incl. the 0xac308 rodata blob) was rejected.
- Functions: **#464 "seeds"** (installs the encode hook #466, passes the gp_key module
  wrapper as capture), **#466** (the encode hook: reads message fields + seeds, signs),
  **#484 "expected 6 seeds, got"** (the 6-seed crypto_sign core), #139 `boxFix`.

### Remaining (the build)
Run #466/#484 in the runner with a Frida API backed by the carved gp_key module
(readByteArray over carved bytes) + tweetnacl crypto_sign, to (a) extract the 6 seeds'
module offsets and (b) reproduce the 6-seed signature. Signing appears pure-JS
(tweetnacl), so libg may not be needed for the signature itself. Then rewrite
`tools/login-signsweep.js` for the 6-seed scheme and validate live.
