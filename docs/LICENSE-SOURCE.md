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
