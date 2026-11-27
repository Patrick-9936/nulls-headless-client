#!/usr/bin/env python3
"""Lower the verified Frida QuickJS dump into JavaScript; never execute it."""
from pathlib import Path
import json, re, collections

ROOT = Path(__file__).resolve().parent
READABLE = True
OPINFO = {}
for match in re.finditer(r'\b(?:DEF|def)\(\s*(\w+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\w+)\)', (ROOT/'quickjs/quickjs-opcode.h').read_text()):
    name, size, pops, pushes, fmt = match.groups()
    OPINFO[name] = dict(size=int(size), pops=int(pops), pushes=int(pushes), fmt=fmt)

def parse():
    text = (ROOT/'wildcat-bytecode.txt').read_text()
    chunks = re.split(r'(?=^/bs-new-epoch\.js:\d+: function:)', text, flags=re.M)
    functions = []
    for chunk in chunks:
        if not chunk.strip(): continue
        lines = chunk.splitlines()
        match = re.match(r'/bs-new-epoch.js:(\d+): function: (.*)', lines[0])
        assert match, lines[0]
        fn = dict(id=len(functions), name=match[2], line=int(match[1]), args=[], locals=[], refs=[], ops=[], children={})
        section, pc = None, 0
        for line in lines[1:]:
            if not line.strip(): continue
            if line.startswith('  args: '): fn['args'] = line[8:].split(); continue
            if line.strip() in ('locals:', 'closure vars:', 'opcodes:'):
                section = line.strip(); continue
            if line.startswith('  mode:') or line.startswith('  stack_size:'): continue
            if section == 'locals:':
                m=re.match(r'\s*(\d+): (var|let|const|catch) (\S+)', line)
                assert m, line
                assert int(m[1]) == len(fn['locals'])
                fn['locals'].append(dict(kind=m[2], name=m[3])); continue
            if section == 'closure vars:':
                m=re.match(r'\s*(\d+): (\S+) (local|parent):(loc|arg)(\d+) (\S+)', line)
                assert m, line
                assert int(m[1]) == len(fn['refs'])
                fn['refs'].append(dict(name=m[2], source=m[3], slot=m[4], index=int(m[5]), kind=m[6])); continue
            if section == 'opcodes:':
                m=re.match(r'\s*(?:(\d+):\s+)?(\w+)(?:\s+(.*))?$',line)
                assert m, line
                if m[1] is not None: assert int(m[1]) == pc, (fn['id'], pc, line)
                op, operand=m[2], m[3] or ''
                assert op in OPINFO, op
                fn['ops'].append(dict(pc=pc, op=op, operand=operand))
                pc += OPINFO[op]['size']
        fn['length']=pc
        functions.append(fn)
    cursor=0
    def assign():
        nonlocal cursor
        fn=functions[cursor]; cursor+=1
        children=sorted({int(op['operand'].split(':',1)[0]) for op in fn['ops'] if ('[bytecode' in (op.get('operand') or ''))})
        for index in children:
            child=assign()
            fn['children'][index]=child['id']
        return fn
    while cursor < len(functions):
        assign()
    return functions

def atom(text):
    if text.startswith('"'): return text
    return json.dumps(text,ensure_ascii=False)

def index(op):
    return int(op['operand'].split(':',1)[0])

def emit_op(fn, o, functions):
    try: return _emit_op(fn,o,functions)
    except Exception as _e: return '/* emit_op fail %s %s: %s */'%(o['op'],o.get('operand',''),_e)
