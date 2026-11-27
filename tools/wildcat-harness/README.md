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
