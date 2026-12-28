# Wildcat `challenge` — decoded behaviour and Node implementation spec

Offline analysis of `lib/resp/script.new.json` (sourceHash `0a2a3702d55996fcbcbdb29dd35799882cece0682421ed6963c727ec92a6f11b`, root fn609, 610 funcs, 1875 atoms), cross-checked against the real `libg.so` (`~/nh-work/apk-extract/lib/arm64-v8a/libg.so`, ARM64) and `~/brawl-stars-protocol`. No native-harness run. Two live TCP probes were made (see §7).

## 1. Bottom line

* `challenge` is **not a new message id and not a top-level hello field**. It is a **feature tag prepended to the existing `features` array inside the 10100 ClientHelloMessage `extra` JSON**:
  `{"features":["challenge","low_memory"|"high_memory"],"timestamp":<Date.now()>,"connection":"Keep-Alive","modificationIds":[...]}`
* The new server→client payload channel is the **existing 20108 KeepAliveServerMessage**: normally empty, but the script's `MessageManager::receiveMessage` hook parses any **non-empty** 20108 payload as JSON and dispatches tasks. New task action: **`executeCode`** with `scope` (odd integer required) and `code` (JS source string).
* The executed code runs as `new Function(code).call({ api: <ctx> })` where `<ctx>` = `{ bindings, libg, libc, send }`, and its result is sent back via `ctx.send(JSON.stringify(result))`.
* `send` builds and transmits **10321 AttributionEventMessage (v9)** through the game's own `MessageManager`: its **first of 9 string fields** is set to the JSON string; strings #2–#9 are empty; trailing bool byte is 0.
* So the new feature pair is: **announce `challenge` in ClientHello** → **server can push JSON tasks (including arbitrary `executeCode`) on 20108** → **client answers on 10321 (AttributionEventMessage, version 9, first string = result JSON)**.
* `resp` (24-byte ServerHello token response in Login) is unchanged; the Login hook (`apkSize ^ 4330295`) is unchanged.

## 2. ClientHello: what fn524 actually builds (verified by running it in the VM)

Old hello builder (old fn521): `features:[memoryClass]`.
New builder (new fn524, attached by fn528 `cl` to `ClientHelloMessage::encode`): `features:["challenge", memoryClass]` (`array_from 2`; `"challenge"` is pushed first, then `high_memory`/`low_memory`).

`memoryClass` rule in fn524: `h = FP.getMemory(); high_memory if (h < 1 || h > 3400) else low_memory`.

Executed `fn524` in `fast_vm_sym2.js` with mock FP/license/allocator; exact output (JSON key order included):

```
mem 2048 {"features":["challenge","low_memory"],"timestamp":1798399753090,"connection":"Keep-Alive","modificationIds":null}
mem 8192 {"features":["challenge","high_memory"],"timestamp":1798399753150,"connection":"Keep-Alive","modificationIds":null}
mods ["abc","def"] {"features":["challenge","low_memory"],"timestamp":1798399753153,"connection":"Keep-Alive","modificationIds":["abc","def"]}
```

Then fn524 writes: `license` bytes (622 B, from `FP.license`), `JSON.stringify(obj)` UTF-8, and a trailing NUL is part of the native `writeUtf8String`/extra format (the real native sample `hello-block701.bin` ends `...} \0`); length `v = license.byteLength + json.length + 1` is written to `someBytesLengthField@ClientHelloMessage`, pointer to `someBytesField@ClientHelloMessage`.

