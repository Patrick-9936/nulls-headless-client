# Licence source — can the 696-byte block be obtained cheaply?

Date: 2026-12-29. Base: `1140479` (release 0.5.2).

## Verdict

No cheap per-client HTTP shortcut was found.

- `https://dnull.xyz/latest_bs` always redirects (`302`) to the same fixed URL
  `https://tempweb.nullsusercontent.com/fpapk/nb_70.877_release_27b91f81.apk`.
  Query strings (`?download=1`), UA and method do not change the target; no
  cookie/token/licence API is involved.
- `tempweb` ignores `Range` (answers `200` with the full 1.36 GB body,
  `accept-ranges: none`, no `ETag`, no `Content-Range`, no `206`); `HEAD` has no
  `Content-Length`; `OPTIONS` (including CORS preflight) is `405`. A fresh
  `0x544e3713` block is minted server-side per full GET and only appears near
  the end of the stream (inside the APK Signing Block, around byte
  `1357688234`), so there is no way to read only the tail from `tempweb`.
- The block cannot be derived or minted client-side. The 692 non-length bytes
  look uniformly random (only the two length fields match between downloads),
  and the whole block is authenticated by the server (a single byte flip in
  either field gives `LoginFailed error=8`). No generator, key or `0x544e3713`
  constant exists in `libg.so` (22.4 MB) or `libwildcat.so` (10.7 MB,
  extracted from the APK). The Wildcat script reads the block from `base.apk`,
  decrypts **field A only** as a NaCl-style box (`clientData` JSON, see
  «Field A is client-readable» below) and forwards the raw block to
  `NTTitan`/`setLicense`; it never creates or re-signs the block. Field B is a
  server-private authenticator and cannot be opened or forged offline.

The only workable way to get per-client genuine blocks is a **private pool of
reusable genuine blocks**, replenished by full APK downloads (each full GET
yields one new block).

## HTTP probes (2026-12-29, 13 lightweight requests)

| Request | Result |
| --- | --- |
| `GET https://dnull.xyz/latest_bs` (Android UA) | `302`, `location: https://tempweb.../nb_70.877_release_27b91f81.apk`, `cf-cache-status: DYNAMIC` |
| `HEAD https://dnull.xyz/latest_bs` (`curl/8`) | identical `302` and `location` |
| `GET https://dnull.xyz/latest_bs?download=1` | identical `302` and `location` |
| `GET https://dnull.xyz/` | `503` |
| `GET https://dnull.xyz/robots.txt` | `200`, static 69 B (`cf-cache-status: BYPASS`) |
| `GET https://tempweb.nullsusercontent.com/` | `200`, static HTML "Welcome to web gallery!!!" (`last-modified` 2025-04-30, `cache-control: max-age=86400`, `cf-cache-status: HIT`) |
| `GET https://tempweb.nullsusercontent.com/fpapk/` | `404` |
| `HEAD .../nb_70.877_release_27b91f81.apk` | `200`, `accept-ranges: none`, no `content-length`, no `etag` |
| `OPTIONS` + CORS preflight on the APK | `405` |
| `GET` APK with `Range: bytes=0-1023` | `200` (Range ignored), `content-length: 1360688785`, `accept-ranges: none` |
| `GET` APK with `Range: bytes=1357680000-1357680500` | `200` (Range ignored), aborted at max-filesize |
| `GET https://nulls.gg/servers/nulls-brawl/download/` | `403` |

`?allowUnsignedMods=1` appears in community FAQ for an older v65 URL only; it is
not a licence endpoint. No `x-*`, `server-timing` or worker hint headers leak
an alternate host or API.

## Existing genuine pool for 70.877 (696 B, `apkSize=1360688785`)

| SHA-256 | Provenance | How to get it now |
| --- | --- | --- |
| `35183bb4126cf6b0597698d1b7271680b23cb95d3835d20cb7d0c493ea3c0d4b` | local download 2026-12-28 12:36 UTC; `client-license.bin`; device `ARCHIVE/nb_70.877_release_27b91f81.apk`; committed to `bs-apk-mirror` | already local / raw GitHub sidecar |
| `18f4013ea6d4cb26cd62d985f6ac94ab0b91ff5666da415c3b9f3bfca8e82846` | `bs-apk-mirror` Release `v70.877` APK (SHA-256 `41cf7018…`) | GitHub Release asset supports `Range` (tail + 16 KB signing block) |
| `4aae76c2c4ead39b9f4f870a0e6ce670ca3c69a0a6b7b5402da662e6ec8330af` | `nb-fresh` Release `v70.877` APK (SHA-256 `d704d3ed…`); device `nb_70.877_release_27b91f81.apk` (Dec 29) | GitHub Release asset supports `Range`; local device APK |

Notes:

- `bs-apk-mirror`'s committed `client-license.bin` is `35183bb4…` while its
  `latest.json` still carries the release APK hash `41cf7018…`, whose asset
  contains `18f4013e…`. The sidecar is a genuine 70.877 block (valid), but the
  metadata provenance is inconsistent — extract from the APK or update
  `sha256`/`checks_at` together with the sidecar in future runs.
- Older blocks are obsolete and rejected by the current server:
  741 B `600d6de7…`, 698 B `4b8a690f…`, 622 B `a44cf06b…`, 599 B `5c1b7f28…`,
  598 B `ad59a23c…` (Merennor Release 70.877, Nov 23), 808 B `f0cd043a…`
  (BlackBox-injected APK). They do not count toward the current pool.
- No GitHub Actions artifacts or older release assets survive: the mirror
  updates a single `v70.877` release on each run, so past per-run blocks are
  gone (only `latest.json` hashes remain in git history).

## Harvest recipe without downloading the APK locally

GitHub Release assets support `Range`; existing
`utils/LicenseUpdater.js` → `fetchLicence()` already implements the recipe:

1. `Range: bytes=<size-65536>-<size-1>` → last 64 KB → find EOCD → `cdOff`.
2. `Range: bytes=<cdOff-16380>-<cdOff+4>` → parse `APK Sig Block 42` → walk
   pairs → return `0x544e3713` value.

```sh
node tools/update-license.js --url \
  https://github.com/Patrick-9936/bs-apk-mirror/releases/download/v70.877/nb_70.877_release_27b91f81.apk \
  --write
```

For `tempweb` there is no Range path: one fresh block costs one full 1.36 GB
`GET` of `https://dnull.xyz/latest_bs` (per-request unique; server-side
generated). Never download the full APK from the phone just for one block.

## Recommended pool architecture

1. **Private storage** — keep harvested blocks in a private repository (or
   private release assets / VPS), never in the public repo or public raw URLs.
   Name each file `licenses/<sha256>.bin`; store metadata `{sha, size, version,
   apkSha, fetchedAt, leasedTo, status}`.
2. **Replenish** — each full `GET` through the GitHub Actions mirror workflow
   produces one genuine block at zero local bandwidth cost and commits it to
   `licenses/`. The public mirror already runs daily (`0 4 * * *`); a private
   workflow can be triggered manually or on a schedule (e.g. every 30–60 min
   via `workflow_dispatch`) for 24–48 blocks/day. Each run is ~3–5 min and
   1.36 GB ingress on the runner; public repos are free, private repos are
   capped at 2000 min/month (≈ 400–600 runs), so prefer the public mirror for
   sustained replenishment and a private repo only for storage.
3. **Dispense** — a tiny authenticated endpoint (Cloudflare Worker or the
   existing VPS) hands one leased block per account/client: atomic claim,
   rotation/lease TTL, dedupe by SHA, never list the whole pool. Clients fall
   back to the bundled `client-license.bin` if the pool is empty or offline.
4. **Monitoring** — treat `LoginFailed error=8` on a known block as a
   revocation/flag signal: mark it burned, lease the next block, and replenish.
   A pool of 3 genuine blocks is enough to start rotation immediately; schedule
   replenishment before sharing the same block across many accounts.

