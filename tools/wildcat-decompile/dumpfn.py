import sys, struct
sys.argv=['x','v70-bytecode.bin','wildcat-opcode.h','265']
src=open("qjsdis.py").read()
cut=src.index("def func_atoms")
exec(src[:cut], globals())
def disasm(f):
    bc=f['bc']; pos=0; out=[]; n=len(bc)
    while pos<n:
        op=bc[pos]
        if op>=len(ops): out.append("%4d: BAD op %d"%(pos,op)); break
        oi=ops[op]; nm=oi['name']; sz=oi['size']; fmt=oi['fmt']; operand=""
        if fmt in ('atom','atom_u8','atom_u16','atom_label_u8','atom_label_u16') and pos+5<=n:
            operand=atom_str(struct.unpack_from('<I',bc,pos+1)[0])
        elif fmt in ('const','const8'):
            v=bc[pos+1] if sz==2 else struct.unpack_from('<I',bc,pos+1)[0]
            operand="cpool[%d]"%v
        elif sz==2: operand=str(bc[pos+1] if 'i' not in fmt else struct.unpack_from('<b',bc,pos+1)[0])
        elif sz==3: operand=str(struct.unpack_from('<H' if 'i' not in fmt else '<h',bc,pos+1)[0])
        elif sz==5: operand=str(struct.unpack_from('<i',bc,pos+1)[0])+(" (%#x)"%(struct.unpack_from('<I',bc,pos+1)[0]))
        out.append("%4d: %-18s %s"%(pos,nm,operand))
        if sz<=0: break
        pos+=sz
    return out
idxs=[int(x) for x in sys.argv[4:]] if len(sys.argv)>4 else [int(x) for x in __import__('os').environ.get('FN','505').split(',')]
for idx in idxs:
    f=functions[idx]
    print("\n######## func[%d] name=%s args=%d vars=%d ########"%(idx,f['name'],f['args'],f['vars']))
    print("locals:",f['locals'])
    for j,c in enumerate(f['cpool']):
        print("  cpool[%d]:"%j, c[0], (c[1] if c[0] in ('int','str','arraybuf') else ('FUNC idx='+str(functions.index(c[1])) if c[0]=='func' and c[1] in functions else c[0])))
    for line in disasm(f): print(" ",line)
