import sys, struct, re
DATA=open(sys.argv[1],'rb').read()
OPH=sys.argv[2]
FIRST_ATOM=int(sys.argv[3]) if len(sys.argv)>3 else 265
ops=[]
for m in re.finditer(r'\bDEF\(\s*([\w]+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\w+)\)', open(OPH).read()):
    ops.append(dict(name=m[1], size=int(m[2]), fmt=m[5]))
# opcode indices for FMT_none_int/loc/arg/var_ref bases:
OPI={o['name']:i for i,o in enumerate(ops)}
class R:
    def __init__(s,b):s.b=b;s.p=0
    def u8(s):v=s.b[s.p];s.p+=1;return v
    def u16(s):v=struct.unpack_from('<H',s.b,s.p)[0];s.p+=2;return v
    def leb(s):
        r=0;sh=0
        while True:
            b=s.b[s.p];s.p+=1;r|=(b&0x7f)<<sh;sh+=7
            if not(b&0x80):break
        return r&0xffffffff
    def sleb(s):
        r=0;sh=0
        while True:
            b=s.b[s.p];s.p+=1;r|=(b&0x7f)<<sh;sh+=7
            if not(b&0x80):break
        if sh<32 and (b&0x40): r|=-(1<<sh)
        return r
    def bytes(s,n):v=s.b[s.p:s.p+n];s.p+=n;return v
r=R(DATA)
assert r.u8()==2
ac=r.leb(); atoms=[]
for i in range(ac):
    l=r.leb();w=l&1;l>>=1
    atoms.append(r.bytes(l*2).decode('utf-16-le','replace') if w else r.bytes(l).decode('latin1'))
def atom_ser(v):
    if v&1: return 'int:%d'%(v>>1)
    idx=v>>1
    if idx<FIRST_ATOM: return '<pre%d>'%idx
    j=idx-FIRST_ATOM; return atoms[j] if 0<=j<len(atoms) else '<oob%d>'%idx
def esc(x):
    return x.replace('\\','\\\\').replace('\n','\\n').replace('\r','\\r').replace('\t','\\t')
def atom_bc(idx):
    if idx&0x80000000: return 'int:%d'%(idx&0x7fffffff)
    if idx<FIRST_ATOM: return '<pre%d>'%idx
    j=idx-FIRST_ATOM; return atoms[j] if 0<=j<len(atoms) else '<oob%d>'%idx
functions=[]
TAG={1:'NULL',2:'UNDEF',3:'FALSE',4:'TRUE',5:'INT',6:'FLOAT',7:'STR',8:'OBJ',9:'ARR',10:'BIG',13:'TMPL',14:'FUNC',15:'MOD',16:'TA',17:'AB',20:'OV'}
def rv():
    t=r.u8(); n=TAG.get(t,'?%d'%t)
    if n in('NULL','UNDEF','FALSE','TRUE'):return (n,None)
    if n=='INT':return('int',r.sleb())
    if n=='FLOAT':r.bytes(8);return('float',0.0)
    if n=='STR':
        l=r.leb();w=l&1;l>>=1;b=r.bytes(l*(2 if w else 1));return('str', b.decode('utf-16-le','replace') if w else b.decode('latin1'))
    if n=='FUNC':return('func',rfunc())
    if n=='MOD':return('mod',rmod())
    if n=='OV':return rv()
    if n=='AB':nn=r.leb();return('ab',r.bytes(nn))
    if n=='TA':at=r.u8();ln=r.leb();off=r.leb();rv();return('ta',None)
    if n in('ARR','TMPL'):
        ln=r.leb();[rv() for _ in range(ln)]
        if n=='TMPL':rv()
        return('arr',None)
    if n=='OBJ':
        pc=r.leb();[(r.leb(),rv()) for _ in range(pc)];return('obj',None)
    if n=='BIG':r.bytes(r.leb());return('big',None)
    raise Exception('tag %s at %#x'%(n,r.p))
def rmod():
    r.leb();rc=r.leb()
    for _ in range(rc):r.leb()
    ec=r.leb()
    for _ in range(ec):
        et=r.u8()
        if et==0:r.leb()
        else:r.leb();r.leb()
        r.leb()
    sc=r.leb()
    for _ in range(sc):r.leb()
    ic=r.leb()
    for _ in range(ic):r.leb();r.leb();r.leb()
    r.u8()
    return rv()
def rfunc():
    v16=r.u16();jsmode=r.u8();fn_name=r.leb()
    argc=r.leb();varc=r.leb();defarg=r.leb();stack=r.leb()
    cvc=r.leb();cpc=r.leb();bclen=r.leb();localc=r.leb()
    has_debug=(v16>>10)&1
    f=dict(name=atom_ser(fn_name),argc=argc,varc=varc,stack=stack,vardefs=[],closures=[],cpool=[],bc=None,id=len(functions))
    functions.append(f)
    for _ in range(localc):
        vn=r.leb();sl=r.leb();sn=r.leb();fl=r.u8()
        kind=['var','let','const','catch','var','let','const','catch'][fl&7] if (fl&0xf)<8 else 'var'
        f['vardefs'].append((atom_ser(vn),kind))
    for _ in range(cvc):
        vn=r.leb();vidx=r.leb();fl=r.u8()
        is_local=fl&1;is_arg=(fl>>1)&1
        f['closures'].append((atom_ser(vn),'local' if is_local else 'parent','arg' if is_arg else 'loc',vidx,'var'))
    f['bc']=r.bytes(bclen)
    if has_debug:
        r.leb();r.leb();p2=r.leb()
        if p2:r.bytes(p2)
    for _ in range(cpc):
        f['cpool'].append(rv())
    return f
