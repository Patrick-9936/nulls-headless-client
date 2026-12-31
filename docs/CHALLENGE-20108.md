# 20108 `executeCode` — bytecode reconstruction, server capability, and threat assessment

Offline analysis of the Dec-27 Wildcat script (`lib/resp/script.new.json`, sourceHash `0a2a3702d55996fcbcbdb29dd35799882cece0682421ed6963c727ec92a6f11b`, root `f609`, 610 funcs, 1875 atoms), the old script in `lib/resp/script.bin` (via the repo's `loadAsset()`), `libg.so`, `~/brawl-stars-protocol`, and the client implementation in `Messaging/Messaging.js`. No live server session was opened for this report. Existing `docs/CHALLENGE.md` / `docs/CHALLENGE-IDS.md` findings were cross-checked against the bytecode; this report adds the missing details and corrects one important client-side shape mismatch.

## 0. Bottom line

**What 20108 is.** `20108 KeepAliveServerMessage` is normally an empty keepalive. The Wildcat script hooks the game's native `MessageManager::receiveMessage` (`libg` binding `UGCBattles["MessageManager::receiveMessage"]`), checks virtual slot 5 (`getMessageType`) for `20108`, and **if and only if the payload length is non-zero**, parses the payload as UTF-8 JSON and passes the object to Wildcat's generic task scheduler (`fn193 Ka`). The Dec-27 script adds one new task action, `executeCode`: when `scope` is an odd integer, the client runs `new Function(task.code).call({ api: ctx })` in the script's JS environment, JSON-stringifies the return value, and sends it back as the **first of nine string fields** of **`10321 AttributionEventMessage` v9** through the game's own `MessageManager::sendMessage` (vtable slot 3). The other eight strings are empty and the trailing bool is `0`. In other words, 20108 is a **server→client task/JSON channel**, and `executeCode` turns it into a **server-chosen JS execution + result-exfiltration channel** over 10321.

**What the server can do.** `executeCode` accepts an arbitrary JS source string. In the real game that code runs in Wildcat's QuickJS/Frida-like environment and can use globals and objects such as `api.libg`, `api.libc` (Frida `Module` objects), `api.bindings` (the game bindings object created by `$bindings(libg.base)`), `Memory`, `Process`, `Interceptor`, `NativeFunction`, `$armv8_armv7`, etc. It can therefore inspect native modules, read/write memory, call exports, check for mods/cheat libraries, and return arbitrary JSON via `10321` string[0]. The captured samples are only `return A + B` with `scope: 1` — consistent with a liveness/execution canary or first-stage attestation probe — but the mechanism itself is a **generic remote execution/telemetry channel**, not limited to arithmetic. Nothing in the script reads or validates the returned result.

**What happens on silence.** Script-side: nothing. There is no timeout, retry, ban logic, or result check; an exception in server code is caught and silently produces no reply; even/non-integer `scope` or malformed JSON drops the task silently. Server-side: the absence or wrong value of the expected `10321` reply is observable to the server and is a strong signal that the client is not executing the real Wildcat environment. There is no evidence in the script of an automatic punishment flow; any kick/ban/flag would be server-side policy outside the script.

**Risk to the Node client.** High, for two separate reasons:

1. **Detection/authentication risk:** current `executeChallengeCode` runs `new Function(code)` directly in the Node process. Node globals (`process`, `require`, `Buffer`, `global`, `setTimeout`, `console`, etc.) are visible, while real QuickJS/Frida globals (`NativeFunction`, `Interceptor`, `Memory`, `Process`, `$bindings`, `FP`, `UGCBattles`) are missing; `api.libg`/`api.libc` are empty `{}` and `api.bindings` has the wrong shape (see §1.5). Any escalated challenge that checks these will throw or return a wrong value, and may flag the account. Worse, it is trivially detectable even without touching `api`: `typeof process` is `"object"` in Node vs absent in the real script VM.
2. **Host compromise / sandbox escape:** the current “sandbox” is not a sandbox. Server-supplied code in Node 24 can call `require('fs')` (or `process.getBuiltinModule(...)`) and read local files, accounts, license, environment, or alter the process; it can also hang the event loop (no timeout). The server is trusted today, but this is arbitrary remote code execution in the client host. Fix isolation before considering any escalation support.

---

## 1. Bytecode reconstruction

### 1.1 Who sends 10321 and what is in it

**`fn194` (`send`, the `send` property of the `ctx` API)** is the only sender. Its closure captures:

- `libg` (the real Frida `Module` for `libg.so`),
- `_prop` = `{ exceptions: "propagate" }` (the options object from `fn145 Ue`),
- `malloc` (`NativeFunction` built from `libc.getExportByName("malloc")`, declared `pointer(int)` with `exceptions: "propagate"`),
- `makeStringInplace` (`fn140` from `fn145 Ue`).

Disassembly summary (ARM64 constants; ARMv7 in parentheses):

1. `libg.base.add($armv8_armv7, 22136088 /* 0x151c518 */, 19616276 /* 0x12b5214 */).readPointer()` → global `MessageManager*` pointer.
2. If null: `console.log("messageManager is null: can't send")` and return.
3. Build `sendMsg = NativeFunction(*(*(void**)v + 3*pointerSize), "void", ["pointer","pointer"], options)` — **virtual slot 3** on `MessageManager`, called as `sendMsg(v, msgPtr)` (`MessageManager::sendMessage`).
4. Build constructor `NativeFunction(libg.base.add($armv8_armv7, 17164308 /* 0x105e814 */, 15040916 /* 0xe58194 */), "void", ["pointer"], options)` — the `10321 AttributionEventMessage` constructor (confirmed in `docs/CHALLENGE.md` from `libg.so`: size `0x128`/`0xf0`, vtable `0x1438b60`, `getMessageType` returns `0x2851`=10321, `getMessageVersion` returns 9).
5. `msg = malloc(296 /* ARM64 */ or 240 /* ARMv7 */)`; call `ctor(msg)`.
6. `makeStringInplace(msg + 144 /* 0x90 */ / 92 /* 0x5c */, arg0)` — sets **string field 0** to `Memory.allocUtf8String(arg0)`; it does **not** touch fields 1–8 or the trailing bool.
7. `sendMsg(v, msg)`.

**Result field.** In `fn191`, after `new Function(task.code).call({ api: ctx })`, the script calls:

```js
ctx.send(JSON.stringify(result));
```

So **string[0] is exactly `JSON.stringify(returnValue)`**: a bare JSON number (`"575"`, `"1613"`), a JSON object/array string, or `undefined` if the return value is `undefined` (then `makeStringInplace` receives `undefined` / `Memory.allocUtf8String` coerces it as QuickJS/JS-to-C-string; likely `"undefined"`). `fn191` sends unconditionally after a normal return; if the code throws, the catch block swallows it and **nothing is sent**.

**Other eight strings + bool.** `docs/CHALLENGE.md` verified libg's `10321` encoder writes nine strings in order at constructor offsets `0x90, 0xa0, 0xb0, 0xc0, 0xd0, 0xe0, 0xf0, 0x100, 0x110`, each as `int32 BE length + UTF-8 bytes` (empty = `00 00 00 00`), then one bool byte at `+0x120`. The script leaves strings 1–8 empty (constructor defaults) and the bool `0`. In the official protocol `10321` is `AttributionEventMessage` v9, a client→server marketing-attribution message; those eight slots are other attribution string parameters in the official client, not used by Wildcat's challenge path. There is no detailed schema in `~/brawl-stars-protocol` (only name/id/version/description and `fields: []`), and `docs/protocol-evidence.json` has no 10321 entry; the concrete layout above comes from `libg.so` (documented in `docs/CHALLENGE.md`) plus the constructor call in `f194`. `libg.so` strings also contain the official attribution UI strings (`"Attribution message builder"`, `"Attribution Message has been sent!"`, `"Initializing marketing SDKs and sending attribution message"`), confirming 10321 is normally marketing telemetry, repurposed here as a result backchannel.

**Captured reply bytes** (from `.runtime/challenge-log.jsonl`): `575` → `00000003 353735` + `00000000`×8 + `00` = 40 bytes; `1613` → 41 bytes. That matches nine length-prefixed strings plus bool 0.

### 1.2 `scope` and `executeCode` validation

`fn187 La(scope)` is 9 bytes and compiles to:

```
get_arg0; push_1; and; if_false8 @8; push_0; lnot; return; return_undef
```

It returns truthy **only when `(scope & 1) !== 0`**, i.e. odd integer. Even integers, `0`, negatives that are even, non-integers, strings, or missing `scope` are falsy and `fn193` drops the `executeCode` task silently.

`fn188 za(task)` normalizes one task:

- Non-object / array / null → `null`.
- `delay`: if `Number.isInteger(task.delay)`, `Math.max(0, task.delay)`, else `0`; units are **seconds** (`fn193` multiplies by `1000`).
- `scope`: if `Number.isInteger(task.scope)`, copy it, else `0`.
- `action === "scheduleTasks"` with non-empty array `tasks` → `{delay, scope, action, tasks}`.
- `action` in `{removeUIItem, updateUIItem}` and integer `id` → UI task (fields `toml_id`/`tomlId`, integer `x`/`y`, `animation`, `buttons[{binding, client_input_value}]`, `texts[{binding,text}]`; requires at least one component). These are handled by `fn189`/`fn190` and are pre-existing Wildcat UI task types, not part of the new `executeCode` feature.
- `action === "executeCode"` and `Object.hasOwn(task, "code")` → `{delay, scope, action:"executeCode", code: String(task.code)}`. If `code` is absent, returns `null`. Note it does **not** trim or parse the code; any string is accepted, including empty.

**Meaning of odd scope.** The only observable semantics in this script is the LSB gate: bit 0 of `scope` is the “execute” permission bit (odd = allowed, even = blocked); all other bits are ignored. Captured server samples all use `scope: 1`. The scope value is supplied by the server task (or inherited from a nested task's own field); it is not a client-side security boundary. `scheduleTasks` itself carries `scope` in its normalized object but `fn193` does not test it; only each nested `executeCode`'s own `scope` is tested.

### 1.3 Scheduler (`fn193 Ka`)

Disassembly semantics:

- Starts with `queue = [[topObject, 0]]`, `buckets = new Map()`, `processed = 0`, `baseTime`/task from destructuring `let [item, base] = ...`.
- Loops while `queue` non-empty:
  - `item = queue.shift()`; `norm = za(item)`; if null, skip without counting.
  - `processed++`; if `processed > 300`, stop processing.
  - If `norm.action === "scheduleTasks"`: for each `sub` of `norm.tasks`, `queue.push([sub, base + norm.delay * 1000])`. Subtasks are pushed **raw** (normalized only when popped) and their base time is the parent's base plus the parent's delay in ms. Nested `scheduleTasks` recursively accumulate delay.
  - Otherwise: key = `base + norm.delay * 1000`; bucket = `buckets.get(key) || []`; set bucket. Then:
    - `removeUIItem` → push `fn189`;
    - `updateUIItem` → push `fn190`;
    - `executeCode` → only if `La(norm.scope)` is truthy, push `fn191`.
- After the queue loop: for each `[time, fns]` in buckets, create callback `fn192` which runs every fn in `fns`; if `time > 0`, call `outerApi.scheduleDelayed(time, callback)`, else call `callback()` immediately.

So `delay` is integer seconds, non-negative, cumulative across nested `scheduleTasks`, and zero-delay tasks are batched and run after the queue is drained (still within the same `on20108` call). `scheduleDelayed` belongs to the outer Wildcat API (`fn185 Tn` result `.api`), not to the `ctx` passed to executed code. The Node implementation mirrors this closely (Map buckets, 300 cap, cumulative base, `setTimeout` for `time > 0`).

`fn191` itself (closure over current task and `ctx`):

```js
var result = new Function(task.code).call({ api: ctx });
ctx.send(JSON.stringify(result));
```

surrounded by a catch-all that returns `undefined` on any throw (including a throw from `ctor`/native send). Executed code receives no positional arguments; its `this` is `{ api: ctx }`. Because it is compiled with the VM's `new Function`, it runs in that VM's **global scope**, not the module's closure — in the real game that gives access to globals like `NativeFunction`, `Interceptor`, `Memory`, `Process`, `Module`, `$armv8_armv7`, `UGCBattles`, `FP`, `console`, `setTimeout`, etc. In Node, it runs in Node's global scope (the major problem; see §5).

### 1.4 What `api` / `bindings` / `libg` / `libc` really are

**Important correction:** the real `ctx` is created in `fn198 Dn` as:

```js
const ctx = { bindings: arg0, libg: arg1, libc: arg2, send: fn194 };
```

There is **no `ctx.bindings.send`, `ctx.bindings.libg`, or `ctx.bindings.libc` in the script**. The real properties are `this.api.send`, `this.api.libg`, `this.api.libc`, and `this.api.bindings`.

- **`libg`** (`arg1`) — real Frida `Module` object for `libg.so`, obtained in `fn605 gl` via `Process.getModuleByName("libg.so")` and passed through `fn588 hl` → handlers. Has Frida Module API: `.base`, `.name`, `.path`, `.findExportByName`, `.getExportByName`, `.enumerateExports`, etc. `fn194` uses `libg.base.add($armv8_armv7, offset, offset)` and `libg.findExportByName`/`fn198` uses `libc.getExportByName("malloc")`.
- **`libc`** (`arg2`) — real Frida `Module` object for `libc.so`, obtained via `Process.getModuleByName("libc.so")`. Used for `getExportByName("malloc")`, etc.
- **`bindings`** (`arg0`) — **not** a Frida Module; it is the result of `$bindings(libg.base)` (a Wildcat/Frida-runtime global binding builder) describing game native exports/objects keyed by string. The script uses keys such as `FP` (`FP.getMemory()`, `FP.license`, `FP["ClientHelloMessage::encode"]`, `FP["someBytesField@ClientHelloMessage"]`, etc.), `UGCBattles` (`"MessageManager::receiveMessage"`, `"ClientInputManager::addInput"`, …), `CommonUI`, `GameScreenExtension`, `MapContextMenuUI`, `GameChatUI`, `LogicString::LogicString`, `advancedUDPNetworking`, etc. `fn145 Ue` also reads `bindings.CommonUI` and `bindings.LogicString::LogicString` and builds native wrappers from them. It is a plain JS dictionary of native pointers/callable wrappers created by the runtime, not a Frida Module.
- **`send`** — `fn194` only; there is no `send` inside `bindings`.

How it is wired: `fn605 gl` (called from `fn606`) finds `libc.so`, sets up `__cxa_atexit` patch/fallback, finds `libg.so`, logs `"libg.so is available"` (`fn600`), and calls `fn588 hl(libg, libc, host, port)`. `fn588` calls `$bindings(libg.base)` and invokes each hook installer with `(bindings, libg, libc)`; one of them is `fn198 Dn`. `fn198` obtains helper `fn145 Ue(bindings, libg, libc)` (extracting `_prop` and `makeStringInplace`), calls `fn185 Tn(bindings, libg, libc)` to get the outer Wildcat `api` object, creates `ctx`, attaches `fn195` to `Interceptor.attach(UGCBattles["MessageManager::receiveMessage"], ...)`, registers `fn196` with outer `api.setButtonPressedHandler(...)`, and returns `{ revert, _allocated }`. So `libg`/`libc` are **real Frida modules**, `bindings` is a **game-bindings dictionary**, and `send` is the **native MessageManager sender**.

**Current Node mismatch:** `Messaging.js` does:

```js
const libg = {}; const libc = {};
const ctx = { bindings: { send, libg, libc }, libg, libc, send };
```

That makes `this.api.bindings.send/libg/libc` exist (real game: `undefined`) and makes `this.api.bindings` lack all real bindings keys. The unit test `tests/challenge-20108.test.js` currently relies on `this.api.bindings.send("b")`, which is **not** how the real script exposes `send`; it should use `this.api.send("b")`. `api.libg`/`api.libc` also lack `.base`, `.findExportByName`, `.getExportByName`, etc.

### 1.5 Receive hook (`fn195`) — exact offsets and conditions

`fn198` stores literal `20108` in a closure cell (`push_i16 20108`), and `fn195` does:

1. `v = args[1]` (Message pointer); `p = v.readPointer()`.
2. Call `NativeFunction(p + 5 * Process.pointerSize, "uint", []).readPointer()()` — virtual slot 5, `getMessageType()`.
3. Compare result with `20108`; if not equal, return.
4. Payload view: `b = p.add($armv8_armv7(8, 4))`; on ARM64 `ptr = *(b+56)`, `len = *(u32*)(b+24)`; on ARMv7 `ptr = *(b+44)`, `len = *(u32*)(b+20)` (matches `v+8` base / `+56`/`+24` ARM64, `v+4` base / `+44`/`+20` ARMv7).
5. If `len == 0` → return (ordinary empty 20108 keepalive ignored).
6. `C = JSON.parse(ptr.readUtf8String(len))`.
7. `fn193 Ka(ctx, outerApi, C)` — note argument order `(ctx, api, taskObject)`.
8. No return value is used; no result is read back from the hook.

`fn198` ignores the return of `Interceptor.attach` callback and returns a handle `{revert}`; there is no local state recording whether a task was answered, no timer, no retry.

### 1.6 Hello feature tag (context)

`fn524` (installed by `fn528` on `FP["ClientHelloMessage::encode"]`) builds:

```json
{"features":["challenge","low_memory"|"high_memory"],"timestamp":<Date.now()>,"connection":"Keep-Alive","modificationIds":<result of setLicense>}
```

`high_memory` when `FP.getMemory() < 1 || FP.getMemory() > 3400`, else `low_memory`. This is only feature advertisement; the actual new task is delivered later on 20108. `fn528` also calls `wildcat_js_request` with `{"type":"setLicense","clientData":...}` and parses `modificationIds` from the response. Current client `config.json` has `helloModificationIds` as a non-array string (`"[Ljava.lang.Object;@81bb60c"`); `NullsLicense.createHelloExtra` converts non-arrays to `[]`, which is at least type-correct, though not byte-identical to a real phone's UUID array. Server did not reject the `[]` variant in the HARNESS-COMPARE live tests.

---

## 2. What can the server send in `executeCode`? Classification

### 2.1 Capability

The server chooses the complete JS source string. In the real game, it executes in the Wildcat script's VM global scope with:

- `this.api.libg` / `this.api.libc` → Frida `Module` objects: `.base`, export enumeration/lookup, path/name; combined with global `Memory`/`NativeFunction`/`Interceptor` it can read/write arbitrary process memory, call native functions, inspect loaded modules, hook functions, and check for mods or cheat libraries.
- `this.api.bindings` → game bindings dictionary: `FP`, `UGCBattles`, `CommonUI`, etc.; can query native pointers/methods, license/memory values, UI/game objects.
- `this.api.send` → direct `10321` result channel (can be called multiple times from code).
- Globals: `NativeFunction`, `NativeCallback`, `Interceptor`, `Memory`, `Process`, `Module`, `$armv8_armv7`, `$bindings`, `FP`, `UGCBattles`, `console`, `setTimeout`, etc.
- `JSON.stringify(returnValue)` is sent automatically after return; if code throws, no reply is sent; if code calls `api.send` itself and returns something, multiple 10321 messages can be produced.

In Node today, the code instead has access to Node's global environment (`process`, `require`, `Buffer`, `global`, timers, etc.) plus the stub `api`; it has no real native memory/module access. So the *mechanism* is arbitrary server-controlled code in client; the current *implementation* can execute pure JS but fails any native/Frida probe.

### 2.2 What is it for? Evidence-based classification

There are three plausible purposes; the bytecode supports a **generic remote task/RPC backchannel with an attestation/liveness use case**, not a pure keepalive:

1. **Liveness / execution canary (confirmed by samples).** All captured samples are `scope: 1`, `action: "executeCode"`, `code: "return A + B"` (523+52, 689+924, 584+404, 37+675, 429+850). Correct JSON numbers are returned. This only proves that the challenge reached JS execution and 10321 works. It is not needed for keepalive (`10108` every 5 s and empty `20108` already do that); it is a deliberate challenge/response.
2. **Anti-cheat / attestation probe (plausible escalation path, no concrete probe code seen).** The feature is named `challenge`, the server chose an arbitrary code string, the result is returned over an official-looking `AttributionEventMessage`, and the script exposes `libg`/`libc`/`bindings` to the executed code. A server could send code that reads module hashes, scans memory/classes, checks for injected mods/hooks, or checks `Process`/`Interceptor` state and returns a JSON attestation. **No such code appears in the script or captures**; the script contains no fixed probe logic, only the generic executor. That is expected because server code is remote, not embedded in the script.
3. **Remote-admin/debug tool (mechanically possible).** Because code is arbitrary JS with native bridge access in the real game, the server could use it to query state or run one-off diagnostics on connected clients. The same primitives could also be used for benign remote maintenance; there is no evidence in the client script of a specific admin command set beyond the generic task actions.

Other 20108 actions observed in `fn188`: `scheduleTasks` (delayed nested tasks), `removeUIItem`, `updateUIItem` (inject/replace TOML UI clips with buttons/texts/positions/animations). Those existed as Wildcat UI-task machinery; the Dec-27 diff adds the atoms `scope`, `executeCode`, `code`, `send`, `bindings`, `libg`, `libc`, `messageManager is null: can't send`, plus function changes to `za`/`Ka`/`fn191`/`fn194`/`fn195`/`fn198` and hello `challenge`. There is no other action in the normalizer and no result verification anywhere.

---

## 3. If the client ignores 20108 or replies wrong

**Script-side evidence: none for punishment.**

- No timer or pending-challenge bookkeeping; `fn193` runs tasks from one JSON payload and returns. Nothing tracks unanswered `executeCode` tasks.
- No retry logic; no resend of 10321; no reading of any server ack.
- `fn191` catches all exceptions and simply returns without sending; `fn187`/`fn193` silently drop even/missing scope; `fn195` silently ignores empty payloads and returns on parse/field mismatch.
- Atom/string scan for `ban`, `timeout`, `kick`, `block`, `punish`, `flag`, `challenge` across all 1875 atoms and all function cpool strings found no challenge-timeout/ban logic. `challenge` occurs only in `fn524` (ClientHello feature string). The only relevant atoms are the new execution/send strings (`scope`, `executeCode`, `code`, `send`, `bindings`, `libg`, `libc`, `messageManager is null: can't send`) and pre-existing Wildcat UI task/scheduler strings (`scheduleDelayed`, `GameScreenExtension: task executed`, etc.).
- There is no numeric literal `10321` or `AttributionEventMessage` string in the script; the 10321 class is reached only through the libg constructor address/offset.

**Server-side (outside script):** the server knows it sent a task with expected result. If no `10321` arrives, or the wrong JSON arrives, it can distinguish an outdated/non-Wildcat/blocked client from a real game. In the captured log, challenges were sent at 20:41:29, 20:42:39, and 20:54:11 (roughly 70 s and 11.5 min apart) and each got a reply; that shows repeat challenges when answered, not what happens on silence. No kick/ban/flag message type is referenced by the script; any such response would be server-side policy using existing protocol messages (`20118`/`20119` ban-status or `20103` login fail) or account flags outside this script. Do not assume silence is safe purely because the script has no local punishment.

---

## 4. 10321 `AttributionEventMessage`: telemetry vs challenge, and whether the server can distinguish Node framing

### 4.1 Protocol role

- Official catalog (`~/brawl-stars-protocol/messages/client/AttributionEventMessage.json`): id 10321, client→server, version 9, description “attribution event (marketing)”, no published field schema (`fields: []`).
- `docs/protocol-evidence.json` has no 10321 record; `libg.so` strings confirm the normal app uses 10321 for marketing attribution (`"Attribution message builder"`, `"Attribution Message has been sent!"`, etc.).
- In the Wildcat challenge path, 10321 is used **only** as a reply channel: `fn194` constructs the official 10321 class via libg+`0x105e814`, sets string[0] to the result, leaves strings 1–8 empty and bool 0, and calls `MessageManager::sendMessage`. No periodic telemetry is sent through it by the script; normal game attribution events are separate from this script. A server could reuse the same message for arbitrary strings (e.g., call `this.api.send(anything)` from code), but the Wildcat path only emits function return values.

### 4.2 Framing comparison with our `sendAttributionEvent10321`

Real script (wire, payload):

```
9 × [int32 BE length + UTF-8 bytes]   // string[0]=result, strings 1..8 empty
+ 1 byte bool                         // 0
```

`Messaging.send(10321, payload, 9)` emits:

```
u16 BE 10321 | u24 BE payloadLen | u16 BE 9 | encrypted(payload)
```

Our measured payloads are byte-identical to the described libg encoder: e.g. `575` → `00000003 353735` + eight `00000000` + `00` = 40 bytes. The header type/version (10321/9) also match the native constructor's `getMessageType`/`getMessageVersion`; `MessageManager::sendMessage` derives those from the object, so the real game uses the same header version, and normal session encryption/nonce handling is the same path our client uses for all other bound messages. **At the message-framing layer, the server cannot distinguish our 10321 from the real script's** (assuming the same encrypted session and correct nonce sequence, which live samples confirm).

Possible non-framing differences / caveats:

- `fn194` passes `JSON.stringify(result)` to `makeStringInplace`; our client does `String(str)` (and always sends even for `undefined`). For ordinary JSON values these are identical; if `result` is `undefined` or contains a value whose `JSON.stringify` is not a string, real behavior may differ (likely QuickJS `Memory.allocUtf8String` coerces `undefined` to `"undefined"`, or throws and suppresses the reply). Captured challenges return numbers, so this has not mattered.
- Real `MessageManager::sendMessage` runs inside the game's receiver hook synchronously; our `send` runs synchronously while handling the decrypted 20108 in `onPacket`/`on20108`. On the wire, both produce an immediately-next client frame; no framing marker identifies Node.
- Real client may also have normal game traffic/attribution events on the same session; our headless client does not. That is a behavioral fingerprint outside 10321 framing, not a difference in the 10321 message itself.
- The far larger distinguisher is not 10321 at all: it is **whether the server-chosen code behaves like the real QuickJS/Frida environment** (see §5).

---

## 5. Threat assessment and recommendations

### 5.1 Can the server detect our Node implementation?

**Yes, easily, if it escalates beyond arithmetic.** Concrete probes the server could send (any of these is valid JS under the real script):

| Probe example | Real game / Wildcat | Current Node client |
|---|---|---|
| `return typeof process` | `"undefined"` in QuickJS (no Node process global) | `"object"` |
| `return typeof NativeFunction + ',' + typeof Interceptor + ',' + typeof Memory + ',' + typeof Process` | all `"function"`/`"object"` | mostly `"undefined"` |
| `return typeof this.api.libg` | `"object"` with `.base`, exports | `"object"` but `{}`; `.base` is `undefined` |
| `return this.api.libg.base` / `.findExportByName("malloc")` | numeric pointer / export address | `undefined` / throws → **no reply** |
| `return this.api.libc.getExportByName("malloc")` | numeric address | throws → no reply |
| `return typeof this.api.bindings.FP` / `Object.keys(this.api.bindings)` | object with game bindings | `undefined` / `["send","libg","libc"]` (wrong shape!) |
| `return typeof this.api.bindings.send` | `"undefined"` | `"function"` (our extra property is itself a tell) |
| read memory: `Memory.readU32(this.api.libg.base + 0x...)` / hash bytes | real libg.so memory | `Memory` undefined → throws |
| `this.api.bindings.FP.getMemory()` / `license` | real FP values | throws |
| `return Object.keys(globalThis)` | QuickJS/Wildcat globals | Node globals (`process`, `Buffer`, `setTimeout`, etc.) |
| infinite loop / slow code | blocks game thread similarly, but server expects its own result/timing | blocks Node event loop (no timeout) |

Even a simple “what globals exist?” probe returns a different JSON shape, and a probe that touches `api.libg.base`/`api.bindings.FP` produces either a wrong value or **no reply at all** (because our catch suppresses the error), which is itself a strong signal versus a real game that would return a value.

There is also a **host-safety threat** independent of server detection: Node's `new Function(code)` in the current handler has `process` and `require` available (verified on this Node v24: `new Function('return require("fs").existsSync("/etc/hosts")')()` returns `true`). A malicious or compromised server (or injected task) could read `accounts/*`, `client-license.bin`, environment, source files, or invoke `child_process`/network and exfiltrate the result over 10321 string[0]. It can also crash or hang the client. This must be treated as untrusted remote code.

### 5.2 What would look authentic at the next escalation level

If the server starts sending native/attestation probes, pure-JS execution will not suffice. A faithful environment would need, at minimum:

1. **QuickJS-like isolated global scope** (not Node's): no `process`, `require`, `Buffer`, `module`, `global`, `__dirname`; only JS built-ins + Wildcat/Frida-like globals expected by the script (`NativeFunction`, `NativeCallback`, `Interceptor`, `Memory`, `Process`, `Module`, `$armv8_armv7`, `$bindings`, `FP`, `UGCBattles`, `console`, `setTimeout`/`setInterval`).
2. **`api.libg` / `api.libc` Frida Module emulation** with `.name` (`libg.so`/`libc.so`), `.path`, `.base`, `.size`, `.findExportByName`, `.getExportByName`, `.enumerateExports`, `.enumerateSymbols`. To answer memory probes, you would need a synthetic memory image with real ELF contents (at least `data/libg.so`, and a matching libc) mapped at plausible/stable base addresses, plus `Memory` read/write/scan/alloc/protect/patchCode semantics returning real bytes. Server could ask for hashes of code/data at relative offsets, which requires the exact libg build and correct address translation; absolute ASLR bases would need plausible random-but-consistent values.
3. **`api.bindings` shaped like `$bindings(libg.base)`**: `FP` (`getMemory()`, `license`, field offset keys), `UGCBattles` (`"MessageManager::receiveMessage"`, etc.), `CommonUI`, `GameScreenExtension`, `MapContextMenuUI`, `GameChatUI`, `LogicString::LogicString`, etc., with plausible pointer/function objects. **Remove the current `send/libg/libc` properties from `bindings`** and fix the test to call `this.api.send(...)`.
4. **`Memory` / `Process` / `Interceptor` / `NativeFunction` / `NativeCallback` / `Module` stubs** with Frida semantics (`Process.arch`, `pointerSize`, `getModuleByName`, `findModuleByName`, `enumerateModules`; `Memory.alloc`, `allocUtf8String`, `readU32`/`readPointer`/`writeU32`/`writePointer`/`protect`/`patchCode`/`scan`; `Interceptor.attach` returning a handle with `.detach()`; `NativeFunction`/`NativeCallback` wrappers). This is a substantial emulation layer; for real memory attestation, only running inside the actual game/process gives full authenticity.
5. **Behavioral fidelity:** `this` is exactly `{api:{bindings,libg,libc,send}}`; `scope & 1` gate; 300-task cap; delay seconds/cumulative scheduling; throw => silent; string[0] = JSON.stringify(result); 9 strings + bool 0; reply via 10321 v9. Keep `scheduleTasks` and (optionally) UI actions only if you want to mimic the full task channel.

Because full native attestation cannot be perfectly faked without a real device/game, assume that if the server deliberately moves from arithmetic to memory/module probes, a Node-only client will be distinguishable unless you invest in the emulation above or run a real game instance.

### 5.3 Concrete recommendations

**Priority 0 — isolate execution (security):**

- Do **not** execute server code with `new Function` in the Node main process. Run it in a fresh `node:worker_threads` worker or at least a separate `vm` context with a short timeout (e.g. 200–1000 ms) and no host globals/`require`/`process`/`fs`/`net`. If using `vm` in-process, remember a leaked host function can escape via `.constructor.constructor`; keep the context free of host objects or run in a disposable child/worker and terminate on timeout. Never pass Node objects into server code except a deliberately narrow `send` bridge.
- Preserve the real API surface: top-level `api.send`, `api.libg`, `api.libc`, and a separate `api.bindings` game-binding object. Remove `bindings.send/libg/libc`. Update `tests/challenge-20108.test.js` accordingly and add a test that server code cannot see `process`/`require`.
- Cap code size/task count, timeout each execution, and catch exceptions without crashing the client (current catch is fine, but add timeout/termination).

**Priority 1 — protocol fidelity / logging:**

- Keep the 10321 encoding exactly as is (9 strings + bool 0, version 9, encrypted via session). Add a regression test for bytes/lengths and for nested `scheduleTasks`/scope behavior.
- Align the reply condition with the script: for normal return reply once with `JSON.stringify(result)`; consider skipping the reply if `JSON.stringify` returns non-string (currently `undefined` is coerced to `"undefined"`); manual `this.api.send()` calls inside code produce additional messages, as in the real script.
- Log every 20108 task raw and parsed, including `action`, `scope`, `delay`, `tasks` nesting, full `code`, return value/error, execution duration, and the exact 10321 payload hex. Rotate/limit `.runtime/challenge-log.jsonl` (it currently grows unbounded) and keep timestamps to correlate with server behavior/account flags.
- Add alerting/static heuristics for non-trivial code: references to `api.libg`, `api.libc`, `api.bindings`, `Process`, `Memory`, `Interceptor`, `NativeFunction`, `read*`, `write*`, `hash`, `scan`, `process`, `require`, `fs`, `child_process`; any `scope` other than 1; `scheduleTasks` nesting; repeated challenges or challenges that do not return an expected numeric result. Treat these as escalation indicators, not just logs.
- Monitor `20108` arrival cadence relative to login/keepalive and correlate with `20103`/`20118`/`20119` or account bans to learn the server's silence policy.

**Priority 2 — if escalation is observed:**

- Before implementing full fake memory, decide whether the marginal benefit is worth the complexity and risk: server probes that hash real `libg.so` memory or check loaded modules/interceptors cannot be answered authentically from Node without running the real binary layout. A minimal fake that returns wrong/empty values is worse than an honest, logged non-reply for detecting *when* the server starts enforcing attestation. Capture the exact probe code first, then implement only the needed Frida/Module/bindings surface (and if hashes are requested, load the matching `data/libg.so` ELF to answer static-region reads).
- Review hello authenticity separately: `features` must be `["challenge", memoryClass]` (script order) and `modificationIds` should be an array (`[]` or real UUIDs), not the current config string artifact; avoid sending an array containing the `Object[]` toString.

---

## Appendix A — Evidence map (new script function IDs, PC references)

| Fn | Name / role | Key evidence |
|---|---|---|
| 524 | ClientHello::encode hook | PC 38 pushes atom `challenge`; `features` array `[challenge, high_memory|low_memory]`; `modificationIds` from `fn528`; JSON keys order `features,timestamp,connection,modificationIds` |
| 145 `Ue` | helper factory | returns `{_prop:{exceptions:"propagate"}, makeStringInplace, ...}`; builds `malloc`/`free` NativeFunctions; used by `fn198`/`fn194` |
| 185 `Tn` | outer Wildcat API factory | patches code, returns `{api, revert, _allocated}`; `fn198` registers button handler on `.api` |
| 187 `La` | scope gate | PC 0–8: `get_arg0; push_1; and; if_false8 @8; push_0; lnot; return; return_undef` → odd only |
| 188 `za` | task normalizer | PC 47–157 delay/scope; 159–234 scheduleTasks; 235–993 UI actions; 994–1066 executeCode requires own `code`, copies `action`/`code` |
| 191 | executeCode worker | `new Function(task.code).call({api: ctx})`; `ctx.send(JSON.stringify(result))`; catch swallows; no send on throw |
| 193 `Ka` | scheduler | queue `[[obj,0]]`; 300 cap; scheduleTasks pushes raw sub with `base + delay*1000`; Map buckets per time; executeCode → `La(scope)` → f191; time>0 → `outerApi.scheduleDelayed(time, cb)` else immediate |
| 194 | `send(str)` | MessageManager global at libg+`0x151c518`/`0x12b5214`; vtable slot 3; ctor at `+0x105e814`/`+0xe58194`; `malloc(296/240)`; `makeStringInplace(msg+0x90/0x5c, str)`; `sendMsg(v,msg)` |
| 195 | receiveMessage callback | vtable slot 5 type compare `20108`; payload ptr/len at ARM64 `v+8+56`/`v+8+24`, ARMv7 `v+4+44`/`v+4+20`; len==0 return; JSON.parse → `Ka(ctx, outerApi, C)` |
| 198 `Dn` | hook installer | builds `ctx={bindings,libg,libc,send}`; Interceptor attach on `UGCBattles["MessageManager::receiveMessage"]`; returns `{revert,_allocated}` |
| 588 `hl` / 600 / 605 `gl` | Wildcat runtime setup | `Process.getModuleByName("libg.so"/"libc.so")`; `$bindings(libg.base)`; invokes hook installers incl. `Dn`; logs `libg.so is available` |
| 607/608 | release wrapper | libwildcat `wildcat_release_blocking` on exit/catch |

## Appendix B — Captured 20108 samples and observed replies

From `.runtime/challenge-log.jsonl` (UTC timestamps):

| Time | Server payload | Reply string[0] | Reply payload length |
|---|---|---|---:|
| 2026-12-27T20:41:29.607Z | `{"code":"return 523 + 52","scope":1,"action":"executeCode"}` | `575` | 40 B |
| 2026-12-27T20:42:39.140Z | `{"code":"return 689 + 924","scope":1,"action":"executeCode"}` | `1613` | 41 B |
| 2026-12-27T20:54:11.261Z | `{"code":"return 584 + 404","scope":1,"action":"executeCode"}` | `988` | 40 B |

Live probes recorded in `docs/HARNESS-COMPARE.md`: `return 37 + 675` → `712`, `return 429 + 850` → `1279`; both got one `recv20108` and one `send10321`. All replies match the `9 strings + bool` format; no server acknowledgement or follow-up protocol field appears in captures beyond subsequent independent 20108 tasks.

## Appendix C — Offline checks performed

- Parsed `lib/resp/script.new.json` (`version 2`, 610 funcs, 1875 atoms, 1875 + builtin atom table, root 609) and disassembled all functions cited above from raw bytecode using the embedded `opc` table.
- Compared old asset (`lib/resp/script.bin`, sourceHash `7f079345…`, 607 funcs) via `lib/resp/asset.js` `loadAsset()`: old `Dn` was fn195; new adds `Ka`/`executeCode`/`send` atoms and functions 194/195/198/191; no challenge-timeout/ban logic in either.
- Cross-checked `libg.so` strings for attribution-message context (`data/libg.so`), `~/brawl-stars-protocol/messages/client/AttributionEventMessage.json`, and `docs/protocol-evidence.json`.
- No native harness was executed and no live server login was attempted for this report.

---

## 6. Реализация в клиенте (0.5.0–0.5.1, 28.12.2026)

Разделы 1–5 выше описывают состояние до 0.5.0; они оставлены как разбор угроз. Сейчас
`20108 executeCode` выполняется в `Messaging/challengeWorker.js` — отдельном
`worker_threads` + `node:vm` контексте:

- **Изоляция.** В контексте нет `require`, `process`, `Buffer`, `module`, `global`,
  `WebAssembly`, `Atomics`, `SharedArrayBuffer`; `console` — инертный локальный объект.
  Таймаут `vm` 1000 мс, жёсткое убийство воркера через ~2000 мс, лимиты кучи 48 МБ /
  young 8 МБ / code range 16 МБ. Каждый вызов — новый воркер, сеть из него недоступна.
- **Форма `api`.** `this.api = { bindings, libg, libc, send }` (без `bindings.send`);
  `api.send(str)` кладёт строку в `__outbox`, после возврата каждая строка уходит
  отдельным `10321 AttributionEventMessage` v9 (9 строк + bool 0). Если код бросил
  исключение, ответ не отправляется; таймаут тоже не даёт `10321`.
- **Frida-совместимые глобалы.** `Process` (`arch: 'arm64'`, `pointerSize: 8`,
  `getModuleByName`, `findModuleByName`, `enumerateModules`), `Module`, `Memory`
  (`alloc/allocUtf8String/read/write/protect/patchCode/scan`), `NativePointer`,
  `NativeCallback`, `Interceptor`, `$bindings()`, `$armv8_armv7(a, b)` — всегда
  выбирается ARM64-ветка `a`, потому что эмулируется образ ARM64 `libg.so`.
- **`api.libg` / `api.libc`.** `libg` — модуль `libg.so` с базой `0x70000000`,
  `libc` — `0x74000000`. Числовые ридеры `base.readU8/readU16/readU32/readS32/
  readU64/readPointer/readUtf8String/readByteArray` читают реальные байты
  `data/libg.so` (границы `LIBG_SIZE = 0x1570000`, максимум 4096 байт на строку/массив).
- **`NativeFunction`.** Мини-эмулятор ARM64 leaf-функций по инструкциям из `libg.so`:
  MOVZ/MOVN/MOVK, ADD/SUB (imm и shifted register), logical shifted register, MADD/MSUB,
  RET/hints. Например, `libg+0xbc050c` (`mov w0, #0x2774 ; ret`) возвращает `10100`
  независимо от аргументов; неизвестный адрес — `0`. Строки, указатели и `double`
  поддерживаются на уровне конвертации типов `int/uint/int64/pointer/void/double/float`.
- **Эскалация.** Обфусцированные `eval`-челленджи, где код сравнивает результаты
  `eval(...)`, читает `this.api.libg.base.readU32()` (ELF-магия `0x464c457f`) и вызывает
  `new NativeFunction(libg.base.add(0xbc050c), 'int', ['int','int'])(...)`, отвечаются
  корректно. Живые фикстуры и ожидаемые ответы — `tests/fixtures/challenge-20108-escalated.json`
  (16:34:29 → `63487`, 16:34:32 → `24586`); тест — `tests/challenge-20108.test.js`.
- **Логи и алерт.** Каждый `20108` пишется в `.runtime/challenge-log.jsonl`
  (`recv20108`, `execOk`/`execError`/`timeout`, `send10321`). Любой не-арифметический код
  помечается `suspiciousCode` и выводит `[challenge] NON-ARITHMETIC CODE:` через
  `Debugger.warn`, но всё равно исполняется в песочнице.
- **Ограничения.** `data/libg.so` — локальный исследовательский артефакт, в git и релиз не
  входит; без него ридеры возвращают нули (неизвестный `NativeFunction` → 0). Эмулятор
  не покрывает ветвления/циклы/вызовы памяти и полный набор инструкций AArch64; для
  реальных аттестационных проб, хеширующих `libg.so`, ответы всё ещё будут неполными.
  Юнит-тесты используют синтетическую разреженную заглушку `libg.so` (ELF-магия + две
  инструкции по `0xbc050c`) через `config.libgPath`; это позволяет CI проходить без
  локального 22-мегабайтного файла.


---

## 7. Причина петли 20108 в 0.6.0 и исправление (31.12.2026)

Issue #18 (`0.6.0: infinite 20108 challenge loop after LoginOk/Home`) воспроизведён по
живому логу `nulls-057/.runtime/challenge-log.jsonl`: payload `len=1438` в
`2026-12-30T14:22:57.694Z` — обычный обфусцированный `executeCode` (`scope:1`), который
читает `this.api.libg.base.add($armv8_armv7(off, off)).readU32()` и вызывает
`new NativeFunction(...)`. Скрипт Wildcat не менялся: sourceHash `0a2a3702…`
(`lib/resp/script.bin`) тот же, что проверен в `docs/SCRIPT-CHECK-2026-12-31.md`.

**Причина — неверная эмуляция памяти `libg.so` в воркере, а не формат 10321.**

1. Воркер читал `data/libg.so` по смещению файла, равному RVA. Но у ELF `libg.so`
   PT_LOAD-сегменты после первого не identity-mapped (`p_offset != p_vaddr`: сдвиги
   `0x4000`/`0x8000`), поэтому, например, `libg+0x1521364` возвращал байты кодовой
   страницы `0x8a9ea45d` вместо значения `.bss` `15`. В результате адрес
   `NativeFunction` и итоговое значение были неверными: клиент отправил `310878304`
   вместо ожидаемого `14146` (проверено по трём runtime-дампам v70.877 с разными PID).
2. Часть значений по этим адресам — runtime-инициализированный `.bss` (в файле нули).
   Сервер читает детерминированные small-int глобалы: все 500 различных offset'ов из
   541 пойманного челленджа совпали во всех трёх дампах.
3. Ответы также опаздывали: старый код поднимал новый `Worker` на каждый `20108`
   (медиана ~394 мс, до 6 с), а сервер повторяет челлендж уже через ~25–200 мс и
   отклоняет/шлёт новый; сложные коды упирались в `vm timeout 1000ms` / hard kill
   2000 мс и вообще не получали `10321`.

**Что исправлено.**

- `challengeWorker.js`: загрузка ELF один раз, трансляция RVA через `PT_LOAD`
  (`p_offset/p_vaddr`), fallback identity для синтетической тестовой заглушки;
  поверх `.bss` накладывается разреженный оверлей `data/libg-bss.bin.gz` (5017
  ненулевых u32, стабильных между тремя runtime-дампами v70.877). `readByteArray`
  указателя теперь читает и байты `libg`, а не только scratch-память.
- `Messaging.js` + `challengeWorker.js`: один общий persistent-воркер на процесс
  (`sharedChallengeWorkers`, ключ — пути `libg`/`.bss`), прогревается в конструкторе
  `Messaging`, в простое `unref()`; на каждый вызов создаётся свежий `node:vm` контекст
  (изоляция и лимиты сохранены). `close()` отменяет только pending своего соединения и
  не убивает общий воркер; при hard-timeout (2 с) воркер уничтожается, его очередь
  отклоняется, следующий челлендж поднимает новый. `libg.so` не копируется в heap
  воркера (~22 МБ на воркер): ленивый reader держит один fd, транслирует RVA через
  `PT_LOAD`, кеширует прочитанные диапазоны и накладывает `.bss`-оверлей. Замер на
  60 клиентах: ~64–134 МБ RSS и 8 потоков вместо >1 ГБ и 60+ воркеров.
- Тест-регрессия: `tests/fixtures/challenge-20108-1438.json` →
  `tests/challenge-20108.test.js` проверяет ответ `14146` и тёплый ответ < 500 мс
  (10/10). `docs/scripts/fieldb-analyze.js` принимает блоки лицензии до 8192 байт
  (новые блоки 1295 Б).

**Результаты.** Прогон всех 541 `recv20108` из живого лога через новый воркер:
541 `execOk`, 0 timeout/execError; время ответа min 10 мс, медиана 19 мс, p95 63 мс,
max 222 мс (было 230–6332 мс и 16 таймаутов). `tests/challenge-20108.test.js`: 10/10.

**Ограничения.** Оверлей привязан к `libg.so` v70.877; значения, зависящие от
конкретной сессии/кучи, в него не входят. Эмулятор `NativeFunction` поддерживает
арифметику, ветвления/вызовы, литералы и базовые загрузки/сохранения (см. §8), но не
весь AArch64 (SIMD/системные/bitfield-инструкции диагностируются и дают 0). Если
сервер перейдёт к аттестации с хешированием памяти/проверкой загруженных модулей,
полного соответствия всё ещё не будет.

---

## 8. Хардненинг после ревью issue #18 (31.12.2026, релиз 0.6.2)

- **FD.** Воркер не держит долгоживущий `fd`: `readFileBytes` делает
  `openSync`/`readSync`/`closeSync` (закрытие в `finally`) на каждый промах кеша,
  кеш до 4096 диапазонов. `worker_threads` делят таблицу fd процесса, поэтому
  `terminate()` при hard-timeout (когда `close()` в воркере не выполняется) больше
  не оставляет утечек. Warm-ответ на `len=1438` — ~13–15 мс.
- **Защита `.bss`-оверлея.** `data/libg-bss.json` (`format: nulls-libg-bss-v1`)
  хранит `libgVersion: 70.877`, `libgSha256`
  `239ff0cbdfb5a9003fdbe7c379f0eb2c9ec16bd4f32677ad61f18222fac7dda7`,
  `libgSize: 22401968`, `overlaySha256`
  `fe65821420bd00532fa282e6a17992a48ac228c5f891ce1ec9e67a1cf2ed20fd`,
  `overlayRawBytes: 40136`, `entryCount: 5017`. Сам `data/libg-bss.bin.gz` не
  изменён: gzip от последовательности пар `LE u32 RVA + LE u32 value` (8 байт на
  запись, только ненулевые слова). При несовпадении sha256/размера `libg.so`, формата
  метаданных, sha256/размера/числа записей оверлея оверлей **не применяется**;
  воркер шлёт `type: 'warning'` → `Debugger.warn('[challenge] [bss-overlay] disabled: ...')`
  и запись `workerWarning` в `.runtime/challenge-log.jsonl`, чтение продолжается по
  файлу без оверлея. Для нового APK нужно снять новый runtime-дамп `.bss` и обновить
  `libg-bss.bin.gz` + `libg-bss.json`.
- **`NativeFunction`.** Поддерживаются: MOVZ/MOVN/MOVK, ADD/SUB (imm/shifted, S-флаги),
  logical shifted (включая ANDS), MADD/MSUB, ветвления `b/bl/b.cond/cbz/cbnz/tbz/tbnz`,
  `ret/br/blr`, PC-relative `ldr literal`/`adr/adrp`, `ldr/str` (unsigned imm и
  unscaled/pre/post), `ldp/stp` (integer), hints. Ограничения: 4096 шагов, глубина
  вызовов 16, нет SIMD/системных/bitfield-инструкций. На неподдерживаемой инструкции
  эмулятор шлёт `[challenge] [native] unsupported-instruction at libg+0x... opcode 0x...`
  (или `call-depth-exceeded`/`step-budget-exceeded`/`pc-out-of-range`) в `Debugger.warn`
  и `workerWarning`, возвращает детерминированный `0` — песочница и таймауты не меняются.
- **Тесты.** `tests/challenge-20108.test.js` — 10/10 без изменений;
  `tests/challenge-20108-hardening.test.js` — 3/3 (25 hard-timeout + close-циклы без
  роста `/proc/self/fd`; отключение оверлея при чужом sha256 и контрольный ответ `15`
  при совпадающем; ветвления/литералы/ADRP/диагностика опкода).
