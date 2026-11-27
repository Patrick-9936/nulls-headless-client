
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <dlfcn.h>
typedef char* (*worker_t)(const char*,const char*,const char*,const char*);
#define V_REQ 0x570e30
#define V_WORKER 0x56e304
static void* g_scratch;
static void* envtab[256];
static void* env=0;          // JNIEnv* (points to &envtab)
static void* vmtab[16];
static void* vm=0;           // JavaVM* (points to &vmtab)
static int dumpn=0;
static void savebuf(const char* tag,const void* p,long n){
  char fn[80]; snprintf(fn,sizeof fn,"out_%02d_%s.bin",dumpn++,tag);
  FILE* f=fopen(fn,"wb"); if(f){ if(p&&n>0)fwrite(p,1,n,f); fclose(f);}
  fprintf(stderr,"[OUT] %s -> %s (%ld bytes)\n",tag,fn,n);
}
// JavaVM GetEnv(vm, void** out, jint ver)
static int GetEnv(void* self,void** out,int ver){ *out=&env; fprintf(stderr,"[GetEnv] -> env\n"); return 0; }
static int AttachCur(void* self,void** out,void* a){ *out=&env; return 0; }
static void* glog(int idx,void*a,void*b,void*c,void*d,void*e,void*f){
  long off=idx*8;
  if(off==0x538){ if(b){fprintf(stderr,"[NewStringUTF] %.240s\n",(char*)b); savebuf("str",b,(long)strlen((char*)b));} return g_scratch; }
  if(off==0x680){ fprintf(stderr,"[SetByteArrayRegion] len=%ld buf=%p\n",(long)d,e); if(e&&(long)d>0)savebuf("bytes",e,(long)d); return 0; }
  if(off==0x548){ return b; }
  if(off==0x108||off==0x388){ fprintf(stderr,"[GetMethodID/Static] name=%.50s sig=%.90s\n", c?(char*)c:"?", d?(char*)d:"?"); return g_scratch; }
  if(off==0x30){ fprintf(stderr,"[FindClass] %.60s\n", b?(char*)b:"?"); return g_scratch; }
  // CallStatic*Method family (log)
  if(off>=0x390 && off<=0x478){ fprintf(stderr,"[CallStatic +0x%lx] cls=%p mid=%p a0=%p a1=%p a2=%p\n",off,b,c,d,e,f); return 0; }
  // pointer-returning
  switch(off){case 0xa8:case 0xf8:case 0x518:case 0x560:case 0x580:case 0x5c0: return g_scratch;}
  fprintf(stderr,"[jni +0x%lx] a=%p b=%p c=%p d=%p\n",off,a,b,c,d);
  return 0;
}