rv()

def dumpval(c):
    if c[0]=='func': return '[bytecode %s]'%c[1]['name']
    if c[0]=='str': return '"%s"'%c[1].replace('\\','\\\\').replace('"','\\"').replace('\n','\\n')
    if c[0]=='int': return str(c[1])
    if c[0]=='float': return '0'
    return '"<%s>"'%c[0]

def san(x):
    return re.sub(r'\s+','_',x) or '_'
def emit(f):
    out=[]
    out.append('/bs-new-epoch.js:%d: function: %s'%(f['id']+1, f['name'] if not f['name'].startswith('<pre') else '<anonymous>'))
    out.append('  mode: strict')
    # args = first argc vardefs; locals = rest
    args=[san(v[0]) for v in f['vardefs'][:f['argc']]]
    if args: out.append('  args: '+' '.join(args))
    locs=f['vardefs'][f['argc']:]
    if locs:
        out.append('  locals:')
        for i,(nm,kind) in enumerate(locs):
            out.append('    %d: %s %s'%(i,kind,san(nm)))
    if f['closures']:
        out.append('  closure vars:')
        for i,(nm,lp,la,idx,kind) in enumerate(f['closures']):
            out.append('    %d: %s %s:%s%d %s'%(i,san(nm),lp,la,idx,kind))
    out.append('  stack_size: %d'%f['stack'])
    out.append('  opcodes:')
    bc=f['bc'];pos=0;n=len(bc)
    while pos<n:
        op=bc[pos]
        if op>=len(ops): out.append('        %d: invalid'%pos); break
        oi=ops[op];nm=oi['name'];sz=oi['size'];fmt=oi['fmt'];operand=''
        p1=pos+1
        try:
            if fmt=='none_int': operand=' %d'%(op-OPI['push_0'])
            elif fmt=='npopx': operand=' %d'%(op-OPI['call0'])
            elif fmt=='u8': operand=' %u'%bc[p1]
            elif fmt=='i8': operand=' %d'%struct.unpack_from('<b',bc,p1)[0]
            elif fmt in('u16','npop'): operand=' %u'%struct.unpack_from('<H',bc,p1)[0]
            elif fmt=='npop_u16': operand=' %u,%u'%(struct.unpack_from('<H',bc,p1)[0],struct.unpack_from('<H',bc,p1+2)[0])
            elif fmt=='i16': operand=' %d'%struct.unpack_from('<h',bc,p1)[0]
            elif fmt=='i32': operand=' %d'%struct.unpack_from('<i',bc,p1)[0]
            elif fmt=='u32': operand=' %u'%struct.unpack_from('<I',bc,p1)[0]
            elif fmt=='label8': operand=' %u'%(struct.unpack_from('<b',bc,p1)[0]+p1)
            elif fmt=='label16': operand=' %u'%(struct.unpack_from('<h',bc,p1)[0]+p1)
            elif fmt=='label': operand=' %u'%((struct.unpack_from('<i',bc,p1)[0])+p1)
            elif fmt=='label_u16': operand=' %u,%u'%((struct.unpack_from('<i',bc,p1)[0])+p1, struct.unpack_from('<H',bc,p1+4)[0])
            elif fmt in('const','const8'):
                idx=bc[p1] if fmt=='const8' else struct.unpack_from('<I',bc,p1)[0]
                operand=' %u: %s'%(idx, dumpval(f['cpool'][idx]) if idx<len(f['cpool']) else '?')
            elif fmt=='atom': operand=' '+esc(atom_bc(struct.unpack_from('<I',bc,p1)[0]))
            elif fmt=='atom_u8': operand=' %s,%d'%(esc(atom_bc(struct.unpack_from('<I',bc,p1)[0])),bc[p1+4])
            elif fmt=='atom_u16': operand=' %s,%d'%(esc(atom_bc(struct.unpack_from('<I',bc,p1)[0])),struct.unpack_from('<H',bc,p1+4)[0])
            elif fmt in('atom_label_u8','atom_label_u16'):
                a=esc(atom_bc(struct.unpack_from('<I',bc,p1)[0])); addr=struct.unpack_from('<i',bc,p1+4)[0]+p1+4
                tail=bc[p1+8] if fmt=='atom_label_u8' else struct.unpack_from('<H',bc,p1+8)[0]
                operand=' %s,%u,%u'%(a,addr,tail)
            elif fmt=='none_loc': operand=' %d: %s'%((op-OPI['get_loc0'])%4,'')
            elif fmt=='loc8': operand=' %d: '%bc[p1]
            elif fmt=='loc': operand=' %d: '%struct.unpack_from('<H',bc,p1)[0]
            elif fmt=='none_arg': operand=' %d: '%((op-OPI['get_arg0'])%4)
            elif fmt=='arg': operand=' %d: '%struct.unpack_from('<H',bc,p1)[0]
            elif fmt=='none_var_ref': operand=' %d: '%((op-OPI['get_var_ref0'])%4)
            elif fmt=='var_ref': operand=' %d: '%struct.unpack_from('<H',bc,p1)[0]
        except Exception: pass
        out.append('        %d: %s%s'%(pos,nm,operand))
        if sz<=0: break
        pos+=sz
    return '\n'.join(out)

with open('wildcat-bytecode.txt','w') as o:
    for f in functions:
        o.write(emit(f)+'\n')
print('emitted %d functions to wildcat-bytecode.txt'%len(functions), file=sys.stderr)
