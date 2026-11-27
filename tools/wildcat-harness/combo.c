#include <stdio.h>
#include <dlfcn.h>
#include <stdint.h>
typedef char* (*worker_t)(const char*,const char*,const char*,const char*);
#define V_REQ 0x570e30
#define V_WORKER 0x56e304
int main(int argc,char**argv){
  void* lg=dlopen("libg.so",RTLD_NOW|RTLD_GLOBAL);
  printf("libg: %s\n", lg?"OK":dlerror());
  void* h=dlopen("libwildcat.so",RTLD_NOW|RTLD_GLOBAL);
  if(!h){printf("wc: %s\n",dlerror());return 1;}
  uintptr_t base=(uintptr_t)dlsym(h,"wildcat_js_request");
  worker_t worker=(worker_t)(base-V_REQ+V_WORKER);
  char* r=worker(argv[1],argv[2],argv[3],argv[4]);
  printf("worker(with libg loaded): %s\n", r?r:"(null)");
  return 0;
}