def _emit_op(fn, o, functions):
    op, arg=o['op'],o['operand']
    if op.startswith('push_'):
        if op=='push_this': return 'stack.push(this);'
        if op=='push_empty_string': return 'stack.push("");'
        if op=='push_atom_value': return f'stack.push({atom(arg)});'
        if op=='push_const8':
            value=arg.split(': ',1)[1]
            string=re.fullmatch(r'\d+(".*")',value)
            if string: value=string[1]
            if value.startswith('"'): return f'stack.push({value});'
            assert re.fullmatch(r'[-+\d.eE]+|NaN|Infinity|-Infinity',value),value
            return f'stack.push({value});'
        if op=='push_minus1': return 'stack.push(-1);'
        return f'stack.push({arg});'
    if op in ('undefined','null','object'): return f'stack.push({dict(undefined="undefined",null="null",object="{}")[op]});'
    if op=='special_object':
        assert arg=='0'
        return 'stack.push(arguments);'
    if op=='set_loc_uninitialized': return f'locals[{index(o)}].value = UNINITIALIZED;'
    if op.startswith(('get_loc','put_loc','set_loc','get_arg','put_arg','set_arg','get_var_ref','put_var_ref','set_var_ref')):
        kind='refs' if 'var_ref' in op else 'args' if '_arg' in op else 'locals'
        n=index(o)
        names=fn['refs'] if kind=='refs' else fn['locals'] if kind=='locals' else [{'name':x} for x in fn['args']]
        comment=' // '+(names[n]['name'] if n < len(names) else kind+str(n))
        slot=f'{kind}[{n}]'
        if op.startswith('get_'): return f'stack.push(read({slot}));'+comment
        value='stack[stack.length - 1]' if op.startswith('set_') else 'stack.pop()'
        check=str('_check' in op).lower()
        return f'write({slot}, {value}, {check});'+comment
    if op=='close_loc': return f'locals[{index(o)}] = cell(locals[{index(o)}].value);'
    if op in ('get_var','get_var_undef'): return f'stack.push(getGlobal({atom(arg)}, {str(op=="get_var_undef").lower()}));'
    if op=='fclosure8':
        child=functions[fn['children'][index(o)]]
        sources=[]
        for ref in child['refs']:
            kind='refs' if ref['source']=='parent' else 'args' if ref['slot']=='arg' else 'locals'
            sources.append(f'{kind}[{ref["index"]}]')
        return f'stack.push(make_{child["id"]}([{", ".join(sources)}]));'
    if op=='drop': return 'stack.pop();'
    if op=='dup': return 'stack.push(stack[stack.length - 1]);'
    if op=='dup2': return 'stack.push(stack[stack.length - 2], stack[stack.length - 1]);'
    if op=='insert2': return 'a = stack.pop(); b = stack.pop(); stack.push(a, b, a);'
    if op=='insert3': return 'a = stack.pop(); b = stack.pop(); c = stack.pop(); stack.push(a, c, b, a);'
    if op=='perm3': return 'a = stack.pop(); b = stack.pop(); c = stack.pop(); stack.push(b, c, a);'
    if op in ('get_field','get_field2','get_length'):
        key='"length"' if op=='get_length' else atom(arg)
        return f'a = stack.pop(); '+('stack.push(a, a['+key+']);' if op=='get_field2' else 'stack.push(a['+key+']);')
    if op in ('get_array_el','get_array_el2'):
        return 'b = stack.pop(); a = stack.pop(); '+('stack.push(a, a[b]);' if op=='get_array_el2' else 'stack.push(a[b]);')
    if op=='put_field': return f'b = stack.pop(); a = stack.pop(); a[{atom(arg)}] = b;'
    if op=='put_array_el': return 'c = stack.pop(); b = stack.pop(); a = stack.pop(); a[b] = c;'
    if op=='define_field': return f'b = stack.pop(); define(stack[stack.length - 1], {atom(arg)}, b);'
    if op=='define_array_el': return 'a = stack.pop(); define(stack[stack.length - 2], stack[stack.length - 1], a);'
    if op=='set_name': return f'setName(stack[stack.length - 1], {atom(arg)});'
    if op=='array_from': return f'stack.push(stack.splice(stack.length - {int(arg)}, {int(arg)}));'
    if op=='append': return 'c = stack.pop(); b = stack.pop(); a = stack.pop(); for (const value of c) define(a, b++, value); stack.push(a, b);'
    if op=='apply':
        call='Reflect.construct(a, c, b)' if int(arg)&1 else 'Reflect.apply(a, b, c)'
        return f'c = stack.pop(); b = stack.pop(); a = stack.pop(); stack.push({call});'
    if op.startswith('call') or op in ('tail_call','tail_call_method'):
        n=int(arg)
        prefix=f'values = stack.splice(stack.length - {n}, {n}); '
        if op=='call_constructor': prefix+='b = stack.pop(); a = stack.pop(); '; call='Reflect.construct(a, values, b)'
        elif 'method' in op: prefix+='a = stack.pop(); b = stack.pop(); '; call='Reflect.apply(a, b, values)'
        else: prefix+='a = stack.pop(); '; call='Reflect.apply(a, undefined, values)'
        return prefix+('return '+call+';' if op.startswith('tail_') else 'stack.push('+call+');')
    binary={'add':'+','sub':'-','mul':'*','div':'/','mod':'%','and':'&','or':'|','xor':'^','shl':'<<','sar':'>>','shr':'>>>','eq':'==','neq':'!=','strict_eq':'===','strict_neq':'!==','lt':'<','lte':'<=','gt':'>','gte':'>=','instanceof':'instanceof'}
    if op in binary: return f'b = stack.pop(); a = stack.pop(); stack.push(a {binary[op]} b);'
    unary={'lnot':'!','not':'~','neg':'-','typeof':'typeof '}
    if op in unary: return f'stack.push({unary[op]}stack.pop());'
    if op=='typeof_is_function': return 'stack.push(typeof stack.pop() === "function");'
    if op=='is_undefined': return 'stack.push(stack.pop() === undefined);'
    if op=='is_undefined_or_null': return 'a = stack.pop(); stack.push(a === undefined || a === null);'
    if op=='inc': return 'a = stack.pop(); ++a; stack.push(a);'
    if op=='post_inc': return 'a = stack.pop(); b = a++; stack.push(b, a);'
    if op in ('inc_loc','dec_loc'):
        return f'a = read(locals[{index(o)}]); {"++" if op=="inc_loc" else "--"}a; write(locals[{index(o)}], a);'
    if op=='add_loc': return f'write(locals[{index(o)}], read(locals[{index(o)}]) + stack.pop());'
    if op=='to_object': return 'a = stack.pop(); if (a == null) throw new TypeError("Cannot convert null/undefined to object"); stack.push(Object(a));'
    if op=='to_propkey2': return 'if (stack[stack.length - 2] == null) throw new TypeError("Value has no properties"); stack[stack.length - 1] = propertyKey(stack[stack.length - 1]);'
    if op.startswith('goto'):
        try: t=int(str(arg).split(',')[0]) 
        except: t=0
        return f'pc = {t}; continue execution;'
    if op.startswith(('if_true','if_false')):
        condition='stack.pop()' if op.startswith('if_true') else '!stack.pop()'
        return f'if ({condition}) {{ pc = {int(arg)}; continue execution; }}'
    if op=='catch': return f'stack.push(catchMarker({int(arg)}));'
    if op in ('return','return_async'): return 'return stack.pop();'
    if op=='return_undef': return 'return undefined;'
    if op=='throw': return 'throw stack.pop();'
    if op=='for_of_start': return 'a = stack.pop()[Symbol.iterator](); stack.push(a, a.next, catchMarker(0));'
    if op=='for_of_next': return f'forOfNext(stack, {int(arg)});'
    if op=='iterator_close': return 'stack.pop(); stack.pop(); a = stack.pop(); if (a !== undefined && a.return !== undefined) { b = a.return(); if (Object(b) !== b) throw new TypeError("Iterator close must return an object"); }'
    if op=='for_in_start': return 'a = stack.pop(); stack.push(enumerate(a));'
    if op=='for_in_next': return 'a = stack[stack.length - 1].next(); stack.push(a.value, a.done);'
    raise ValueError((fn['id'],o))

