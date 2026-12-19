#!/usr/bin/env python3
import json, struct, re, os, sys
from resp_aot_base import (funcs, atoms, builtin, opc, atom_name, js_str, js_key, js_val,
                           decode, analyze, captured_sets, collect_cpool_funcs)

SIMPLE_RE = re.compile(r'^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|-?\d+(?:\.\d+)?|true|false|null|undefined|def\.cpool\[\d+\]|meta\.def\.cpool\[\d+\])$')
def is_simple(e): return bool(SIMPLE_RE.match(e))
ATOM_RE = re.compile(r'^(?:_[A-Za-z]+\d*|s\d+|-?\d+(?:\.\d+)?|true|false|null|undefined|"(?:[^"\\]|\\.)*")$')
def is_atom(e): return bool(ATOM_RE.match(e))

class CG:
    def __init__(self, ctx):
        self.ctx = ctx; self.f = ctx['f']
        self.has_cells = ctx['has_cells']; self.capArgs = ctx['capArgs']; self.capLocals = ctx['capLocals']
        self.arg_count = ctx['arg_count']; self.var_count = ctx['var_count']; self.uses_argv = ctx['uses_argv']
        self.lines = []; self.ntmp = 0
    def emit(self, s): self.lines.append(s)
    def temp(self, prefix='_t'):
        n = '%s%d' % (prefix, self.ntmp); self.ntmp += 1; return n
    def A(self, i):
        if self.has_cells and i in self.capArgs: return 'C_a%d.v' % i
        if i < self.arg_count: return 'a%d' % i
        return 'undefined'
    def Lv(self, i):
        if self.has_cells and i in self.capLocals: return 'C_l%d.v' % i
        if i < self.var_count: return 'l%d' % i
        return 'undefined'
    def ref(self, i): return 'c%d.v' % i
    def wr(self, e): return e if is_simple(e) else '(' + e + ')'

ctx = {}

def flush_all(st, upto, cg, force=False, eff_only=False):
    for i in range(min(upto, len(st))):
        code, eff = st[i]
        if force or (eff if eff_only else (eff or not is_simple(code))):
            # avoid materializing plain stack slot refs or simple vars unless forced
            if not force and (is_simple(code) and not eff):
                continue
            t = cg.temp()
            cg.emit('const %s = %s;' % (t, code))
            st[i] = (t, False)

def snapshot_all(st, cg):
    # materialize every non-simple or duplicate-needed stack value into temp, in stack order
    for i in range(len(st)):
        code, eff = st[i]
        if is_simple(code) and not eff:
            continue
        t = cg.temp()
        cg.emit('const %s = %s;' % (t, code))
        st[i] = (t, False)

def pop(st): return st.pop()

def materialize_top(st, cg):
    i = len(st)-1
    code, eff = st[i]
    if is_simple(code) and not eff:
        return code
    # flush older pending entries first
    flush_all(st, i, cg, force=True)
    t = cg.temp()
    cg.emit('const %s = %s;' % (t, st[i][0]))
    st[i] = (t, False)
    return t

def finish_stack(st, cg):
    evals = []
    for i in range(len(st)):
        code, eff = st[i]
        if code == 's%d' % i and not eff:
            continue
        t = cg.temp()
        cg.emit('const %s = %s;' % (t, code))
        evals.append((i, t))
    for i, t in evals:
        cg.emit('s%d = %s;' % (i, t))

def finish_cond(st, cond, cg):
    evals = []
    for i in range(len(st)):
        code, eff = st[i]
        if code == 's%d' % i and not eff:
            continue
        t = cg.temp()
        cg.emit('const %s = %s;' % (t, code))
        evals.append((i, t))
    tc = cg.temp('_c')
    cg.emit('const %s = %s;' % (tc, cond[0]))
    for i, t in evals:
        cg.emit('s%d = %s;' % (i, t))
    return tc

def flush_eff(st, upto, cg):
    for i in range(min(upto, len(st))):
        code, eff = st[i]
        if eff:
            t = cg.temp()
            cg.emit('const %s = %s;' % (t, code))
            st[i] = (t, False)

def snapshot_all(st, cg, upto=None, force=False):
    if upto is None: upto = len(st)
    for i in range(min(upto, len(st))):
        code, eff = st[i]
        if not is_atom(code) or eff:
            t = cg.temp()
            cg.emit('const %s = %s;' % (t, code))
            st[i] = (t, False)

def snapshot_force(st, cg, upto=None):
    snapshot_all(st, cg, upto=upto, force=True)

def materialize_at(st, idx, cg):
    snapshot_force(st, cg, upto=idx)
    code, eff = st[idx]
    if not is_atom(code) or eff:
        t = cg.temp()
        cg.emit('const %s = %s;' % (t, code))
        st[idx] = (t, False)
    return st[idx][0]

