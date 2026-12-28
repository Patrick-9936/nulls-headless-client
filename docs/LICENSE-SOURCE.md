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
- The block cannot be derived or minted client-side: the 692 opaque bytes are
  high-entropy (header ~5.5, field A ~7.0, field B ~7.5 bits/byte), only the
  two length fields match between downloads, and both fields are authenticated
  by the server (a single byte flip in either field gives
  `LoginFailed error=8`). No generator, key or `0x544e3713` constant exists in
  `libg.so` (22.4 MB) or `libwildcat.so` (10.7 MB, extracted from the APK).
  The Wildcat script only reads the block from `base.apk` and forwards it to
  `NTTitan` (`setLicense`), it does not create or transform it.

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