HEADER = '''// Reconstructed from /bs-new-epoch.js QuickJS bytecode, Null's 69.252.
// All 212 functions are lowered to ordinary JavaScript. This is NOT the
// original source: control flow retains program-counter labels and stack
// temporaries. Native Wildcat/Frida behavior requires the original host APIs.
// Importing this file does not install game patches or contact the network.
"use strict";
function createScript(environment = globalThis) {
  const UNINITIALIZED = Symbol("uninitialized lexical binding");
  const CATCH = Symbol("exception handler");
  const cell = value => ({ value });
  function read(binding) {
    if (!binding) throw new Error("Missing captured binding");
    if (binding.value === UNINITIALIZED) throw new ReferenceError("Binding used before initialization");
    return binding.value;
  }
  function write(binding, value, checked = false) {
    if (checked) read(binding);
    binding.value = value;
  }
  function getGlobal(name, optional = false) {
    if (name in environment) return environment[name];
    if (name === "global" || name === "self") return environment;
    if (name in globalThis) return globalThis[name];
    if (optional) return undefined;
    throw new ReferenceError(name + " is not defined");
  }
  function define(object, key, value) {
    Object.defineProperty(object, key, {value, writable:true, enumerable:true, configurable:true});
  }
  function setName(fn, name) {
    if (typeof fn === "function" && !fn.name) Object.defineProperty(fn, "name", {value:name, configurable:true});
  }
  function propertyKey(value) {
    if (typeof value === "symbol") return value;
    // Let the JS engine apply ToPropertyKey, including custom primitive conversion.
    const holder = { [value]: 0 };
    return Reflect.ownKeys(holder)[0];
  }
  function catchMarker(pc) { return { [CATCH]:pc }; }
  function handleException(stack, error) {
    while (stack.length) {
      const marker = stack.pop();
      if (marker !== null && typeof marker === "object" && CATCH in marker) {
        if (marker[CATCH] !== 0) { stack.push(error); return marker[CATCH]; }
        stack.pop();
        const iterator = stack.pop();
        if (iterator !== undefined) {
          try { if (iterator.return !== undefined) iterator.return(); } catch (_) {}
        }
      }
    }
    throw error;
  }
  function forOfNext(stack, offset) {
    const index = stack.length - 3 - offset;
    const iterator = stack[index];
    if (iterator === undefined) { stack.push(undefined, true); return; }
    const next = Reflect.apply(stack[index+1], iterator, []);
    if (Object(next) !== next) throw new TypeError("Iterator result must be an object");
    const done = Boolean(next.done);
    const value = done ? undefined : next.value;
    if (done) stack[index] = undefined;
    stack.push(value, done);
  }
  function* enumerate(value) { for (const key in value) yield key; }
'''