static void* s0(void*a,void*b,void*c,void*d,void*e,void*f){return glog(0,a,b,c,d,e,f);}
static void* s1(void*a,void*b,void*c,void*d,void*e,void*f){return glog(1,a,b,c,d,e,f);}
static void* s2(void*a,void*b,void*c,void*d,void*e,void*f){return glog(2,a,b,c,d,e,f);}
static void* s3(void*a,void*b,void*c,void*d,void*e,void*f){return glog(3,a,b,c,d,e,f);}
static void* s4(void*a,void*b,void*c,void*d,void*e,void*f){return glog(4,a,b,c,d,e,f);}
static void* s5(void*a,void*b,void*c,void*d,void*e,void*f){return glog(5,a,b,c,d,e,f);}
static void* s6(void*a,void*b,void*c,void*d,void*e,void*f){return glog(6,a,b,c,d,e,f);}
static void* s7(void*a,void*b,void*c,void*d,void*e,void*f){return glog(7,a,b,c,d,e,f);}
static void* s8(void*a,void*b,void*c,void*d,void*e,void*f){return glog(8,a,b,c,d,e,f);}
static void* s9(void*a,void*b,void*c,void*d,void*e,void*f){return glog(9,a,b,c,d,e,f);}
static void* s10(void*a,void*b,void*c,void*d,void*e,void*f){return glog(10,a,b,c,d,e,f);}
static void* s11(void*a,void*b,void*c,void*d,void*e,void*f){return glog(11,a,b,c,d,e,f);}
static void* s12(void*a,void*b,void*c,void*d,void*e,void*f){return glog(12,a,b,c,d,e,f);}
static void* s13(void*a,void*b,void*c,void*d,void*e,void*f){return glog(13,a,b,c,d,e,f);}
static void* s14(void*a,void*b,void*c,void*d,void*e,void*f){return glog(14,a,b,c,d,e,f);}
static void* s15(void*a,void*b,void*c,void*d,void*e,void*f){return glog(15,a,b,c,d,e,f);}
static void* s16(void*a,void*b,void*c,void*d,void*e,void*f){return glog(16,a,b,c,d,e,f);}
static void* s17(void*a,void*b,void*c,void*d,void*e,void*f){return glog(17,a,b,c,d,e,f);}
static void* s18(void*a,void*b,void*c,void*d,void*e,void*f){return glog(18,a,b,c,d,e,f);}
static void* s19(void*a,void*b,void*c,void*d,void*e,void*f){return glog(19,a,b,c,d,e,f);}
static void* s20(void*a,void*b,void*c,void*d,void*e,void*f){return glog(20,a,b,c,d,e,f);}
static void* s21(void*a,void*b,void*c,void*d,void*e,void*f){return glog(21,a,b,c,d,e,f);}
static void* s22(void*a,void*b,void*c,void*d,void*e,void*f){return glog(22,a,b,c,d,e,f);}
static void* s23(void*a,void*b,void*c,void*d,void*e,void*f){return glog(23,a,b,c,d,e,f);}
static void* s24(void*a,void*b,void*c,void*d,void*e,void*f){return glog(24,a,b,c,d,e,f);}
static void* s25(void*a,void*b,void*c,void*d,void*e,void*f){return glog(25,a,b,c,d,e,f);}
static void* s26(void*a,void*b,void*c,void*d,void*e,void*f){return glog(26,a,b,c,d,e,f);}
static void* s27(void*a,void*b,void*c,void*d,void*e,void*f){return glog(27,a,b,c,d,e,f);}
static void* s28(void*a,void*b,void*c,void*d,void*e,void*f){return glog(28,a,b,c,d,e,f);}
static void* s29(void*a,void*b,void*c,void*d,void*e,void*f){return glog(29,a,b,c,d,e,f);}
static void* s30(void*a,void*b,void*c,void*d,void*e,void*f){return glog(30,a,b,c,d,e,f);}
static void* s31(void*a,void*b,void*c,void*d,void*e,void*f){return glog(31,a,b,c,d,e,f);}
static void* s32(void*a,void*b,void*c,void*d,void*e,void*f){return glog(32,a,b,c,d,e,f);}
static void* s33(void*a,void*b,void*c,void*d,void*e,void*f){return glog(33,a,b,c,d,e,f);}
static void* s34(void*a,void*b,void*c,void*d,void*e,void*f){return glog(34,a,b,c,d,e,f);}
static void* s35(void*a,void*b,void*c,void*d,void*e,void*f){return glog(35,a,b,c,d,e,f);}
static void* s36(void*a,void*b,void*c,void*d,void*e,void*f){return glog(36,a,b,c,d,e,f);}
static void* s37(void*a,void*b,void*c,void*d,void*e,void*f){return glog(37,a,b,c,d,e,f);}
static void* s38(void*a,void*b,void*c,void*d,void*e,void*f){return glog(38,a,b,c,d,e,f);}
static void* s39(void*a,void*b,void*c,void*d,void*e,void*f){return glog(39,a,b,c,d,e,f);}
static void* s40(void*a,void*b,void*c,void*d,void*e,void*f){return glog(40,a,b,c,d,e,f);}
static void* s41(void*a,void*b,void*c,void*d,void*e,void*f){return glog(41,a,b,c,d,e,f);}
static void* s42(void*a,void*b,void*c,void*d,void*e,void*f){return glog(42,a,b,c,d,e,f);}
static void* s43(void*a,void*b,void*c,void*d,void*e,void*f){return glog(43,a,b,c,d,e,f);}
static void* s44(void*a,void*b,void*c,void*d,void*e,void*f){return glog(44,a,b,c,d,e,f);}
static void* s45(void*a,void*b,void*c,void*d,void*e,void*f){return glog(45,a,b,c,d,e,f);}
static void* s46(void*a,void*b,void*c,void*d,void*e,void*f){return glog(46,a,b,c,d,e,f);}
static void* s47(void*a,void*b,void*c,void*d,void*e,void*f){return glog(47,a,b,c,d,e,f);}
static void* s48(void*a,void*b,void*c,void*d,void*e,void*f){return glog(48,a,b,c,d,e,f);}
static void* s49(void*a,void*b,void*c,void*d,void*e,void*f){return glog(49,a,b,c,d,e,f);}
static void* s50(void*a,void*b,void*c,void*d,void*e,void*f){return glog(50,a,b,c,d,e,f);}
static void* s51(void*a,void*b,void*c,void*d,void*e,void*f){return glog(51,a,b,c,d,e,f);}
static void* s52(void*a,void*b,void*c,void*d,void*e,void*f){return glog(52,a,b,c,d,e,f);}
static void* s53(void*a,void*b,void*c,void*d,void*e,void*f){return glog(53,a,b,c,d,e,f);}
static void* s54(void*a,void*b,void*c,void*d,void*e,void*f){return glog(54,a,b,c,d,e,f);}
static void* s55(void*a,void*b,void*c,void*d,void*e,void*f){return glog(55,a,b,c,d,e,f);}
static void* s56(void*a,void*b,void*c,void*d,void*e,void*f){return glog(56,a,b,c,d,e,f);}
static void* s57(void*a,void*b,void*c,void*d,void*e,void*f){return glog(57,a,b,c,d,e,f);}
static void* s58(void*a,void*b,void*c,void*d,void*e,void*f){return glog(58,a,b,c,d,e,f);}
static void* s59(void*a,void*b,void*c,void*d,void*e,void*f){return glog(59,a,b,c,d,e,f);}
static void* s60(void*a,void*b,void*c,void*d,void*e,void*f){return glog(60,a,b,c,d,e,f);}
static void* s61(void*a,void*b,void*c,void*d,void*e,void*f){return glog(61,a,b,c,d,e,f);}
static void* s62(void*a,void*b,void*c,void*d,void*e,void*f){return glog(62,a,b,c,d,e,f);}
static void* s63(void*a,void*b,void*c,void*d,void*e,void*f){return glog(63,a,b,c,d,e,f);}
static void* s64(void*a,void*b,void*c,void*d,void*e,void*f){return glog(64,a,b,c,d,e,f);}
static void* s65(void*a,void*b,void*c,void*d,void*e,void*f){return glog(65,a,b,c,d,e,f);}
static void* s66(void*a,void*b,void*c,void*d,void*e,void*f){return glog(66,a,b,c,d,e,f);}
static void* s67(void*a,void*b,void*c,void*d,void*e,void*f){return glog(67,a,b,c,d,e,f);}
static void* s68(void*a,void*b,void*c,void*d,void*e,void*f){return glog(68,a,b,c,d,e,f);}
static void* s69(void*a,void*b,void*c,void*d,void*e,void*f){return glog(69,a,b,c,d,e,f);}
static void* s70(void*a,void*b,void*c,void*d,void*e,void*f){return glog(70,a,b,c,d,e,f);}
static void* s71(void*a,void*b,void*c,void*d,void*e,void*f){return glog(71,a,b,c,d,e,f);}
static void* s72(void*a,void*b,void*c,void*d,void*e,void*f){return glog(72,a,b,c,d,e,f);}
static void* s73(void*a,void*b,void*c,void*d,void*e,void*f){return glog(73,a,b,c,d,e,f);}
static void* s74(void*a,void*b,void*c,void*d,void*e,void*f){return glog(74,a,b,c,d,e,f);}
static void* s75(void*a,void*b,void*c,void*d,void*e,void*f){return glog(75,a,b,c,d,e,f);}
static void* s76(void*a,void*b,void*c,void*d,void*e,void*f){return glog(76,a,b,c,d,e,f);}
static void* s77(void*a,void*b,void*c,void*d,void*e,void*f){return glog(77,a,b,c,d,e,f);}
static void* s78(void*a,void*b,void*c,void*d,void*e,void*f){return glog(78,a,b,c,d,e,f);}
static void* s79(void*a,void*b,void*c,void*d,void*e,void*f){return glog(79,a,b,c,d,e,f);}
static void* s80(void*a,void*b,void*c,void*d,void*e,void*f){return glog(80,a,b,c,d,e,f);}
static void* s81(void*a,void*b,void*c,void*d,void*e,void*f){return glog(81,a,b,c,d,e,f);}
static void* s82(void*a,void*b,void*c,void*d,void*e,void*f){return glog(82,a,b,c,d,e,f);}
static void* s83(void*a,void*b,void*c,void*d,void*e,void*f){return glog(83,a,b,c,d,e,f);}
static void* s84(void*a,void*b,void*c,void*d,void*e,void*f){return glog(84,a,b,c,d,e,f);}
static void* s85(void*a,void*b,void*c,void*d,void*e,void*f){return glog(85,a,b,c,d,e,f);}
static void* s86(void*a,void*b,void*c,void*d,void*e,void*f){return glog(86,a,b,c,d,e,f);}
static void* s87(void*a,void*b,void*c,void*d,void*e,void*f){return glog(87,a,b,c,d,e,f);}
static void* s88(void*a,void*b,void*c,void*d,void*e,void*f){return glog(88,a,b,c,d,e,f);}
static void* s89(void*a,void*b,void*c,void*d,void*e,void*f){return glog(89,a,b,c,d,e,f);}
static void* s90(void*a,void*b,void*c,void*d,void*e,void*f){return glog(90,a,b,c,d,e,f);}
static void* s91(void*a,void*b,void*c,void*d,void*e,void*f){return glog(91,a,b,c,d,e,f);}
static void* s92(void*a,void*b,void*c,void*d,void*e,void*f){return glog(92,a,b,c,d,e,f);}
static void* s93(void*a,void*b,void*c,void*d,void*e,void*f){return glog(93,a,b,c,d,e,f);}
static void* s94(void*a,void*b,void*c,void*d,void*e,void*f){return glog(94,a,b,c,d,e,f);}
static void* s95(void*a,void*b,void*c,void*d,void*e,void*f){return glog(95,a,b,c,d,e,f);}
static void* s96(void*a,void*b,void*c,void*d,void*e,void*f){return glog(96,a,b,c,d,e,f);}
static void* s97(void*a,void*b,void*c,void*d,void*e,void*f){return glog(97,a,b,c,d,e,f);}
static void* s98(void*a,void*b,void*c,void*d,void*e,void*f){return glog(98,a,b,c,d,e,f);}
static void* s99(void*a,void*b,void*c,void*d,void*e,void*f){return glog(99,a,b,c,d,e,f);}
static void* s100(void*a,void*b,void*c,void*d,void*e,void*f){return glog(100,a,b,c,d,e,f);}
static void* s101(void*a,void*b,void*c,void*d,void*e,void*f){return glog(101,a,b,c,d,e,f);}
static void* s102(void*a,void*b,void*c,void*d,void*e,void*f){return glog(102,a,b,c,d,e,f);}
static void* s103(void*a,void*b,void*c,void*d,void*e,void*f){return glog(103,a,b,c,d,e,f);}
static void* s104(void*a,void*b,void*c,void*d,void*e,void*f){return glog(104,a,b,c,d,e,f);}
static void* s105(void*a,void*b,void*c,void*d,void*e,void*f){return glog(105,a,b,c,d,e,f);}
static void* s106(void*a,void*b,void*c,void*d,void*e,void*f){return glog(106,a,b,c,d,e,f);}
static void* s107(void*a,void*b,void*c,void*d,void*e,void*f){return glog(107,a,b,c,d,e,f);}
static void* s108(void*a,void*b,void*c,void*d,void*e,void*f){return glog(108,a,b,c,d,e,f);}
static void* s109(void*a,void*b,void*c,void*d,void*e,void*f){return glog(109,a,b,c,d,e,f);}
static void* s110(void*a,void*b,void*c,void*d,void*e,void*f){return glog(110,a,b,c,d,e,f);}
static void* s111(void*a,void*b,void*c,void*d,void*e,void*f){return glog(111,a,b,c,d,e,f);}
static void* s112(void*a,void*b,void*c,void*d,void*e,void*f){return glog(112,a,b,c,d,e,f);}
static void* s113(void*a,void*b,void*c,void*d,void*e,void*f){return glog(113,a,b,c,d,e,f);}
static void* s114(void*a,void*b,void*c,void*d,void*e,void*f){return glog(114,a,b,c,d,e,f);}
static void* s115(void*a,void*b,void*c,void*d,void*e,void*f){return glog(115,a,b,c,d,e,f);}
static void* s116(void*a,void*b,void*c,void*d,void*e,void*f){return glog(116,a,b,c,d,e,f);}
static void* s117(void*a,void*b,void*c,void*d,void*e,void*f){return glog(117,a,b,c,d,e,f);}
static void* s118(void*a,void*b,void*c,void*d,void*e,void*f){return glog(118,a,b,c,d,e,f);}
static void* s119(void*a,void*b,void*c,void*d,void*e,void*f){return glog(119,a,b,c,d,e,f);}
static void* s120(void*a,void*b,void*c,void*d,void*e,void*f){return glog(120,a,b,c,d,e,f);}
static void* s121(void*a,void*b,void*c,void*d,void*e,void*f){return glog(121,a,b,c,d,e,f);}
static void* s122(void*a,void*b,void*c,void*d,void*e,void*f){return glog(122,a,b,c,d,e,f);}
static void* s123(void*a,void*b,void*c,void*d,void*e,void*f){return glog(123,a,b,c,d,e,f);}
static void* s124(void*a,void*b,void*c,void*d,void*e,void*f){return glog(124,a,b,c,d,e,f);}
static void* s125(void*a,void*b,void*c,void*d,void*e,void*f){return glog(125,a,b,c,d,e,f);}
static void* s126(void*a,void*b,void*c,void*d,void*e,void*f){return glog(126,a,b,c,d,e,f);}
static void* s127(void*a,void*b,void*c,void*d,void*e,void*f){return glog(127,a,b,c,d,e,f);}
static void* s128(void*a,void*b,void*c,void*d,void*e,void*f){return glog(128,a,b,c,d,e,f);}
static void* s129(void*a,void*b,void*c,void*d,void*e,void*f){return glog(129,a,b,c,d,e,f);}
static void* s130(void*a,void*b,void*c,void*d,void*e,void*f){return glog(130,a,b,c,d,e,f);}
static void* s131(void*a,void*b,void*c,void*d,void*e,void*f){return glog(131,a,b,c,d,e,f);}
static void* s132(void*a,void*b,void*c,void*d,void*e,void*f){return glog(132,a,b,c,d,e,f);}
static void* s133(void*a,void*b,void*c,void*d,void*e,void*f){return glog(133,a,b,c,d,e,f);}
static void* s134(void*a,void*b,void*c,void*d,void*e,void*f){return glog(134,a,b,c,d,e,f);}
static void* s135(void*a,void*b,void*c,void*d,void*e,void*f){return glog(135,a,b,c,d,e,f);}
static void* s136(void*a,void*b,void*c,void*d,void*e,void*f){return glog(136,a,b,c,d,e,f);}
static void* s137(void*a,void*b,void*c,void*d,void*e,void*f){return glog(137,a,b,c,d,e,f);}
static void* s138(void*a,void*b,void*c,void*d,void*e,void*f){return glog(138,a,b,c,d,e,f);}
static void* s139(void*a,void*b,void*c,void*d,void*e,void*f){return glog(139,a,b,c,d,e,f);}
static void* s140(void*a,void*b,void*c,void*d,void*e,void*f){return glog(140,a,b,c,d,e,f);}
static void* s141(void*a,void*b,void*c,void*d,void*e,void*f){return glog(141,a,b,c,d,e,f);}
static void* s142(void*a,void*b,void*c,void*d,void*e,void*f){return glog(142,a,b,c,d,e,f);}
static void* s143(void*a,void*b,void*c,void*d,void*e,void*f){return glog(143,a,b,c,d,e,f);}
static void* s144(void*a,void*b,void*c,void*d,void*e,void*f){return glog(144,a,b,c,d,e,f);}
static void* s145(void*a,void*b,void*c,void*d,void*e,void*f){return glog(145,a,b,c,d,e,f);}
static void* s146(void*a,void*b,void*c,void*d,void*e,void*f){return glog(146,a,b,c,d,e,f);}
static void* s147(void*a,void*b,void*c,void*d,void*e,void*f){return glog(147,a,b,c,d,e,f);}
static void* s148(void*a,void*b,void*c,void*d,void*e,void*f){return glog(148,a,b,c,d,e,f);}
static void* s149(void*a,void*b,void*c,void*d,void*e,void*f){return glog(149,a,b,c,d,e,f);}
static void* s150(void*a,void*b,void*c,void*d,void*e,void*f){return glog(150,a,b,c,d,e,f);}
static void* s151(void*a,void*b,void*c,void*d,void*e,void*f){return glog(151,a,b,c,d,e,f);}
static void* s152(void*a,void*b,void*c,void*d,void*e,void*f){return glog(152,a,b,c,d,e,f);}
static void* s153(void*a,void*b,void*c,void*d,void*e,void*f){return glog(153,a,b,c,d,e,f);}
static void* s154(void*a,void*b,void*c,void*d,void*e,void*f){return glog(154,a,b,c,d,e,f);}
static void* s155(void*a,void*b,void*c,void*d,void*e,void*f){return glog(155,a,b,c,d,e,f);}
static void* s156(void*a,void*b,void*c,void*d,void*e,void*f){return glog(156,a,b,c,d,e,f);}
static void* s157(void*a,void*b,void*c,void*d,void*e,void*f){return glog(157,a,b,c,d,e,f);}
static void* s158(void*a,void*b,void*c,void*d,void*e,void*f){return glog(158,a,b,c,d,e,f);}
static void* s159(void*a,void*b,void*c,void*d,void*e,void*f){return glog(159,a,b,c,d,e,f);}
static void* s160(void*a,void*b,void*c,void*d,void*e,void*f){return glog(160,a,b,c,d,e,f);}
static void* s161(void*a,void*b,void*c,void*d,void*e,void*f){return glog(161,a,b,c,d,e,f);}
static void* s162(void*a,void*b,void*c,void*d,void*e,void*f){return glog(162,a,b,c,d,e,f);}
static void* s163(void*a,void*b,void*c,void*d,void*e,void*f){return glog(163,a,b,c,d,e,f);}
static void* s164(void*a,void*b,void*c,void*d,void*e,void*f){return glog(164,a,b,c,d,e,f);}
static void* s165(void*a,void*b,void*c,void*d,void*e,void*f){return glog(165,a,b,c,d,e,f);}
static void* s166(void*a,void*b,void*c,void*d,void*e,void*f){return glog(166,a,b,c,d,e,f);}
static void* s167(void*a,void*b,void*c,void*d,void*e,void*f){return glog(167,a,b,c,d,e,f);}
static void* s168(void*a,void*b,void*c,void*d,void*e,void*f){return glog(168,a,b,c,d,e,f);}
static void* s169(void*a,void*b,void*c,void*d,void*e,void*f){return glog(169,a,b,c,d,e,f);}
static void* s170(void*a,void*b,void*c,void*d,void*e,void*f){return glog(170,a,b,c,d,e,f);}
static void* s171(void*a,void*b,void*c,void*d,void*e,void*f){return glog(171,a,b,c,d,e,f);}
static void* s172(void*a,void*b,void*c,void*d,void*e,void*f){return glog(172,a,b,c,d,e,f);}
static void* s173(void*a,void*b,void*c,void*d,void*e,void*f){return glog(173,a,b,c,d,e,f);}
static void* s174(void*a,void*b,void*c,void*d,void*e,void*f){return glog(174,a,b,c,d,e,f);}
static void* s175(void*a,void*b,void*c,void*d,void*e,void*f){return glog(175,a,b,c,d,e,f);}
static void* s176(void*a,void*b,void*c,void*d,void*e,void*f){return glog(176,a,b,c,d,e,f);}
static void* s177(void*a,void*b,void*c,void*d,void*e,void*f){return glog(177,a,b,c,d,e,f);}
static void* s178(void*a,void*b,void*c,void*d,void*e,void*f){return glog(178,a,b,c,d,e,f);}
static void* s179(void*a,void*b,void*c,void*d,void*e,void*f){return glog(179,a,b,c,d,e,f);}
static void* s180(void*a,void*b,void*c,void*d,void*e,void*f){return glog(180,a,b,c,d,e,f);}
static void* s181(void*a,void*b,void*c,void*d,void*e,void*f){return glog(181,a,b,c,d,e,f);}
static void* s182(void*a,void*b,void*c,void*d,void*e,void*f){return glog(182,a,b,c,d,e,f);}
static void* s183(void*a,void*b,void*c,void*d,void*e,void*f){return glog(183,a,b,c,d,e,f);}
static void* s184(void*a,void*b,void*c,void*d,void*e,void*f){return glog(184,a,b,c,d,e,f);}
static void* s185(void*a,void*b,void*c,void*d,void*e,void*f){return glog(185,a,b,c,d,e,f);}
static void* s186(void*a,void*b,void*c,void*d,void*e,void*f){return glog(186,a,b,c,d,e,f);}
static void* s187(void*a,void*b,void*c,void*d,void*e,void*f){return glog(187,a,b,c,d,e,f);}
static void* s188(void*a,void*b,void*c,void*d,void*e,void*f){return glog(188,a,b,c,d,e,f);}
static void* s189(void*a,void*b,void*c,void*d,void*e,void*f){return glog(189,a,b,c,d,e,f);}
static void* s190(void*a,void*b,void*c,void*d,void*e,void*f){return glog(190,a,b,c,d,e,f);}
static void* s191(void*a,void*b,void*c,void*d,void*e,void*f){return glog(191,a,b,c,d,e,f);}
static void* s192(void*a,void*b,void*c,void*d,void*e,void*f){return glog(192,a,b,c,d,e,f);}
static void* s193(void*a,void*b,void*c,void*d,void*e,void*f){return glog(193,a,b,c,d,e,f);}
static void* s194(void*a,void*b,void*c,void*d,void*e,void*f){return glog(194,a,b,c,d,e,f);}
static void* s195(void*a,void*b,void*c,void*d,void*e,void*f){return glog(195,a,b,c,d,e,f);}
static void* s196(void*a,void*b,void*c,void*d,void*e,void*f){return glog(196,a,b,c,d,e,f);}
static void* s197(void*a,void*b,void*c,void*d,void*e,void*f){return glog(197,a,b,c,d,e,f);}
static void* s198(void*a,void*b,void*c,void*d,void*e,void*f){return glog(198,a,b,c,d,e,f);}
static void* s199(void*a,void*b,void*c,void*d,void*e,void*f){return glog(199,a,b,c,d,e,f);}
static void* s200(void*a,void*b,void*c,void*d,void*e,void*f){return glog(200,a,b,c,d,e,f);}
static void* s201(void*a,void*b,void*c,void*d,void*e,void*f){return glog(201,a,b,c,d,e,f);}
static void* s202(void*a,void*b,void*c,void*d,void*e,void*f){return glog(202,a,b,c,d,e,f);}
static void* s203(void*a,void*b,void*c,void*d,void*e,void*f){return glog(203,a,b,c,d,e,f);}
static void* s204(void*a,void*b,void*c,void*d,void*e,void*f){return glog(204,a,b,c,d,e,f);}
static void* s205(void*a,void*b,void*c,void*d,void*e,void*f){return glog(205,a,b,c,d,e,f);}
static void* s206(void*a,void*b,void*c,void*d,void*e,void*f){return glog(206,a,b,c,d,e,f);}
static void* s207(void*a,void*b,void*c,void*d,void*e,void*f){return glog(207,a,b,c,d,e,f);}
static void* s208(void*a,void*b,void*c,void*d,void*e,void*f){return glog(208,a,b,c,d,e,f);}
static void* s209(void*a,void*b,void*c,void*d,void*e,void*f){return glog(209,a,b,c,d,e,f);}
static void* s210(void*a,void*b,void*c,void*d,void*e,void*f){return glog(210,a,b,c,d,e,f);}
static void* s211(void*a,void*b,void*c,void*d,void*e,void*f){return glog(211,a,b,c,d,e,f);}
static void* s212(void*a,void*b,void*c,void*d,void*e,void*f){return glog(212,a,b,c,d,e,f);}
static void* s213(void*a,void*b,void*c,void*d,void*e,void*f){return glog(213,a,b,c,d,e,f);}
static void* s214(void*a,void*b,void*c,void*d,void*e,void*f){return glog(214,a,b,c,d,e,f);}
static void* s215(void*a,void*b,void*c,void*d,void*e,void*f){return glog(215,a,b,c,d,e,f);}
static void* s216(void*a,void*b,void*c,void*d,void*e,void*f){return glog(216,a,b,c,d,e,f);}
static void* s217(void*a,void*b,void*c,void*d,void*e,void*f){return glog(217,a,b,c,d,e,f);}
static void* s218(void*a,void*b,void*c,void*d,void*e,void*f){return glog(218,a,b,c,d,e,f);}
static void* s219(void*a,void*b,void*c,void*d,void*e,void*f){return glog(219,a,b,c,d,e,f);}
static void* s220(void*a,void*b,void*c,void*d,void*e,void*f){return glog(220,a,b,c,d,e,f);}
static void* s221(void*a,void*b,void*c,void*d,void*e,void*f){return glog(221,a,b,c,d,e,f);}
static void* s222(void*a,void*b,void*c,void*d,void*e,void*f){return glog(222,a,b,c,d,e,f);}
static void* s223(void*a,void*b,void*c,void*d,void*e,void*f){return glog(223,a,b,c,d,e,f);}
static void* s224(void*a,void*b,void*c,void*d,void*e,void*f){return glog(224,a,b,c,d,e,f);}
static void* s225(void*a,void*b,void*c,void*d,void*e,void*f){return glog(225,a,b,c,d,e,f);}
static void* s226(void*a,void*b,void*c,void*d,void*e,void*f){return glog(226,a,b,c,d,e,f);}
static void* s227(void*a,void*b,void*c,void*d,void*e,void*f){return glog(227,a,b,c,d,e,f);}
static void* s228(void*a,void*b,void*c,void*d,void*e,void*f){return glog(228,a,b,c,d,e,f);}
static void* s229(void*a,void*b,void*c,void*d,void*e,void*f){return glog(229,a,b,c,d,e,f);}
static void* s230(void*a,void*b,void*c,void*d,void*e,void*f){return glog(230,a,b,c,d,e,f);}
static void* s231(void*a,void*b,void*c,void*d,void*e,void*f){return glog(231,a,b,c,d,e,f);}
static void* s232(void*a,void*b,void*c,void*d,void*e,void*f){return glog(232,a,b,c,d,e,f);}
static void* s233(void*a,void*b,void*c,void*d,void*e,void*f){return glog(233,a,b,c,d,e,f);}
static void* s234(void*a,void*b,void*c,void*d,void*e,void*f){return glog(234,a,b,c,d,e,f);}
static void* s235(void*a,void*b,void*c,void*d,void*e,void*f){return glog(235,a,b,c,d,e,f);}
static void* s236(void*a,void*b,void*c,void*d,void*e,void*f){return glog(236,a,b,c,d,e,f);}
static void* s237(void*a,void*b,void*c,void*d,void*e,void*f){return glog(237,a,b,c,d,e,f);}
static void* s238(void*a,void*b,void*c,void*d,void*e,void*f){return glog(238,a,b,c,d,e,f);}
static void* s239(void*a,void*b,void*c,void*d,void*e,void*f){return glog(239,a,b,c,d,e,f);}
static void* s240(void*a,void*b,void*c,void*d,void*e,void*f){return glog(240,a,b,c,d,e,f);}
static void* s241(void*a,void*b,void*c,void*d,void*e,void*f){return glog(241,a,b,c,d,e,f);}
static void* s242(void*a,void*b,void*c,void*d,void*e,void*f){return glog(242,a,b,c,d,e,f);}
static void* s243(void*a,void*b,void*c,void*d,void*e,void*f){return glog(243,a,b,c,d,e,f);}
static void* s244(void*a,void*b,void*c,void*d,void*e,void*f){return glog(244,a,b,c,d,e,f);}
static void* s245(void*a,void*b,void*c,void*d,void*e,void*f){return glog(245,a,b,c,d,e,f);}
static void* s246(void*a,void*b,void*c,void*d,void*e,void*f){return glog(246,a,b,c,d,e,f);}
static void* s247(void*a,void*b,void*c,void*d,void*e,void*f){return glog(247,a,b,c,d,e,f);}
static void* s248(void*a,void*b,void*c,void*d,void*e,void*f){return glog(248,a,b,c,d,e,f);}
static void* s249(void*a,void*b,void*c,void*d,void*e,void*f){return glog(249,a,b,c,d,e,f);}
static void* s250(void*a,void*b,void*c,void*d,void*e,void*f){return glog(250,a,b,c,d,e,f);}
static void* s251(void*a,void*b,void*c,void*d,void*e,void*f){return glog(251,a,b,c,d,e,f);}
static void* s252(void*a,void*b,void*c,void*d,void*e,void*f){return glog(252,a,b,c,d,e,f);}
static void* s253(void*a,void*b,void*c,void*d,void*e,void*f){return glog(253,a,b,c,d,e,f);}
static void* s254(void*a,void*b,void*c,void*d,void*e,void*f){return glog(254,a,b,c,d,e,f);}
static void* s255(void*a,void*b,void*c,void*d,void*e,void*f){return glog(255,a,b,c,d,e,f);}
int main(int argc,char**argv){
  g_scratch=calloc(1,1<<20); *((void**)g_scratch)=(void*)envtab;
  envtab[0]=(void*)s0;
  envtab[1]=(void*)s1;
  envtab[2]=(void*)s2;
  envtab[3]=(void*)s3;
  envtab[4]=(void*)s4;
  envtab[5]=(void*)s5;
  envtab[6]=(void*)s6;
  envtab[7]=(void*)s7;
  envtab[8]=(void*)s8;
  envtab[9]=(void*)s9;
  envtab[10]=(void*)s10;
  envtab[11]=(void*)s11;
  envtab[12]=(void*)s12;
  envtab[13]=(void*)s13;
  envtab[14]=(void*)s14;
  envtab[15]=(void*)s15;
  envtab[16]=(void*)s16;
  envtab[17]=(void*)s17;
  envtab[18]=(void*)s18;
  envtab[19]=(void*)s19;
  envtab[20]=(void*)s20;
  envtab[21]=(void*)s21;
  envtab[22]=(void*)s22;
  envtab[23]=(void*)s23;
  envtab[24]=(void*)s24;
  envtab[25]=(void*)s25;
  envtab[26]=(void*)s26;
  envtab[27]=(void*)s27;
  envtab[28]=(void*)s28;
  envtab[29]=(void*)s29;
  envtab[30]=(void*)s30;
  envtab[31]=(void*)s31;
  envtab[32]=(void*)s32;
  envtab[33]=(void*)s33;
  envtab[34]=(void*)s34;
  envtab[35]=(void*)s35;
  envtab[36]=(void*)s36;
  envtab[37]=(void*)s37;
  envtab[38]=(void*)s38;
  envtab[39]=(void*)s39;
  envtab[40]=(void*)s40;
  envtab[41]=(void*)s41;
  envtab[42]=(void*)s42;
  envtab[43]=(void*)s43;
  envtab[44]=(void*)s44;
  envtab[45]=(void*)s45;
  envtab[46]=(void*)s46;
  envtab[47]=(void*)s47;
  envtab[48]=(void*)s48;
  envtab[49]=(void*)s49;
  envtab[50]=(void*)s50;
  envtab[51]=(void*)s51;
  envtab[52]=(void*)s52;
  envtab[53]=(void*)s53;
  envtab[54]=(void*)s54;
  envtab[55]=(void*)s55;
  envtab[56]=(void*)s56;
  envtab[57]=(void*)s57;
  envtab[58]=(void*)s58;
  envtab[59]=(void*)s59;
  envtab[60]=(void*)s60;
  envtab[61]=(void*)s61;
  envtab[62]=(void*)s62;
  envtab[63]=(void*)s63;
  envtab[64]=(void*)s64;
  envtab[65]=(void*)s65;
  envtab[66]=(void*)s66;
  envtab[67]=(void*)s67;
  envtab[68]=(void*)s68;
  envtab[69]=(void*)s69;
  envtab[70]=(void*)s70;
  envtab[71]=(void*)s71;
  envtab[72]=(void*)s72;
  envtab[73]=(void*)s73;
  envtab[74]=(void*)s74;
  envtab[75]=(void*)s75;
  envtab[76]=(void*)s76;
  envtab[77]=(void*)s77;
  envtab[78]=(void*)s78;
  envtab[79]=(void*)s79;
  envtab[80]=(void*)s80;
  envtab[81]=(void*)s81;
  envtab[82]=(void*)s82;
  envtab[83]=(void*)s83;
  envtab[84]=(void*)s84;
  envtab[85]=(void*)s85;
  envtab[86]=(void*)s86;
  envtab[87]=(void*)s87;
  envtab[88]=(void*)s88;
  envtab[89]=(void*)s89;
  envtab[90]=(void*)s90;
  envtab[91]=(void*)s91;
  envtab[92]=(void*)s92;
  envtab[93]=(void*)s93;
  envtab[94]=(void*)s94;
  envtab[95]=(void*)s95;
  envtab[96]=(void*)s96;
  envtab[97]=(void*)s97;
  envtab[98]=(void*)s98;
  envtab[99]=(void*)s99;
  envtab[100]=(void*)s100;
  envtab[101]=(void*)s101;
  envtab[102]=(void*)s102;
  envtab[103]=(void*)s103;
  envtab[104]=(void*)s104;
  envtab[105]=(void*)s105;
  envtab[106]=(void*)s106;
  envtab[107]=(void*)s107;
  envtab[108]=(void*)s108;
  envtab[109]=(void*)s109;
  envtab[110]=(void*)s110;
  envtab[111]=(void*)s111;
  envtab[112]=(void*)s112;
  envtab[113]=(void*)s113;
  envtab[114]=(void*)s114;
  envtab[115]=(void*)s115;
  envtab[116]=(void*)s116;
  envtab[117]=(void*)s117;
  envtab[118]=(void*)s118;
  envtab[119]=(void*)s119;
  envtab[120]=(void*)s120;
  envtab[121]=(void*)s121;
  envtab[122]=(void*)s122;
  envtab[123]=(void*)s123;
  envtab[124]=(void*)s124;
  envtab[125]=(void*)s125;
  envtab[126]=(void*)s126;
  envtab[127]=(void*)s127;
  envtab[128]=(void*)s128;
  envtab[129]=(void*)s129;
  envtab[130]=(void*)s130;
  envtab[131]=(void*)s131;
  envtab[132]=(void*)s132;
  envtab[133]=(void*)s133;
  envtab[134]=(void*)s134;
  envtab[135]=(void*)s135;
  envtab[136]=(void*)s136;
  envtab[137]=(void*)s137;
  envtab[138]=(void*)s138;
  envtab[139]=(void*)s139;
  envtab[140]=(void*)s140;
  envtab[141]=(void*)s141;
  envtab[142]=(void*)s142;
  envtab[143]=(void*)s143;
  envtab[144]=(void*)s144;
  envtab[145]=(void*)s145;
  envtab[146]=(void*)s146;
  envtab[147]=(void*)s147;
  envtab[148]=(void*)s148;
  envtab[149]=(void*)s149;
  envtab[150]=(void*)s150;
  envtab[151]=(void*)s151;
  envtab[152]=(void*)s152;
  envtab[153]=(void*)s153;
  envtab[154]=(void*)s154;
  envtab[155]=(void*)s155;
  envtab[156]=(void*)s156;
  envtab[157]=(void*)s157;
  envtab[158]=(void*)s158;
  envtab[159]=(void*)s159;
  envtab[160]=(void*)s160;
  envtab[161]=(void*)s161;
  envtab[162]=(void*)s162;
  envtab[163]=(void*)s163;
  envtab[164]=(void*)s164;
  envtab[165]=(void*)s165;
  envtab[166]=(void*)s166;
  envtab[167]=(void*)s167;
  envtab[168]=(void*)s168;
  envtab[169]=(void*)s169;
  envtab[170]=(void*)s170;
  envtab[171]=(void*)s171;
  envtab[172]=(void*)s172;
  envtab[173]=(void*)s173;
  envtab[174]=(void*)s174;
  envtab[175]=(void*)s175;
  envtab[176]=(void*)s176;
  envtab[177]=(void*)s177;
  envtab[178]=(void*)s178;
  envtab[179]=(void*)s179;
  envtab[180]=(void*)s180;
  envtab[181]=(void*)s181;
  envtab[182]=(void*)s182;
  envtab[183]=(void*)s183;
  envtab[184]=(void*)s184;
  envtab[185]=(void*)s185;
  envtab[186]=(void*)s186;
  envtab[187]=(void*)s187;
  envtab[188]=(void*)s188;
  envtab[189]=(void*)s189;
  envtab[190]=(void*)s190;
  envtab[191]=(void*)s191;
  envtab[192]=(void*)s192;
  envtab[193]=(void*)s193;
  envtab[194]=(void*)s194;
  envtab[195]=(void*)s195;
  envtab[196]=(void*)s196;
  envtab[197]=(void*)s197;
  envtab[198]=(void*)s198;
  envtab[199]=(void*)s199;
  envtab[200]=(void*)s200;
  envtab[201]=(void*)s201;
  envtab[202]=(void*)s202;
  envtab[203]=(void*)s203;
  envtab[204]=(void*)s204;
  envtab[205]=(void*)s205;
  envtab[206]=(void*)s206;
  envtab[207]=(void*)s207;
  envtab[208]=(void*)s208;
  envtab[209]=(void*)s209;
  envtab[210]=(void*)s210;
  envtab[211]=(void*)s211;
  envtab[212]=(void*)s212;
  envtab[213]=(void*)s213;
  envtab[214]=(void*)s214;
  envtab[215]=(void*)s215;
  envtab[216]=(void*)s216;
  envtab[217]=(void*)s217;
  envtab[218]=(void*)s218;
  envtab[219]=(void*)s219;
  envtab[220]=(void*)s220;
  envtab[221]=(void*)s221;
  envtab[222]=(void*)s222;
  envtab[223]=(void*)s223;
  envtab[224]=(void*)s224;
  envtab[225]=(void*)s225;
  envtab[226]=(void*)s226;
  envtab[227]=(void*)s227;
  envtab[228]=(void*)s228;
  envtab[229]=(void*)s229;
  envtab[230]=(void*)s230;
  envtab[231]=(void*)s231;
  envtab[232]=(void*)s232;
  envtab[233]=(void*)s233;
  envtab[234]=(void*)s234;
  envtab[235]=(void*)s235;
  envtab[236]=(void*)s236;
  envtab[237]=(void*)s237;
  envtab[238]=(void*)s238;
  envtab[239]=(void*)s239;
  envtab[240]=(void*)s240;
  envtab[241]=(void*)s241;
  envtab[242]=(void*)s242;
  envtab[243]=(void*)s243;
  envtab[244]=(void*)s244;
  envtab[245]=(void*)s245;
  envtab[246]=(void*)s246;
  envtab[247]=(void*)s247;
  envtab[248]=(void*)s248;
  envtab[249]=(void*)s249;
  envtab[250]=(void*)s250;
  envtab[251]=(void*)s251;
  envtab[252]=(void*)s252;
  envtab[253]=(void*)s253;
  envtab[254]=(void*)s254;
  envtab[255]=(void*)s255;

  env=(void*)envtab;
  memset(vmtab,0,sizeof vmtab);
  vmtab[6]=(void*)GetEnv;   // +0x30 GetEnv
  vmtab[4]=(void*)AttachCur;// +0x20 AttachCurrentThread
  vm=(void*)vmtab;
  void* h=dlopen("./libwildcat.so",RTLD_NOW|RTLD_GLOBAL);
  if(!h){fprintf(stderr,"dlopen %s\n",dlerror());return 1;}
  uintptr_t base=(uintptr_t)dlsym(h,"wildcat_js_request");
  uintptr_t bias=base-V_REQ;
  worker_t worker=(worker_t)(bias+V_WORKER);
  void** g428=(void**)(bias+0xa3c428);
  void** g430=(void**)(bias+0xa3c430);
  char* r=worker(argv[1],argv[2],argv[3],argv[4]);
  fprintf(stderr,"worker: %s\n", r?r:"(null)");
  *g428=&vm;           // JavaVM*
  *g430=g_scratch;     // jclass
  void* (*req)(void*,void*,void*,void*)=(void*(*)(void*,void*,void*,void*))base;
  fprintf(stderr,"--- wildcat_js_request ---\n");
  void* rr=req(0,0,0,0);
  fprintf(stderr,"ret=%p outs=%d\n",rr,dumpn);
  return 0;
}