Current Node client (`utils/NullsLicense.js` `createHelloExtra` + `config.json`):
* `config.json` currently has `"helloFeatures":["low_memory","challenge"]` — **wrong order** vs the script. Fix to `["challenge", memoryClass]` (memoryClass chosen by the same `os.totalmem()` heuristic; both values are accepted by the old server, order should match the script).
* `modificationIds`: script **always inserts the key** (`JSON.stringify` only drops it if the value is `undefined`). Native sample with old script had `"modificationIds":[]`. Set `config.helloModificationIds = []` so the key is present as `[]` (or the real array from Wildcat `setLicense` if available). Current client omits the key unless `helloModificationIds` is set.
* Everything else in hello is unchanged: `[2,60,70,0,877]`, fingerprint hash `94289fa5...`, deviceType 2, appStore 2, optional byte array = license + JSON + NUL.
* Login hook fn525 unchanged: writes `apkSize ^ 4330295` into `someField@LoginMessage` (client already sends `loginSeed = 1364747685^... = 1364747686`-style value via LegacyLoginMessage). Login envelope `[0x18][resp 24][nonce 24][body]` unchanged; `resp` oracle identical old/new.

## 3. The 20108 receive hook (fn198 `Dn` → fn195 closure)

fn198 is called with `(bindings, libg, libc)` and builds `ctx = { bindings, libg, libc, send: fn194 }`, then installs:

```
Interceptor.attach(UGCBattles["MessageManager::receiveMessage"], fn195)
```

fn195 (per received message):
1. `v = args[1]` (the Message object pointer).
2. `type = (*(uint(*)())( *(void**)v + 5*ptrSize ))()` — virtual slot 5 = `getMessageType()`.
3. If `type != 20108` return.
4. Payload view: on ARM64 `b = v + 8`, string ptr `= *(char**)(b + 56)`, length `= *(u32*)(b + 24)`; on ARMv7 `+4 / +44 / +20`.
5. If length == 0 → return (normal empty KeepAliveServerMessage is ignored).
6. `C = JSON.parse(readUtf8String(ptr, len))`.
7. Call `Ka(ctx, api, C)` where `api` is the outer Frida api object (has `scheduleDelayed`).

So a challenge/task arrives as an ordinary encrypted **20108 KeepAliveServerMessage frame with non-empty payload = JSON**.

## 4. Task JSON grammar and `executeCode` semantics (fn188 `za`, fn193 `Ka`, fn191, fn187 `La`)

Top level must be a **single JSON object** (array → rejected/null).

`fn188 za(task)` normalizes one task:
* non-object / array / null → `null`
* `delay = Number.isInteger(task.delay) ? max(0, task.delay) : 0` (seconds; fn193 multiplies by 1000)
* `scope = Number.isInteger(task.scope) ? task.scope : 0`
* `action === "scheduleTasks"` and non-empty `tasks` array → `{delay, scope, action:"scheduleTasks", tasks}`
* `action` in `{"updateUIItem","removeUIItem"}` and integer `id` → UI task (fields `toml_id|tomlId`, integer x/y, animation, buttons[{binding, client_input_value}], texts[{binding,text}]; needs ≥1 of has_toml/has_xy/has_animation/has_buttons/has_texts)
* `action === "executeCode"` and `Object.hasOwn(task,"code")` → `{delay, scope, action:"executeCode", code: String(task.code)}`
* else `null`

`fn193 Ka(ctx, api, obj)`:
* queue starts `[[obj, 0]]`, `Map<timeMs, fns[]>`, processed counter, stops after 300 tasks.
* `scheduleTasks`: for each sub-task `queue.push([sub, baseTime + wrapper.delay*1000])`.
* otherwise bucket key `= baseTime + task.delay*1000`:
  * `removeUIItem` → push fn189
  * `updateUIItem` → push fn190
  * `executeCode` → **only if `La(task.scope)` is truthy**: fn187 returns `true` iff `(scope & 1) !== 0` (odd integer). Even scope or non-integer → task silently dropped.
    then push fn191 into the bucket.
* For each bucket `[time, fns]`: callback fn192 runs all fns; if `time > 0` it calls `api.scheduleDelayed(time, fn192)` else runs immediately.

