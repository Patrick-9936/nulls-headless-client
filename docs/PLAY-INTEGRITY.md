# Login `+0x178` (`str178`, field 22) — what it is, where it comes from, how to obtain a valid value

Binary: `~/nh-work/apk-extract/lib/arm64-v8a/libg.so` (aarch64, 22,401,968 bytes, PT_LOAD0 `offset == vaddr == 0`, so file offsets below are virtual addresses).
APK: `daniillnull.nulls.brawlstars` 70.877 (`~/nh-work/base.apk`, `~/nh-work/game.dex`, `~/nh-work/jadx-out`).

## TL;DR

- `+0x178` is **Login message field 22**. It is copied from one global `std::string` at **`0x150ba40`**.
- `0x150ba40` is written by the JNI export **`Java_com_supercell_titan_GameApp_setDeviceVerificationResult` @ `0x757b54`** → `0x6b98c4`: it stores the Java-supplied string verbatim. If the string starts with `FAIL` or `OK` it returns quietly; otherwise (and if the second boolean is `false`) it records `safetynet_failed_time = time(NULL)` in the native KV store.
- If the integrity "feature" is not declared/available (int at `0x1458af8` == 2), `0x6b9a08` writes the literal **`safetynet or google play integrity api feature not declared`** (`0x1f24db`) into `0x150ba40`.
- The native side asks Java for an app attestation token via JNI: `com/supercell/titan/PromonTitan.getAppAttestationResposeToken([B)[B` (`0x7b7d2c`, thunk `0x6b9400`, called at `0x8058d4`).
- In this APK both Java endpoints are **stubs**: `PromonTitan.getAppAttestationResposeToken(byte[])` is literally `return bArr;`, `GameApp.testDeviceIntegrity(byte[])` is an empty `{}`; the dex contains **no Play Integrity / SafetyNet classes**. Hence state 2, hence the error literal in field 22 — exactly the 253-byte Login that was captured.
- `attestation.js` (`nexus.protocol.NexusAttestation`, 32-byte challenge → 80-byte response) **does not fit** either channel: not the 24-byte session `resp` (Wildcat script, 24-byte ServerHello token), and not `+0x178` (a Java `String` = Play Integrity/SafetyNet result).

---

## 1. Hard evidence in `libg.so`

