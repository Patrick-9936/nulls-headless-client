# Wildcat `challenge` — protocol ID audit (offline)

Scope: protocol catalog `~/brawl-stars-protocol` (cloned `Patrick-9936/brawl-stars-protocol`, commit `d2b8016`) and `/storage/emulated/0/nulls-tools/client` (`Messaging/`, `docs/`, `lib/Decode.js`, `PacketsDumps/`, `data/libg.so`, `lib/resp/script.new.json`). No live server calls or native harness runs were made for this report.

## Bottom line

- The new script does **not** introduce a new numeric message id. It adds one string, `challenge`, to the `features` array inside the existing **10100 ClientHelloMessage** `extra` JSON.
- The only message id literal anywhere in the entire script (all 610 functions, bytecode + cpool) is **20108** in `Dn` (`MessageManager::receiveMessage` hook) — already present in the previous script. It is **20108 KeepAliveServerMessage**, normally empty, but the script parses a non-empty payload as JSON and runs action handlers.
- The 24-byte challenge/response itself is still carried by the existing handshake: **20100 ServerHelloMessage** carries the 24-byte token; the response is the 24-byte Wildcat oracle output placed in the **10101 LoginMessage** encrypted envelope (`[0x18][resp 24][nonce 24][body]`) and also computed natively by the hooked `libg+0x7b7d2c` function (`ca`/`oa` XOR), unchanged from the old script.
- **10103 LoginFailedMessage error=11** is the rejection we receive; no challenge field is defined in its 6-field schema, but the decoder preserves an undecoded `remaining` tail. **10104 LoginOkMessage** is success.
- `10112 AuthenticationCheckMessage` (client→server, v1, name/description only, no schema, never referenced) is the only name-level challenge-like message in 10100–10200, but there is zero wire/script evidence for it.

## 1. Protocol catalog in the two ranges

`~/brawl-stars-protocol/messages/index.json`: 487 messages total (262 client→server, 225 server→client), merged from community sources; most have only id/name/version/description, 75 have schemas. Names matching `challenge|verify|attest|script|scope|execute|code|check|auth|integrity|token` in the target ranges are marked **candidate** below.

### Client→server 10100–10200 (24 catalogued)

| ID | Name | Ver | Schema | Notes |
|---:|---|---:|---|---|
| 10100 | ClientHelloMessage | 0 | yes (9 fields) | **Hello/feature carrier.** `extra` = 622-byte license + NUL-terminated JSON; new script puts `"challenge"` here. |
| 10101 | LoginMessage | 10 | yes (35 fields) | **Login/challenge-response carrier.** Envelope contains 24-byte `resp` + nonce + body; body has `loginSeed` and `+0x178` integrity string. |
| 10102 | LoginUsingSessionMessage | — | no | Login by session; not used by v70 flow. |
| 10103 | CreateAccountMessage | — | no | Guest creation. |
| 10107 | ClientCapabilitiesMessage | — | no | **Candidate (name only):** capability negotiation could in theory carry challenge flags, but no schema/code and script never uses it. |
| 10108 | KeepAliveMessage | 1 | empty | Client sends every 5 s after login. |
| 10109 | UdpCheckConnectionMessage | — | no | UDP connectivity check. |
| 10110 | AnalyticEventMessage | 9 | no | Analytics. |
| 10111 | AccountIdentifiersMessage | 1 | no | Account ids. |
| 10112 | AuthenticationCheckMessage | 1 | no | **Strongest name-only candidate in range** ("authentication check"). No schema, no references in script or client. Speculative only. |
| 10113 | SetDeviceTokenMessage | — | no | Push token, not auth challenge. |
| 10116 | ResetAccountMessage | — | no | Account reset. |
| 10117 | ReportUserMessage | — | no | Report player. |
| 10118 | AccountSwitchedMessage | 1 | no | Account switch. |
| 10119 | ReportAllianceStreamMessage | 11 | no | Report clan chat. |
| 10121 | UnlockAccountMessage | 1 | no | Account unlock. |
| 10150 | AppleBillingRequestMessage | 1 | no | Billing. |
| 10151 | GoogleBillingRequestMessage | 1 | no | Billing. |
| 10152 | TencentBillingRequestMessage | 1 | no | Billing. |
| 10153 | CafeBazaarBillingRequestMessage | 1 | no | Billing. |
| 10157 | DebugBillingRequestMessage | 1 | no | Billing/debug. |
| 10159 | KunlunBillingRequestMessage | 1 | no | Billing. |
| 10160 | BillingCancelledByClientMessage | 9 | no | Billing. |
| 10177 | ClientInfoMessage | — | no | Client info; no challenge semantics known. |

