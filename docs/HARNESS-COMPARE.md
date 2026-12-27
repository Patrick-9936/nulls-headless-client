# HARNESS-COMPARE — why the Node client got `LoginFailed 20103 error=11`, and the fix

Date: 2026-12-28 (+05). Device: Termux/Android (2.7 GB RAM), server `brawl.server.dnull.xyz`
(135.125.37.166:9339), v70.877, Wildcat script `sourceHash 0a2a3702…` (Dec 27 build).
Tools: `~/nulls-native-harness` + `~/nh-work`, VPS `vps1` (32.237.97.243) and `vps2`
(52.64.236.166), and the phone's own PCAPdroid captures under `/storage/emulated/0/Download`.

## 1. Verdict

**The gate is the Wildcat licence blob in `ClientHello.extra`.**

`client-license.bin` in this repo was the 622-byte blob (`c246bc66…`) from the Dec 7 plain
APK `Download/ARCHIVE/NullsBrawl.apk`. The working real game on the device runs the Dec 25
**BlackBox-injected APK** `privategear_free_nullsv70.delta.apk` (apkSize 1385923760), whose
hello carries a **741-byte licence blob (`c847244e…`)**. With the 622-byte blob the server
answers `20103 LoginFailed error=11` (64-byte body: `error=11`, 5×null, 40-byte tail) right
after `10101`; with the 741-byte blob the server answers **`20104 LoginOk` + `24101`** and
the new **20108 JSON challenge** (`executeCode` → `10321`).

Only the licence blob had to change. `loginSeed`, `loginConnectionValue`,
`helloModificationIds`, `memoryClass` and `str178` did **not** matter (see §5).

## 2. Native harness runs (`~/nulls-native-harness`, live server, with mod)

### 2.1 Why the first runs had no modded frames

`~/nh-work/apk-extract/base.apk` was missing. The Wildcat script's `cl` (`fn528`) derives
`<libg dir>/../../base.apk`, calls `parseApk` and bails with `"fp not available"` when the
APK is absent — no hooks install, hello stays the 76-byte stub (no licence array), login
seed stays 2, and `resp` equals the plain ServerHello token. After linking
`~/nh-work/apk-extract/base.apk -> ../base.apk` (the Dec 7 plain APK) the hooks installed.

### 2.2 Modded native client vs server (stale 622-byte licence)

Log: `~/nh-work/logs/runmod-dd-005838.log`, tap: `~/nh-work/tapout/hbtap.log` (section from
`00:58`, pid 15835).

| t (s) | dir | frame | note |
|---|---|---|---|
| 4.6 | c2s | `10100` len=838 (845 B) | 72B head + `000002fa` + 622B licence `c246bc66…` + JSON 139B + NUL |
| 16.7 | s2c | `20100` len=32 | token `d5e52caecc22f23f5610722c97b34810138a18c646b58601` |
| 23.6 | c2s | `10101` len=354 (361 B) | cpk `27f8e878…`, `ver=10` |
| 23.9 | s2c | `20103` len=136, `ver=10` | encrypted login-failed |

Hello JSON (harness): `{"features":["challenge","low_memory"],"timestamp":…,
"connection":"Keep-Alive","modificationIds":"[Ljava.lang.Object;@50d245]"}`
(the string is the harness `setLicense` Proxy artefact: it returns an `Object[0]`).

`10101` decrypted (`salsa19box.box_open`, csk `f8cb6f4a…`, nonce `blake2b192(cpk‖W)`):
plaintext 306 B = `18 ‖ resp 24 (a8f45998… = oracle(token)) ‖ nonce 24 ‖ body 257`.
Body 257 B, parsed:

| off | field | value |
|---:|---|---|
| 0 | hi/lo | `0 / 0` (guest) |
| 8 | passToken | null |
| 12..24 | major=70, lit=1, build=877 | |
| 24 | content fp | `94289fa5c1e91af23bf80e317b2f698bec9ec1df` |
| 68 | deviceId | `25028PC03G` |
| 82 | dataRef | `01 11` |
| 84 | locale | `ru-KZ` |
| 93 | advert | `15` |
| 99..113 | flagA=1, deviceModel="", androidId="", flagB=0, openDeviceId="" | |
| 113 | connectionValue | **1388** (live TCP MSS) |
| 117 | seed VInt | `a696c3950a` = 1364747686 (`1360688785 ^ 4330295`) |
| 118 | versionString | `"15"` |
| 133 | **str178** | **`safetynet or google play integrity api feature not declared`** (59 B) |
| 204 | compressed | `00000000789c030000000001` (12 B) |
| 220+ | 8 empty strings + bool 0 | |

