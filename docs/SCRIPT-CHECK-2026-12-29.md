# Wildcat script re-check — 2026-12-29 (00:20–00:25 +05 / 2026-12-28 19:20–19:25 UTC)

## Bottom line

**The Wildcat script did not change again.** `node Program.js script-check` fetched the same
Dec-27 build already described in [CHALLENGE.md](CHALLENGE.md) and
[CHALLENGE-20108.md](CHALLENGE-20108.md). No resp/login logic change, no rebuild required.
The escalated `20108 executeCode` challenges (`readU32`, `NativeFunction`, `$armv8_armv7`,
obfuscated `eval`) are **generated server-side and delivered in the `20108` JSON payload**;
they are independent of the script revision and are answered by the existing sandbox.

## 1. Offline check (`node Program.js script-check`, 19:20:59 UTC)

| Field | Value |
|---|---|
| `/check` | HTTP 200, body `{"selection":0}` |
| Script URL | `https://wildcat-api.dnull.xyz/v2/script/daniillnull.nulls.brawlstars/70.877/release` (HTTP 200) |
| Fetched sourceHash | `0a2a3702d55996fcbcbdb29dd35799882cece0682421ed6963c727ec92a6f11b` |
| Container marker (`raw[4..8]`, repeated `8..12`) | `071823e5` |
| Stamp (`raw.readUInt32BE(0)`) | `1667374302` (`0x63621cde`) |
| Raw unmasked length | 161791 B |
| Structure | root `609`, 610 funcs, 1875 atoms, 227 builtins (same as `lib/resp/script.new.json`) |

Fetched hash equals `lib/resp/script.new.json` and `lib/resp/script.dynamic.bin`
(`sourceHash` = `aotHash` = `0a2a3702…`, AOT source 1,501,066 chars), so the fast AOT path is
selected and no `resp-rebuild` is needed.

`script-check` still prints `changed` because it compares against the **older vendored baseline**
`lib/resp/script.bin` (`sourceHash 7f079345…`, marker `07182096`, stamp `3995707801`, 607 funcs,
1865 atoms) — that is the Dec-27→Dec-27 update already documented in CHANGELOG 0.4.5, not a new
revision. The diff regenerated at 19:20:59 UTC into `lib/resp/script.diff.json` is identical in
scope to the previous one: `resp logic changed` (fid 1 + 266 more path functions), atoms +12/−2
(`yl`, `Il`, `scope`, `executeCode`, `code`, `send`, `bindings`, `libg`, `libc`,
`messageManager is null: can't send`, `n0`, `challenge`; removed `Sl`, `e0`), functions
565 changed, +3 (`607:xl`, `608:yl`, `609:<eval>`), 0 removed. `script.new.json` and
`script.diff.json` are regenerated local artifacts; `script.new.json` is gitignored and
`script.dynamic.bin` / `script.diff.json` remain untracked as before.

## 2. Live login (accounts/live-050.json --once, 19:24:46–19:24:50 UTC)

```
sent 10100 len=885 ver=0
recv 20100 len=32 ver=0 decrypted=32
resp computed in 1304 ms
sent 10101 len=315 ver=10
recv 20104 len=562 ver=1 decrypted=490
Login OK (nulls-69): account=0:281374410 (#9LCPG02CLG, TestBot)
recv 24101 (Home), 24399, 20105 FriendList
```

Login succeeded with the current `client-license.bin` (696 B) and the same hello/resp; no
`20103 LoginFailed`, no new script hash or marker is advertised by the game server handshake
(20100/20104) — the Wildcat script is fetched from `wildcat-api.dnull.xyz`, not delivered in
hello/20100. No `20108` arrived during the 4-second session. (A 120 s `login-cooldown.json`
written at 19:22:35 UTC belonged to a different account `0:281379512` that hit a silent close;
after it expired the login above succeeded.)

## 3. Escalated 20108 challenges are server-side, independent of script

From `.runtime/challenge-log.jsonl` (all 47 captured `recv20108` entries, Dec 27–28):
25 are escalated (25 contain decode-time `this.api.libg.base.readU32()`/`libg.base`,
22 obfuscated `eval` string-builders, 5 `NativeFunction` + 5 `$armv8_armv7`; all 25 reference
`this.api.libg.base`).
Timeline: simple `return A + B` on Dec 27; `readU32` starting 02:10 UTC Dec 28; obfuscated
`eval` + `NativeFunction`/`$armv8_armv7` from 16:34 UTC, continuing through 19:15–19:20 UTC
Dec 28 while the script hash stayed `0a2a3702…`. Decoding the server payload (fixture
`tests/fixtures/challenge-20108-escalated.json`, 16:34:32 UTC) yields:

```js
new NativeFunction(
  this.api.libg.base.add((42913>49685?26523:18245)+$armv8_armv7(12303815,9824703)),
  'int', ['int','int']
)(47148,55406)
// plus this.api.libg.base.readU32() comparisons
```

The script itself contains no generator (`fromCharCode` is absent from all 1875 atoms/cpool;
only the generic executor: `executeCode` normalizer, odd-`scope` gate, fn191 `new Function(task.code)`
execution, `10321` sender). The server builds the code string; the script merely executes whatever
`20108` JSON carries. Entries in the log show `execOk` + `send10321` for the escalated samples
(e.g. 19:15:39→`1592`, 19:16:09→`87927`, 19:17:05→`57174`, 19:18:28→`29674`, 19:19:21→`60415`,
19:20:15→`48397`), so the 0.5.1 sandbox handled them.

## 4. Offline tests

`node --test tests/challenge-20108.test.js tests/hello-wire.test.js tests/compat-scripts.test.js tests/resp-script.test.js`:
32 tests, 30 pass, 0 fail, 2 skipped (pre-existing skips: general interpreter `runScript` and
dynamic AOT for a changed hash). Includes escalated fixture answers `63487` and `24586`.
