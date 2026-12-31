#!/usr/bin/env python3
"""Build a fast dynamic resp oracle asset for a fetched Wildcat script.

Takes a parsed script JSON (lib/resp/script.new.json produced by script-check),
generates AOT JavaScript for every compilable function, reuses the vendored
hand-written fast functions only when their bytecode and the root closure layout
are unchanged, and packs the result as lib/resp/script.dynamic.bin using the same
NRX1 format as lib/resp/script.bin (with aotHash == sourceHash).

Usage:
  python3 scripts/build_resp_aot.py [script.json] [--out lib/resp/script.dynamic.bin]
                                    [--aot custom_aot.js] [--fast custom_fast.js] [--no-fast]
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.dirname(os.path.abspath(__file__))


def resolve(value, root):
    if not value:
        return None
    return value if os.path.isabs(value) else os.path.join(root, value)


def read_asset(file):
    with open(file, 'rb') as fp:
        buf = fp.read()
    if len(buf) < 18 or buf[:4] != b'NRX1':
        raise ValueError('bad asset magic in ' + file)
    inflated = zlib.decompress(buf[16:])
    dat = json.loads(inflated.decode('utf-8'))
    if not isinstance(dat.get('d'), dict):
        raise ValueError('asset data missing in ' + file)
    dat['d']['builtin'] = dat.get('b')
    dat['d']['opc'] = dat.get('o')
    return dat


def func_sig(func):
    if not isinstance(func, dict):
        return None
    keep = (
        'name', 'flags', 'js_mode', 'arg_count', 'var_count', 'defined_arg_count',
        'stack_size', 'closure_var_count', 'cpool_count', 'vardefs', 'closure_vars', 'bc', 'cpool',
    )
    return json.dumps({k: func.get(k) for k in keep}, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def hand_fids_of(fast_source):
    return sorted({int(m) for m in re.findall(r'^\s*F\[(\d+)\]\s*=', fast_source, re.M)})


def choose_fast(new_data, vendored, explicit_fast, no_fast):
    if explicit_fast:
        with open(explicit_fast, 'r', encoding='utf-8') as fp:
            return fp.read(), {'mode': 'explicit', 'handFids': None, 'changedFids': [], 'rootChanged': False}
    if no_fast or vendored is None or not vendored.get('f'):
        return None, {'mode': 'none', 'handFids': [], 'changedFids': [], 'rootChanged': False}
    fast = vendored['f']
    old_data = vendored['d']
    old_funcs = old_data.get('funcs') or []
    new_funcs = new_data.get('funcs') or []
    hand = hand_fids_of(fast)
    changed = []
    for fid in hand:
        old_f = old_funcs[fid] if 0 <= fid < len(old_funcs) else None
        new_f = new_funcs[fid] if 0 <= fid < len(new_funcs) else None
        if old_f is None or new_f is None or func_sig(old_f) != func_sig(new_f):
            changed.append(fid)
    old_root = old_data.get('root')
    new_root = new_data.get('root')
    old_root_f = old_funcs[old_root] if isinstance(old_root, int) and 0 <= old_root < len(old_funcs) else None
    new_root_f = new_funcs[new_root] if isinstance(new_root, int) and 0 <= new_root < len(new_funcs) else None
    root_changed = old_root != new_root or func_sig(old_root_f) != func_sig(new_root_f)
    if changed or root_changed:
        reason = []
        if changed:
            reason.append('hand-fids changed: ' + ','.join(str(x) for x in changed[:20]))
            if len(changed) > 20:
                reason[-1] += '(+%d)' % (len(changed) - 20)
        if root_changed:
            reason.append('root closure layout changed')
        return None, {'mode': 'omitted (' + '; '.join(reason) + ')', 'handFids': hand, 'changedFids': changed, 'rootChanged': root_changed}
    return fast, {'mode': 'reused-vendored', 'handFids': hand, 'changedFids': [], 'rootChanged': False}


def generate_aot(source_path, workdir):
    os.environ['RESP_SCRIPT_JSON'] = source_path
    if SCRIPTS not in sys.path:
        sys.path.insert(0, SCRIPTS)
    import resp_aot_sym as gen

    srcs, ok, bad = gen.compile_all()
    present = set()
    for src in srcs:
        m = re.search(r'function make_(\d+)\(', src)
        if m:
            present.add(int(m.group(1)))
    parts = ["'use strict';\n", 'const RT = globalThis.__AOT_RT;\n', '\n'.join(srcs)]
    parts.append('\nconst FNS = {\n')
    parts.append(',\n'.join('  %d: make_%d' % (i, i) for i in sorted(present)))
    parts.append('\n};\nmodule.exports = { fns: FNS };\n')
    text = ''.join(parts)
    out = os.path.join(workdir, 'aot_gen.js')
    with open(out, 'w', encoding='utf-8') as fp:
        fp.write(text)
    stats = {
        'compiled': ok,
        'bad': {k: len(v) for k, v in bad.items()},
        'badFids': {k: v[:30] for k, v in bad.items()},
        'functions': len(srcs),
    }
    return out, stats


def main(argv=None):
    parser = argparse.ArgumentParser(description='Build lib/resp/script.dynamic.bin from a parsed script JSON')
    parser.add_argument('source', nargs='?', default='lib/resp/script.new.json')
    parser.add_argument('--root', default=ROOT)
    parser.add_argument('--out', default='lib/resp/script.dynamic.bin')
    parser.add_argument('--aot', default=None, help='use a prebuilt AOT JS file instead of generating it')
    parser.add_argument('--fast', default=None, help='use a specific fast-functions JS file')
    parser.add_argument('--no-fast', action='store_true', help='do not reuse the hand-written fast functions')
    parser.add_argument('--base-asset', default='lib/resp/script.bin')
    args = parser.parse_args(argv)

    root = os.path.abspath(args.root)
    source = resolve(args.source, root)
    if not os.path.isfile(source):
        raise ValueError('script JSON not found: ' + str(source))
    with open(source, 'r', encoding='utf-8') as fp:
        data = json.load(fp)
    source_hash = data.get('sourceHash')
    if not re.match(r'^[0-9a-f]{64}$', str(source_hash or '')):
        raise ValueError('script JSON has no sourceHash (run script-check first or pass a JSON with sourceHash)')
    if not isinstance(data.get('funcs'), list) or not isinstance(data.get('atoms'), list):
        raise ValueError('script JSON is missing funcs/atoms')

    out_path = resolve(args.out, root)
    base_path = resolve(args.base_asset, root)
    vendored = None
    if os.path.isfile(base_path):
        try:
            vendored = read_asset(base_path)
        except Exception as error:
            print('build_resp_aot: warning: cannot read base asset: ' + str(error), file=sys.stderr)

    aot_path = resolve(args.aot, root)
    fast_path = resolve(args.fast, root)
    aot_mode = 'provided' if aot_path else 'generated'
    aot_stats = None
    workdir = tempfile.mkdtemp(prefix='resp-aot-')
    try:
        if aot_path:
            if not os.path.isfile(aot_path):
                raise ValueError('AOT file not found: ' + aot_path)
        else:
            aot_path, aot_stats = generate_aot(source, workdir)

        fast_text, fast_info = choose_fast(data, vendored, fast_path, args.no_fast)
        if fast_path:
            if not os.path.isfile(fast_path):
                raise ValueError('fast JS file not found: ' + fast_path)
        if fast_text is not None and not fast_path:
            fast_path = os.path.join(workdir, 'fast_funcs.js')
            with open(fast_path, 'w', encoding='utf-8') as fp:
                fp.write(fast_text)

        cmd = [
            os.environ.get('NODE', 'node'),
            os.path.join(SCRIPTS, 'pack_resp_asset.js'),
            source,
            '--out',
            out_path,
            '--aot',
            aot_path,
        ]
        if fast_path:
            cmd.extend(['--fast', fast_path])
        proc = subprocess.run(cmd, cwd=root, capture_output=True, text=True)
        if proc.returncode != 0:
            raise ValueError('pack_resp_asset failed: ' + (proc.stderr.strip() or proc.stdout.strip()))
        packed = None
        for line in proc.stdout.strip().splitlines()[::-1]:
            try:
                packed = json.loads(line)
                break
            except Exception:
                continue
        report = {
            'ok': True,
            'out': os.path.relpath(out_path, root) if out_path.startswith(root) else out_path,
            'sourceHash': source_hash,
            'source': os.path.relpath(source, root) if source.startswith(root) else source,
            'aot': {'mode': aot_mode, 'bytes': os.path.getsize(aot_path) if os.path.exists(aot_path) else None, 'stats': aot_stats},
            'fast': fast_info,
            'packed': packed,
        }
        print(json.dumps(report, ensure_ascii=False))
        return 0
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        print('build_resp_aot: ' + str(exc), file=sys.stderr)
        sys.exit(1)