def make_ref(st, idx, cg):
    return materialize_at(st, idx, cg)

def wr(e): return e if is_simple(e) else '(' + e + ')'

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
    cref = set()
    for x in ins:
        if x['pc'] not in depth: continue
        nm = x['nm']; a = x['args']
        if nm in ('get_var_ref','get_var_ref_check','put_var_ref','put_var_ref_check','put_var_ref_check_init','set_var_ref'):
            cref.add(struct.unpack('<H', a[:2])[0])
        else:
            for pre in ('get_var_ref','put_var_ref','set_var_ref'):
                if nm.startswith(pre):
                    tail = nm[len(pre):]
                    if tail.isdigit(): cref.add(int(tail))
    c = {'f': f, 'arg_count': arg_count, 'var_count': var_count, 'has_cells': has_fclosure,
         'capArgs': capArgs, 'capLocals': capLocals, 'uses_argv': uses_argv}
    L = []
    L.append("function make_%d(meta) {" % idx)
    L.append("  const closure = meta.closure;")
    L.append("  const def = meta.def;")
    for i in sorted(cref): L.append("  const c%d = closure[%d];" % (i, i))
    if uses_argv:
        L.append("  return function fn_%d(...argv) {" % idx)
    else:
        params = ['a%d' % i for i in range(arg_count)]
        L.append("  return function fn_%d(%s) {" % (idx, ', '.join(params)))
    L.append("    const thisVal = this;")
    L.append("    const newTarget = new.target;")
    if uses_argv:
        for i in range(arg_count):
            if has_fclosure and i in capArgs: L.append("    const C_a%d = {v: argv[%d]};" % (i, i))
            else: L.append("    let a%d = argv[%d];" % (i, i))
    else:
        if has_fclosure:
            for i in capArgs:
                if i < arg_count: L.append("    const C_a%d = {v: a%d};" % (i, i))
    if has_fclosure:
        for i in range(var_count):
            if i in capLocals: L.append("    const C_l%d = {v: undefined};" % i)
            else: L.append("    let l%d = undefined;" % i)
        L.append("    const _argsCells = [];" + ''.join(" _argsCells[%d] = C_a%d;" % (i,i) for i in sorted(capArgs)))
        L.append("    const _locCells = [];" + ''.join(" _locCells[%d] = C_l%d;" % (i,i) for i in sorted(capLocals)))
        L.append("    const fr = { def: def, closure: closure, args: _argsCells, locals: _locCells, argv: %s, thisVal: thisVal, newTarget: newTarget };" % ('argv' if uses_argv else 'null'))
    else:
        for i in range(var_count): L.append("    let l%d = undefined;" % i)
    starts = set([0])
    for x in ins:
        if x['pc'] not in depth: continue
        if x['cond'] or x['nm'] in ('goto','goto8','goto16'):
            if x['target'] is not None: starts.add(x['target'])
            starts.add(x['next'])
        if x['nm'] in ('return','return_undef','return_async','throw','tail_call','tail_call_method'):
            starts.add(x['next'])
    starts = sorted([p for p in starts if p in depth])
    maxd = max(depth.values()) + 3
    L.append("    " + " ".join("let s%d;" % i for i in range(maxd)))
    L.append("    let pc = 0;")
    L.append("    while (true) {")
    L.append("      switch (pc) {")
    for st_pc in starts:
        cg = CG(c)
        d0 = depth[st_pc]
        st = [('s%d' % i, False) for i in range(d0)]
        p = st_pc
        term = False
        while True:
            if p not in depth: break
            x = ins_by_pc[p]; d = depth[p]
            if len(st) != d:
                # should not happen
                raise Exception('stack depth mismatch fn %d pc %x: %d vs %d' % (idx, p, len(st), d))
            nm = x['nm']; a = x['args']; op = x['op']
            if nm in ('if_false','if_true','if_false8','if_true8'):
                cond = st.pop()
                tc = finish_cond(st, cond, cg)
                if nm in ('if_false','if_false8'):
                    cg.emit('if (!%s) { pc = %d; continue; }' % (tc, x['target']))
                else:
                    cg.emit('if (%s) { pc = %d; continue; }' % (tc, x['target']))
                term = True; break
            if nm in ('goto','goto8','goto16'):
                finish_stack(st, cg)
                cg.emit('pc = %d; continue;' % x['target'])
                term = True; break
            r = gen_op(cg, st, x, d, idx)
            if r == 'term':
                term = True; break
            p = x['next']
            if p in starts or p not in depth:
                finish_stack(st, cg)
                term = True; break
        L.append("        case %d: {" % st_pc)
        for ln in cg.lines: L.append("          " + ln)
        L.append("        }")
    L.append("        default: throw new Error('bad pc ' + pc + ' fn %d');" % idx)
    L.append("      }")
    L.append("    }")
    L.append("  };")
    L.append("}")
    return "\n".join(L), None