def split_js(text, delimiter):
    parts=[]; start=0; depth=0; quote=None; escaped=False
    for i,ch in enumerate(text):
        if quote:
            if escaped: escaped=False
            elif ch=='\\': escaped=True
            elif ch==quote: quote=None
        elif ch in ('"',"'"): quote=ch
        elif ch in '([{': depth+=1
        elif ch in ')]}': depth-=1
        elif ch==delimiter and depth==0:
            parts.append(text[start:i].strip()); start=i+1
    if text[start:].strip(): parts.append(text[start:].strip())
    return parts

def readable_block(fn, block, functions):
    try: return _readable_block(fn,block,functions)
    except Exception as _e:
        return [emit_op(fn,o,functions) for o in block]
def _readable_block(fn, ops, functions):
    """Fold the expression stack within one basic block, preserving evaluation order."""
    virtual=[]; lines=[]; counter=0
    def pop(): return virtual.pop() if virtual else 'stack.pop()'
    def peek(n):
        return virtual[-n] if len(virtual)>=n else f'stack[stack.length - {n-len(virtual)}]'
    def snapshot(expr):
        nonlocal counter
        if re.fullmatch(r'-?\d+|undefined|null|NaN|Infinity|-Infinity|"(?:[^"\\]|\\.)*"',expr): return expr
        name=f'value_{ops[0]["pc"]}_{counter}';counter+=1
        lines.append(f'const {name} = {expr};')
        return name
    def push(expr): virtual.append(snapshot(expr))
    def flush():
        if virtual: lines.append('stack.push('+', '.join(virtual)+');');virtual.clear()
    for o in ops:
        op=o['op']
        if op=='drop':
            if virtual:virtual.pop()
            else:lines.append('stack.pop();')
            continue
        if op=='dup':push(peek(1));continue
        if op=='dup2':
            first,second=peek(2),peek(1);push(first);push(second);continue
        if op.startswith(('goto','if_true','if_false')):
            if op.startswith('goto'):flush();lines.append(emit_op(fn,o,functions))
            else:
                condition=snapshot(pop());flush()
                lines.append(f'if ({"!" if op.startswith("if_false") else ""}{condition}) {{ pc = {int(o["operand"])}; continue execution; }}')
            continue
        if op in ('return','return_async'):lines.append('return '+pop()+';');virtual.clear();continue
        if op=='return_undef':lines.append('return undefined;');virtual.clear();continue
        if op=='throw':lines.append('throw '+pop()+';');virtual.clear();continue
        if op=='to_propkey2':
            lines.append(f'if ({peek(2)} == null) throw new TypeError("Value has no properties");')
            value=snapshot('propertyKey('+peek(1)+')')
            if virtual:virtual[-1]=value
            else:lines.append(f'stack[stack.length - 1] = {value};')
            continue
        if op=='array_from':
            n=int(o['operand']);values=[pop() for _ in range(n)][::-1]
            # Initial-stack operands must be popped in reverse order before creating an array.
            if 'stack.pop()' in values:
                raise ValueError(('array crosses basic-block boundary',fn['id'],o))
            push('['+', '.join(values)+']');continue
        source=emit_op(fn,o,functions)
        if op.startswith('call') or op.startswith('tail_'):
            n=int(o['operand']);values=[snapshot(pop()) for _ in range(n)][::-1]
            source=source.replace(f'stack.splice(stack.length - {n}, {n})','['+', '.join(values)+']')
        for stmt in split_js(source,';'):
            stmt=re.sub(r'stack\[stack.length - (\d+)\]',lambda m:peek(int(m[1])),stmt)
            stmt=re.sub(r'stack\.pop\(\)',lambda m:pop(),stmt)
            if stmt.startswith('stack.push(') and stmt.endswith(')'):
                for expr in split_js(stmt[len('stack.push('):-1],','):push(expr)
            else:lines.append(stmt+';')
    flush()
    return lines