| Address | Item | Evidence |
|---|---|---|
| `0x150ba40` | global `std::string` feeding `+0x178` | static init to `""` at `0x6bb660` (strings `0x150ba18/0x150ba28/0x150ba40/0x150ba50/0x150ba60` = empty, empty string literal `0x1c7b04`); getter `0x6b99a0` returns `&0x150ba40` |
| `0xbbed74` | Login encode reads it | `bl 0x6b99a0` → `mov x1,x0` → `bl 0x104ca98` (writes field at `+0x178` per audit). Next: `bl 0x6b9aa4` → `0x150ba50` → `0x104caa0`, `bl 0x6b9ab0` → `0x150ba60` → `0x104caa8` (next two fields; both globals are only initialized empty and never written → always `""`) |
| `0x6b98c4` | actual writer of `0x150ba40` | `fcn.006b98c4(arg0, arg1, s)`: `0x150ba40 = s` (`bl 0x6b0b38`); `starts_with(s,"FAIL")` (`0x6b2e00`, literal `0x1cc50f`) → return; `starts_with(s,"OK")` (literal `0x1d0bef`) → return; `if ((arg1 & 1) == 0)` → `"safetynet_failed_time"` (`0x1dcbbd`) + `time(NULL)` + KV insert into map `0x150bb10` under mutex `0x150bb40` |
| `0x757b54` | JNI export that calls `0x6b98c4` | `Java_com_supercell_titan_GameApp_setDeviceVerificationResult` (dynsym idx 763, name string at file `0x15521ba`). Converts the `jstring` arg (x4) via `0x6b02a8` to UTF-8 `std::string`, then calls `0x6b98c4(w2?!=0, w3!=0, str)`. Java decl (`GameApp.java:339`): `public static native void setDeviceVerificationResult(boolean z3, boolean z4, String str);` |
| `0x6b9a08` | writes the error literal | if `*(int*)0x1458af8 == 2`: `iVar1 = *(void**)0x150baf0; *(void**)0x150baf0 = 0; if (iVar1) { string = 0x1f24db; 0x150ba40 = string; } return 1;` else if state != 2 return 1; else return 0 |
| `0x1f24db` | `"safetynet or google play integrity api feature not declared"` | Supercell's own string in libg `.rodata` (not a Google/GMS library message) |
| `0x1dcbbd` | `"safetynet_failed_time"` | also used around `0xbbd8e0`: reads the key from KV store `0x151c5b8`, parses an int, compares `now - stored` against `0x7081` = **28801 s (8 h + 1 s)** to set a "recently failed, don't retry" flag / refresh the entry; `0x6b951c` clears/updates it |
| `0x6b2e00` | `std::string::starts_with(const char*)` | strlen(prefix) ≤ size + `memcmp` → bool |
| `0x150baf0` / `0x150baf8` | pending byte buffer + size | filled by `0x6b99ac(arg1,len)` (called at `0x80e380`); consumed/cleared by `0x6b9a08` |
| `0x7b7d2c` | JNI call to Java `PromonTitan` | `std::vector<uint8_t>` → `JNIEnv->GetStaticMethodID(cls, "getAppAttestationResposeToken", <built sig>)` → `CallStaticObjectMethodV` → `std::vector<uint8_t>`. Class `com/supercell/titan/PromonTitan` (`0x22a2b4`), name `getAppAttestationResposeToken` (`0x214c46`); jclass cached at `0x1514a58`; name/id struct at `0x1514a60` (guard), `0x1514a68` (name ptr), `0x1514a70` (methodID). `0x7b803c` gets the methodID (JNIEnv vtable `+0x388`), `0x7b8260` calls it (vtable `+0x398`) |
| `0x6b9400` | thunk `b 0x7b7d2c` | called with a local `vector<uint8_t>` at `0x8058d4` inside the large function starting ~`0x804750` (attestation request path; result vector processed with `+0x19`, 0x18/0x40 sizes — signing/hash packing). Only BL/B caller of `0x6b9400` is `0x8058d4`. |
| `0x1458af8` | feature/attestation state int | checked `== 2` in `0x6b9a08`; `2 || 0x23` failure gates at `0x7c9e54`, `0x81a618`, `0x8dbd20`, `0xb90328`, `0xbabeb0`, `0xbbad08`, `0x7ec750`; `0x6bbde8` checks `!= 0x1c` |

### Writer logic (from r2ghidra `pdg` of `0x6b98c4`)

```c
fcn.006b98c4(ulong unused, int64_t flag, std::string s) {
    0x150ba40 = s;
    if (starts_with(s, "FAIL")) return;
    if (starts_with(s, "OK"))   return;
    if ((flag & 1) == 0) {
        key = "safetynet_failed_time";
        time_t now = time(NULL);
        lock(0x150bb40);
        if (kv_has(0x150bb10, key)) kv_set(0x150bb20, ...);
        kv_update(0x150bb10, key, now);   // 0x7bde38
        unlock(0x150bb40);
    }
}
```

So native's only interpretation of the string is: `FAIL…` / `OK…` are recognised status prefixes; anything else (on a still-unverified attempt) stamps `safetynet_failed_time` (8 h retry cooldown). The string itself is stored verbatim and becomes Login field 22.

## 2. End-to-end flow (real client)

