import sys, struct, re

OPH = sys.argv[2]
DATA = open(sys.argv[1],'rb').read()
FIRST_ATOM = int(sys.argv[3]) if len(sys.argv)>3 else 224

# --- opcode table ---
ops=[]
for m in re.finditer(r'\bDEF\(\s*([\w]+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\w+)\)', open(OPH).read()):
    ops.append(dict(name=m[1], size=int(m[2]), fmt=m[5]))
# opcode number = index in ops (invalid=0)

class R:
    def __init__(s,b): s.b=b; s.p=0
    def u8(s): v=s.b[s.p]; s.p+=1; return v
    def u16(s): v=struct.unpack_from('<H',s.b,s.p)[0]; s.p+=2; return v
    def u32(s): v=struct.unpack_from('<I',s.b,s.p)[0]; s.p+=4; return v
    def u64(s): v=struct.unpack_from('<Q',s.b,s.p)[0]; s.p+=8; return v
    def leb(s):
        r=0; sh=0
        while True:
            b=s.b[s.p]; s.p+=1; r|=(b&0x7f)<<sh; sh+=7
            if not (b&0x80): break
        return r & 0xffffffff
    def sleb(s):
        r=0; sh=0
        while True:
            b=s.b[s.p]; s.p+=1; r|=(b&0x7f)<<sh; sh+=7
            if not (b&0x80): break
        if sh<32 and (b&0x40): r|= -(1<<sh)
        return r
    def bytes(s,n): v=s.b[s.p:s.p+n]; s.p+=n; return v

r=R(DATA)
ver=r.u8()
atom_count=r.leb()
atoms=[]
for i in range(atom_count):
    l=r.leb(); wide=l&1; l>>=1
    if wide: raw=r.bytes(l*2); atoms.append(raw.decode('utf-16-le','replace'))
    else: atoms.append(r.bytes(l).decode('latin1'))
print("version",ver,"atoms",atom_count,file=sys.stderr)

def atom_str(idx):
    if idx & 0x80000000: return "int:%d"%(idx & 0x7fffffff)
    if idx < FIRST_ATOM: return "<pre%d>"%idx
    j=idx-FIRST_ATOM
    return atoms[j] if 0<=j<len(atoms) else "<oob%d>"%idx

functions=[]
TAG={1:'NULL',2:'UNDEF',3:'FALSE',4:'TRUE',5:'INT32',6:'FLOAT64',7:'STRING',8:'OBJECT',9:'ARRAY',10:'BIGINT',13:'TEMPLATE',14:'FUNC',15:'MODULE',16:'TYPED_ARRAY',17:'ARRAYBUF',20:'OBJVALUE',21:'OBJREF'}

def read_value(depth=0):
    tag=r.u8()
    t=TAG.get(tag,'?%d'%tag)
    if t in ('NULL','UNDEF','FALSE','TRUE'): return (t,None)
    if t=='INT32': return ('int',r.sleb())
    if t=='FLOAT64': return ('float',r.u64())
    if t=='STRING':
        l=r.leb(); wide=l&1; l>>=1; raw=r.bytes(l*(2 if wide else 1))
        return ('str', raw.decode('utf-16-le','replace') if wide else raw.decode('latin1'))
    if t=='FUNC': return ('func', read_func())
    if t=='MODULE': return ('module', read_module())
    if t=='OBJVALUE': return read_value(depth+1)
    if t=='ARRAYBUF':
        n=r.leb(); return ('arraybuf', r.bytes(n))
    if t=='TYPED_ARRAY':
        at=r.u8(); ln=r.leb(); off=r.leb(); ab=read_value(depth+1); return ('typedarray',(at,ln,off,ab))
    if t in ('ARRAY','TEMPLATE'):
        ln=r.leb(); items=[read_value(depth+1) for _ in range(ln)]
        if t=='TEMPLATE': read_value(depth+1)
        return ('array',items)
    if t=='OBJECT':
        pc=r.leb(); props=[]
        for _ in range(pc):
            a=r.leb(); props.append((atom_str_serial(a), read_value(depth+1)))
        return ('object',props)
    if t=='BIGINT':
        # bigint: leb len (bytes) ; skip
        n=r.leb(); r.bytes(n); return ('bigint',None)
    raise Exception("tag %s(%d) at %#x"%(t,tag,r.p))

def read_module():
    name=r.leb()  # bc_get_atom: leb then v&1 logic
    def getatom():
        v=r.leb()
        return (v>>1) if (v&1) else None  # simplified
    # re-read properly: module name atom
    # NOTE name already consumed as leb; treat as atom serialized (v): idx=v>>1 if even
    # requests
    rc=r.leb()
    for i in range(rc): r.leb()
    ec=r.leb()
    for i in range(ec):
        et=r.u8()
        if et==0: r.leb()
        else: r.leb(); r.leb()
        r.leb()
    sc=r.leb()
    for i in range(sc): r.leb()
    ic=r.leb()
    for i in range(ic): r.leb(); r.leb(); r.leb()
    r.u8()  # has_tla flag (custom quickjs)
    return read_value()