`20103` payload decrypted (secretbox, key `HSalsa20(0, X25519(csk,W))`, nonce
`blake2b192(loginNonce‖cpk‖W)` → 120 B = recvNonce 24 + sharedKey 32 + 64 B):

```
0000000b ffffffff ffffffff ffffffff ffffffff ffffffff
0000000000ffffffff000000000000000000000000ffffffff000000000100000000000000000000
```

**= the exact same `error=11` body the Node client receives.** So a modded native client
with the 622-byte licence is rejected too — it is not a Node-specific bug.

### 2.3 Harness with the injected APK as base.apk

Repointing `apk-extract/base.apk` to `privategear_free_nullsv70.delta.apk` changed the
hello to payload 1024 B (extra 948 = 808 + JSON 139 + NUL): the script then sent the raw
808-byte `0x544e3713` signing-block entry, not the 741-byte licence the phone sends. That
run's tick thread stalled (`audio bank fault … n=2000`) after `20100` and never emitted
`10101`, so it gave no verdict. The harness hello is **not** the phone's hello; the real
phone capture (§3) is authoritative.

### 2.4 Other harness run

`runmod-dd-004950.log`: main thread died in `libart+0x34de38 addr=0x170` at boot, LTICK
stalled after two ticks, only the 76-byte stub hello was sent (still no `apk-extract/base.apk`
link at that time).

## 3. Real phone traffic (PCAPdroid) — the decisive capture

`/storage/emulated/0/Download/PCAPdroid_27_дек._00_12_29.pcap` — real game on this device,
session of 12-27 00:12:51..00:13:11, destination `135.125.37.166:9339`:

```
> 0x2774 957   ClientHello
< 0x4e84 32    ServerHello
> 0x2775 332   Login
< 0x4e88 563   20104 LoginOk
< 0x5e25 51279 24101 OwnHomeData
> 0x277e …     24399/… stream — session alive
```

Hello payload 957 = 72 head + `000002e5` (741) + licence 741 + JSON 139 + NUL.
The 741-byte licence starts `c847244e4369bc1b9a58557fd1176041…` (chunk lengths at +56/+298/+501:
240/201/238). Hello JSON:

```json
{"features":["high_memory"],"timestamp":1798312372025,"connection":"Keep-Alive","modificationIds":["abe6b38d-b241-5100-b3eb-f543e0f3829f"]}
```

