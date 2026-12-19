#!/usr/bin/env python3
import json, struct, sys, math, os

# Path to the parsed Wildcat script JSON; build_resp_aot.py sets RESP_SCRIPT_JSON before import.
D = json.load(open(os.environ.get('RESP_SCRIPT_JSON', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'lib', 'resp', 'script.new.json'))))
funcs = D['funcs']; atoms = D['atoms']; builtin = D.get('builtin') or []; opc = D['opc']

def atom_name(raw):
    raw &= 0xffffffff
    if raw & 0x80000000:
        return raw & 0x7fffffff
    if raw == 0: return None
    if raw < 228:
        if 1 <= raw <= len(builtin): return builtin[raw-1]
        return '<builtin%d>' % raw
    idx = raw - 228
    if 0 <= idx < len(atoms): return atoms[idx]
    return '<badatom:%d>' % raw

def js_str(s):
    return json.dumps(s, ensure_ascii=False)

def js_key(k):
    if isinstance(k, str) and k and (k[0].isalpha() or k[0] in '_$') and all(c.isalnum() or c in '_$' for c in k) and k not in ('default','class','function','var','let','const','new','delete','typeof','in','instanceof','return','throw','if','else','for','while','do','switch','case','break','continue','this','null','true','false','void','with','debugger','export','import','super','yield','await','enum','implements','interface','package','private','protected','public','static','arguments','eval'):
        return '.' + k
    return '[' + js_str(str(k)) + ']'

def js_val(v):
    if isinstance(v, dict):
        if '__func__' in v: return None
        if '__undef__' in v: return 'undefined'
        if '__float__' in v:
            x = v['__float__']
            return {'NaN':'NaN','Infinity':'Infinity','-Infinity':'-Infinity'}.get(x, 'NaN')
        return None
    if v is None: return 'null'
    if v is True: return 'true'
    if v is False: return 'false'
    if isinstance(v, (int, float)):
        if isinstance(v, float):
            if math.isnan(v): return 'NaN'
            if math.isinf(v): return 'Infinity' if v > 0 else '-Infinity'
            if v == int(v) and abs(v) < 1e15: return str(int(v))
            return repr(v)
        return str(v)
    if isinstance(v, str): return js_str(v)
    return None

# stack delta and terminating info
def effect(nm, args, op):
    if nm in ('call','tail_call'):
        argc = struct.unpack('<H', args[:2])[0]
        return (-argc, nm=='tail_call', None, False)
    if nm in ('call0','call1','call2','call3'):
        argc = op - 240
        return (-argc, False, None, False)
    if nm in ('call_method','tail_call_method'):
        argc = struct.unpack('<H', args[:2])[0]
        return (-(argc+1), nm=='tail_call_method', None, False)
    if nm == 'call_constructor':
        argc = struct.unpack('<H', args[:2])[0]
        return (-(argc+1), False, None, False)
    if nm == 'array_from':
        argc = struct.unpack('<H', args[:2])[0]
        return (1-argc, False, None, False)
    push1 = {'get_var','get_var_undef','get_loc','get_loc_check','get_loc8','get_loc0','get_loc1','get_loc2','get_loc3',
             'get_arg','get_arg0','get_arg1','get_arg2','get_arg3','get_var_ref','get_var_ref_check','get_var_ref0','get_var_ref1','get_var_ref2','get_var_ref3',
             'push_i32','push_const','push_const8','push_atom_value','private_symbol','undefined','null','push_false','push_true','push_this',
             'object','special_object','rest','fclosure','fclosure8','dup','dup1','get_field2',
             'push_minus1','push_0','push_1','push_2','push_3','push_4','push_5','push_6','push_7','push_i8','push_i16','push_empty_string',
             'post_inc','post_dec'}
    if nm in push1: return (1,False,None,False)
    if nm in ('get_field','get_length','to_object','neg','plus','inc','dec','not','lnot','typeof',
              'is_undefined_or_null','is_undefined','is_null','typeof_is_undefined','typeof_is_function'):
        return (0,False,None,False)
    if nm == 'dup2': return (2,False,None,False)
    if nm == 'dup3': return (3,False,None,False)
    if nm in ('insert2','insert3','insert4'): return (1,False,None,False)
    if nm == 'for_of_start': return (2,False,None,False)
    if nm == 'for_of_next': return (2,False,None,False)
    if nm == 'append': return (-1,False,None,False)
    if nm == 'get_array_el2': return (0,False,None,False)
    if nm == 'get_private_field': return (-1,False,None,False)
    if nm in ('put_loc','put_loc_check','put_loc_check_init','put_loc8','put_loc0','put_loc1','put_loc2','put_loc3',
              'put_arg','put_arg0','put_arg1','put_arg2','put_arg3','put_var_ref','put_var_ref_check','put_var_ref_check_init','put_var_ref0','put_var_ref1','put_var_ref2','put_var_ref3',
              'put_var','put_var_init','drop','get_array_el','set_proto'):
        return (-1,False,None,False)
    if nm == 'put_field': return (-2,False,None,False)
    if nm == 'put_array_el': return (-3,False,None,False)
    if nm == 'put_private_field': return (-3,False,None,False)
    if nm == 'define_array_el': return (-1,False,None,False)
    if nm in ('set_loc','set_loc0','set_loc1','set_loc2','set_loc3','set_loc8','set_arg','set_arg0','set_arg1','set_arg2','set_arg3','set_var_ref','set_var_ref0','set_var_ref1','set_var_ref2','set_var_ref3',
              'set_name','set_home_object','to_propkey2','close_loc','inc_loc','dec_loc','check_ctor','check_ctor_return','nop','set_loc_uninitialized','define_class'):
        return (0,False,None,False)
    if nm == 'add_loc': return (-1,False,None,False)
    if nm in ('define_field','define_method'): return (-1,False,None,False)
    if nm == 'define_private_field': return (-2,False,None,False)
    if nm in ('mul','div','mod','add','sub','pow','shl','sar','shr','lt','lte','gt','gte','eq','neq','strict_eq','strict_neq','and','xor','or','in','instanceof'):
        return (-1,False,None,False)
    if nm in ('if_false','if_true','if_false8','if_true8'):
        return (-1,False,None,True)
    if nm in ('goto','goto8','goto16'):
        return (0,True,None,False)
    if nm in ('return','throw'):
        return (-1,True,None,False)
    if nm in ('return_undef','return_async'):
        return (0,True,None,False)
    if nm == 'apply': return (-2,False,None,False)
    if nm == 'copy_data_properties': return (0,False,None,False)
    if nm == 'iterator_close': return (-3,False,None,False)
    if nm == 'NEW1': return (-1,False,None,False)
    if nm in ('nip','nip1'): return (-1,False,None,False)
    if nm in ('swap','swap2','rot3l','rot3r','rot4l','rot5l','perm3','perm4','perm5'): return (0,False,None,False)
    if nm in ('make_loc_ref','put_ref_value','catch','for_in_start','for_in_next'):
        return None
    raise Exception('unknown effect '+nm)

