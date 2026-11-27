# wildcat-art-runner — run the game's real WildCat (libwildcat.meow) headless in ART

Breakthrough: the game's native anti-cheat entry `Java_xyz_daniillnull_WildCat_meow`
runs headless in Termux using the device's real ART runtime (no root, no game UI).

## Toolchain (Termux)
- `pkg install d8 jadx` ; JDK (`javac`/`java`) already present; `/system/bin/app_process64` + `dalvikvm`.

## Layout that makes the script find the apk
The script locates libg.so's path and reads `(libgdir)/../../base.apk` for the
fingerprint + gp_key source (libNBS). So libg MUST be loaded from
`<root>/lib/arm64/libg.so` with the real apk at `<root>/base.apk`:
    wcroot/lib/arm64/libg.so      (= apk's lib/arm64-v8a/libg.so, 22401968 B = libg64.so)
    wcroot/lib/arm64/libwildcat.so, libc++_shared.so, deps…
    wcroot/base.apk -> /data/app/~~…/daniillnull.nulls.brawlstars-…/base.apk

## Run
    dex: javac -d classes WildCat.java ; d8 --min-api 35 --output . classes/.../WildCat.class ; chmod 400 classes.dex
    env: ANDROID_ROOT=/system ANDROID_ART_ROOT=/apex/com.android.art ANDROID_I18N_ROOT=/apex/com.android.i18n
         ANDROID_TZDATA_ROOT=/apex/com.android.tzdata ANDROID_DATA=<writable>
    run: dalvikvm -Djava.library.path=wcroot/lib/arm64 -Dwc.libs=wcroot/lib/arm64 \
         -cp classes.dex:<game classes.dex> xyz.daniillnull.WildCat <dataPath>
    (classes.dex MUST be chmod 400 — ART rejects writable dex. Needs the game's
     classes.dex for daniillnull.nulls.mods.loader.ModificationLoader.)

## Result so far
- meow(dataPath, "daniillnull.nulls.brawlstars", "70.877", "release")
  -> {"ok": true, "details": {"error_code_primary": 0, ...}}  (primary script PASSES)
- releaseBlocking fires with null; request() never called.
- NO libg hooks installed (mem-vs-file diff of libg .text = 0 patched words),
  NO gp_key module loaded, NO portal child forked.

## Interpretation / remaining blocker
`meow` runs only the "primary" attestation script (returns ok). The login-signing
hook (reconstructed make_139 "boxFix" = crypto_sign, keyed by the LSB gp_key in
`brawl70.877armv8_prepared_flattened_gp_key_lsb.so`) is NOT installed by a bare
meow. It installs during the full game login flow (NTTitan/libg) or is gated by an
anti-analysis check that detects this is not the real game process (name/uid/portal).
Next: drive libg's NTTitan login path in this same ART process so the hook installs
and fires, then capture the signed Login (or the setLicense/clientData bridge call).