ins_by_pc = {}

def gen_op(cg, st, x, d, fid):
    f = cg.f; nm = x['nm']; a = x['args']; op = x['op']
    def rd16(off=0): return struct.unpack('<H', a[off:off+2])[0]
    def rd8(off=0): return a[off]
    def rdi8(off=0): return struct.unpack('<b', a[off:off+1])[0]
    def rd32(off=0): return struct.unpack('<I', a[off:off+4])[0]
    def rdi32(off=0): return struct.unpack('<i', a[off:off+4])[0]
    def cval(ci):
        v = f['cpool'][ci] if ci < len(f['cpool']) else None
        jv = js_val(v)
        if jv is not None: return jv
        if isinstance(v, dict) and '__func__' in v: return 'meta.def.cpool[%d]' % ci
        return 'def.cpool[%d]' % ci
    def push(code, eff=False): st.append((code, eff))
    if nm == 'nop': return
    if nm == 'push_i32': push(str(rdi32())); return
    if nm == 'push_i8': push(str(rdi8())); return
    if nm == 'push_i16': push(str(struct.unpack('<h', a[:2])[0])); return
    if nm == 'push_const': push(cval(rd32())); return
    if nm == 'push_const8': push(cval(rd8())); return
    if nm in ('fclosure','fclosure8'):
        ci = rd32() if nm == 'fclosure' else rd8()
        push('RT.makeClosureFromCpool(def.cpool[%d], fr)' % ci, True); return
    if nm == 'push_atom_value':
        v = atom_name(rd32()); push(str(v) if isinstance(v, int) else js_str(str(v))); return
    if nm == 'private_symbol':
        v = atom_name(rd32()); push('Symbol(%s)' % js_str(str(v)), True); return
    if nm == 'undefined': push('undefined'); return
    if nm == 'null': push('null'); return
    if nm == 'push_false': push('false'); return
    if nm == 'push_true': push('true'); return
    if nm == 'push_this': push('thisVal'); return
    if nm == 'object': push('({})'); return
    if nm == 'special_object':
        kind = a[0]
        if kind in (0,1): push('argv.slice()', True)
        elif kind == 2: push('undefined')
        elif kind == 3: push('newTarget')
        elif kind == 4: push('undefined')
        elif kind == 5: push('Object.create(null)', True)
        elif kind == 6: push('({ url: "file:///bs-new-epoch.js" })')
        return
    if nm == 'rest': push('argv.slice(%d)' % rd16()); return
    if nm == 'drop':
        code, eff = st.pop()
        if eff:
            flush_eff(st, len(st), cg)
            cg.emit('%s;' % code)
        return
    if nm == 'nip':
        b = st.pop(); st.pop(); st.append(b); return
    if nm == 'nip1':
        c = st.pop(); b = st.pop(); st.pop(); st.append(b); st.append(c); return
    if nm == 'dup':
        i = len(st)-1
        code, eff = st[i]
        if eff or not is_simple(code):
            flush_eff(st, i, cg)
            t = cg.temp()
            cg.emit('const %s = %s;' % (t, code))
            st[i] = (t, False); code = t
        st.append((code, False)); return
    if nm == 'dup1':
        b = st.pop(); a = st.pop()
        if not is_simple(a[0]) or a[1] or not is_simple(b[0]) or b[1]:
            st.append(a); st.append(b)
            t = make_ref(st, len(st)-2, cg); a = st[-2]
            st.pop(); st.pop()
            # avoid duplicate side effect on b too if needed
            if not is_simple(b[0]) or b[1]:
                st.append(a); st.append(b); tb = make_ref(st, len(st)-1, cg); b = st[-1]; st.pop(); st.pop()
        st.append(a); st.append(a); st.append(b); return
    if nm == 'dup2':
        b = st.pop(); a = st.pop(); st.append(a); st.append(b)
        a = (make_ref(st, len(st)-2, cg), False)
        b = (make_ref(st, len(st)-1, cg), False)
        st.pop(); st.pop()
        st.append(a); st.append(b); st.append(a); st.append(b); return
    if nm == 'dup3':
        c = st.pop(); b = st.pop(); a = st.pop(); st.append(a); st.append(b); st.append(c)
        a = (make_ref(st, len(st)-3, cg), False)
        b = (make_ref(st, len(st)-2, cg), False)
        c = (make_ref(st, len(st)-1, cg), False)
        st.pop(); st.pop(); st.pop()
        st.append(a); st.append(b); st.append(c); st.append(a); st.append(b); st.append(c); return
    if nm == 'insert2':
        a = st.pop(); b = st.pop(); st.append(b); st.append(a)
        a2 = st.pop(); b2 = st.pop()
        # need a duplicated; materialize a if needed
        st.append(b2); st.append(a2)
        if not is_simple(a2[0]) or a2[1]:
            ta = make_ref(st, len(st)-1, cg); a2 = st[-1]
        st.pop(); st.pop()
        st.append(a2); st.append(b2); st.append(a2); return
    if nm == 'insert3':
        a = st.pop(); b = st.pop(); c = st.pop()
        st.append(c); st.append(b); st.append(a)
        ta = st[-1]
        if not is_simple(ta[0]) or ta[1]: make_ref(st, len(st)-1, cg); ta = st[-1]
        c2, b2 = st[-3], st[-2]
        st.pop(); st.pop(); st.pop()
        st.append(ta); st.append(c2); st.append(b2); st.append(ta); return
    if nm == 'insert4':
        a = st.pop(); b = st.pop(); c = st.pop(); dd = st.pop()
        st.append(dd); st.append(c); st.append(b); st.append(a)
        if not is_simple(st[-1][0]) or st[-1][1]: make_ref(st, len(st)-1, cg)
        a2 = st[-1]; dd2,c2,b2 = st[-4],st[-3],st[-2]
        st.pop(); st.pop(); st.pop(); st.pop()
        st.append(a2); st.append(dd2); st.append(c2); st.append(b2); st.append(a2); return
    if nm in ('perm3','perm4','perm5','swap','swap2','rot3l','rot3r','rot4l','rot5l'):
        if nm == 'perm3': o,a_,b = st[-3],st[-2],st[-1]; st[-3:]=[a_,o,b]
        elif nm == 'perm4': o,p_,a_,b = st[-4],st[-3],st[-2],st[-1]; st[-4:]=[a_,o,p_,b]
        elif nm == 'perm5': t_,o,p_,a_,b = st[-5],st[-4],st[-3],st[-2],st[-1]; st[-5:]=[a_,t_,o,p_,b]
        elif nm == 'swap': a_,b = st[-2],st[-1]; st[-2:]=[b,a_]
        elif nm == 'swap2': a_,b,c_,dd = st[-4],st[-3],st[-2],st[-1]; st[-4:]=[c_,dd,a_,b]
        elif nm == 'rot3l': x_,a_,b = st[-3],st[-2],st[-1]; st[-3:]=[a_,b,x_]
        elif nm == 'rot3r': a_,b,x_ = st[-3],st[-2],st[-1]; st[-3:]=[x_,a_,b]
        elif nm == 'rot4l': x_,a_,b,c_ = st[-4],st[-3],st[-2],st[-1]; st[-4:]=[a_,b,c_,x_]
        elif nm == 'rot5l': x_,a_,b,c_,dd = st[-5],st[-4],st[-3],st[-2],st[-1]; st[-5:]=[a_,b,c_,dd,x_]
        return
    if nm == 'NEW1':
        b = st.pop(); st.pop(); st.append(b); return
    if nm in ('call','tail_call'):
        argc = rd16(); fb = len(st) - argc - 1
        args = [st[fb+1+i][0] for i in range(argc)]
        fcode, feff = st[fb]
        # preserve evaluation order: callee expr evaluated after lower stack entries (already in st order); args after callee
        snapshot_force(st, cg, upto=fb)
        callee = '(' + fcode + ')'
        code = '%s(%s)' % (callee, ', '.join(args))
        del st[fb:]
        if nm == 'tail_call':
            cg.emit('return %s;' % code); return 'term'
        else:
            push(code, True); return
    if nm in ('call_method','tail_call_method'):
        argc = rd16(); fb = len(st) - argc - 2
        thisExpr = st[fb]; funcExpr = st[fb+1]
        args = [st[fb+2+i][0] for i in range(argc)]
        snapshot_force(st, cg, upto=fb)
        t1 = cg.temp(); cg.emit('const %s = %s;' % (t1, thisExpr[0])); thisExpr = (t1, False)
        t2 = cg.temp(); cg.emit('const %s = %s;' % (t2, funcExpr[0])); funcExpr = (t2, False)
        callee = '(' + funcExpr[0] + ')' if not is_simple(funcExpr[0]) else funcExpr[0]
        callargs = ', '.join([thisExpr[0]] + args)
        code = '%s.call(%s)' % (callee, callargs)
        del st[fb:]
        if nm == 'tail_call_method':
            cg.emit('return %s;' % code); return 'term'
        push(code, True); return
    if nm in ('call0','call1','call2','call3'):
        argc = op - 240; fb = len(st) - argc - 1
        args = [st[fb+1+i][0] for i in range(argc)]
        fcode = st[fb][0]; snapshot_force(st, cg, upto=fb)
        callee = '(' + fcode + ')'
        code = '%s(%s)' % (callee, ', '.join(args))
        del st[fb:]; push(code, True); return
    if nm == 'call_constructor':
        argc = rd16(); fb = len(st) - argc - 2
        fexpr = st[fb]; ntExpr = st[fb+1]
        args = [st[fb+2+i][0] for i in range(argc)]
        snapshot_force(st, cg, upto=fb)
        t1 = cg.temp(); cg.emit('const %s = %s;' % (t1, fexpr[0]))
        t2 = cg.temp(); cg.emit('const %s = %s;' % (t2, ntExpr[0]))
        argstr = ', '.join(args)
        code = '(%s === %s ? new %s(%s) : RT.constructValue(%s, %s, [%s]))' % (t2,t1,t1,argstr,t1,t2,argstr)
        # NOTE args appear twice in ternary branches? only one branch evals at runtime, but expressions in both branches same source? args strings duplicated -> if evaluated only chosen branch once, okay; but if args contain effectful expressions they appear in both branches textually but only one executes. fine.
        del st[fb:]; push(code, True); return
    if nm == 'array_from':
        argc = rd16(); base = len(st) - argc
        items = [st[base+i] for i in range(argc)]
        eff = any(e for _,e in items)
        code = '[%s]' % ', '.join(c for c,_ in items)
        del st[base:]; push(code, eff); return
    if nm == 'apply':
        snapshot_force(st, cg)
        arr = st.pop(); thisA = st.pop(); func = st.pop()
        code = 'RT.apply(%s, %s, %s)' % (func[0], thisA[0], arr[0])
        push(code, True); return
    if nm == 'return':
        val = st.pop()
        flush_eff(st, len(st), cg)
        cg.emit('return %s;' % val[0]); return 'term'
    if nm in ('return_undef','return_async'):
        flush_eff(st, len(st), cg)
        cg.emit('return undefined;'); return 'term'
    if nm == 'throw':
        val = st.pop(); flush_eff(st, len(st), cg)
        cg.emit('throw %s;' % val[0]); return 'term'
    if nm in ('check_ctor','check_ctor_return'): return
    if nm in ('get_var','get_var_undef'):
        key = atom_name(rd32())
        known = key in ('Math','Number','JSON','Object','Array','String','Boolean','Error','RangeError','TypeError','ReferenceError','isFinite','isNaN','parseInt','parseFloat','Infinity','NaN','undefined','Map','Set','WeakMap','Uint8Array','Symbol','Reflect','Date','RegExp','Promise','globalThis','console')
        if isinstance(key, str) and known:
            if nm == 'get_var': push(key)
            else: push('(typeof %s === "undefined" ? undefined : %s)' % (key, key))
        elif nm == 'get_var': push('RT.getVar(%s)' % js_str(str(key)), True)
        else: push('globalThis[%s]' % js_str(str(key)))
        return
    if nm in ('put_var','put_var_init'):
        snapshot_force(st, cg); val = st.pop()
        key = atom_name(rd32())
        cg.emit('globalThis[%s] = %s;' % (js_str(str(key)), val[0])); return
    if nm == 'delete_var':
        key = atom_name(rd32()); push('(delete globalThis[%s])' % js_str(str(key)), True); return
    if nm == 'get_var_ref': push(cg.ref(rd16())); return
    if nm == 'get_var_ref_check':
        i = rd16(); push('(%s === RT.UNINIT ? RT.throwRef(%d) : %s)' % (cg.ref(i), i, cg.ref(i)), False); return
    if nm == 'put_var_ref':
        snapshot_force(st, cg); val = st.pop(); cg.emit('%s = %s;' % (cg.ref(rd16()), val[0])); return
    if nm == 'put_var_ref_check':
        i = rd16(); snapshot_force(st, cg); val = st.pop()
        cg.emit('if (%s === RT.UNINIT) RT.throwRef(%d); %s = %s;' % (cg.ref(i), i, cg.ref(i), val[0])); return
    if nm == 'put_var_ref_check_init':
        i = rd16(); snapshot_force(st, cg); val = st.pop()
        cg.emit('if (%s !== RT.UNINIT) throw new ReferenceError("already init"); %s = %s;' % (cg.ref(i), cg.ref(i), val[0])); return
    if nm == 'set_var_ref':
        i = rd16(); snapshot_force(st, cg); t = st[-1][0]
        cg.emit('%s = %s;' % (cg.ref(i), t)); return
    for k in range(4):
        if nm == 'get_var_ref%d' % k: push(cg.ref(k)); return
        if nm == 'put_var_ref%d' % k:
            snapshot_force(st, cg); val = st.pop(); cg.emit('%s = %s;' % (cg.ref(k), val[0])); return
        if nm == 'set_var_ref%d' % k:
            snapshot_force(st, cg); t = st[-1][0]
            cg.emit('%s = %s;' % (cg.ref(k), t)); return
    if nm == 'get_loc': push(cg.Lv(rd16())); return
    if nm == 'get_loc_check':
        i = rd16(); e = cg.Lv(i); push('(%s === RT.UNINIT ? RT.throwRef(%d) : %s)' % (e,i,e)); return
    if nm in ('put_loc','put_arg'):
        i = rd16(); snapshot_force(st, cg); val = st.pop()
        target = cg.Lv(i) if nm == 'put_loc' else cg.A(i)
        cg.emit('%s = %s;' % (target, val[0])); return
    if nm == 'put_loc_check':
        i = rd16(); snapshot_force(st, cg); val = st.pop(); e = cg.Lv(i)
        cg.emit('if (%s === RT.UNINIT) RT.throwRef(%d); %s = %s;' % (e,i,e,val[0])); return
    if nm in ('put_loc_check_init','put_loc8','put_loc0','put_loc1','put_loc2','put_loc3'):
        if nm == 'put_loc_check_init': i = rd16(); target = cg.Lv(i)
        elif nm == 'put_loc8': target = cg.Lv(rd8())
        else: target = cg.Lv(int(nm[-1]))
        snapshot_force(st, cg); val = st.pop(); cg.emit('%s = %s;' % (target, val[0])); return
    if nm in ('set_loc','set_arg'):
        i = rd16(); snapshot_force(st, cg); t = st[-1][0]
        target = cg.Lv(i) if nm == 'set_loc' else cg.A(i)
        cg.emit('%s = %s;' % (target, t)); return
    if nm == 'set_loc_uninitialized':
        snapshot_force(st, cg); cg.emit('%s = RT.UNINIT;' % cg.Lv(rd16())); return
    if nm == 'close_loc': return
    if nm == 'set_loc8' or nm == 'set_loc0' or nm == 'set_loc1' or nm == 'set_loc2' or nm == 'set_loc3':
        i = rd8() if nm == 'set_loc8' else int(nm[-1])
        snapshot_force(st, cg); t = st[-1][0]
        cg.emit('%s = %s;' % (cg.Lv(i), t)); return
    if nm == 'get_loc8': push(cg.Lv(rd8())); return
    for k in range(4):
        if nm == 'get_loc%d' % k: push(cg.Lv(k)); return
    if nm == 'get_arg': push(cg.A(rd16())); return
    if nm == 'set_arg0' or nm == 'set_arg1' or nm == 'set_arg2' or nm == 'set_arg3':
        i = int(nm[-1]); snapshot_force(st, cg); t = st[-1][0]
        cg.emit('%s = %s;' % (cg.A(i), t)); return
    for k in range(4):
        if nm == 'get_arg%d' % k: push(cg.A(k)); return
        if nm == 'put_arg%d' % k:
            snapshot_force(st, cg); val = st.pop(); cg.emit('%s = %s;' % (cg.A(k), val[0])); return
    if nm == 'get_field':
        key = atom_name(rd32()); obj = st.pop()
        push('%s%s' % (wr(obj[0]), js_key(key)), obj[1]); return
    if nm == 'get_field2':
        key = atom_name(rd32()); i = len(st)-1
        obj = st[i]
        # evaluate obj into ref if not simple; preserves single eval & identity
        if obj[1] or not is_simple(obj[0]):
            materialize_at(st, i, cg); obj = st[i]
        push('%s%s' % (wr(obj[0]), js_key(key)), obj[1]); return
    if nm == 'put_field':
        key = atom_name(rd32()); snapshot_force(st, cg); val = st.pop(); obj = st.pop()
        cg.emit('%s%s = %s;' % (wr(obj[0]), js_key(key), val[0])); return
    if nm == 'get_array_el':
        key = st.pop(); obj = st.pop(); push('%s[%s]' % (wr(obj[0]), key[0]), obj[1] or key[1]); return
    if nm == 'get_array_el2':
        key = st.pop(); i = len(st)-1; obj = st[i]
        if obj[1] or not is_simple(obj[0]):
            materialize_at(st, i, cg); obj = st[i]
        push('%s[%s]' % (wr(obj[0]), key[0]), obj[1] or key[1]); return
    if nm == 'put_array_el':
        snapshot_force(st, cg); val = st.pop(); key = st.pop(); obj = st.pop()
        cg.emit('%s[%s] = %s;' % (wr(obj[0]), key[0], val[0])); return
    if nm == 'define_field':
        key = atom_name(rd32()); snapshot_force(st, cg); val = st.pop()
        target = make_ref(st, len(st)-1, cg)
        cg.emit('%s%s = %s;' % (target, js_key(key), val[0])); return
    if nm == 'define_array_el':
        snapshot_force(st, cg); val = st.pop()
        obj = st[-2]; key = st[-1]
        cg.emit('%s[%s] = %s;' % (wr(obj[0]), key[0], val[0])); return
    if nm == 'define_method':
        key = atom_name(rd32()); flags = a[4]; kind = flags & 3; enumerable = 'true' if (flags & 4) else 'false'
        snapshot_force(st, cg); val = st.pop(); target = make_ref(st, len(st)-1, cg)
        if kind == 0: desc = '{configurable:true, enumerable:%s, value:%s, writable:true}' % (enumerable, val[0])
        elif kind == 1: desc = '{configurable:true, enumerable:%s, get:%s}' % (enumerable, val[0])
        else: desc = '{configurable:true, enumerable:%s, set:%s}' % (enumerable, val[0])
        cg.emit('Object.defineProperty(%s, %s, %s);' % (target, js_str(str(key)), desc)); return
    if nm == 'define_class':
        # stack [parent, bfunc]
        snapshot_force(st, cg)
        bfunc = st.pop(); parent = st.pop()
        t = cg.temp('_d')
        cg.emit('const %s = RT.defineClass(%s, %s, fr, %d, %d);' % (t, bfunc[0], parent[0], rd32(), a[4]))
        push('%s[0]' % t); push('%s[1]' % t); return
    if nm in ('set_name','set_home_object'): return
    if nm == 'append':
        snapshot_force(st, cg)
        enum = st.pop(); pos = st.pop()
        tp = cg.temp('_p')
        cg.emit('let %s = %s; for (const v of %s) %s[%s++] = v;' % (tp, pos[0], enum[0], st[-1][0], tp))
        push(tp, False); return
    if nm == 'copy_data_properties':
        snapshot_force(st, cg)
        mask = a[0]; top = len(st)-1
        target = st[top-(mask&3)][0]; source = st[top-((mask>>2)&7)][0]; exclude = st[top-((mask>>5)&7)][0]
        cg.emit('RT.copyDataProps(%s, %s, %s);' % (target, source, exclude)); return
    if nm == 'get_private_field':
        name = st.pop(); obj = st.pop()
        push('%s[%s]' % (wr(obj[0]), name[0]), obj[1] or name[1]); return
    if nm == 'put_private_field':
        snapshot_force(st, cg)
        name = st.pop(); val = st.pop(); obj = st.pop()
        cg.emit('RT.putPrivate(%s, %s, %s);' % (obj[0], name[0], val[0])); return
    if nm == 'define_private_field':
        snapshot_force(st, cg)
        val = st.pop(); name = st.pop()
        cg.emit('RT.definePrivate(%s, %s, %s);' % (st[-1][0], name[0], val[0])); return
    if nm == 'set_proto':
        snapshot_force(st, cg)
        proto = st.pop()
        cg.emit('RT.setProto(%s, %s);' % (st[-1][0], proto[0])); return
    if nm == 'to_object':
        v = st.pop(); push('RT.toObject(%s)' % v[0], True); return
    if nm == 'to_propkey2': return
    if nm == 'get_length':
        v = st.pop(); push('%s.length' % wr(v[0]), v[1]); return
    if nm == 'for_of_start':
        snapshot_force(st, cg); it = st.pop()
        ti = cg.temp('_it'); tir = cg.temp('_iter'); tnx = cg.temp('_next')
        cg.emit('const %s = %s;' % (ti, it[0]))
        cg.emit('const %s = %s[Symbol.iterator]();' % (tir, ti))
        cg.emit('const %s = %s.next;' % (tnx, tir))
        push(tir); push(tnx); push('({__catch:true})'); return
    if nm == 'for_of_next':
        b = a[0]; off = -3 - b
        it_idx = len(st) + off; nx_idx = it_idx + 1
        # snapshot needed? iter/next expressions stable; evaluate as refs
        flush_eff(st, it_idx, cg)
        it_expr = st[it_idx][0]; nx_expr = st[nx_idx][0]
        tv = cg.temp('_v'); td = cg.temp('_d'); tres = cg.temp('_res')
        cg.emit('let %s, %s = true;' % (tv, td))
        cg.emit('{ const _iter = %s; if (_iter !== undefined) { const %s = %s.call(_iter); if (%s === null || (typeof %s !== "object" && typeof %s !== "function")) throw new TypeError("iterator result not object"); %s = !!%s.done; %s = %s ? undefined : %s.value; } }' % (it_expr, tres, nx_expr, tres, tres, tres, td, tres, tv, td, tres))
        push(tv); push(td); return
    if nm == 'iterator_close':
        # stack [.., iter, next, catch]
        snapshot_force(st, cg)
        catch = st.pop(); nxt = st.pop(); itr = st.pop()
        cg.emit('{ const _iter = %s; if (_iter !== undefined && _iter !== null) { const _ret = _iter["return"]; if (typeof _ret === "function") _ret.call(_iter); } }' % itr[0]); return
    if nm == 'neg': v = st.pop(); push('(-Number(%s))' % v[0], v[1]); return
    if nm == 'plus': v = st.pop(); push('(+%s)' % v[0], v[1]); return
    if nm == 'inc': v = st.pop(); push('(Number(%s) + 1)' % v[0], v[1]); return
    if nm == 'dec': v = st.pop(); push('(Number(%s) - 1)' % v[0], v[1]); return
    if nm in ('post_inc','post_dec'):
        snapshot_force(st, cg); v = st.pop()
        t = cg.temp(); cg.emit('const %s = Number(%s);' % (t, v[0]))
        push(t); push('(%s %s 1)' % (t, '+' if nm == 'post_inc' else '-')); return
    if nm == 'inc_loc': snapshot_force(st, cg); e = cg.Lv(rd8()); cg.emit('%s = Number(%s) + 1;' % (e,e)); return
    if nm == 'dec_loc': snapshot_force(st, cg); e = cg.Lv(rd8()); cg.emit('%s = Number(%s) - 1;' % (e,e)); return
    if nm == 'add_loc':
        snapshot_force(st, cg); v = st.pop(); e = cg.Lv(rd8())
        cg.emit('%s = %s + %s;' % (e,e,v[0])); return
    if nm == 'not': v = st.pop(); push('(~%s)' % v[0], v[1]); return
    if nm == 'lnot': v = st.pop(); push('(!%s)' % v[0], v[1]); return
    if nm == 'typeof': v = st.pop(); push('(typeof %s)' % wr(v[0]), v[1]); return
    if nm == 'delete':
        snapshot_force(st, cg); key = st.pop(); obj = st.pop()
        cg.emit('try { delete %s[%s]; } catch(e) {}' % (wr(obj[0]), key[0])); push('true'); return
    ops = {'mul':'*','div':'/','mod':'%','add':'+','sub':'-','pow':'**','shl':'<<','sar':'>>','shr':'>>>','lt':'<','lte':'<=','gt':'>','gte':'>=','eq':'==','neq':'!=','strict_eq':'===','strict_neq':'!==','and':'&','xor':'^','or':'|'}
    if nm in ops:
        b = st.pop(); a_ = st.pop(); push('(%s %s %s)' % (a_[0], ops[nm], b[0]), a_[1] or b[1]); return
    if nm == 'in':
        o = st.pop(); k = st.pop(); push('(%s in %s)' % (k[0], wr(o[0])), k[1] or o[1]); return
    if nm == 'instanceof':
        r = st.pop(); l = st.pop(); push('(%s instanceof %s)' % (l[0], r[0]), l[1] or r[1]); return
    if nm == 'is_undefined_or_null': v = st.pop(); push('(%s === undefined || %s === null)' % (v[0], v[0]), v[1]); return
    if nm == 'is_undefined': v = st.pop(); push('(%s === undefined)' % v[0], v[1]); return
    if nm == 'is_null': v = st.pop(); push('(%s === null)' % v[0], v[1]); return
    if nm == 'typeof_is_undefined': v = st.pop(); push('(typeof %s === "undefined")' % wr(v[0]), v[1]); return
    if nm == 'typeof_is_function': v = st.pop(); push('(typeof %s === "function")' % wr(v[0]), v[1]); return
    if nm == 'push_minus1': push('-1'); return
    for k in range(8):
        if nm == 'push_%d' % k: push(str(k)); return
    if nm == 'push_empty_string': push('""'); return
    raise Exception('sym gen unsupported %s fn %d' % (nm, fid))