```
libg (native): build byte[] challenge/request
   └─ JNI: PromonTitan.getAppAttestationResposeToken([B)[B        (0x7b7d2c / 0x6b9400 / call @0x8058d4)
         (in the real app this Java method is the Promon/Play-Integrity-backed attestation provider)
libg (native): pending buffer saved via 0x6b99ac -> 0x150baf0
Java:          GameApp.testDeviceIntegrity(byte[])  → real implementation requests Google integrity token
         on result → GameApp.setDeviceVerificationResult(z3, z4, str)  (Java -> native)
   └─ libg: Java_com_supercell_titan_GameApp_setDeviceVerificationResult  (0x757b54)
            → 0x6b98c4: 0x150ba40 = str   (+ failure timestamp bookkeeping)
if state[0x1458af8] == 2 (feature not declared/unavailable) and pending buffer exists:
   └─ 0x6b9a08: 0x150ba40 = "safetynet or google play integrity api feature not declared"
Login encode (0xbbed74): field[22] (+0x178) = 0x150ba40
                         field[23]          = 0x150ba50 (always "")
                         field[24]          = 0x150ba60 (always "")
```

Java declarations (`~/nh-work/jadx-out/sources/com/supercell/titan/`):

- `GameApp.java:339` — `public static native void setDeviceVerificationResult(boolean z3, boolean z4, String str);`
- `GameApp.java:939` — `public static void testDeviceIntegrity(byte[] bArr) {}` ← **empty stub in this APK**
- `PromonTitan.java:9` — `public static byte[] getAppAttestationResposeToken(byte[] bArr) { return bArr; }` ← **identity stub in this APK**

Dex/manifest facts for this APK:

- `game.dex` has **no** SafetyNet / Play Integrity classes (`strings game.dex | grep -E "Lcom/google/android/gms/(safetynet|integrity)"` → none; `Integrity`/`SafetyNet` → none). The only GMS classes compiled in are 12 `com.google.android.gms.common.*` / `dynamite` + Firebase messaging classes.
- Manifest (`aapt2 dump badging/xmltree`): package `daniillnull.nulls.brawlstars`, versionName `70.877`; application class `com.supercell.brawlstars.GameApp`; no `safetynet` / `integrity` / `attest` metadata; only `com.google.android.gms.version` + Firebase/Sentry/Wildcat entries.
- `lib/arm64-v8a/`: only `libg.so`, `libc++_shared.so`, `libfmod*.so`, `libscid_sdk.so`, `libsentry*.so`, `libwildcat.so` — no `libpromon*.so`.

Conclusion: on this build the Java attestation layer was replaced with stubs; nothing can declare/produce the integrity result. Native falls back to writing the diagnostic error literal into the global, and the Login built by the mod client literally carries `"safetynet or google play integrity api feature not declared"` in field 22 (matches the captured 253-byte body). The server rejects that silently (FIN) and burns the IP.

## 3. What the phrase means / which Google API

- The literal is Supercell's own sentinel string (`0x1f24db` in libg), emitted at `0x6b9a48` when state int `0x1458af8 == 2`. It means: *this client build does not declare / wire the SafetyNet-or-Play-Integrity feature*, so no attestation result exists and native fills the field with this error text. It is not a Google library exception text.
- The real feature is the **app/device attestation** Supercell added to Login v70: the Java side (`GameApp.testDeviceIntegrity` + `PromonTitan.getAppAttestationResposeToken`) would obtain a **Google Play Integrity** token (or historically SafetyNet Attestation) and hand it to native via `setDeviceVerificationResult`.
- **SafetyNet Attestation** is deprecated (2022) and was **switched off in January 2025** (attest calls now fail with NETWORK_ERROR). A current client must use the **Play Integrity API** (`com.google.android.play:integrity`; `IntegrityManager` / `StandardIntegrityManager`). The token is a base64url/JWT-like string (typically ~1–2 KB), bound to the calling app's package name + signing certificate; the server verifies it with Google (`decodeIntegrityToken` using its linked Google Cloud project; standard requests for off-Play apps need `cloudProjectNumber`; `requestHash` optionally binds a challenge/nonce).
- For the official app (`com.supercell.brawlstars`, Supercell signing cert) Play Integrity can return `PLAY_RECOGNIZED`; for the mod package (`daniillnull.nulls.brawlstars`, different cert) any token requested from it would carry `appIntegrity = UNRECOGNIZED_VERSION` (and likely `UNLICENSED`).
- No cloud-project number or Play Integrity code is present in this APK/dex; it would have to come from the official Supercell APK's real Java implementation.