`fn191` (executeCode worker, has try/catch):
```js
var result = new Function(task.code).call({ api: ctx }); // ctx = {bindings, libg, libc, send}
ctx.send(JSON.stringify(result));                         // send(string) only, if no throw
```
`this` inside the server-supplied code is `{ api: ctx }`. `ctx.bindings` is the Wildcat/Frida `$bindings`-derived object, `ctx.libg`/`ctx.libc` are Frida Module objects (`libg.so`, `libc.so`), `ctx.send` is fn194. If the code throws, nothing is sent (silent).

Example valid server frames:

```json
{"action":"executeCode","scope":1,"code":"return 1+2"}
```
```json
{"action":"scheduleTasks","delay":0,"tasks":[{"action":"executeCode","scope":3,"code":"return {ok:true}"}]}
```

## 5. The reply: fn194 `send(str)` and 10321 AttributionEventMessage

fn194 (ARM64; ARMv7 constants in parentheses):
1. `v = *(void**)(libg.base + 0x151c518)` (`19616276` = `0x12b5214` on ARMv7) — global MessageManager pointer. If `v == 0`: `console.log("messageManager is null: can't send"); return`.
2. `sendMsg = NativeFunction(*(void**)(*(void**)v + 3*ptrSize), "void", ["pointer","pointer"], abi)` — virtual slot 3 on MessageManager (sendMessage), called `sendMsg(v, msgPtr)`.
3. `ctor = NativeFunction(libg.base + 0x105e814, "void", ["pointer"], abi)` (`0xe58194` ARMv7) — confirmed in libg.so to be the constructor of the **10321 AttributionEventMessage** class (size 0x128 = 296 ARM64 / 0xf0 = 240 ARMv7; vtable 0x1438b60; `getMessageType` @0x105ebd0 returns `0x2851` = 10321; `getMessageVersion` @0x105ebd8 returns 9).
4. `msg = malloc(296/240); ctor(msg)`.
5. `makeStringInplace(msg + 0x90 /*144; ARMv7 +0x5c=92*/, str)` — sets string field 0 (first of 9, at +0x90) to `str`. All other fields stay empty; trailing bool at `+0x120` stays 0.
6. `sendMsg(v, msg)`.

`libg.so` encode (`@0x105e99c`): writes **9 strings in order** (field offsets 0x90,0xa0,0xb0,0xc0,0xd0,0xe0,0xf0,0x100,0x110), then **1 bool byte** (`@0x621874`, value 0). String encoding (`@0x621238`): `int32 BE length` + UTF-8 bytes; empty string = `00 00 00 00`; length ≥ 900001 → `-1`.

Wire frame from the Node client after login/crypto established:
```
header:  u16 BE 10321 | u24 BE payloadLen | u16 BE 9
payload: for s in [json, "", "", "", "", "", "", "", ""]: int32BE(len(s)) + utf8(s)
         then byte 0x00
```
Sent exactly like the client's other encrypted bound messages (`Messaging.send(10321, payload, 9)` → `Crypto/ModernCrypto.encrypt` secretBox with incremented sendNonce). The message header version must be **9**. If the 20108 challenge arrives before LoginOk, decrypting it through the client's `!established` path sets `sharedKey`/`established`, after which sending 10321 works (the Login already created `sendNonce`).

## 6. Concrete Node client changes

1. **Hello (`config.json` + `utils/NullsLicense.js`)**
   * `helloFeatures: ["challenge", "low_memory"]` or `["challenge","high_memory"]` (as first element `"challenge"`).
   * `helloModificationIds: []` so `modificationIds` key is present.
   * `createHelloExtra` already produces the exact key order `features,timestamp,connection,modificationIds` — keep it.
