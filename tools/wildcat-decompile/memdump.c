#include <stdio.h>
#include <dlfcn.h>
#include <stdint.h>
#include <string.h>
typedef char* (*worker_t)(const char*,const char*,const char*,const char*);
#define V_REQ 0x570e30
#define V_WORKER 0x56e304
int main(int argc,char**argv){
  dlopen("libg.so",RTLD_NOW|RTLD_GLOBAL);
  void* h=dlopen("libwildcat.so",RTLD_NOW|RTLD_GLOBAL);
  uintptr_t base=(uintptr_t)dlsym(h,"wildcat_js_request");
  worker_t worker=(worker_t)(base-V_REQ+V_WORKER);
  char* r=worker(argv[1],argv[2],argv[3],argv[4]);
  fprintf(stderr,"worker: %s\n",r?r:"(null)");
  // find the region containing "bs-new-epoch" and dump it fully
  FILE* f=fopen("/proc/self/maps","r"); char l[1024];
  while(fgets(l,sizeof l,f)){
    uintptr_t s,e; char perm[8]={0};
    if(sscanf(l,"%lx-%lx %4s",&s,&e,perm)!=3) continue;
    if(perm[0]!='r'||perm[1]!='w') continue;
    size_t sz=e-s; if(sz>8u*1024*1024) continue;
    unsigned char* p=(unsigned char*)s; int found=0;
    for(size_t i=0;i+12<sz;i++){ if(p[i]=='b'&&memcmp(p+i,"bs-new-epoch",12)==0){found=1;break;} }
    if(found){ char fn[64]; snprintf(fn,sizeof fn,"region_%lx.bin",s); FILE*o=fopen(fn,"wb"); fwrite(p,1,sz,o); fclose(o);
      fprintf(stderr,"dumped region %#lx (%zu KB) -> %s\n",s,sz/1024,fn); }
  }
  fclose(f);
  return 0;
}
