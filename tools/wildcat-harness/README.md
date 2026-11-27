# Wildcat headless harness (v70, libwildcat.so 10685496B, sha1 d73a072b…)

PROVEN: libwildcat runs HEADLESS (no JVM, no libg needed for the worker).
- dlopen("libwildcat.so") alone works (.init_array runs; deps libm/liblog/libdl/libc).
- Worker (file vaddr 0x56e304; resolve via load bias from dlsym("wildcat_js_request")=0x570e30):
    char* worker(const char* cpk, const char* package, const char* version, const char* build_type)
  worker("<CPK hex>", "daniillnull.nulls.brawlstars", "70.877", "release")
    -> {"ok": true, "details":{"error_code_primary":0,...}}
  i.e. it FETCHES (http://wildcat-api.royalegame.win, reachable), DECRYPTS and
  EXECUTES the per-cpk 138KB QuickJS wildcat script successfully.
- Getters after a run: wildcat_js_get_signed_script[_size] (still-encrypted signed
  script), wildcat_js_get_data_path (returns the cpk). run.c demonstrates all this.

Delivery model (fakeenv6.c explores it):
- globals 0xa3c428 = JavaVM* (meow init 0x570a1c does vm->GetEnv), 0xa3c430 =
  jclass (NewGlobalRef of FindClass of a class name @libwildcat:0xf8f65).
- wildcat_js_request calls a Java STATIC method:  String request(String)
  (GetStaticMethodID name="request" sig="(Ljava/lang/String;)Ljava/lang/String;",
   CallStaticObjectMethod). This is a script<->Java request/response bridge, NOT
   the license/clientData delivery.

Still open: the login license/clientData are injected by the script's Gum
Interceptor on libg's ClientHello/Login encode, which needs libg.so loaded (its
heavy EGL/fmod/libscid deps) and the encode to be driven. That is the remaining
work to obtain clientData for the login body field +0x170.

Build: clang run.c -o run -ldl   (offsets are specific to THIS libwildcat build)

## Update: full headless platform assembled on-device (arm64)
- libg.so ALSO loads headless once the game's own libs are provided:
  extract `lib/arm64-v8a/*.so` from base.apk (world-readable) into ./glibs, then
  LD_LIBRARY_PATH=./glibs:/system/lib64. Deps: libscid_sdk, libfmod, libfmodstudio,
  libsentry[-android], libc++_shared (all in the APK); libEGL/GLESv3 from /system.
- combo.c: dlopen libg.so + libwildcat.so, then worker(cpk,pkg,ver,release) -> ok:true.
  So the wildcat script can now find libg to install its Gum interceptors.

NOTE: Codespace/Actions do NOT help here — these are arm64 Android .so files; the
phone is native arm64 and is the correct environment. x86 CI would need qemu + an
Android runtime (harder).

## Reassessment of the login gate
- Crypto is correct for login: the encrypt fn (0xbbee68) picks seal 0x8056ec when
  the session is NOT established (login) vs 0x805b88 (session, extra key arg x20).
  The engine reproduces 0x8056ec, so login crypto is right.
- The "clientData -> login +0x170" hypothesis is now doubtful: the real 284B body
  vs our 239B fresh-reg body is ~45B, explainable by a real passToken + longer
  device ids, not a large injected blob. +0x170 may be empty in real logins too.
- Next definitive step (platform ready): run the wildcat worker with libg loaded
  so the script installs its interceptors, then drive libg's own LoginMessage::encode
  (0x104befc) / ClientHello::encode and diff the output with vs without the
  interceptor to see EXACTLY what wildcat injects into the login — resolving the
  gate empirically instead of by hypothesis.