Missing (not in catalog) in 10100–10200: `10104-10106, 10114-10115, 10120, 10122-10149, 10154-10156, 10158, 10161-10176, 10178-10200`. An unknown message could exist in a gap, but the script contains no id for it and no capture does.

### Server→client 20100–20250 (33 catalogued)

| ID | Name | Ver | Schema | Notes |
|---:|---|---:|---|---|
| 20100 | ServerHelloMessage | 1 | yes (3 fields) | **Actual 24-byte challenge carrier.** 32 bytes: `u32 24 | 24-byte token/session key | 0xffffffff`. |
| 20101 | CreateAccountOkMessage | — | no | Only after account creation. |
| 20103 | LoginFailedMessage | — | yes (6 fields) | **Rejection observed with error=11.** Layout: int errorCode, optional fingerprint/serverHost/patchingHost/updateHost/message; unknown tail preserved in `remaining`. No challenge field in schema. |
| 20104 | LoginOkMessage | 1 | yes (22 fields) | Success + compressed bind-token tail. No challenge field in decoder. |
| 20105 | FriendListMessage | 3 | yes | Post-login. |
| 20106 | FriendListUpdateMessage | 26 | yes | Post-login. |
| 20107 | AddableFriendsMessage | 26 | no | Post-login. |
| 20108 | KeepAliveServerMessage | 1 | empty | **Only message id literal in the Wildcat script (20108).** Normal captures: encrypted frame, decrypted payload length 0. Script hooks `MessageManager::receiveMessage`; when type == 20108 and payload length > 0 it `JSON.parse`s the payload and dispatches actions (new script adds `executeCode`). Strongest non-handshake transport candidate. |
| 20109 | FriendOnlineStatusMessage | — | no | Post-login. |
| 20110 | FriendLoggedInMessage | — | no | Post-login. |
| 20111 | FriendLoggedOutMessage | — | no | Post-login. |
| 20112 | AddFriendFailedMessage | 1 | yes | Add-friend error. |
| 20117 | ReportUserStatusMessage | — | no | Moderation reply. |
| 20118 | ChatAccountBanStatusMessage | — | no | Chat ban status. |
| 20119 | CommonAccountBanStatusMessage | — | no | Account ban status. |
| 20121 | BillingRequestFailedMessage | 1 | no | Billing. |
| 20132 | UnlockAccountOkMessage | 1 | no | Unlock. |
| 20133 | UnlockAccountFailedMessage | 1 | no | Unlock. |
| 20142 | LobbySparklerVanishNtf | 68 | no | Cosmetic notification. |
| 20151 | AppleBillingProcessedByServerMessage | 1 | no | Billing. |
| 20152 | GoogleBillingProcessedByServerMessage | 1 | no | Billing. |
| 20153 | TencentBillingProcessedByServerMessage | 1 | no | Billing. |
| 20154 | CafeBazaarBillingProcessedByServerMessage | 1 | no | Billing. |
| 20156 | KunlunBillingProcessedByServerMessage | 1 | no | Billing. |
| 20157 | DebugBillingProcessedByServerMessage | 1 | no | Billing. |
| 20161 | ShutdownStartedMessage | 1 | no | Server shutdown. |
| 20165 | K2RecorderCheckRsp | 9 | no | **Low-documentation candidate:** paired with client `18601 K2RecorderCheckReq` (record/replay anti-cheat check?), no schema, unrelated to handshake. |
| 20171 | PersonalBreakStartedMessage | — | no | Anti-addiction. |
| 20173 | YoozooBillingProcessedByServerMessage | — | no | Billing. |
| 20199 | FriendSuggestionsMessage | 26 | no | Post-login. |
| 20205 | AvatarNameChangeFailedMessage | 9 | yes | Name change. |
| 20206 | AvatarOnlineStatusUpdated | — | no | Status. |
| 20207 | AllianceOnlineStatusUpdatedMessage | 9 | yes | Clan status. |

Missing in 20100–20250: `20102, 20113-20116, 20120, 20122-20131, 20134-20141, 20143-20150, 20155, 20158-20160, 20162-20164, 20166-20170, 20172, 20174-20198, 20200-20204, 20208-20250`.

Other evidence checked:
- Client repo implements only 9 client and 5 server message classes; `lib/Decode.js` has no challenge decoder; `PacketsDumps/` contains only 20100/20103/20104/20105/20108/24101/24399/49001. `docs/protocol-evidence.json` has no challenge message id.
- `data/libg.so` has no `high_memory`, `low_memory`, `modificationIds`, or `ClientHelloMessage` strings. Its only standalone `challenge` string (file offset `0x215fa1`) sits in a UI-key string table between `btn_cancel` and `friend_online_entry`, not protocol code.
- `docs/PLAY-INTEGRITY.md` uses "challenge" only for Play Integrity/attestation terminology; no protocol message id.