2. **20108 handling (`Messaging/Messaging.js`)**
   * `update()` already decrypts 20108 before the early return; remove/relax `if (type === 20108 || type === 49001) return;` so a **non-empty** 20108 payload reaches a handler (empty 20108 stays ignored/logged quieter).
   * Parse UTF-8 JSON; run a task handler equivalent to `fn193/188/191`:
     ```js
     on20108(payload) {
       if (!payload.length) return;
       const obj = JSON.parse(payload.toString('utf8'));
       const tasks = [];
       const norm = t => {
         if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
         const delay = Number.isInteger(t.delay) ? Math.max(0, t.delay) : 0;
         const scope = Number.isInteger(t.scope) ? t.scope : 0;
         if (t.action === 'scheduleTasks' && Array.isArray(t.tasks) && t.tasks.length)
           return { action: 'scheduleTasks', delay, scope, tasks: t.tasks };
         if (t.action === 'executeCode' && Object.prototype.hasOwnProperty.call(t, 'code'))
           return { action: 'executeCode', delay, scope, code: String(t.code) };
         return { action: t.action, delay, scope }; // UI actions ignored in Node
       };
       const top = norm(obj); if (!top) return;
       if (top.action === 'scheduleTasks') { for (const t of top.tasks) { const n = norm(t); if (n) tasks.push(n); } }
       else tasks.push(top);
       for (const task of tasks) {
         if (task.action !== 'executeCode') continue;
         if (!(task.scope & 1)) continue;              // fn187/La: odd scope only
         const ctx = {
           bindings: {}, libg: {}, libc: {},            // cannot emulate native Frida objects in Node
           send: (s) => this.sendAttributionEvent10321(s),
         };
         try {
           const result = new Function(task.code).call({ api: ctx });
           if (result !== undefined) ctx.send(JSON.stringify(result));
         } catch (e) { /* script swallows too; log */ }
       }
     }
     ```
   * `scheduleTasks`/`delay`: honour `delay*1000 + baseTime` ms with setTimeout if needed (for code tasks usually delay 0).
   * The executed code is server-chosen JS; `api.bindings`/`api.libg`/`api.libc` reference native Wildcat/Frida objects (`$bindings`, module pointers) that have no direct Node equivalent. If the server's challenge code touches them, capture the 20108 JSON first and stub only what it uses; pure-JS challenges work with empty stubs.
3. **10321 sender**
   ```js
   sendAttributionEvent10321(str) {
     const parts = [String(str), '', '', '', '', '', '', '', ''];
     const bufs = [];
     for (const p of parts) {
       const b = Buffer.from(p, 'utf8');
       const len = Buffer.alloc(4); len.writeInt32BE(b.length, 0);
       bufs.push(len, b);
     }
     bufs.push(Buffer.from([0]));
     this.send(10321, Buffer.concat(bufs), 9);
   }
   ```
   * Only send when 20108 contained an `executeCode` task; it is `AttributionEventMessage` v9 and must be encrypted with the established session (Messaging.send handles this).
   * Message-id constants for reference: `20108` is already implicitly handled in Messaging; `10321` needs no new inbound decoder.

## 7. Live probe results (2 attempts, no native harness)

Probe copy at `~/ch-work/probe` (client copy with `helloFeatures:["challenge","low_memory"]`, `helloModificationIds:[]`, plus a logging/responding 20108 handler). Both attempts got ServerHello then immediate `20103 LoginFailed` after Login, **with zero frames between 20100 and 20103 (no 20108 challenge was ever sent) and zero other frames**:

1. Fresh account (`hi=0,lo=0`, new deviceId `PRB7X2Q9KM`, name `Probe1`):
   `20103` decrypted 64 B: `error=11`, fingerprint/serverHost/patchingHost/updateHost/message all `-1` (null), plus constant 40-byte v70 tail `0000000000ffffffff000000000000000000000000ffffffff000000000100000000000000000000`.
2. Existing account `deepseek4` (`hi=0,lo=281241235`, passToken present): first reply `error=3` message "Your last account cannot be found ... New account will be created."; CLI auto-recreated guest and next Login returned **`error=11`** with the same 64-byte body.