UNSUPPORTED = {'make_loc_ref','put_ref_value','catch','for_in_start','for_in_next'}

def decode(f):
    b = bytes.fromhex(f['bc'])
    ins = []; p = 0
    while p < len(b):
        op = b[p]; nm, sz, fmt = opc[op]; args = b[p+1:p+sz]
        e = effect(nm, args, op)
        if e is None: return None
        delta, term, _, cond = e
        target = None
        if nm in ('goto','goto8','goto16'):
            if nm=='goto': off = struct.unpack('<i', args[:4])[0]
            elif nm=='goto8': off = struct.unpack('<b', args[:1])[0]
            else: off = struct.unpack('<h', args[:2])[0]
            target = p+1+off
        elif nm in ('if_false','if_true','if_false8','if_true8'):
            if nm in ('if_false','if_true'): off = struct.unpack('<i', args[:4])[0]
            else: off = struct.unpack('<b', args[:1])[0]
            target = p+1+off
        ins.append({'pc':p,'op':op,'nm':nm,'args':args,'sz':sz,'next':p+sz,'delta':delta,'term':term,'target':target,'cond':cond})
        p += sz
    return ins

def analyze(f, ins):
    addr = {x['pc']: x for x in ins}
    depth = {}
    # BFS
    stack = [(0,0)]
    while stack:
        pc, d = stack.pop()
        if pc not in addr: return None
        if pc in depth:
            if depth[pc] != d: return None
            continue
        depth[pc] = d
        x = addr[pc]
        nd = d + x['delta']
        if nd < 0: return None
        if x['nm'] in ('return','return_undef','return_async','throw','tail_call','tail_call_method'):
            continue
        if x['nm'] in ('goto','goto8','goto16'):
            stack.append((x['target'], nd))
        elif x['cond']:
            stack.append((x['target'], nd))
            stack.append((x['next'], nd))
        else:
            stack.append((x['next'], nd))
    return depth

def collect_cpool_funcs(v, out):
    if isinstance(v, dict):
        if '__func__' in v: out.add(v['__func__'])
        else:
            for x in v.values(): collect_cpool_funcs(x, out)
    elif isinstance(v, list):
        for x in v: collect_cpool_funcs(x, out)

def captured_sets(idx):
    f = funcs[idx]
    fs = set(); collect_cpool_funcs(f['cpool'], fs)
    capArgs = set(); capLocals = set()
    for gid in fs:
        g = funcs[gid]
        for name, vi, flags in g['closure_vars']:
            if flags & 1:
                if flags & 2: capArgs.add(vi)
                else: capLocals.add(vi)
    return capArgs, capLocals