## 2. Script audit (`lib/resp/script.new.json`)

Metadata: `module=/bs-new-epoch.js`, `root=609`, 610 functions, 1875 atoms, `sourceHash=0a2a3702d55996fcbcbdb29dd35799882cece0682421ed6963c727ec92a6f11b`.

### Numeric ids

A full scan of every function's bytecode immediate operands (`push_i8/i16/i32`) and cpool numbers for values in `10100–10200` and `20100–20250` returns exactly **one hit**:

- **FUNC 198 `Dn`**, PC 145: `push_i16 20108`, stored in local slot 5 and captured by the `MessageManager::receiveMessage` callback (FUNC 195). Same literal existed in the old script (old FUNC 195 `Dn`, PC 72).

Other large constants in the relevant functions are native offsets/seeds, not message ids:

| Func | Constant(s) | Meaning |
|---|---|---|
| 194 (send) | `22136088` (`0x151c518`), `19616276` (`0x12b5214`), `17164308` (`0x105e814`), `15040916` (`0xe58194`), `296/240`, `144/92` | libg globals/functions and ARM64/ARMv7 struct offsets for `MessageManager::send`; no packet id. |
| 524 (hello hook) | `3400` | memory threshold: JS `features` gets `high_memory` if FP.getMemory() `< 1` or `> 3400`, else `low_memory`. |
| 525 (login hook) | `4330295` (`0x421337`) | `apkSize ^ 4330295` written to `someField@LoginMessage` (same `loginSeed` our client already sends). |
| 526/528 (native hook) | `8092972` (`0x7b7d2c`) ARM64, `5097716` (`0x4dc8f4`) ARMv7 | libg `getAppAttestationResposeToken`/challenge wrapper; takes 24-byte buffer, XORs with `ca`/`oa` oracle, writes back. |
| 528 | `1024`, `1023` | buffer size for `wildcat_js_request({"type":"setLicense","clientData":...})`. |

### New atoms actually used

- `challenge` (atom 1778, raw 2006): used **only** in FUNC 524 (hello hook), PC 38. Old script FUNC 521 built `features: [memoryClass]` only; new FUNC 524 builds `features: ["challenge", memoryClass]` (`array_from argc=2` at PC 73).
- `scope`, `executeCode`, `code` (raw 1310/1330/1331): new Wildcat action type in FUNC 188 (`za` action validator, +1032 bytes vs old) and FUNC 193 (`Ka` scheduler). `executeCode` requires `code` and copies `scope`.
- `send` (1332), `bindings` (1333), `libg` (1334), `libc` (1335), `"messageManager is null: can't send"` (1336): FUNC 194 (`send` via native MessageManager) and FUNC 198 `Dn` (builds `{bindings, libg, libc, send}` and installs hooks). FUNC 191 runs `Function(code).call({api})` and `api.send(JSON.stringify(result))`.
- New FUNCs 607 `xl` (calls `libwildcat.so!wildcat_release_blocking`) and 608 `yl` (top-level try/catch/finally wrapper); 609 `<eval>` is the new root. Old/new function alignment is shifted by +3 in this area (old `Dn` 195 → new 198, old hello hook 521 → new 524, old challenge hook 523 → new 526, old hook setup 525 → new 528); the script diff also reports added funcs 607–609.

### Hook inventory

- **ClientHelloMessage::encode** (FUNC 528 attaches FUNC 524): constructs JSON
  `{"features":["challenge", <high_memory|low_memory>], "timestamp": <Date.now()>, "connection":"Keep-Alive", "modificationIds": <from wildcat_js_request setLicense>}`,
  prepends 622-byte license + NUL, writes pointer/length to the native ClientHello fields.
- **LoginMessage::encode** (FUNC 528 attaches FUNC 525): writes `apkSize ^ 4330295` into `someField@LoginMessage` (unchanged from old).
- **libg+0x7b7d2c** (FUNC 528 attaches FUNC 526): reads six LE u32 from 24-byte buffer, computes Wildcat `ca`→`oa` result, XORs `resultInts`, writes 24 bytes back (unchanged from old).
- **MessageManager::receiveMessage** (FUNC 198 `Dn` attaches FUNC 195): reads message type via native virtual call, compares to **20108**, and if payload length > 0 parses JSON and calls `Ka` action scheduler with `{bindings, libg, libc, send}` context. New script extends action handling with `executeCode` and result `send`.

### Oracle unchanged