## 4. `attestation.js` — verdict: **does not fit**

`/storage/emulated/0/Download/Telegram/attestation.js` (64 lines, read in full) is a JS port of `nexus.protocol.NexusAttestation / protocol.a` from "aaa.zip":

- Input: 32 raw bytes or 64 ASCII hex chars.
- Output: 80 bytes = 8-byte random nonce + 9 little-endian 64-bit words produced by the chain `x = x*1027 + payload[i]` (signed 64-bit), where payload = `timestamp` (8) + transformed challenge (4×8, chain `cur - prev*1027`) + `HMAC-SHA256(key=transformedChallenge, msg=ASSET_IDENTITY 32B)`; `ASSET_IDENTITY = f9e4fcc1…5154`.
- `prepareLogin(client, challenge)` → `client.sendLogin(challenge, encodeResponse(challenge), 'nexus-apk-port')`.

Comparison against the two possible slots:

1. **24-byte session `resp`** (Login envelope plaintext `[0x18][resp 24][nonce 24][Login body]`, see `docs/V70-STATUS.md`):
   - ServerHello token is **24 bytes** (frame: `u32 24 | 24-byte token | ffffffff`), and the server expects the deterministic **24-byte `computeResp(token).resp`** from the Wildcat script (already solved in `lib/resp`, control vector in `V70-STATUS.md`).
   - `attestation.js` wants a 32-byte challenge and returns 80 bytes; it does not implement the Wildcat VM. It cannot reproduce the 24-byte expected value. (laserjs' `sessionResponse`/`acceptHello` is already fed by `lib/resp`.)
2. **`+0x178` (Login field 22)**:
   - Field 22 is a Java-provided `String` (UTF-16 `jstring` → UTF-8 `std::string`) delivered by `GameApp.setDeviceVerificationResult`; it is a Play Integrity/SafetyNet result text, not an 80-byte binary blob.
   - `libg.so` contains no `nexus`/`protocol`/`ASSET_IDENTITY` strings (grep counts: `nexus` 0, `asset_identity|ASSET_IDENTITY` 0, raw bytes `f9 e4 fc c1` 0). `challenge` strings in libg are only game UI keys (`challenge_coming_soon`, `CHAMPIONSHIP_CHALLENGE_*`, …).
   - `nexus.protocol.*` classes do not exist in this APK's dex.
   - The native code's context is `PromonTitan.getAppAttestationResposeToken` + `setDeviceVerificationResult` + `safetynet_failed_time` — nothing about Nexus/AAA attestation.

**Verdict: unrelated to v70's Login gate.** It neither fits `+0x178` nor the 24-byte `resp`. Keep `lib/resp` for the envelope `resp`; `+0x178` must be a Play Integrity/SafetyNet attestation string produced by an Android app with GMS.

## 5. Phone state (checked on this device)

- `pm list packages`: `com.google.android.gms`, `com.android.vending` (Play Store), `com.google.android.gms.location.history`, `com.google.android.gms.supervision` present; `com.nulls.loader`, `gg.nulls.library`, `daniillnull.nulls.brawlstars` installed; **no** `com.supercell.brawlstars` (official app not installed).
- Device: POCO `25028PC03G` (serenity), Android 15 (SDK 35); `ro.build.fingerprint = POCO/serenity_p_ru/serenity:15/AP3A.240905.015.A2/A15.0.12.0.VGWRUXM:user/release-keys`; `ro.boot.verifiedbootstate = green`; `ro.build.tags = release-keys`.
- So the hardware/ROM looks certified (locked, green, GMS + Play Store present): GMS on this phone *can* mint Play Integrity tokens for a properly installed, Play-recognized app. It cannot do so for the stubbed mod APK because the mod's dex has no integrity code and its package/cert is not Play-recognized.

## 6. Ranked options to get a passing `+0x178`

1. **Use the official app's real Java layer on this device (highest chance of a server-accepted value).**
   Install the genuine `com.supercell.brawlstars` APK (real Supercell cert; Play-recognized) and capture what its `GameApp.testDeviceIntegrity` / `PromonTitan.getAppAttestationResposeToken` produces. On this device (GMS + Play Store, verifiedboot green) Play Integrity can issue a token whose verdict is `PLAY_RECOGNIZED`. Hook/instrument (Frida/LSPosed) `GameApp.setDeviceVerificationResult(boolean, boolean, String)` to observe the exact `str` (raw Play Integrity token? `"OK…"` prefix? verdict?) and the two booleans, plus the cloud project number / requestHash used. Then feed a fresh value into the headless client's `str178`. Caveats: token is bound to official package+cert; short TTL and possibly requestHash-bound → need per-login capture or in-process hook; server may expect a fresh token per login.
2. **Rebuild/replace the Java attestation layer in the mod APK.**
   Add the Play Integrity AAR (`com.google.android.play:integrity`) or call GMS Integrity directly, implement `GameApp.testDeviceIntegrity(byte[])` / `PromonTitan.getAppAttestationResposeToken(byte[])` to request a token (with the cloud project number extracted from the official APK), and call the native `GameApp.setDeviceVerificationResult(...)` with the token and proper booleans. This can produce a **real Google-signed Play Integrity token** on this phone, but `appIntegrity` will be `UNRECOGNIZED_VERSION` (package `daniillnull.nulls.brawlstars` + non-Supercell cert). Works only if the server merely decodes/validates the token with Google and does not require `PLAY_RECOGNIZED`/`LICENSED` (unknown; medium chance). Also must match the exact `str` format the native/Java contract expects.
3. **Reverse the official Brawl Stars APK first.**
   Decompile its `GameApp.testDeviceIntegrity`, `PromonTitan.getAppAttestationResposeToken`, and search for `IntegrityManager` / `IntegrityTokenRequest` / 12-digit `cloudProjectNumber` / requestHash/challenge. This answers (a) exact string format passed to `setDeviceVerificationResult`, (b) whether SafetyNet is still used at all (probably not), (c) project number needed for option 1/2. Cheap and no live-IP risk; do this before any login attempt.
4. **Only if the server check is superficial (format/prefix only):** test synthetic token-like strings (long base64url `eyJ…`, or the `OK…` prefix path) from a **disposable IP only**. Evidence against: `""` and the error literal are both rejected silently, and the native `OK`/`FAIL` prefixes are only internal bookkeeping, not a server-validated token. Low confidence; do not test on the main IP.
5. **Do not pursue:** `attestation.js`/nexus port, `''`, the error literal, or globals `0x150ba50`/`0x150ba60` (always empty; no writers in libg).

## 7. Key constants quick reference

| Constant | Value |
|---|---|
| global string | `0x150ba40` |
| Login read site | `0xbbed74` (getter `0x6b99a0` → `0x104ca98` = `+0x178`) |
| setter logic | `0x6b98c4` |
| JNI export `setDeviceVerificationResult(ZZLjava/lang/String;)V` | `0x757b54` (name string file `0x15521ba`) |
| error-literal setter | `0x6b9a08`; literal `0x1f24db` |
| failure timer key | `0x1dcbbd` (`"safetynet_failed_time"`), cooldown `0x7081` = 28801 s |
| status prefixes | `0x1cc50f` `"FAIL"`, `0x1d0bef` `"OK"` (checked by `0x6b2e00` starts_with) |
| JNI call to Java | `0x7b7d2c` (`PromonTitan.getAppAttestationResposeToken([B)[B`), thunk `0x6b9400`, call site `0x8058d4` |
| class / method strings | `0x22a2b4` `"com/supercell/titan/PromonTitan"`, `0x214c46` `"getAppAttestationResposeToken"` |
| state int | `0x1458af8` (`== 2` → "feature not declared") |
| pending byte buffer | `0x150baf0` ptr, `0x150baf8` size (set by `0x6b99ac`) |
| empty sibling fields | `0x150ba50`, `0x150ba60` (getters `0x6b9aa4`, `0x6b9ab0`) |