def compile_func(idx):
    f = funcs[idx]
    ins = decode(f)
    if ins is None: return None, 'unsupported-op'
    depth = analyze(f, ins)
    if depth is None: return None, 'depth-conflict'
    if not depth: return None, 'empty'
    has_fclosure = any(x['nm'] in ('fclosure','fclosure8','define_class') for x in ins)
    capArgs, capLocals = captured_sets(idx) if has_fclosure else (set(), set())
    uses_argv = any(x['nm'] in ('rest','special_object') for x in ins)
    arg_count = f['arg_count']; var_count = f['var_count']
    # used closure refs
    cref = set()
    for x in ins:
        if x['pc'] not in depth: continue
        nm = x['nm']; a = x['args']
        if nm in ('get_var_ref','get_var_ref_check','put_var_ref','put_var_ref_check','put_var_ref_check_init','set_var_ref'):
            cref.add(struct.unpack('<H', a[:2])[0])
        elif nm.startswith('get_var_ref') or nm.startswith('put_var_ref') or nm.startswith('set_var_ref'):
            tail = nm[len('get_var_ref'):] if nm.startswith('get_var_ref') else nm[len('put_var_ref'):] if nm.startswith('put_var_ref') else nm[len('set_var_ref'):]
            if tail.isdigit(): cref.add(int(tail))
    maxd = max(depth.values()) + 3
    L = []
    L.append("function make_%d(meta) {" % idx)
    L.append("  const closure = meta.closure;")
    L.append("  const def = meta.def;")
    for i in sorted(cref):
        L.append("  const c%d = closure[%d];" % (i, i))
    if uses_argv:
        L.append("  return function(...argv) {")
    else:
        params = ['a%d' % i for i in range(arg_count)]
        L.append("  return function(%s) {" % ', '.join(params))
    L.append("    const thisVal = this;")
    L.append("    const newTarget = new.target;")
    if uses_argv:
        for i in range(arg_count):
            if has_fclosure and i in capArgs:
                L.append("    const C_a%d = {v: argv[%d]};" % (i, i))
            else:
                L.append("    let a%d = argv[%d];" % (i, i))
    else:
        if has_fclosure:
            for i in capArgs:
                if i < arg_count:
                    L.append("    const C_a%d = {v: a%d};" % (i, i))
    if has_fclosure:
        for i in range(var_count):
            if i in capLocals:
                L.append("    const C_l%d = {v: undefined};" % i)
            else:
                L.append("    let l%d = undefined;" % i)
        L.append("    const _argsCells = [];" + ''.join(" _argsCells[%d] = C_a%d;" % (i,i) for i in sorted(capArgs)))
        L.append("    const _locCells = [];" + ''.join(" _locCells[%d] = C_l%d;" % (i,i) for i in sorted(capLocals)))
        L.append("    const fr = { def: def, closure: closure, args: _argsCells, locals: _locCells, argv: %s, thisVal: thisVal, newTarget: newTarget };" % ('argv' if uses_argv else 'null'))
    else:
        for i in range(var_count):
            L.append("    let l%d = undefined;" % i)
    L.append("    " + " ".join("let s%d;" % i for i in range(maxd)))
    L.append("    let pc = 0;")
    L.append("    while (true) {")
    L.append("      switch (pc) {")
    # block starts
    starts = set([0])
    for x in ins:
        if x['pc'] not in depth: continue
        if x['cond'] or x['nm'] in ('goto','goto8','goto16'):
            if x['target'] is not None: starts.add(x['target'])
            starts.add(x['next'])
        if x['nm'] in ('return','return_undef','return_async','throw','tail_call','tail_call_method'):
            starts.add(x['next'])
    starts = sorted([p for p in starts if p in depth])
    ctx = {'f': f, 'arg_count': arg_count, 'var_count': var_count, 'has_cells': has_fclosure,
           'capArgs': capArgs, 'capLocals': capLocals, 'uses_argv': uses_argv}
    for start in starts:
        L.append("        case %d: {" % start)
        p = start
        while True:
            if p not in depth: break
            x = ins_by_pc[p]; d = depth[p]
            g = gen_ins(x, d, ctx)
            if g: L.append("          { " + g + " }")
            if x['nm'] in ('return','return_undef','return_async','throw','tail_call','tail_call_method'):
                break
            if x['cond']:
                if x['next'] not in depth: break
                if x['next'] in starts: break
                L.append("          pc = %d; continue;" % x['next']); break
            if x['nm'] in ('goto','goto8','goto16'): break
            p = x['next']
            if p in starts: break
        L.append("        }")
    L.append("        default: throw new Error('bad pc ' + pc + ' fn %d');" % idx)
    L.append("      }")
    L.append("    }")
    L.append("  };")
    L.append("}")
    return "\n".join(L), None

