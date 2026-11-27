#include <stdio.h>
#include <dlfcn.h>
#include <stdint.h>
#include <string.h>
typedef char* (*worker_t)(const char*,const char*,const char*,const char*);
typedef uint64_t (*size_t_fn)(void);
typedef void* (*ptr_fn)(void);
#define V_REQ 0x570e30
#define V_WORKER 0x56e304
int main(int argc,char**argv){
  void* h=dlopen("./libwildcat.so",RTLD_NOW|RTLD_GLOBAL);
  if(!h){fprintf(stderr,"dlopen %s\n",dlerror());return 1;}
  uintptr_t bias=(uintptr_t)dlsym(h,"wildcat_js_request")-V_REQ;
  worker_t worker=(worker_t)(bias+V_WORKER);
  size_t_fn gsize=(size_t_fn)dlsym(h,"wildcat_js_get_signed_script_size");
  ptr_fn gscript=(ptr_fn)dlsym(h,"wildcat_js_get_signed_script");
  ptr_fn gpath=(ptr_fn)dlsym(h,"wildcat_js_get_data_path");
  char* r=worker(argv[1],argv[2],argv[3],argv[4]);
  fprintf(stderr,"worker: %s\n", r?r:"(null)");
  uint64_t sz = gsize?gsize():0;
  void* p = gscript?gscript():0;
  void* dp = gpath?gpath():0;
  fprintf(stderr,"signed_script_size=%llu ptr=%p data_path_ret=%p\n",(unsigned long long)sz,p,dp);
  if(dp){ fprintf(stderr,"data_path str: %.200s\n",(char*)dp); }
  if(p && sz && sz < (64u<<20)){
    FILE* f=fopen("signed_script.bin","wb"); if(f){fwrite(p,1,sz,f);fclose(f);fprintf(stderr,"dumped %llu bytes\n",(unsigned long long)sz);}
    fprintf(stderr,"head: "); for(int i=0;i<16 && i<(int)sz;i++) fprintf(stderr,"%02x ",((unsigned char*)p)[i]); fprintf(stderr,"\n");
  }
  return 0;
}