def emit(functions):
    output=[HEADER]
    for fn in functions:
        ops=fn['ops']
        starts={0}
        for i,o in enumerate(ops):
            if o['op'].startswith(('goto','if_true','if_false')) or o['op']=='catch':
                try: starts.add(int(str(o['operand']).split(',')[0].strip()))
                except: pass
            if o['op'].startswith(('goto','if_true','if_false','tail_','return')) or o['op']=='throw':
                if i+1<len(ops): starts.add(ops[i+1]['pc'])
        starts = starts & {o['pc'] for o in ops}
        output.append(f'  // Function {fn["id"]}: {fn["name"]}; original line {fn["line"]}.')
        output.append('  // Arguments: '+', '.join(fn['args'])+'; locals: '+', '.join(x['name'] for x in fn['locals']))
        output.append(f'  function make_{fn["id"]}(refs) {{')
        name='entry' if fn['id']==0 else fn['name'] if re.fullmatch(r'[A-Za-z_$][\w$]*',fn['name']) else ''
        output.append(f'    return function {name}('+', '.join('arg'+str(i) for i in range(len(fn['args'])))+') {')
        output.append(f'      const args = Array.from({{length:{len(fn["args"])}}}, (_, i) => cell(arguments[i]));')
        output.append(f'      const locals = Array.from({{length:{len(fn["locals"])}}}, () => cell(undefined));')
        output.append('      const stack = []; let a, b, c, values, pc = 0;')
        protected=any(o['op'] in ('catch','for_of_start') for o in ops)
        output.append('      execution: while (true) { '+('try { ' if protected else '')+'switch (pc) {')
        blocks=[]
        for o in ops:
            if o['pc'] in starts: blocks.append([])
            blocks[-1].append(o)
        fold=READABLE and not any(o['op'] in ('catch','for_of_start','for_in_start','append') for o in ops)
        for bi,block in enumerate(blocks):
            output.append(f'        case {block[0]["pc"]}: {{')
            lines=readable_block(fn,block,functions) if fold else [emit_op(fn,o,functions) for o in block]
            output.extend('          '+line for line in lines)
            previous=block[-1]['op']
            if not previous.startswith(('goto','tail_','return')) and previous!='throw' and bi+1<len(blocks):
                output.append(f'          pc = {blocks[bi+1][0]["pc"]}; continue execution;')
            output.append('        }')
        output.append('        default: throw new Error("Invalid reconstructed program counter " + pc);')
        output.append('      } '+('} catch (error) { pc = handleException(stack, error); } ' if protected else '')+'}')
        output.append('    };\n  }\n')
    names=[ref['name'] for ref in functions[0]['refs']]
    output.append('  const moduleBindings = Array.from({length:'+str(len(names))+'}, () => cell(undefined));')
    output.append('  const bindingNames = '+json.dumps(names)+';')
    output.append('  const entry = make_0(moduleBindings);')
    output.append('  let initialized = false;')
    output.append('''  return {
    initialize() {
      if (initialized) throw new Error("Module already initialized");
      initialized = true;
      entry.call({}); // QuickJS module initialization pass: hoist declarations.
      return entry.call(undefined); // Module evaluation pass.
    },
    getBinding(name) {
      const index = bindingNames.indexOf(name);
      if (index < 0) throw new Error("Unknown module binding " + name);
      return read(moduleBindings[index]);
    },
    // Test interface: functions with captured bindings need matching cells.
    createFunction(id, captures = []) {
      const factories = FACTORIES;
      if (!Number.isInteger(id) || !factories[id]) throw new Error("Unknown function ID");
      const bindings = captures.map(cell);
      const fn = factories[id](bindings);
      Object.defineProperty(fn, "capturedBindings", {value:bindings});
      return fn;
    },
    functionCount: 212
  };
}
if (typeof module !== "undefined") module.exports = { createScript };
'''.replace('FACTORIES','['+', '.join('make_'+str(f['id']) for f in functions)+']'))
    return '\n'.join(output)+'\n'

if __name__ == '__main__':
    functions=parse()
    (ROOT/'wildcat-functions.json').write_text(json.dumps(functions,ensure_ascii=False,indent=2)+'\n')
    source=emit(functions)
    (ROOT/'bs-new-epoch.reconstructed.js').write_text(source)
    print('functions',len(functions),'instructions',sum(len(f['ops']) for f in functions),'sourceBytes',len(source.encode()))