ins_by_pc = {}
def gen_ins(x, d, ctx):
    f = ctx['f']; nm = x['nm']; a = x['args']; op = x['op']
    capArgs = ctx['capArgs']; capLocals = ctx['capLocals']; has_cells = ctx['has_cells']
    arg_count = ctx['arg_count']; var_count = ctx['var_count']; uses_argv = ctx['uses_argv']
    def A(i):
        if has_cells and i in capArgs: return "C_a%d.v" % i
        if i < arg_count: return "a%d" % i
        return "undefined"
    def Lv(i):
        if has_cells and i in capLocals: return "C_l%d.v" % i
        if i < var_count: return "l%d" % i
        return "undefined"
    def ref(i): return "c%d.v" % i
    def refcheck(i):
        return "(%s === RT.UNINIT ? RT.throwRef(%d) : %s)" % (ref(i),i,ref(i))
    def loccheck(i):
        e = Lv(i)
        return "(%s === RT.UNINIT ? RT.throwRef(%d) : %s)" % (e,i,e)
    def rd16(off=0): return struct.unpack('<H', a[off:off+2])[0]
    def rd8(off=0): return a[off]
    def rdi8(off=0): return struct.unpack('<b', a[off:off+1])[0]
    def rd32(off=0): return struct.unpack('<I', a[off:off+4])[0]
    def rdi32(off=0): return struct.unpack('<i', a[off:off+4])[0]
    def cval(ci):
        v = f['cpool'][ci] if ci < len(f['cpool']) else None
        jv = js_val(v)
        if jv is not None: return jv
        if isinstance(v, dict) and '__func__' in v:
            return "meta.def.cpool[%d]" % ci
        return "def.cpool[%d]" % ci
    if nm == 'push_i32': return "s%d = %d;" % (d, rdi32())
    if nm == 'push_i8': return "s%d = %d;" % (d, rdi8())
    if nm == 'push_i16': return "s%d = %d;" % (d, struct.unpack('<h', a[:2])[0])
    if nm == 'push_const': return "s%d = %s;" % (d, cval(rd32()))
    if nm == 'push_const8': return "s%d = %s;" % (d, cval(rd8()))
    if nm in ('fclosure','fclosure8'):
        ci = rd32() if nm=='fclosure' else rd8()
        return "s%d = RT.makeClosureFromCpool(def.cpool[%d], fr);" % (d, ci)
    if nm == 'push_atom_value':
        v = atom_name(rd32())
        lit = str(v) if isinstance(v, int) else js_str(str(v))
        return "s%d = %s;" % (d, lit)
    if nm == 'private_symbol':
        v = atom_name(rd32()); return "s%d = Symbol(%s);" % (d, js_str(str(v)))
    if nm == 'undefined': return "s%d = undefined;" % d
    if nm == 'null': return "s%d = null;" % d
    if nm == 'push_false': return "s%d = false;" % d
    if nm == 'push_true': return "s%d = true;" % d
    if nm == 'push_this':
        strict = (f['js_mode'] & 1) != 0
        if strict: return "s%d = thisVal;" % d
        return "s%d = (thisVal === null || thisVal === undefined) ? globalThis : Object(thisVal);" % d
    if nm == 'object': return "s%d = {};" % d
    if nm == 'special_object':
        kind = a[0]
        if kind in (0,1): return "s%d = argv.slice();" % d
        if kind==2: return "s%d = undefined;" % d
        if kind==3: return "s%d = newTarget;" % d
        if kind==4: return "s%d = undefined;" % d
        if kind==5: return "s%d = Object.create(null);" % d
        if kind==6: return "s%d = { url: 'file:///bs-new-epoch.js' };" % d
    if nm == 'rest': return "s%d = argv.slice(%d);" % (d, rd16())
    if nm == 'drop': return ""
    if nm == 'nip': return "s%d = s%d;" % (d-2, d-1)
    if nm == 'nip1': return "s%d = s%d; s%d = s%d;" % (d-3, d-2, d-2, d-1)
    if nm == 'dup': return "s%d = s%d;" % (d, d-1)
    if nm == 'dup1': return "const _b=s%d,_a=s%d; s%d=_a; s%d=_a; s%d=_b;" % (d-1,d-2,d-2,d-1,d)
    if nm == 'dup2': return "const _b=s%d,_a=s%d; s%d=_a; s%d=_b; s%d=_a; s%d=_b;" % (d-1,d-2,d-2,d-1,d,d+1)
    if nm == 'dup3': return "const _c=s%d,_b=s%d,_a=s%d; s%d=_a; s%d=_b; s%d=_c; s%d=_a; s%d=_b; s%d=_c;" % (d-1,d-2,d-3,d-3,d-2,d-1,d,d+1,d+2)
    if nm == 'insert2': return "const _a=s%d,_b=s%d; s%d=_a; s%d=_b; s%d=_a;" % (d-1,d-2,d-2,d-1,d)
    if nm == 'insert3': return "const _a=s%d,_b=s%d,_c=s%d; s%d=_a; s%d=_c; s%d=_b; s%d=_a;" % (d-1,d-2,d-3,d-3,d-2,d-1,d)
    if nm == 'insert4': return "const _a=s%d,_b=s%d,_c=s%d,_d=s%d; s%d=_a; s%d=_d; s%d=_c; s%d=_b; s%d=_a;" % (d-1,d-2,d-3,d-4,d-4,d-3,d-2,d-1,d)
    if nm == 'perm3': return "const _o=s%d,_a=s%d,_b=s%d; s%d=_a; s%d=_o; s%d=_b;" % (d-3,d-2,d-1,d-3,d-2,d-1)
    if nm == 'perm4': return "const _o=s%d,_p=s%d,_a=s%d,_b=s%d; s%d=_a; s%d=_o; s%d=_p; s%d=_b;" % (d-4,d-3,d-2,d-1,d-4,d-3,d-2,d-1)
    if nm == 'perm5': return "const _t=s%d,_o=s%d,_p=s%d,_a=s%d,_b=s%d; s%d=_a; s%d=_t; s%d=_o; s%d=_p; s%d=_b;" % (d-5,d-4,d-3,d-2,d-1,d-5,d-4,d-3,d-2,d-1)
    if nm == 'swap': return "const _a=s%d,_b=s%d; s%d=_b; s%d=_a;" % (d-2,d-1,d-2,d-1)
    if nm == 'swap2': return "const _a=s%d,_b=s%d,_c=s%d,_d=s%d; s%d=_c; s%d=_d; s%d=_a; s%d=_b;" % (d-4,d-3,d-2,d-1,d-4,d-3,d-2,d-1)
    if nm == 'rot3l': return "const _x=s%d,_a=s%d,_b=s%d; s%d=_a; s%d=_b; s%d=_x;" % (d-3,d-2,d-1,d-3,d-2,d-1)
    if nm == 'rot3r': return "const _a=s%d,_b=s%d,_x=s%d; s%d=_x; s%d=_a; s%d=_b;" % (d-3,d-2,d-1,d-3,d-2,d-1)
    if nm == 'rot4l': return "const _x=s%d,_a=s%d,_b=s%d,_c=s%d; s%d=_a; s%d=_b; s%d=_c; s%d=_x;" % (d-4,d-3,d-2,d-1,d-4,d-3,d-2,d-1)
    if nm == 'rot5l': return "const _x=s%d,_a=s%d,_b=s%d,_c=s%d,_d=s%d; s%d=_a; s%d=_b; s%d=_c; s%d=_d; s%d=_x;" % (d-5,d-4,d-3,d-2,d-1,d-5,d-4,d-3,d-2,d-1)
    if nm == 'NEW1': return "s%d = s%d;" % (d-2, d-1)
    if nm == 'nop': return ""
    if nm in ('call','call_method','tail_call','tail_call_method'):
        argc = rd16()
        if nm in ('call','tail_call'):
            fb = d - argc - 1
            args = ', '.join('s%d' % (fb+1+i) for i in range(argc))
            call = "const _f = s%d; const _r = _f(%s); s%d = _r;" % (fb, args, fb)
        else:
            fb = d - argc - 2
            args = ''.join(', s%d' % (fb+2+i) for i in range(argc))
            call = "const _t = s%d, _f = s%d; const _r = _f.call(_t%s); s%d = _r;" % (fb, fb+1, args, fb)
        if nm in ('tail_call','tail_call_method'):
            call = call.replace("s%d = _r;" % fb, "return _r;")
        return call
    if nm in ('call0','call1','call2','call3'):
        argc = op - 240
        fb = d - argc - 1
        args = ', '.join('s%d' % (fb+1+i) for i in range(argc))
        return "const _f = s%d; s%d = _f(%s);" % (fb, fb, args)
    if nm == 'call_constructor':
        argc = rd16(); fb = d - argc - 2
        args = ', '.join('s%d' % (fb+2+i) for i in range(argc))
        return "const _f = s%d, _nt = s%d; s%d = (_nt === _f ? new _f(%s) : RT.constructValue(_f, _nt, [%s]));" % (fb, fb+1, fb, args, args)
    if nm == 'array_from':
        argc = rd16(); base = d-argc
        items = ', '.join('s%d' % (base+i) for i in range(argc))
        return "s%d = [%s];" % (base, items)
    if nm == 'apply':
        return "s%d = Reflect.apply(s%d, s%d, Array.from(s%d || []));" % (d-3, d-3, d-2, d-1)
    if nm == 'return': return "return s%d;" % (d-1)
    if nm == 'return_undef' or nm == 'return_async': return "return undefined;"
    if nm == 'throw': return "throw s%d;" % (d-1)
    if nm in ('check_ctor','check_ctor_return'): return ""
    if nm == 'get_var' or nm == 'get_var_undef':
        key = atom_name(rd32())
        if isinstance(key, str) and key in ('Math','Number','JSON','Object','Array','String','Boolean','Error','RangeError','TypeError','ReferenceError','isFinite','isNaN','parseInt','parseFloat','Infinity','NaN','undefined','Map','Set','WeakMap','Uint8Array','Symbol','Reflect','Date','RegExp','Promise','globalThis','console'):
            if nm == 'get_var': return "s%d = %s;" % (d, key)
            return "s%d = (typeof %s === 'undefined' ? undefined : %s);" % (d, key, key)
        if nm == 'get_var': return "s%d = RT.getVar(%s);" % (d, js_str(str(key)))
        return "s%d = globalThis[%s];" % (d, js_str(str(key)))
    if nm in ('put_var','put_var_init'):
        key = atom_name(rd32()); return "globalThis[%s] = s%d;" % (js_str(str(key)), d-1)
    if nm == 'delete_var':
        key = atom_name(rd32()); return "s%d = delete globalThis[%s];" % (d, js_str(str(key)))
    if nm == 'get_var_ref': return "s%d = %s;" % (d, ref(rd16()))
    if nm == 'get_var_ref_check': return "s%d = %s;" % (d, refcheck(rd16()))
    if nm == 'put_var_ref': return "%s = s%d;" % (ref(rd16()), d-1)
    if nm == 'put_var_ref_check': return "if (%s===RT.UNINIT) RT.throwRef(%d); %s = s%d;" % (ref(rd16()), rd16(), ref(rd16()), d-1)
    if nm == 'put_var_ref_check_init': return "if (%s!==RT.UNINIT) throw new ReferenceError('already init'); %s = s%d;" % (ref(rd16()), ref(rd16()), d-1)
    if nm == 'set_var_ref': return "%s = s%d;" % (ref(rd16()), d-1)
    for k in range(4):
        if nm == 'get_var_ref%d' % k: return "s%d = %s;" % (d, ref(k))
        if nm == 'put_var_ref%d' % k: return "%s = s%d;" % (ref(k), d-1)
        if nm == 'set_var_ref%d' % k: return "%s = s%d;" % (ref(k), d-1)
    if nm == 'get_loc': return "s%d = %s;" % (d, Lv(rd16()))
    if nm == 'get_loc_check': return "s%d = %s;" % (d, loccheck(rd16()))
    if nm == 'put_loc': return "%s = s%d;" % (Lv(rd16()), d-1)
    if nm == 'put_loc_check': return "if (%s===RT.UNINIT) RT.throwRef(1); %s = s%d;" % (Lv(rd16()), Lv(rd16()), d-1)
    if nm == 'put_loc_check_init': return "%s = s%d;" % (Lv(rd16()), d-1)
    if nm == 'set_loc': return "%s = s%d;" % (Lv(rd16()), d-1)
    if nm == 'set_loc_uninitialized': return "%s = RT.UNINIT;" % Lv(rd16())
    if nm == 'close_loc': return ""
    if nm == 'get_loc8': return "s%d = %s;" % (d, Lv(rd8()))
    if nm == 'put_loc8': return "%s = s%d;" % (Lv(rd8()), d-1)
    if nm == 'set_loc8': return "%s = s%d;" % (Lv(rd8()), d-1)
    for k in range(4):
        if nm == 'get_loc%d' % k: return "s%d = %s;" % (d, Lv(k))
        if nm == 'put_loc%d' % k: return "%s = s%d;" % (Lv(k), d-1)
        if nm == 'set_loc%d' % k: return "%s = s%d;" % (Lv(k), d-1)
    if nm == 'get_arg': return "s%d = %s;" % (d, A(rd16()))
    if nm == 'put_arg': return "%s = s%d;" % (A(rd16()), d-1)
    if nm == 'set_arg': return "%s = s%d;" % (A(rd16()), d-1)
    for k in range(4):
        if nm == 'get_arg%d' % k: return "s%d = %s;" % (d, A(k))
        if nm == 'put_arg%d' % k: return "%s = s%d;" % (A(k), d-1)
        if nm == 'set_arg%d' % k: return "%s = s%d;" % (A(k), d-1)
    if nm == 'get_field':
        key = atom_name(rd32()); return "s%d = s%d%s;" % (d-1, d-1, js_key(key))
    if nm == 'get_field2':
        key = atom_name(rd32()); return "s%d = s%d%s;" % (d, d-1, js_key(key))
    if nm == 'put_field':
        key = atom_name(rd32()); return "s%d%s = s%d;" % (d-2, js_key(key), d-1)
    if nm == 'get_array_el': return "s%d = s%d[s%d];" % (d-2, d-2, d-1)
    if nm == 'get_array_el2': return "s%d = s%d[s%d];" % (d-1, d-2, d-1)
    if nm == 'put_array_el': return "s%d[s%d] = s%d;" % (d-3, d-2, d-1)
    if nm == 'define_field':
        key = atom_name(rd32()); return "Object.defineProperty(s%d, %s, {value: s%d, writable: true, enumerable: true, configurable: true});" % (d-2, js_str(str(key)), d-1)
    if nm == 'define_array_el': return "Object.defineProperty(s%d, s%d, {value: s%d, writable: true, enumerable: true, configurable: true});" % (d-3, d-2, d-1)
    if nm == 'define_method':
        key = atom_name(rd32()); flags = a[4]; kind = flags & 3; enumerable = 'true' if (flags & 4) else 'false'
        if kind == 0: desc = "{configurable:true, enumerable:%s, value:s%d, writable:true}" % (enumerable, d-1)
        elif kind == 1: desc = "{configurable:true, enumerable:%s, get:s%d}" % (enumerable, d-1)
        else: desc = "{configurable:true, enumerable:%s, set:s%d}" % (enumerable, d-1)
        return "Object.defineProperty(s%d, %s, %s);" % (d-2, js_str(str(key)), desc)
    if nm == 'define_class':
        return "const _r = RT.defineClass(s%d, s%d, fr, %d, %d); s%d = _r[0]; s%d = _r[1];" % (d-1, d-2, rd32(), a[4], d-2, d-1)
    if nm in ('set_name','set_home_object'): return ""
    if nm == 'append':
        return "const _e=s%d, _p=s%d, _arr=s%d; { let p=_p; for (const v of _e) _arr[p++]=v; s%d = p; }" % (d-1,d-2,d-3,d-2)
    if nm == 'copy_data_properties':
        mask = a[0]; return "RT.copyDataProps(s%d, s%d, s%d);" % (d-1-(mask&3), d-1-((mask>>2)&7), d-1-((mask>>5)&7))
    if nm == 'get_private_field':
        return "s%d = RT.getPrivate(s%d, s%d);" % (d-2, d-2, d-1)
    if nm == 'put_private_field':
        return "RT.putPrivate(s%d, s%d, s%d);" % (d-3, d-1, d-2)
    if nm == 'define_private_field':
        return "RT.definePrivate(s%d, s%d, s%d);" % (d-3, d-2, d-1)
    if nm == 'set_proto':
        return "s%d = RT.setProto(s%d, s%d);" % (d-2, d-2, d-1)
    if nm == 'to_object':
        return "if (s%d === null || s%d === undefined) throw new TypeError('cannot convert to object'); s%d = Object(s%d);" % (d-1,d-1,d-1,d-1)
    if nm == 'to_propkey2': return ""
    if nm == 'get_length': return "s%d = s%d.length;" % (d-1, d-1)
    if nm == 'for_of_start':
        return "const _it=s%d; const _iter=_it[Symbol.iterator](); s%d = _iter; s%d = _iter.next; s%d = {__catch:true};" % (d-1,d-1,d,d+1)
    if nm == 'for_of_next':
        b = a[0]; off = -3 - b
        it = d + off; nx = it+1
        return "let _val, _done=true; { const _iter=s%d; if (_iter !== undefined) { const _res=s%d.call(_iter); if (_res === null || (typeof _res !== 'object' && typeof _res !== 'function')) throw new TypeError('iterator result not object'); _done=!!_res.done; _val=_done?undefined:_res.value; if(_done) s%d=undefined; } } s%d=_val; s%d=!!_done;" % (it, nx, it, d, d+1)
    if nm == 'iterator_close':
        return "{ const _iter=s%d, _next=s%d; if (_iter !== undefined && _iter !== null) { const _ret=_iter['return']; if (typeof _ret === 'function') _ret.call(_iter); } }" % (d-3, d-2)
    if nm == 'if_false': return "if (!s%d) { pc = %d; continue; }" % (d-1, x['target'])
    if nm == 'if_true': return "if (s%d) { pc = %d; continue; }" % (d-1, x['target'])
    if nm == 'if_false8': return "if (!s%d) { pc = %d; continue; }" % (d-1, x['target'])
    if nm == 'if_true8': return "if (s%d) { pc = %d; continue; }" % (d-1, x['target'])
    if nm in ('goto','goto8','goto16'): return "pc = %d; continue;" % x['target']
    if nm == 'nop': return ""
    if nm == 'push_minus1': return "s%d = -1;" % d
    for k in range(8):
        if nm == 'push_%d' % k: return "s%d = %d;" % (d, k)
    if nm == 'push_empty_string': return "s%d = '';" % d
    if nm == 'neg': return "s%d = -Number(s%d);" % (d-1, d-1)
    if nm == 'plus': return "s%d = +s%d;" % (d-1, d-1)
    if nm == 'inc': return "s%d = Number(s%d) + 1;" % (d-1, d-1)
    if nm == 'dec': return "s%d = Number(s%d) - 1;" % (d-1, d-1)
    if nm == 'post_inc': return "const _v=Number(s%d); s%d=_v; s%d=_v+1;" % (d-1, d-1, d)
    if nm == 'post_dec': return "const _v=Number(s%d); s%d=_v; s%d=_v-1;" % (d-1, d-1, d)
    if nm == 'inc_loc': return "%s = Number(%s) + 1;" % (Lv(rd8()), Lv(rd8()))
    if nm == 'dec_loc': return "%s = Number(%s) - 1;" % (Lv(rd8()), Lv(rd8()))
    if nm == 'add_loc': return "%s = %s + s%d;" % (Lv(rd8()), Lv(rd8()), d-1)
    if nm == 'not': return "s%d = ~s%d;" % (d-1, d-1)
    if nm == 'lnot': return "s%d = !s%d;" % (d-1, d-1)
    if nm == 'typeof': return "s%d = typeof s%d;" % (d-1, d-1)
    if nm == 'delete': return "try { delete s%d[s%d]; } catch(e) {} s%d = true;" % (d-2, d-1, d-2)
    ops = {'mul':'*','div':'/','mod':'%','add':'+','sub':'-','pow':'**','shl':'<<','sar':'>>','shr':'>>>','lt':'<','lte':'<=','gt':'>','gte':'>=','eq':'==','neq':'!=','strict_eq':'===','strict_neq':'!==','and':'&','xor':'^','or':'|'}
    if nm in ops: return "s%d = s%d %s s%d;" % (d-2, d-2, ops[nm], d-1)
    if nm == 'in': return "s%d = s%d in s%d;" % (d-2, d-2, d-1)
    if nm == 'instanceof': return "s%d = s%d instanceof s%d;" % (d-2, d-2, d-1)
    if nm == 'is_undefined_or_null': return "s%d = (s%d === undefined || s%d === null);" % (d-1,d-1,d-1)
    if nm == 'is_undefined': return "s%d = (s%d === undefined);" % (d-1,d-1)
    if nm == 'is_null': return "s%d = (s%d === null);" % (d-1,d-1)
    if nm == 'typeof_is_undefined': return "s%d = (typeof s%d === 'undefined');" % (d-1,d-1)
    if nm == 'typeof_is_function': return "s%d = (typeof s%d === 'function');" % (d-1,d-1)
    return "throw new Error('AOT gen unsupported %s');" % nm