def compile_all(only=None):
    out = []; ok = 0; bad = {}
    for idx, f in enumerate(funcs):
        if only is not None and idx not in only: continue
        ins = decode(f)
        if ins is None: bad.setdefault('unsupported', []).append(idx); continue
        depth = analyze(f, ins)
        if depth is None: bad.setdefault('depth', []).append(idx); continue
        globals()['ins_by_pc'] = {x['pc']: x for x in ins}
        try:
            src, err = compile_func(idx)
        except Exception as e:
            src, err = None, 'gen:' + str(e)
        if src is None: bad.setdefault(err, []).append(idx); continue
        out.append(src); ok += 1
    return out, ok, bad

if __name__ == '__main__':
    srcs, ok, bad = compile_all()
    print('compiled', ok, 'bad', {k:len(v) for k,v in bad.items()})
    for k,v in bad.items(): print(k, v[:10], '...')
    with open('aot_gen_sym.js.tmp', 'w') as fp:
        fp.write("'use strict';\nconst RT = globalThis.__AOT_RT;\n")
        fp.write('\n'.join(srcs))
        present = set()
        for src in srcs:
            m = re.search(r'function make_(\d+)\(', src)
            if m: present.add(int(m.group(1)))
        fp.write('\nconst FNS = {\n')
        fp.write(',\n'.join('  %d: make_%d' % (i,i) for i in sorted(present)))
        fp.write('\n};\nmodule.exports = { fns: FNS };\n')
    os.replace('aot_gen_sym.js.tmp','aot_gen_sym.js')
    print('wrote aot_gen_sym.js', os.path.getsize('aot_gen_sym.js'))