## Field layout decoded (2026-12-29, offline)

The 696-byte block of 70.877 is `60 + len1 + len2` with `len1 = 195`,
`len2 = 441`, but only the two `u16LE` lengths are plaintext:

| region | offset | size | content |
| --- | --- | --- | --- |
| ephemeral public key | `0..31` | 32 | fresh random X25519-style public key per download |
| nonce | `32..55` | 24 | fresh random nonce per download |
| `len1` | `56..57` | 2 | `195` (little-endian), authenticated |
| field A | `58..252` | `len1` | box ciphertext: 16-byte tag + 179-byte JSON |
| `len2` | `253..254` | 2 | `441` (little-endian), authenticated |
| field B | `255..695` | `len2` | server-private token/authenticator (opaque) |

**Field A is client-readable.** The Wildcat script (`lib/resp/script.new.json`,
fn 116/117/118) opens it as `nacl.box.open(fieldA, nonce, epk, sk)` with the
static 32-byte secret key compiled into fn 118:

```
98c9eb3696cffdef1a8fabaeed082c7d10fc5576d206d5ac0c9c41e0f0adb2ed
```

The matching client public key is
`981161cfede4146b9db487063b683c10ce6925ea3a8b91918a8dd2f0740f0254`.
Note: the script's bundled NaCl implementation is **not** byte-compatible with
`tweetnacl` (`tweetnacl.box.open` with the same key returns `null`); run the
script's own fn 118/116 through `lib/resp/fast_vm_sym2.js` (AOT engine) to
decrypt. Decrypted `clientData` for all available genuine samples:

| block | len | `licenseIssueTime` (UTC, = mint/download time) | `licenseIssuer` | `acceptLanguage` | `serverPublicKey` (first 12 hex) |
| --- | --- | --- | --- | --- | --- |
| `35183bb4…` | 696 | 2026-12-28 12:36:12.404 | `cf-main` | null | `a7bc88bccae1` |
| `18f4013e…` | 696 | 2026-12-28 20:13:58.896 | `cf-main` | null | `40550ce82af1` |
| `4aae76c2…` | 696 | 2026-12-28 21:19:20.077 | `cf-main` | null | `548c4715ce8d` |
| `4b8a690f…` (698) | 698 | 2026-12-27 10:46:23.984 | `cf-main` | null | `b6adef3199ea` |
| `600d6de7…` (741) | 741 | 2026-12-19 17:36:04.048 | `cf-main` | `ru-KZ,…` | `77279c2ed8e3` |
| `a44cf06b…` (622) | 622 | 2026-12-07 11:19:53.921 | `cf-main` | null (+`allowUnsignedMods:true`) | `282aee9eda84` |
| `5c1b7f28…` (599) | 599 | 2026-11-23 12:48:27.364 | `cf-main` | null | `1dda4ce791f5` |
| `ad59a23c…` (598) | 598 | 2026-11-23 09:55:35.005 | `cf-main` | null | `5e68a0cbd35d` |
| `f0cd043a…` (808) | 808 | 2026-12-14 21:39:25.161 | `cf-main` | `ru-UA,…` | `c0c859a7828e` |

JSON keys: `version: 1`, `licenseIssueTime`, `licenseIssuer` (`cf-main`),
`acceptLanguage` (null or request header copy), `serverPublicKey` (fresh random
32-byte hex per download). `len1 - 16` equals the exact JSON byte length in all
samples. Old formats differ only in `len1`/`len2` (`698: 195+443`,
`599: 195+344`, `598: 195+343`, `622: 220+342`, `741: 240+441`,
`808: 294+454`); same key, same JSON shape.

