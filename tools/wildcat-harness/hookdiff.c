#include <stdio.h>
#include <dlfcn.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
typedef char* (*worker_t)(const char*,const char*,const char*,const char*);
#define V_REQ 0x570e30
#define V_WORKER 0x56e304
int main(int argc,char**argv){
  void* lg=dlopen("libg.so",RTLD_NOW|RTLD_GLOBAL); if(!lg){printf("libg %s\n",dlerror());return 1;}
  // find libg exec range from maps
  uintptr_t start=0,end=0; FILE*f=fopen("/proc/self/maps","r"); char l[512];
  while(fgets(l,sizeof l,f)){ if(strstr(l,"libg.so")&&strstr(l,"r-xp")){ sscanf(l,"%lx-%lx",&start,&end); break; } }
  fclose(f);
  size_t sz=end-start; printf("libg exec %#lx-%#lx (%zu KB)\n",start,end,sz/1024);
  unsigned char* snap=malloc(sz); memcpy(snap,(void*)start,sz);
  void* h=dlopen("libwildcat.so",RTLD_NOW|RTLD_GLOBAL);
  uintptr_t base=(uintptr_t)dlsym(h,"wildcat_js_request");
  worker_t worker=(worker_t)(base-V_REQ+V_WORKER);
  char* r=worker(argv[1],argv[2],argv[3],argv[4]);
  printf("worker: %s\n",r?r:"(null)");
  int diffs=0;
  for(size_t i=0;i<sz;i++){ if(snap[i]!=((unsigned char*)start)[i]){ if(diffs<12) printf("  DIFF @ libg+%#zx: %02x -> %02x\n", i, snap[i], ((unsigned char*)start)[i]); diffs++; } }
  printf("total changed bytes in libg .text: %d\n", diffs);
  return 0;
}