# patch ins_by_pc per func during compile: rewrite compile_func to use global set before calls
def compile_all(only=None):
    out = []; style = [0]*len(funcs); ok = 0; bad = {}
    for idx, f in enumerate(funcs):
        if only is not None and idx not in only: continue
        ins = decode(f)
        if ins is None: bad.setdefault('unsupported', []).append(idx); continue
        depth = analyze(f, ins)
        if depth is None: bad.setdefault('depth', []).append(idx); continue
        globals()['ins_by_pc'] = {x['pc']: x for x in ins}
        src, err = compile_func(idx)
        if src is None: bad.setdefault(err, []).append(idx); continue
        out.append(src); ok += 1
        style[idx] = 0 if any(x['nm'] in ('rest','special_object') for x in ins) else 1
    return out, style, ok, bad

if __name__ == '__main__':
    srcs, style, ok, bad = compile_all()
    print('compiled', ok, 'bad', {k:len(v) for k,v in bad.items()})
    for k,v in bad.items(): print(k, v[:20], '...')
    with open('aot_gen.js.tmp', 'w') as fp:
        fp.write("'use strict';\nconst RT = globalThis.__AOT_RT;\n")
        fp.write('\n'.join(srcs))
        fp.write('\nconst FNS = {\n')
        present = set()
        import re
        for src in srcs:
            m = re.search(r'function make_(\d+)\(', src)
            if m: present.add(int(m.group(1)))
        fp.write(',\n'.join('  %d: make_%d' % (i,i) for i in sorted(present)))
        fp.write('\n};\n')
        fp.write('module.exports = { fns: FNS };\n')
    import os
    os.replace('aot_gen.js.tmp','aot_gen.js')
    print('wrote aot_gen.js', os.path.getsize('aot_gen.js'))