So with the script's exact hello shape the server still rejects (same `error 11` as before); it does not reach any 20108 challenge exchange. Possible causes: IP/device/license flagged by the burst of prior rejected logins (7 fresh accounts were tried 23:56–00:00 before this probe), or the server rejects guest creation (`hi=lo=0`) for another reason, or it expects an additional field change not visible in script. The challenge transport below remains the only code-level mechanism the new script adds; capture server frames on a clean IP/account to see whether 20103 error 11 is replaced by LoginOk and/or a non-empty 20108 JSON. If LoginOk arrives first, the 20108 handler must stay armed after login (the 20108 hook is installed at script start and reacts any time).

## 8. Remaining unknowns / conditional notes

* Exact `code` payload the server sends on 20108 is server-side; the faithful implementation is the generic sandbox above (execute any `code` with `scope&1`, answer 10321 with `JSON.stringify(result)`).
* Whether the server strictly enforces `features[0]=="challenge"`, exact `modificationIds` presence, or forbids guest creation is unproven; the probe had exact hello and still got error 11.
* `api.bindings` in the real client is a Frida/Wildcat runtime object; Node can only stub it. If server challenge code calls into `api.bindings`/`api.libg`, the captured code must be inspected and equivalent JS provided.
* **Update 0.5.1 (28.12.2026):** `executeCode` now runs in `Messaging/challengeWorker.js` (`worker_threads` + `node:vm`, 1 s timeout, 48 MB heap) with `api = {bindings, libg, libc, send}`, Frida-like globals (`NativeFunction`, `NativePointer`, `NativeCallback`, `Memory`, `Module`, `Process`, `Interceptor`, `$bindings`, `$armv8_armv7`) and an ARM64 leaf-function emulator that reads real bytes from `data/libg.so`; escalated obfuscated challenges are covered by `tests/fixtures/challenge-20108-escalated.json`. Details and limits: [CHALLENGE-20108.md](CHALLENGE-20108.md) §6.

## 9. Evidence map (script funclets)

| New fn | Role | Key evidence |
|---|---|---|
| 524 | ClientHello::encode hook | builds `features:["challenge", memClass]`, JSON keys verified by VM run |
| 525 | LoginMessage::encode hook | `apkSize ^ 4330295` (unchanged) |
| 526 | libg+0x7b7d2c hook | 24-byte resp XOR (unchanged) |
| 187 `La` | scope check | `arg0 & 1` truthy |
| 188 `za` | task normalizer | adds `executeCode`+`scope`+`code` branch |
| 191 | code runner | `new Function(d.code).call({api:e}); e.send(JSON.stringify(result))` |
| 193 `Ka` | task queue/scheduler | `executeCode` → `La(scope)` → fn191, delay*1000 |
| 194 | `send(str)` | MessageManager global 0x151c518, vtable,+3; ctor 0x105e814 (AttributionEventMessage 10321); `makeStringInplace(+0x90, str)` |
| 195 | receiveMessage callback | type == 20108, payload ptr/len, JSON.parse → `Ka(ctx, api, C)` |
| 198 `Dn` | hook installer | `{bindings, libg, libc, send}`, attaches `UGCBattles["MessageManager::receiveMessage"]` |
| 607 `xl` / 608 `yl` | libwildcat release wrapper | finally calls `libwildcat.so!wildcat_release_blocking(err|NULL)` |

## 10. Повторная проверка 29.12.2026

`node Program.js script-check` и живой вход подтвердили: скрипт Wildcat не менялся
(`0a2a3702…`, stamp `0x63621cde`, маркер `071823e5`, 610 funcs / 1875 atoms) — это тот же
Dec-27 билд, resp/20108-логика без изменений, пересборка не требовалась. Эскалированные
`20108`-челленджи (`readU32`, `NativeFunction`, `$armv8_armv7`, обфусцированный `eval`)
генерируются сервером в JSON-пейлоаде независимо от скрипта. Детали:
[SCRIPT-CHECK-2026-12-29.md](SCRIPT-CHECK-2026-12-29.md).