Old and new `ca`/`oa` compute the same response (new `ca` bytecode identical; `oa` differs only by shifted child func ids). Offline check with vendored vs rebuilt dynamic AOT:

`00112233445566778899aabbccddeeff0011223344556677` → `fe332084576872f9f43768f80c6597311b3637ca4df167f9` for both old (`script.bin`) and new (`script.new.json`/`script.dynamic.bin`). So a stale resp oracle is **not** the cause of the new rejection.

## 3. Hello JSON details and local mismatch

- Exact new-script shape: `challenge` is a **feature string**, first element of `features`, not a top-level field:
  `{"features":["challenge","low_memory"|"high_memory"],"timestamp":...,"connection":"Keep-Alive","modificationIds":...}`
- Old script emitted only `["low_memory"|"high_memory"]`.
- Existing native artifact `~/nh-work/hello-block701.bin` (from the older script) confirms the surrounding format: 622 license bytes + `{"features":["high_memory"],"timestamp":...,"connection":"Keep-Alive","modificationIds":[]}\0`.
- Our `config.json` currently has `helloFeatures: ["low_memory","challenge"]` — **reverse order** vs the script (`["challenge", memoryClass]`) — and omits `modificationIds` unless `helloModificationIds` is set, whereas the real script always evaluates and puts the `modificationIds` property from NTTitan `setLicense` (native sample: `[]`). Whether the server enforces order/field presence is unproven, but the current hello does not byte-match the script hook.
- Web/GitHub search for leaked Nulls Brawl `challenge` info: grep.app returned 429, generic web search noise only; nothing useful found.

## 4. Best-guess exchange order

1. TCP connect.
2. C→S **10100 ClientHelloMessage** v0, `extra` = license + JSON with `features: ["challenge", memoryClass]` (+ `modificationIds` from Wildcat, `[]` in native sample).
3. S→C **20100 ServerHelloMessage** (32 B = `u32 24 | 24-byte token | ffffffff`). This 24-byte token is the active challenge input.
4. Client computes 24-byte response `resp = ca(words) → oa(scenario) → words ^ resultInts` (same operation as script's `libg+0x7b7d2c` hook) and sends **10101 LoginMessage** v10 with envelope `[0x18][resp 24][nonce 24][Login body]`; body carries `loginSeed = apkSize ^ 4330295` and `+0x178` integrity string.
5. Server validates hello data/challenge response. Observed failure: S→C **20103 LoginFailedMessage** with `errorCode=11` (unknown to client's known codes `{7,8,9}`, recorded in `.runtime/last-rejected.json` with the 24-byte ServerHello token). Success path continues **20104 LoginOkMessage** → **24101 OwnHomeData** etc.
6. After login: client sends **10108 KeepAliveMessage** every 5 s; server normally sends empty **20108 KeepAliveServerMessage**. If a 20108 payload is non-empty, Wildcat intercepts it, `JSON.parse`s it, and executes actions (now including `executeCode`, replying via native `MessageManager::send`).

### Where the server "challenge" is most likely carried

1. **Most likely — existing handshake only, no new id:** challenge = 24-byte token in **20100**; response = 24-byte `resp` in **10101** envelope (or hook at libg+0x7b7d2c); `"challenge"` in **10100** is only a capability/feature advertisement. Supporting: script only adds that string; oracle/hook logic unchanged; libg has no new script-level handler.
2. **Secondary — out-of-band JSON via 20108:** **20108 KeepAliveServerMessage** is the only id in the script, and its `receiveMessage` hook parses non-empty payloads as JSON actions (new `executeCode` + `send`). Normally 20108 is empty, and this hook existed before, so it does not explain a login-time rejection by itself — but if the server sends a non-empty 20108 challenge between 20100 and 10101/online, our Node client currently **discards 20108 early** (`Messaging.js` returns before message dispatch) and could never answer it.
3. **Speculative — schema-less/existing candidates:** **10112 AuthenticationCheckMessage** (client→server, name-only) or **10107 ClientCapabilitiesMessage**, or an unknown gap id in 101xx/201xx. No script literal, no client code, no capture supports any of these; rank below 20108 and the existing ServerHello/Login envelope.

### Notes for follow-up

- Capture raw 20103 error=11 payload hex (including `remaining`) to see whether the server appends any challenge/message bytes.
- Test exact script hello shape (`["challenge", memoryClass]`, `modificationIds: []`).
- If possible capture frames between 20100 and 20103 with `--dump` to check for non-empty 20108 before Login; current client ignores 20108 before dispatch.
- Known native sample and logs in `~/nh-work` are from older-script (`features:["high_memory"]`) native runs and show server FIN after Login, not a 20103 error=11 body; no live test was performed here.