def read_func():
    _start=r.p
    v16=r.u16(); jsmode=r.u8()
    func_name=r.leb()
    arg_count=r.leb(); var_count=r.leb(); defarg=r.leb(); stack=r.leb()
    cvc=r.leb(); cpc=r.leb(); bclen=r.leb(); localc=r.leb()
    has_debug=(v16>>10)&1
    f=dict(name=atom_str_serial(func_name), args=arg_count, vars=var_count, locals=[], closures=[], bclen=bclen, cpool=[], bc=None)
    for i in range(localc):
        vn=r.leb(); r.leb(); r.leb(); r.u8(); f['locals'].append(atom_str_serial(vn))
    for i in range(cvc):
        vn=r.leb(); r.leb(); r.u8(); f['closures'].append(atom_str_serial(vn))
    f['bc']=r.bytes(bclen)
    if has_debug:
        r.leb(); r.leb(); p2=r.leb()
        if p2: r.bytes(p2)
    for i in range(cpc):
        f['cpool'].append(read_value())
    functions.append(f)
    return f

def atom_str_serial(v):
    # bc_get_atom encoding: v&1 -> tagged int (v>>1); else idx_to_atom(v>>1)
    if v & 1: return "int:%d"%(v>>1)
    idx=v>>1
    if idx < FIRST_ATOM: return "<pre%d>"%idx
    j=idx-FIRST_ATOM
    return atoms[j] if 0<=j<len(atoms) else "<oob%d>"%idx

top=read_value()
print("parsed functions:",len(functions),file=sys.stderr)

# disassemble a function's bytecode
def disasm(f):
    bc=f['bc']; out=[]; pos=0
    while pos < len(bc):
        op=bc[pos]
        if op>=len(ops): out.append("%4d: <op%d?>"%(pos,op)); break
        oi=ops[op]; sz=oi['size']; fmt=oi['fmt']; operand=""
        if fmt in ('atom','atom_u8','atom_u16','atom_label_u8','atom_label_u16'):
            a=struct.unpack_from('<I',bc,pos+1)[0]; operand=atom_str(a)
        elif fmt in ('const','const8','label','label8','label16','u32','u16','u8','i32','i16','i8','loc','arg','var_ref','loc8','npop','npop_u16','label_u16'):
            if sz==2: operand=str(bc[pos+1])
            elif sz==3: operand=str(struct.unpack_from('<H',bc,pos+1)[0])
            elif sz==5: operand=str(struct.unpack_from('<i',bc,pos+1)[0])
        out.append("%4d: %-20s %s"%(pos,oi['name'],operand))
        if sz<=0: break
        pos+=sz
    return out


def func_atoms(f):
    bc=f['bc']; pos=0; refs=[]
    while pos < len(bc):
        op=bc[pos]
        if op>=len(ops): break
        oi=ops[op]; sz=oi['size']
        if oi['fmt'] in ('atom','atom_u8','atom_u16','atom_label_u8','atom_label_u16') and pos+5<=len(bc):
            a=struct.unpack_from('<I',bc,pos+1)[0]; refs.append(atom_str(a))
        if sz<=0: break
        pos+=sz
    return refs

import sys
# 1) dump all constant byte arrays (potential keys)
print("===== CONSTANT BYTE ARRAYS (arraybuf/typedarray) =====")
for i,f in enumerate(functions):
    for c in f['cpool']:
        if c[0]=='arraybuf':
            b=c[1]; print("func[%d] %s: arraybuf len=%d : %s"%(i,f['name'],len(b),b.hex()))
        if c[0]=='typedarray':
            at,ln,off,ab=c[1]
            bb=ab[1] if ab[0]=='arraybuf' else b''
            print("func[%d] %s: typedarray tag=%d len=%d : %s"%(i,f['name'],at,ln,bb.hex()))

# 2) functions referencing login/clienthello/sign/intercept
TARGETS=('LoginMessage','ClientHello','someField','someBytes','Interceptor','crypto_sign','sign','0x170','0x138','0xe464e8','0x962ec0','writeByteArray','readByteArray','ptr')
print("\n===== FUNCTIONS REFERENCING LOGIN/HOOK/SIGN ATOMS =====")
for i,f in enumerate(functions):
    refs=func_atoms(f)
    hit=set(t for t in TARGETS for rr in refs if t in rr)
    if 'LoginMessage' in str(refs) or 'someField@LoginMessage' in str(refs) or 'crypto_sign' in str(refs):
        print("\n#### func[%d] %s args=%d ####"%(i,f['name'],f['args']))
        print("  atom refs:", [x for x in refs if x and not x.startswith('<pre')][:40])
        print("  cpool:", [(c[0],c[1] if c[0] in ('int','str') else ('...' if c[0]!='func' else 'FUNC')) for c in f['cpool']][:20])