(a 5th-version UUID — the mod installed in the phone's mods loader.)

A second phone capture, `/storage/emulated/0/Download/PCAPdroid/PCAPdroid_26_дек._11_37_08.pcap`
(12-26 11:37, plain APK before the BlackBox inject) shows the old shape **accepted** by the
same server: hello 799 (622-byte licence `c246bc66…`, `features:["low_memory"]`,
`modificationIds:[]`) → `20100` → login 315 → **`20104` (563 B) + `24101`**.

Phone setup (`/storage/emulated/0/Download/logs/com.nulls.loader_logcat*.txt`): the game runs
inside BlackBox via `com.nulls.loader`; the loader injects/re-signs
`/storage/DE29-FDFF/Download/ARCHIVE/privategear_free_nullsv70.delta.apk` (1 385 923 760 B,
Dec 25 08:13), writing the WildCat signing-block pair `0x544e3713` (808 B, sha
`f0cd043a…`). The 741-byte licence is what the Wildcat `parseApk` returns from that APK.

## 4. Node client vs real client — differences that mattered

| item | Node (before fix) | real phone (Dec 27 pcap) | mattered? |
|---|---|---|---|
| hello licence | 622 B `c246bc66…` | **741 B `c847244e…`** | **YES — this is the gate** |
| hello features | `["challenge","low_memory"]` | `["high_memory"]` (old script; new script ⇒ `["challenge","high_memory"]`) | no (§5) |
| hello modificationIds | `[]` | `["abe6b38d-b241-5100-b3eb-f543e0f3829f"]` | no (§5) |
| login seed | 1364747686 | 1389991815 for injected APK (`1385923760^4330295`) | no (§5) |
| connectionValue | 32767 | 1388 (MSS) | no (§5) |
| str178 | `''` | ≥ not needed | no (§5) |
| resp | oracle 0a2a… | oracle 0a2a… | identical for same token; verified oracle vs native hook on live token `d5e52cae…` → `a8f45998…` both |

## 5. Live verification (VPS, 2 attempts)

Both from clean VPS IPs, client commit `b0c3c5d` tree, `node Program.js login --once`.

**Attempt 1 — `vps2`**: 741-byte licence + full phone-like config (apkSize 1385923760,
loginSeed 1389991815, conn 1388, modIds `["abe6b38d…"]`, memoryClass `high_memory`):

```
login succeeded: account lo=281359319 saved with passToken + bindToken
(exp 1798488871), nameValidation name="Test741";
20108 {"code":"return 37 + 675","scope":1,"action":"executeCode"} → 10321 "712"
(account file + VPS `.runtime/challenge-log.jsonl`: 1 recv20108, 1 send10321)
```

**Attempt 2 — `vps1` (minimal: ONLY the licence blob changed)**: kept old
`loginSeed=1364747686`, `loginConnectionValue=32767`, `helloModificationIds=[]`,
`memoryClass=low_memory`, `str178=''`:

```
recv 20104 / 24101 / 24399 / 20105, state online #9LCP0CRLVJ, account lo=281359336,
bindToken saved;
20108 {"code":"return 429 + 850","scope":1,"action":"executeCode"} → 10321 "1279"
```

⇒ the **only** change needed is `client-license.bin` = the 741-byte blob. The challenge
handler (20108 `executeCode` → 10321 `AttributionEventMessage` v9, payload
`int32BE len + "712" + 8×int32BE(0) + 0x00`) works against the live server as implemented.

## 6. What was changed

* `client-license.bin` — replaced with the 741-byte blob (`c847244e…`) extracted from the
  real phone's ClientHello in `PCAPdroid_27_дек._00_12_29.pcap` (hello payload bytes
  `74..74+741`, i.e. after the 72-byte head + 4-byte extra length and before `{"features"`).
  The old 622-byte blob stays in git history (`client-license.bin` at `b0c3c5d`) and a copy
  in `~/nh-work/logs/old-license-622.bin`.
* No code change needed. `hello-wire.test.js` + `challenge-20108.test.js`: 9/9 pass.

### How to refresh the licence if it rotates

The licence is per-APK (Wildcat `0x544e3713` pair processed by the script's `parseApk`), not
per-session. Either:
1. capture the phone's hello with PCAPdroid (port 9339), take the `10100` payload:
   `extra = payload[76 : 76+u32BE(payload[72..76])]`, licence = bytes before the first
   `{"features"`; or
2. on a device with the game installed, `ripgrep` the literal `{"features"` in the pcap and
   slice back to the 4-byte length.
Check `readUInt16LE(56) <= len-58` (the 741 blob: 240 ≤ 683 ✓).

## 7. Reproduce harness vs Node (for the record)

* Harness live: `cd ~/nulls-native-harness && HB_ROOT=~/nh-work HB_HELLOFIX=1
  HB_LOGINDUMP=~/nh-work/lib/arm64/libteardown.so timeout 90 sh harness/runmod.sh`
  — needs `~/nh-work/apk-extract/base.apk` to exist, and even then the libart crash is a
  lottery (main thread died in 2 of 3 runs today).
* Node live: `node Program.js login --account accounts/<a>.json --name <n> --once`
  (2 attempts on clean VPS IPs were enough; do not retry rejects on the same IP).

## 8. Artifacts

| path | content |
|---|---|
| `~/nh-work/logs/runmod-dd-005838.log` | harness run after base.apk link (hello 838, 20103/11) |
| `~/nh-work/tapout/hbtap.log` | frame log; section `00:58` pid 15835 + `01:15` injected-APK run |
| `~/nh-work/tapout/frame-10101-15835.bin` | 361 B native login frame |
| `~/nh-work/logs/login15835-body.bin` | 257 B native body (decrypted) |
| `~/nh-work/logs/20103-15835.bin` | 120 B decrypted 20103 reply (`error=11`) |
| `~/nh-work/logs/real-hello-2712.bin` | 957 B phone hello from pcap |
| `~/nh-work/logs/real-license-2712.bin` / `dd-license.bin` | 741 B phone licence (now `client-license.bin`) |
| `~/nh-work/logs/old-license-622.bin` | previous 622 B blob |
| `~/nh-work/logs/wildcat-dec28.raw` | unmasked script fetched by the harness (hash 0a2a3702… = `lib/resp/script.new.json`) |