**Why it still cannot be forged.** Field A is only the client-facing half of
the block (it lets the Wildcat script read `serverPublicKey` and
`allowUnsignedMods`). The raw 696-byte block is what the Node client sends in
`ClientHello`, and the server authenticates it: the Node client never parses
field A, yet a 1-byte flip in field A or field B both produce
`LoginFailed error=8`. Field B did not open with the client key in any tested
layout (NaCl box with `[epk32][nonce24][ct]`, header nonce, sealed-box nonce
`blake2b(epk‖pk, 24)`, script's custom NaCl) and no Ed25519 signature over the
obvious message/signature slices verified with `clientData.serverPublicKey`.
Field B is therefore a server-private sealed token/MAC binding the whole block
(most likely minted and checked by the `cf-main` Cloudflare Worker and the game
backend). Re-encrypting field A with the script's own NaCl is possible offline,
but any new/changed block still fails the server's field B check, so it does
not yield a usable block.

**Residual unknowns (honest limits):** exact field B scheme (symmetric AEAD /
box to a server key / signature + payload) is not observable without the
server key; whether `serverPublicKey` must match a server-side session record
or is bound into field B is unproven; server revocation/abuse policy per block
(account/IP reuse thresholds) is unknown, so treat burn as permanent.

## Offline pool helper (`tools/license-pool.js`)

`tools/license-pool.js` manages the private pool locally (no network code,
no live endpoint):

- storage: `<pool>/licenses/<sha256>.bin` (mode `0600`, exact bytes) and
  `<pool>/meta.json` (`schema: 1`, status `available|leased|burned|revoked`,
  `source`, `version`, `apkSize`, lease fields, bounded `history`);
- `add --file FILE | --apk APK` — validate exact `60+len1+len2` layout, dedupe
  by SHA-256, extract `0x544e3713` from a local APK by seeking only the ZIP
  tail/signing block (never reads the 1.36 GB body into memory); a duplicate of
  a burned/revoked block stays burned/revoked;
- `list [--status S]`, `status`, `verify` — inspect counts/files; `verify`
  reports missing, tampered, layout-mismatched and orphan blobs;
- `lease [--to NAME] [--ttl SEC] [--out FILE]` — lock-protected atomic claim
  (`.lock` with stale timeout), LRU rotation (never-leased first, then least
  recently leased), TTL expiry reaps back to `available`; `--out` writes the
  leased copy with mode `0600`;
- `release`, `revoke`, `burn` — `release` returns a lease; `burn` marks a
  server-rejected block (`LoginFailed error=8/11`) and `revoke` retires an old
  format; neither is ever leased again.

Default pool path is `<root>/.runtime/license-pool` (override `--pool DIR` or
`NULLS_LICENSE_POOL`). Tests: `tests/license-pool.test.js` (local synthetic
blocks/APKs, parallel lease race, TTL reap, verify failures; no network).

Initial genuine pool to seed (3 × 696 B): `35183bb4…` (local sidecar),
`18f4013e…` (bs-apk-mirror Release `v70.877` asset, Range-extractable),
`4aae76c2…` (nb-fresh Release `v70.877` asset, Range-extractable). Replenish
cost stays as in «Recommended pool architecture»: one full 1.36 GB GET per new
block; GitHub Release Range reads only fetch an already-produced run's block.

## Попытка обхода воркера/криптоанализа

Date: 2026-12-29 (second pass, on top of `e2434a0`). Scope: non-destructive HTTP
probes of the download chain and offline analysis of the three genuine 696-byte
blocks. Live probes: 23 lightweight requests to Nulls infrastructure, 2.3 s
spacing, `--max-filesize 131072`; the two Range-GETs to the APK were aborted as
soon as the cap was exceeded.

### Verdict

No worker bypass, cache-key confusion, licence API, or offline forgery shortcut
was found. The extra probes only uncovered a static `/bsupdate` landing page on
`mirror.dnull.xyz` that redirects back to `dnull.xyz/latest_bs`. `tempweb`
ignored `Range` with HTTP/2 and HTTP/1.1, `Accept-Encoding: identity` and `br`,
and every query variant tried; `nulls.gg` is behind a Cloudflare managed
challenge and returned no direct-link metadata.

Offline, the 692 non-length bytes remain statistically indistinguishable from
uniform random data. Using the field-A plaintext decoded in `e2434a0` as known
plaintext confirms that field A is only the client-readable half (JSON with
`licenseIssueTime`, `licenseIssuer: "cf-main"`, `acceptLanguage`,
`serverPublicKey`), while field B is an independently sized, server-private
token. Re-encrypting field A is possible with the embedded client secret key,
but field B cannot be produced; no key, generator, checksum or short-seed
shortcut was found. Cheapest legitimate source is still the reusable genuine
pool, replenished by a full APK GET on a GitHub Actions runner.

### Additional HTTP probes (23 requests)

| # | Request | Result |
| --- | --- | --- |
| 1 | `GET https://dnull.xyz/latest_bs` (Chrome UA) | `302` → `https://tempweb.nullsusercontent.com/fpapk/nb_70.877_release_27b91f81.apk`; `cf-cache-status: DYNAMIC`; no `set-cookie`, `alt-svc`, `vary`, `cache-control`, or `access-control-*` |
| 2–5 | same with `?licence=1`, `?format=json` + `Accept: application/json`, `?raw=1`, `Accept: application/json` | all `302`, byte-identical `location`; no content negotiation, no cookie set |
| 6 | `GET https://dnull.xyz/latest_bs/` | `404` (nginx/1.26.3 error page behind Cloudflare) |
| 7 | `GET https://dnull.xyz/robots.txt` | `200` 69 B, `cf-cache-status: BYPASS`; content: `Allow: /`, **`Disallow: /bsupdate`**, `Host: https://dnull.xyz` |
| 8 | `GET https://dnull.xyz/.well-known/security.txt` | `404` (nginx/1.26.3) |
| 9 | `GET https://dnull.xyz/bsupdate` | `301` → `https://mirror.dnull.xyz/bsupdate/`, `cache-control: no-store` |
| 10 | `GET https://mirror.dnull.xyz/bsupdate/` | `200` 2380 B static HTML (`last-modified` 2023-04-03, `cf-cache-status: DYNAMIC`); "NB Update" landing page, link + JS `window.location` back to `https://dnull.xyz/latest_bs`; no API, token or licence data |
| 11–12 | `GET https://mirror.dnull.xyz/robots.txt` then `/` | robots identical 69 B (`Host: https://dnull.xyz`); root `503` |
| 13 | `HEAD https://tempweb.nullsusercontent.com/fpapk/nb_70.877_release_27b91f81.apk` | `200`, `content-type: application/vnd.android.package-archive`, `accept-ranges: none`; **no** `content-length`, `etag`, `last-modified`, `cache-control`, `content-disposition`, `vary`, `alt-svc` or `access-control-*` |
| 14–17 | same HEAD with `?download=1`, `?licence=1`, `?format=json` + `Accept: application/json`, `?raw=1` | all `200`, same headers; query string has no effect |
| 18 | `HEAD .../nb_70.877_release_27b91f81.apk/` | `404` (`text/html;charset=UTF-8`) |
| 19 | `HEAD` APK + `Range: bytes=1357680000-1357680500` | `200`, `accept-ranges: none`; still no `content-length` or `content-range` |
| 20 | `OPTIONS` APK + `Origin` + `Access-Control-Request-Method: GET` | `405`, `content-length: 136`; no `access-control-allow-*` |
| 21 | `GET` APK + `Range: bytes=1357680000-1357680500`, HTTP/2, `Accept-Encoding: identity` | `200`, `content-length: 1360688785`, `accept-ranges: none`, no `content-range`; aborted at cap (`curl` exit 63) |
| 22 | `GET` APK + same `Range`, HTTP/1.1, `Accept-Encoding: br` | `200`, `content-length: 1360688785`, `accept-ranges: none`, no `content-encoding`; aborted at cap |
| 23 | `GET https://nulls.gg/servers/nulls-brawl/download/` (browser UA, `Range: bytes=0-131071`) | `403`, `cf-mitigated: challenge`, 5429 B managed-challenge page; no page/body metadata obtained |

The mirror pages and API search produced no other endpoint:

- `bs-apk-mirror` is still the only public mirror with a current 70.877 asset.
  `nb-fresh` is private; its removed `sigblock-latest` release returns `404` and
  its only tag is `v70.877`. `bs-apk-mirror` has no forks and no surviving older
  release assets.
- `bs-apk-mirror`'s workflow (`workflow_dispatch` + daily cron) downloads the
  APK, extracts `0x544e3713`, and now commits `licenses/<sha256>.bin` in
  addition to `client-license.bin`. Today `licenses/` contains only
  `35183bb4…`; a future run would add a fresh block to git. The workflow still
  works on the runner, not locally.
- `Merennor/nullsb-releases` `v70.877` asset is from 2026-11-23 (old rejected
  format, already listed above). `nullbrawlpro.com/old-version/` links only to
  `https://dnull.xyz/latest_bs` and `latest_bs_i`.
- GitHub code search for `nullsusercontent`, `fpapk`, `tempweb`, `latest_bs`,
  `544e3713`, `27b91f81` found no Worker source, no alternate host and no public
  licence endpoint beyond our repository and the mirror repos.
- Installed `gg.nulls.library` v2.0.3 (`Script Library`, 6.3 MB) exposes only
  script-service URLs (`scripting.nulls.gg`, `connect.nulls.gg`,
  `link.nulls.gg`, Supabase `library-proxy`/`settings-sync`); no APK/licence API
  strings were found.
- The installed game `base.apk` (readable at
  `/data/app/.../daniillnull.nulls.brawlstars.../base.apk`) contains the same
  `4aae76c2…` block as `nb-fresh`, so it is not a fourth sample.

### Offline comparison of the 696-byte blocks

Three current genuine blocks were compared: `35183bb4…` (local),
`18f4013e…` (`bs-apk-mirror` release asset), `4aae76c2…` (`nb-fresh` asset and
installed `base.apk`). Layout in all three: `hdr[0..55]` + `u16LE 195` +
`A[195]` + `u16LE 441` + `B[441]`.

- Only the four length bytes are constant across all three (`+56,+57` and
  `+253,+254`). Equal-byte counts for the pairs are `6`, `7`, `9`; subtracting
  the four length bytes leaves `2`, `3`, `5` random coincidences, versus
  `692/256 = 2.70` expected per pair. No 4-byte substring is shared by two
  blocks and there is no repeated aligned 16-byte chunk.
- Entropy (Shannon, bits/byte): header `5.651 / 5.486 / 5.593` (56 B), field A
  `7.049 / 6.962 / 7.037` (195 B), field B `7.513 / 7.562 / 7.478` (441 B).
  These match the finite-sample uniform expectation for those lengths. Pearson
  chi-square over 256 byte buckets (df=255): header `245.7 / 282.3 / 254.9`,
  A `231.7 / 247.4 / 229.0`, B `267.8 / 233.0 / 280.6` (all within 1.3σ).
  Ones-bit fractions are `0.498–0.540`; serial correlation is within `±0.102`;
  sliding 24-byte entropy ranges `4.14–4.58` (maximum possible `log2(24)=4.585`).
- Pairwise XOR entropies (whole 696 / header / A / B): `7.694/5.629/6.911/7.520`,
  `7.707/5.615/6.975/7.545`, `7.652/5.593/6.858/7.458` — no entropy drop, no
  repeating-key relation and no common prefix. Mean normalised Hamming distance
  at candidate XOR periods 1–32 stays in `0.43–0.49` (random expectation `0.50`,
  small-sample noise) with no outlier period. `zlib.compress()` yields 707 B for every block
  (`696 + 11` stored-block overhead); LZMA/bzip2 also expand.
- No fixed magic, ASN.1 SEQUENCE header or plaintext serialization marker; no
  printable strings beyond random 4–6 byte runs. No unkeyed hash or checksum relation was found:
  MD5/SHA-1/SHA-224/SHA-256/SHA-384/SHA-512/SHA3-224/256/384/512/BLAKE2b/2s of
  A, B, A‖B, B‖A, header, whole block, header‖A‖B and length-prefixed variants
  never match any 4–64 byte window of header/A/B; CRC32, CRC32C, Adler-32,
  FNV-1a-32, Fletcher-32 and Fletcher-16 of A/B/combinations are absent.
- The 64-hex server key from `config.json` (`656aa590…`) does not appear in any
  block, and no 64-byte window of any block verifies as an Ed25519 signature
  over A/B/header/full-block combinations under it. No 8-byte chunk of any block
  appears in `libg.so` (all three local copies) or `libwildcat.so`; the byte
  patterns `13374e54` and `544e3713` are absent from both libraries.

### Field B with field A known plaintext

The `e2434a0` decode of field A gives `len1 = 16 + len(JSON)`, with JSON
`version:1`, `licenseIssueTime`, `licenseIssuer:"cf-main"`, `acceptLanguage`,
`serverPublicKey` (fresh 32-byte hex per download). `len2` does **not** track
the JSON length:

| block | len1 / field A | JSON length | len2 / field B | if 16-byte tag: B plaintext |
| --- | --- | --- | --- | --- |
| `5c1b7f28…` (599) | 195 | 179 | 344 | 328 |
| `ad59a23c…` (598) | 195 | 179 | 343 | 327 |
| `35183bb4…`, `18f4013e…`, `4aae76c2…` (696) | 195 | 179 | 441 | 425 |
| `4b8a690f…` (698) | 195 | 179 | 443 | 427 |
| `a44cf06b…` (622) | 220 | 204 (+`allowUnsignedMods`) | 342 | 326 |
| `600d6de7…` (741) | 240 | 224 (`acceptLanguage` set) | 441 | 425 |
| `f0cd043a…` (808) | 294 | 278 (`acceptLanguage` set) | 454 | 438 |

Even two blocks with identical 179-byte JSON (`598` and `599`) differ by one byte
in `len2`, so field B contains request/server-side variable data independent of
field A. Additional offline checks on field B:

- Raw field-A JSON, the `serverPublicKey` hex/bytes and any 4–64-byte prefix of
  them are absent from B; SHA/MD5/BLAKE2/SHA3 hashes and CRC32 of the header, A,
  JSON, ephemeral key, nonce or concatenations do not occur in B; no Ed25519
  signature slice in A/B/header verifies under the decoded per-download
  `serverPublicKey` over the obvious messages.
- The client static key opens A only, not B (already tested in `e2434a0` in
  box/sealed-box/header-nonce/custom-NaCl layouts). Re-encrypting A with the
  client key is therefore possible, but a single flipped byte in A or B still
  yields `LoginFailed error=8`, so field B authenticates the block.
- The data are consistent with a server-private AEAD/box token (e.g. NaCl
  `crypto_box`/`secretbox`, AES-GCM, or a signed compressed payload) whose key
  is held by the `cf-main` Worker and the game backend, but the exact scheme is
  not observable from the client samples. A client-side key or format hint is
  not in `libg.so`, `libwildcat.so` or the decoded Wildcat script.

### Feasibility and recommendation

| Approach | Result |
| --- | --- |
| Worker/cache/debug bypass | No cacheable variant, query switch, Range path or debug endpoint found; `cf-cache-status: DYNAMIC`, `accept-ranges: none`, `cf-mitigated: challenge` on `nulls.gg`; Cloudflare Worker secrets are server-side |
| Alternate host / static APK with Range | Only `bs-apk-mirror` (one fresh block per workflow run); `Merennor` asset is the old rejected format; `nb-fresh` private; no other live mirror found |
| Licence API / launcher JS | No endpoint found in `dnull.xyz`/`mirror.dnull.xyz`/`gg.nulls.library`; `/bsupdate` is only a landing page |
| Brute-force key or hash | Field B is 327–438 bytes of high-entropy data with no unkeyed checksum; if keyed with ≥128 bits the search is ≥2^128, no offline oracle, and the only online signal is `error=8`; infeasible |
| Re-encrypt field A only | Cryptographically possible (client secret key is in the script) but rejected because field B still has to authenticate header+A; no shortcut |
| Server parser/exploit | Not attempted; would require live exploitation and is out of scope for this non-destructive pass |
| Genuine blocks | Pool of 3 works; replenish by full GET on a GitHub runner (`bs-apk-mirror` workflow_dispatch/daily cron, `licenses/<sha>.bin` commit, or private `nb-fresh`), then fetch with Range/raw sidecar. One run = one new block at ~1.36 GB runner ingress |

Recommendation: keep the 3-block private pool and the Actions-based
replenishment; treat field-A re-encryption as a dead end and do not spend time
on offline key/signature brute force. If a future block format changes, repeat
the field-A decode and the length comparison first; a new client-readable field
or a reused nonce/key would be the only realistic new opening. No new tool was
added because no working mint/bypass was found; `tools/license-pool.js` from
`e2434a0` already covers offline pool storage/dispensing.

## Поле B — углублённый оффлайн-анализ (18 образцов)

Date: 2026-12-29. Scope: offline, no live requests. Added 10 genuine 695/696 B
blocks from `nb-fresh` (`licenses/`) plus older genuine blocks recovered from
this repo's history (`698`, `597`, `595`, `723`) and existing local copies
(`598`, `599`, `622`, `741`); 18 unique blocks total. Decoder/table:
`node docs/scripts/fieldb-analyze.js DIR_OR_FILE...` (uses
`lib/resp/fast_vm_sym2.js`, no deps, no network).

### 1. 10 текущих образцов (695/696 B, 70.877)

`len1 / JSON` = длина поля A и длина расшифрованного JSON; `B−16` — оценка
длины открытого текста B, если overhead одного NaCl box / secretbox = 16 B.

| SHA-256 | size | len1 / JSON | len2 / B | B−16 | issueTime (UTC) | acceptLanguage | flags | serverPublicKey |
| --- | ---: | --- | --- | ---: | --- | --- | --- | --- |
| `35183bb4126cf6b0597698d1b7271680b23cb95d3835d20cb7d0c493ea3c0d4b` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 12:36:12 | null | - | `a7bc88bccae1fe618e0fe989eac44d052d59dcd2f44fa01e0fe74b234800962c` |
| `18f4013ea6d4cb26cd62d985f6ac94ab0b91ff5666da415c3b9f3bfca8e82846` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 20:13:58 | null | - | `40550ce82af13c46bdbf78493e91d106e0bc961b7efcf7b83f6d98603ca5545a` |
| `4aae76c2c4ead39b9f4f870a0e6ce670ca3c69a0a6b7b5402da662e6ec8330af` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 21:19:20 | null | - | `548c4715ce8dc865c6a34e0d6fb249019dc7ec9bbbe90b9cb40982659dbd3c54` |
| `55ffa8e15f62da8e74f4bd8eaae76ccbb7bb59070933f6dbb8460b76a57458f3` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 23:29:51 | null | - | `889b10e48f600d4d4920902c86fc54de955caa9b9c487dd241fd399e3bdd454f` |
| `ff26dbdaf450b7aa58ca48d2d5c752af3ce0d2c801f176b638f5498f616da65a` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 23:29:51 | null | - | `a356fd4ee835f98b40e96686ddf7d3eac59826ed5661636ef891b0a8545b7723` |
| `6ecbed865786f7900ae830e2e9a9518059e39e88b9da0d19714b6850aac16a84` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 23:29:53 | null | - | `5c36a709a91ecd8df523c3e6be0392e5fa2583ca0bcab09cc66310153ae8e507` |
| `1a3956ece34b94c2f1f73c10c702922abfdb850414a2e2e1599d33ebb01630ba` | 695 | 195 / 179 | 440 / 440 | 424 | 2026-12-28 23:29:57 | null | - | `87a7f8dce0c02f88ee37deb1d95b8cafaaca09a5378a141ffaa5ca6d0f3ee744` |
| `570d57320504ac2f39abc03b62c6afb5cf9cf7a662f0e9a9ce1f4390395b1945` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 23:29:58 | null | - | `74eca1370da1655a672b10e2becb1126c225162f3b6d5f94b70ef953b196375b` |
| `6432f88ac371f9736ce28e0cf5404fac6f5f1377da5a5535cfeca5f81c147e4e` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 23:40:26 | null | - | `cb861e70d0bcdded51a8f3153886ba750c9cc737109aee6e9a9cf48ef5d9f272` |
| `21bf276f8c37a538f61d14a44c23d5eec5d62424c5d4ece0ff71ee6035c163b6` | 696 | 195 / 179 | 441 / 441 | 425 | 2026-12-28 23:41:00 | null | - | `0e47ba51393fc16552bdca44fc7be6cdac759b0b2b115c909ff36b5b61a36a50` |

Старые подлинные блоки (тем же ключом и той же схемой A; сервер их сейчас не
принимает, но для анализа поля B они валидны; `808` из прежней таблицы локально
не сохранился, в подсчёт 18 не входит):

| SHA-256 (16) | size | len1 / JSON | len2 / B | issueTime (UTC) | особенности |
| --- | ---: | --- | --- | --- | --- |
| `7959217dd62981ab` | 723 | 220 / 204 | 443 / 443 | 2026-09-27 08:46:35 | `allowUnsignedMods:true` |
| `e5abe9172aeeb4da` | 595 | 195 / 179 | 340 / 340 | 2026-11-01 10:30:52 | - |
| `ad59a23cd8a4ca3a` | 598 | 195 / 179 | 343 / 343 | 2026-11-23 09:55:35 | - |
| `5c1b7f28cb31b480` | 599 | 195 / 179 | 344 / 344 | 2026-11-23 12:48:27 | - |
| `a44cf06b49b7978c` | 622 | 220 / 204 | 342 / 342 | 2026-12-07 11:19:53 | `allowUnsignedMods:true` |
| `1b82dfb608318824` | 597 | 195 / 179 | 342 / 342 | 2026-12-17 11:45:14 | - |
| `600d6de712b0807c` | 741 | 240 / 224 | 441 / 441 | 2026-12-19 17:36:04 | `acceptLanguage` ru-KZ… |
| `4b8a690fe8dda8a8` | 698 | 195 / 179 | 443 / 443 | 2026-12-27 10:46:23 | - |

### 2. Поле A воспроизведено детерминированно (18/18)

Для всех 18 блоков `secretbox(JSON, header.nonce, box.before(header.epk,
clientSk))` **байт-в-байт** совпадает с исходным полем A (не только
`open`), то есть поле A — обычный NaCl box с нулевой случайностью поверх
nonce; клиент может перешифровать A с любым JSON и валидным тегом при том же
заголовке. Это не помогает для B, но подтверждает: старые форматы (595–741)
используют тот же ключ, что и 696.

### 3. `epk` и `serverPublicKey` — настоящие X25519-ключи, не случайные 32 байта

- Во всех 18/18 блоках `header[0..31]` (`epk`) и 32 байта из
  `clientData.serverPublicKey` — канонические элементы поля Curve25519:
  значение `< 2^255−19` и старший бит (байт 31, бит 7) равен 0. Для случайных
  32 байт вероятность 18/18 с нулевым старшим битом `2^-18 ≈ 3.8e-6`.
- Это не Ed25519-ключи: проверка восстановления точки Ed25519 проходит лишь
  13/18 для `epk` и 8/18 для `serverPublicKey` (~половина, как и ожидается для
  случайных u-координат X25519); у Ed25519-ключей знаковый бит был бы случайным.
- Все 18 `epk`, 18 nonce и 18 `serverPublicKey` различны, повторов нет;
  `serverPublicKey` не выводится из `hash(epk/nonce/header/A/JSON)` через
  `scalarMult.base` (проверены sha256/blake2b и их reverse).
- Вывод: каждый блок несёт **две свежие X25519-пары** (публичные половины:
  `epk` в заголовке и `serverPublicKey` в A). `epk` — отправитель для A
  (box к клиенту); `serverPublicKey` — почти наверняка отправитель для B
  (box к серверу) или эфемерный серверный session key.

### 4. Энтропия и длина B

- 10 текущих B (4409 байт): Shannon `7.957` бит/байт, χ² (df=255) `254.8`,
  доля единиц `0.5026`, доля совпадающих байт в парах `0.0033` (ожидание
  `1/256 = 0.0039`), нет ни одной константной позиции по 10 образцам, нет
  повторяющихся 8-байтовых чанков, нет запаса/структуры (сжатие/ASN.1/DER
  заголовков нет). По 18 блокам (7447 B): `H=7.976`, χ² `251.5`. По
  статистике B неотличимо от равномерного случайного потока/шифртекста.
- **Длина B — единственный структурный сигнал, и она не случайна:**
  - `598` и `599` имеют одинаковый 179-байтовый JSON, но `len2` 343 и 344.
  - В одном запуске `1a3956…` (695 B) имеет `len2=440` при том же JSON 179 B,
    что и четыре соседних блока с `len2=441` (в те же секунды).
  - `622` (len1=220, JSON 204, `allowUnsignedMods`) → `len2=342`, а `723`
    (точно такой же JSON 204) → `len2=443`.
  - `741` (`acceptLanguage` +45 B к JSON) → `len2=441`, столько же, сколько у
    696 с `null`; `808` (из прежней таблицы, JSON 278) → `len2=454`.
  - Кластеры `len2`: ~340–344 (ноябрь–17 дек), ~440–443/454 (с 19 дек), при
    этом `serverPublicKey` и остальные поля A на длину не влияют однозначно.
- Следствие: B — не 64-байтовая подпись и не MAC фиксированного размера; это
  **данные/токен переменной длины** (открытый текст ≈ `len2−16` = 424–427 B в
  текущем формате и 324–328 B в старом, если overhead 16 B; либо ~400 B при
  встроенном 24-байтовом nonce). Разброс ±1–3 B при одинаковой схеме —
  типичная картина для JSON/токена с полем переменной длины или сжатого
  payload, а не для случайного padding (кластеры слишком узкие для равномерного
  случайного размера).
- Публичный чужой пример (не проверялся нами, метаданные из GitHub issue
  `Jaasssoooonnnnn/FirstLight_CR#5`): у Null's Royale тот же ID `0x544e3713`
  давал запись 596 B (`56 + u16 195 + 195 + u16 341 + 341`) 29 сен и 801 B
  7 окт. Это подтверждает ту же схему у другого продукта Nulls и что длина
  серверной части может меняться на сотни байт между загрузками/версиями.

### 5. Что проверено и отвергнуто оффлайн

Все проверки — на `35183bb4…` (и на всех 10 текущих для подписей), с
использованием **обеих** реализаций NaCl: `sn` (кастомная из Wildcat-скрипта,
которой реально открывается A) и `tweetnacl`:

| Гипотеза | Проверка | Результат |
| --- | --- | --- |
| NaCl box/secretbox к клиенту | Ключи `clientSk/clientPk`, `box.before(peer, clientSk)` для peer = `epk`, `serverPublicKey`, `clientPk`, `cfg serverPublicKey` (`656AA590…`), `B[0:32]`, `B[-32:]`, raw X25519 DH, HSalsa20-before; nonce = header nonce, zero, срезы/хвосты B, срезы ключей, `sha256`/`blake2b` от полей и пар (включая sealed-box `blake2b(epk‖pk,24)`), окрестность `nonce±8/XOR/reverse`; ct = B, `B[16:]`, `B[:-16]`, `B[24:]`, `B[32:]`, `B[56:]`, `B[16:-16]`, поворот тега; ~10^5 комбинаций | нет открытия |
| Secretbox с raw/hash/HKDF-подобными ключами от header/A/JSON/ключей/`cfg` | 228–310 ключей × 39–206 nonce × 13 срезов (включая встроенный nonce) | нет открытия |
| AEAD WebCrypto/libsodium | AES-256-GCM, AES-128-GCM, ChaCha20-Poly1305: 604 500 комбинаций (310 ключей × 39 12-байт nonce × 5 срезов × tag start/end × 5 AAD) | нет валидного тега |
| XChaCha20-Poly1305 | 27 360 комбинаций (76 ключей × 51 nonce × 7 срезов) | нет валидного тега |
| Сырой поток / reuse keystream | XSalsa20-keystream из `sn.secretbox(zeros, nonce, key)`: 8 056 (key,nonce), срезы B, проверка JSON/zlib/gzip/ASCII; keystream поля A на B (reuse nonce/key) | нет осмысленного открытого текста |
| Ed25519 / XEdDSA подпись | Все 64-байтовые окна B (378) × 10 блоков; ключи: Montgomery→Edwards конверсия (оба знака) для `serverPublicKey`, `epk`, `clientPk`, `cfg serverPublicKey` + raw-варианты; сообщения header/A/JSON/prefix/`hdr‖A`/len-префиксы/хэши/`B без окна`/`prefix‖B без окна`/`B с нулевым окном`; **798 144** проверки Node Ed25519 | 0 совпадений |
| DER/ASN.1, сжатие, хэши | поиск `30 44 02 20`/`30 45 02 21`/`30 81/82` в B; inflate/gzip/brotli/raw-deflate по срезам B; unkeyed MD5/SHA/BLAKE2/CRC (ранее на 3 блоках) | ничего |
| Повтор/структура | 8-байтовые чанки, позиционные константы, XOR-периоды (ранее), длина ↔ JSON/поля A | только длина B кластеризуется по датам |

### 6. Вывод и границы

**B — не случайный шум и не открытый текст.** Наиболее правдоподобная модель:
`cf-main` Worker выпускает блок из двух асимметричных конвертов под одним
заголовком `epk‖nonce`: A = NaCl box к клиенту (открывается статическим
`clientSk` из Wildcat-скрипта), B = второй NaCl box/AEAD к игровому серверу
(получатель — статический ключ сервера, например `serverPublicKeyHex` из
`config.json`, либо общий секрет Worker↔сервер; `clientData.serverPublicKey` —
эфемерный X25519-ключ отправителя B, который сервер получает, расшифровав A
известным ему `clientSk`). Альтернатива — B = AEAD/secretbox под серверным
ключом над JSON/токеном переменной длины; без серверного ключа эти варианты
неразличимы. Ни `epk`, ни `nonce`, ни `serverPublicKey` не повторяются
(18/18 уникальны), так что атаки на переиспользование nonce/ключа нет.

- **Ключ/генератор не извлекается:** серверный приватный ключ или общий секрет
  отсутствует в APK, Wildcat-скрипте, `libg.so`, `libwildcat.so` и dex; поле B
  никем на клиенте не проверяется и не читается (Wildcat fn116 открывает
  только A, дальше `setLicense`/`clientData`). Оффлайн-оракула для B нет;
  единственный онлайн-сигнал — `LoginFailed error=8`. Взлом X25519/NaCl/AEAD
  ≥2^128; перебор/подбор ключа невозможен.
- **Минтинг/пул:** ничего не меняется — нужны подлинные блоки; пул и
  пополнение через GitHub runner остаются единственным рабочим путём. Поле A
  можно перешифровать (18/18 детерминированно), но B от этого не появляется.
- **Что осталось непроверенным (нужен 1 живой логин, не выполнялся):** связано
  ли B с A/заголовком криптографически или сервер проверяет A отдельно.
  Поскольку A перешифровывается с валидным тегом при том же заголовке/nonce,
  блок «изменённый A (например, `allowUnsignedMods:true`) + родной B» — один
  решающий тест: принятие докажет, что B не зависит от A и сервер не сверяет
  их (тогда можно менять `clientData`, а возможно и заголовок с тем же B);
  отказ подтвердит привязку/сверку. Даже при принятии это не даёт нового B —
  пул всё равно требует подлинных блоков (если только сервер не примет
  ротацию заголовка с переиспользованным B, что маловероятно для box с
  заголовочным nonce/epk).

## Поле B: живой эксперимент

Date: 2026-12-29, 00:57–01:07 UTC. 7 ограниченных попыток входа (план — до 8),
интервал ~75–90 с, один и тот же сохранённый helper-аккаунт `0:281379512`
(временная копия). Каждая попытка шла через изолированный временный `root` с
`config.json`, указывающим на файл-кандидат; `client-license.bin`, `config.json`
и `accounts/` репозитория не изменялись. Одна попытка = обычный
`Client.connect()` (10100 ClientHello с сырым блоком-кандидатом → 20100
ServerHello → 10101 Login → 20103/20104), затем `close()`; `play` не
запускался. Молчаливых закрытий TCP и 20108-челленджа не было; все отказы —
явный `20103 LoginFailed error=8` (одинаковый 217-байтный payload: code=8,
`updateHost=https://t.me/nulls_ru`, сообщение «Null’s Brawl установлен
неправильно…», 40-байтный хвост), приходящий через ~0,3–0,4 с после 10101.
Подлинные блоки доходили до `20104 LoginOk` + `24101 OwnHomeData` (`online`).

Базовые блоки — два подлинных 696-байтных блока 70.877 из пула `nb-fresh`
(оба из таблицы выше, `licenseIssueTime` 2026-12-28 23:29:51 UTC):
`block1` = `55ffa8e1…` (`serverPublicKey` `889b10e4…`, issueTime
`1798500591036`), `block2` = `ff26dbda…` (`serverPublicKey` `a356fd4e…`,
issueTime `1798500591365`). `C4` (перешифровка A без изменений) не тестировался
живьём: оффлайн для 18/18 блоков она байт-в-байт совпадает с исходным A
(тест тождественен контролю).

### Матрица попыток

| # | Кандидат | Что изменено относительно genuine-блока | SHA-256 кандидата (16) | Время UTC | Результат |
| --- | --- | --- | --- | --- | --- |
| 1 | `S0_control` | нет: `block1` без изменений | `55ffa8e15f62da8e` | 00:57:47 | `20100` → **`20104 LoginOk`** → `24101`, online |
| 2 | `C1_time` | только A: `licenseIssueTime +1000 мс` (JSON те же 179 B), A перешифрован валидным тегом при тех же header/nonce/epk, B1 родной | `5210108e1229d0af` | 00:59:16 | `20100` → `20103 error=8` |
| 3 | `C2_spk` | только A: `serverPublicKey` = `serverPublicKey` блока 2 (валидный X25519), A перешифрован, B1 родной | `b9ef686a4fea430a` | 01:00:39 | `20100` → `20103 error=8` |
| 4 | `C3_swapB` | header+A1 без изменений; B ← B2 (оба `len2=441`) | `f39e416a3a52f2aa` | 01:02:31 | `20100` → `20103 error=8` |
| 5 | `C5_spk2_swapB` | A1 с `serverPublicKey` блока 2 + B2, header/nonce/epk и issueTime от блока 1 | `4d750b54c63ff8b8` | 01:04:00 | `20100` → `20103 error=8` |
| 6 | `C6_order` | только A: те же поля и те же 179 B, изменён лишь порядок JSON-ключей (`JSON.parse` идентичен), A перешифрован, B1 родной | `37031573604acad1` | 01:05:30 | `20100` → `20103 error=8` |
| 7 | `S1_control2` | нет: `block2` без изменений | `ff26dbdaf450b7aa` | 01:07:04 | `20100` → **`20104 LoginOk`** → `24101`, online |

Контрольные попытки 1 и 7 после серии отказов прошли штатно: `error=8` вызван
именно мутацией блока, а не аккаунтом, IP или исчерпанием попыток.

### Что доказано

1. **B не принимается независимо от A.** C1/C2/C6 меняют только поле A
   (валидный NaCl-тег, тот же `nonce`/`epk`, родной B1) — все три отвергнуты.
   Сервер не ограничивается проверкой B: он аутентифицирует/сверяет и A
   (расшифровывает A известным ему `clientSk` и сверяет с B/записью, либо
   байты A входят в B/AAD).
2. **Привязка байтовая, а не только «по полям».** C6 — семантически
   тождественный JSON (те же значения, та же длина 179 B, валидный тег), но
   другой шифртекст A — отвергнут. Значит сервер связывает шифртекст A/блок
   целиком (или хэш канонического A/запись в БД), а не только значения
   `licenseIssueTime`/`serverPublicKey`.
3. **B привязан к заголовку/A.** C3 (валидный B2 с чужим header+A1) и C5
   (согласованный `serverPublicKey` в A с B2, но header/nonce/issueTime блока 1)
   отвергнуты. Переставить B между блоками или подобрать A под чужой B нельзя.
4. **Сам B тоже аутентифицирован:** ранее флип байта в B (позиция 695) давал
   `error=8` (`APK-UPDATE.md`). Итог: сервер проверяет блок как единое
   связанное целое; A и B не валидируются независимо.

### Почему это согласуется с моделью B

- Клиент отправляет серверу **только сырой блок**: `ModernClientHelloMessage`
  пишет optional byte array из `NullsLicense.createHelloExtra()` =
  `[license 696 B][JSON hello][NUL]`; в `LoginMessage` (10101) лицензии нет.
  Разобранные поля `clientData` отдельно не отправляются.
- Wildcat-скрипт (`lib/resp/script.new.json`): fn118 инициализирует NaCl и
  кладёт статический `clientSk` (`98c9eb36…b2ed`), fn116/117 открывают **только
  A** (`clientData`). В атомах скрипта есть `license`, `clientData`,
  `setLicense`, `failed to pass client license to NTTitan:`, но нет
  `serverPublicKey`, `licenseIssueTime`, `allowUnsignedMods` — скрипт не читает
  эти поля JSON и не разбирает B. fn524 пишет `FP.license` сырыми байтами в
  ClientHello, fn525 в Login пишет только `apkSize ^ 4330295`. В `libg.so` нет
  строк/разбора `setLicense`, `serverPublicKey`, `licenseIssueTime`,
  `544e3713` (только текст лицензий Unicode).
- `config.serverPublicKeyHex` (`656AA590…0E8656`) — 32-байтный канонический
  X25519-ключ, извлечённый из `libg.so` (`LibgInspector`) и используемый
  `ModernCrypto` как статический транспортный ключ игрового сервера; это не
  per-block `serverPublicKey` из A (все 18+ различных, тоже канонические
  X25519, не Ed25519).
- Сервер **может** получить `serverPublicKey` из A: `clientSk` встроен в
  клиент/скрипт, и сервер сам минтил A, так что расшифровать A ему ничто не
  мешает. Модели, совместимые с матрицей: (M1) B = AEAD/NaCl-box к серверному
  ключу с AAD/хэшем header‖A или с hash(A/JSON) в открытом тексте; (M2) B =
  NaCl-box к статическому ключу сервера (`656AA590…`), где отправитель —
  `clientData.serverPublicKey`, плюс сверка/привязка A; (M3) Worker/сервер
  хранит в БД хэш/метаданные блока. Онлайн-оракул `error=8` их не различает.

### Эксплуатируемость и восстановление алгоритма

- **Принятых модифицированных кандидатов нет (0/5)**; attacker-controlled поля,
  которое сервер бы принял, не найдено. Перешифровка A не помогает: даже
  семантически тождественный JSON с другим порядком ключей отвергнут, а
  тождественная перешифровка даёт исходные байты A.
- **Выбор входа отсутствует:** путь скачивания — фиксированный URL, один
  свежий блок на полный 1.36 ГБ GET, параметров нет; выбранного
  `serverPublicKey`/nonce сервер не принимает (C2/C5 = `error=8`).
- **Перестановка/реплей B:** работает только исходный блок целиком; B нельзя
  использовать с другим A/header. Подлинный блок по-прежнему переиспользуется
  как есть (пул), но новых блоков это не минтит. Политика сервера по реплею и
  отзыву блоков неизвестна.
- **Ключ/алгоритм B не извлекается.** Единственный оракул — accept/`error=8`;
  утечек через ответ нет. В 18+ подлинных блоках нет повторов `epk`, nonce или
  `serverPublicKey`; B статистически неотличим от случайного/шифртекста; на
  клиенте нет ни ключа, ни парсера B. Перебор ключа ≥128 бит невозможен.
- **Теоретический low-order/chosen-`serverPublicKey`:** если B — box к
  статическому ключу сервера с отправителем `serverPublicKey` из A, выбор
  low-order точки мог бы обнулить общий секрет в реализации без проверки.
  Но для валидного B всё равно нужен `serverSk` или знание схемы открытого
  текста B; стандартный X25519/NaCl отклоняет нулевой shared secret; отличимого
  сигнала нет. Практического пути нет, не тестировалось.

### Остаточные неизвестные

- Точная примитив/схема B (NaCl box/secretbox, AES-GCM/ChaCha, подпись+payload
  или серверная запись в БД) и формат его открытого текста.
- Расшифровывает ли сервер A встроенным `clientSk` или сверяет только хэш A.
- Используется ли `serverPublicKey` из A как ключ отправителя для открытия B
  или это лишь метаданные/эфемерный ключ Worker.
- Политика реплея/отзыва/срока жизни блоков и поведение при low-order точках
  (текущим оракулом не проверяется).

### Вывод и следующие шаги

Поле B — серверный аутентификатор, связанный со всем блоком (header+A+B);
живой эксперимент подтвердил привязку и отсутствие независимой валидации A/B.
Менять `clientData` (включая `allowUnsignedMods`) или переставлять B нельзя,
алгоритм/ключ B из клиента не восстанавливается. Дальнейшие живые мутации
блока бессмысленны (тот же `error=8`); единственный рабочий путь — пул
подлинных блоков и пополнение через GitHub Actions (`bs-apk-mirror`/`nb-fresh`).
Открывать тему заново имеет смысл только при смене формата блока/новых полях,
повторе nonce/ключа/B или утечке серверного ключа/исходников Worker.

## Клиентский приватный пул (0.5.3)

Date: 2026-12-29. Модуль: `utils/LicensePoolClient.js`; инструмент:
`tools/license-pool-fetch.js` (npm `license:pool:fetch`, `license:pool:lease`);
интеграция: `lib/CLI.js` (`login`/`create-account`), `lib/Args.js`.

Публичный `client-license.bin` (`35183bb4…`) сейчас одинаков у всех и лежит в
открытом репозитории — его следует считать рискованным/публичным. Приватный пул
в `Patrick-9936/nb-fresh` (`licenses/index.json` + `licenses/<sha256>.bin`,
10 подлинных блоков, commit `45c6fa8`) даёт каждому аккаунту отдельный блок.
Пока `client-license.bin` не удалён из релиза, он остаётся fallback-путём.

### Включение

```sh
# приватный GitHub repo через API (токен только из env/config, не из argv)
LICENSE_POOL_TOKEN=$(gh auth token) NULLS_LICENSE_POOL=1 \
  node Program.js login --account accounts/bot-1.json --once --license-pool

# или флагами (токен всё равно из env/config)
LICENSE_POOL_TOKEN=... node Program.js login --account accounts/bot-1.json --once \
  --license-pool --license-pool-repo Patrick-9936/nb-fresh

# локальная копия пула (git clone nb-fresh / .runtime/license-pool / каталог licenses/)
node Program.js login --account accounts/bot-1.json --once --license-pool --license-pool-path /path/to/pool

# будущий VPS/Worker: JSON {licenses:[{sha256,url?}]} или сразу 696 байт
node Program.js login --account accounts/bot-1.json --once --license-pool --license-pool-url https://pool.example/licenses.json
```

По умолчанию пул **выключен** (тесты и входы без токена не ломаются).
Включается `--license-pool`, `config.json` → `"licensePool": true` (или объект
`{repo, dir, ref, url, path, rotation, timeoutMs, format, token}`), либо
`NULLS_LICENSE_POOL=1` (`0` — выключить; не-булево значение трактуется как путь
локального пула, совместимо с `tools/license-pool.js`). `--no-license-pool`
выключает явно.

| Источник | Настройка (env / флаг / config) |
|---|---|
| GitHub API (`api.github.com/repos/<repo>/contents/<dir>`) | `LICENSE_POOL_REPO` / `--license-pool-repo` / `licensePoolRepo` (default `Patrick-9936/nb-fresh`), `LICENSE_POOL_DIR` / `--license-pool-dir` / `licensePoolDir` (default `licenses`), `LICENSE_POOL_REF` / `--license-pool-ref` / `licensePoolRef` (default `main`), `LICENSE_POOL_FORMAT=raw|base64` / `--license-pool-format` (default `raw`, base64 — contents API JSON) |
| Токен | `LICENSE_POOL_TOKEN` → `config.licensePoolToken` / `licensePool.token` → `GITHUB_TOKEN` → `GH_TOKEN`; в argv флага нет, в логи/JSON/ошибки не попадает (маскируется) |
| HTTP-пул (VPS/Worker) | `LICENSE_POOL_URL` / `--license-pool-url` / `licensePoolUrl`: JSON `{licenses:[{sha256,url?,size?}]}` или `{licenses:{<sha>:{...}}}`, либо прямой ответ с 696 байтами (raw или `{content|base64}`); блоки по `url` записи или `<sha>.bin` рядом с URL списка; токен, если задан, уходит `Authorization: Bearer` |
| Локальный каталог | `LICENSE_POOL_PATH` / `--license-pool-path` / `licensePoolPath` / `file://` URL / `NULLS_LICENSE_POOL=/path`: `[licenses/]index.json` + `<sha>.bin`, скан `*.bin`, либо каталог `tools/license-pool.js` (`meta.json`, `burned/revoked` пропускаются) |

Таймаут сети: `LICENSE_POOL_TIMEOUT_MS` / `--license-pool-timeout` /
`config.licensePoolTimeoutMs` (default 8000 мс, 500–60000). Недоступный пул,
отсутствие токена, 401/403/404, rate limit или пустой пул **не вешают и не
роняют вход**: пишется предупреждение
`[license] pool unavailable: <причина> — using local client-license.bin`,
и вход идёт по локальному `client-license.bin` (с прежним автообновлением из
зеркала). При полученном lease автообновление публичного блока до входа не
запускается; минтинг (`--mint-license`) уступает пулу.

### Аренда, кэш, ротация

- Ключ аккаунта — `LicenseMint.accountKeyFor(root, accountPath, account)`:
  sha256 от относительного пути файла аккаунта, `hi`/`lo` и `deviceId`/
  `openDeviceId`/`androidId` (24 hex). Первые 8 байт
  `sha256("nulls-license-pool-pick-v1|<accountKey>|<generation>") % N` выбирают
  запись из отсортированного по sha256 списка живых блоков — одинаковый аккаунт
  всегда получает один и тот же блок (пока тот не сгорел/не истёк TTL/не
  запрошена ротация).
- Состояние в `<root>/.runtime/`: `license-leases/<account-key>.json` (lease:
  sha256, generation, source, leasedAt, expiresAt), `licenses/<sha256>.bin`
  (точные байты блока, режим `0600`; проверяются sha256 и раскладка
  `60+len1+len2`), `license-pool-burned.json` (локальный список сгоревших).
  Аренда и burn защищены файловой блокировкой (`.lock`, stale 15 с) и атомарной
  записью; блокировка на аккаунт предотвращает гонку двух процессов.
- Кэш: повторный `login` того же аккаунта берёт байты из
  `.runtime/licenses/<sha>.bin` без сети (даже если пул сейчас offline).
- Публичный блок не арендуется: если sha локального `client-license.bin`
  совпадает с записью пула (`35183bb4…` есть и в `nb-fresh`), она исключается из
  кандидатов и не переиспользуется из старого lease, пока жив любой другой блок.
  Если приватных блоков не осталось — `pool-exhausted` и fallback на локальный
  `client-license.bin` (тот же публичный блок).
- Ротация: `--license-rotate` — взять следующий блок сразу; `--license-pool-rotation SEC`
  / `LICENSE_POOL_ROTATION` / `config.licensePoolRotation` (число секунд или
  `true` = ротировать каждый вход) — lease истекает по возрасту; следующий
  `login` выбирает другой блок (generation+1, старый sha исключается при N>1).
- `LoginFailed error=8/11` на арендованном блоке: блок пишется в
  `.runtime/license-pool-burned.json`, в лог идёт
  `[license] block <sha> burned (error=8), leasing next`, затем одна попытка
  арендовать следующий блок (он исключается из кандидатов) и **один** повтор
  входа. Если живых блоков нет — `[license] pool has no replacement block: …`;
  при включённом auto-license срабатывает прежний путь обновления из зеркала,
  иначе возвращается исходная ошибка. Циклов нет (общий флаг `licenseRetried`).
- Логи (stderr, не stdout/JSON): `[license] leased <sha> from pool (github|url|local, 696 B[, cached|rotated])`.

### GitHub API: лимиты и кэш

Анонимный GitHub API — 60 запросов/час на IP; с токеном — 5000/час.
`list` делает 1 запрос (`contents/licenses/index.json`, при 404 — листинг
каталога), аренда — 1 запрос на блок; 10 блоков = ~11 запросов на «холодный»
пул. Блок кэшируется в `.runtime/licenses/<sha>.bin` и при повторном входе
того же аккаунта не скачивается; повторный `list` внутри leaseBlock кэшем
списка не пользуется (простая логика, 1 запрос на вход, если lease-файл
потерян; при живом lease сети нет вообще). При 403/429 с
`x-ratelimit-remaining: 0` возвращается `reason: rate-limit` с текстом про
5000 req/h; для 10 аккаунтов и редких ротаций лимита достаточно. Токен
храните только в env/приватном `config.json` (не коммитить; `config.json`
не игнорируется git — не кладите туда токен в публичный репозиторий).
`gh auth token` — удобный способ передать токен локально.

### Инструмент и npm

```sh
LICENSE_POOL_TOKEN=$(gh auth token) node tools/license-pool-fetch.js list
LICENSE_POOL_TOKEN=$(gh auth token) node tools/license-pool-fetch.js lease --account accounts/bot-1.json --json
node tools/license-pool-fetch.js lease --path .runtime/license-pool --account accounts/bot-1.json --rotate
node tools/license-pool-fetch.js burn --sha <sha256> --reason "LoginFailed error=8"
npm run license:pool:fetch   # = tools/license-pool-fetch.js list
npm run license:pool:lease -- --account accounts/bot-1.json
```

`--json` никогда не печатает токен (`config.tokenSet: true/false`, URL без query).
Тесты: `tests/license-pool-client.test.js` (локальный HTTP-мок GitHub API
base64/raw и URL-пула, локальный каталог, `file://`, детерминизм, кэш,
ротация/TTL, burn+re-lease, fallback без токена/offline, отсутствие утечки
токена, `NullsLicense.apply` на арендованном 696-байтном блоке, инструмент).
