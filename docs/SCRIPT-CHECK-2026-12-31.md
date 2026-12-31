# Wildcat script vendor + AOT rebuild — 2026-12-31

## Bottom line

The fetched Dec-27 Wildcat build (`sourceHash 0a2a3702…`, already analyzed in
[CHALLENGE.md](CHALLENGE.md), [CHALLENGE-20108.md](CHALLENGE-20108.md) and
[SCRIPT-CHECK-2026-12-29.md](SCRIPT-CHECK-2026-12-29.md)) is now vendored into
`lib/resp/script.bin`. The old vendored asset was `7f079345…`. After the rebuild
`node Program.js script-check --json` returns `status: ok`, `changed: false`,
`vendored == fetched == 0a2a3702…`.

## 1. Script delta (old `7f079345…` → new `0a2a3702…`)

| Field | Old vendored | New vendored |
|---|---|---|
| `sourceHash` | `7f0793450f451c68fcd9873c9be359636884c3a03bf061cc3966bacfa8bb2852` | `0a2a3702d55996fcbcbdb29dd35799882cece0682421ed6963c727ec92a6f11b` |
| Functions / atoms / root | 607 / 1865 / 606 | 610 / 1875 / 609 |
| Raw container | 160908 B | 161791 B, marker `071823e5` |
| `lib/resp/script.bin` | 375431 B | 362071 B (raw + AOT, no `fastSource`) |

- Functions changed 565, added 3 (`607:xl`, `608:yl`, `609:<eval>`), removed 0.
- Atoms +12/−2. Added: `yl`, `Il`, `scope`, `executeCode`, `code`, `send`,
  `bindings`, `libg`, `libc`, `messageManager is null: can't send`, `n0`,
  `challenge`. Removed: `Sl`, `e0`.
- The 3 inserted functions are the `executeCode` runner / new native `send` /
  validator+dispatcher; `20108` challenge handling now uses `executeCode` and
  replies via `10321` (v9), and hello `features` adds `challenge`.
- Control token `00112233445566778899aabbccddeeff0011223344556677`:
  - old: resp `fe332084576872f9f43768f80c6597311b3637ca4df167f9`,
    resultInts `[3070370558,2383691027,1136832124,3464083648,4178913051,2382472201]`;
  - new: resp `fe332084576872f9f43768f80c6597311b3637ca4df167f9`,
    resultInts `[3070370558,2383691027,1136832124,3464083648,4178913051,2382472201]`.

  The control vector is unchanged; the new script's challenge/hello changes do
  not alter this resp path.

## 2. Fast AOT rebuild

`node Program.js resp-rebuild` generated AOT for `lib/resp/script.new.json`
and packed `lib/resp/script.dynamic.bin` (`sourceHash` = `aotHash` = `0a2a3702…`).

- AOT compiled: **599** functions; bad/unsupported: **11** (VM fallback) —
  fids `191,193,227,230,528,584,588,596,604,605,608`.
- Generated AOT source: 1,501,066 chars (report bytes 1,501,069).
- Hand-written `fastSource` was **omitted**: hand-fids changed (90+ fids,
  first `207,208,209,212,214,235…`) and the root closure layout changed
  (`606 → 609`). The generated AOT is functional without it.
- Timing on control token: `vendored-fast` ~0.9–2.1 s per call (cold dynamic
  asset 2.76 s); the ~41 s interpreter path is not used.
- Vendored with `scripts/pack_resp_asset.js lib/resp/script.new.json --raw
  <decoded raw> --aot <aot.js>`: `raw:true`, `aot:true`, `fast:false`,
  `aotHash == sourceHash == 0a2a3702…`. `script.dynamic.bin` was a temporary
  build artifact and is removed; `script.bin` now embeds the same AOT source.

## 3. Checks

- `node -e "loadAsset()"`: `sourceHash 0a2a3702…`, `aotSource true`,
  `aotHash 0a2a3702…`, `fastSource false`, `raw true`.
- `node Program.js script-check --json`: `status: ok`, `changed: false`,
  `vendored == fetched == 0a2a3702…`, no warning/diff.
- `tests/resp-script.test.js`: 7 pass, 0 fail, 2 skipped (heavy tests).
- `tests/challenge-20108.test.js tests/hello-wire.test.js
  tests/compat-scripts.test.js`: 23 pass, 0 fail.
