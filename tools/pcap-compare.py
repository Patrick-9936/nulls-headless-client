#!/usr/bin/env python3
"""Сравнение TCP-потоков до игрового сервера в одном pcap.

Зачем: сервер принимает логин живой игры и отвергает наш при побайтово том же
hello. Всё, что остаётся, — различия уровня TCP. Этот скрипт вытаскивает из
дампа все потоки на игровой порт и печатает их «отпечаток» рядом: SYN-опции,
TTL сервера, окна, размеры и тайминги первых сегментов.

Usage:
    pcap-compare.py <file.pcap> [--port 9339] [--json]

Потоки классифицируются по данным клиента: hello (первый кадр 10100), login
(первый кадр 10101), и по тому, ответил ли сервер 20100/20104.
"""

import json
import struct
import sys
from collections import defaultdict

sys.path.insert(0, __file__.rsplit('/', 1)[0])
import importlib.util

_spec = importlib.util.spec_from_file_location('pcap_inspect', __file__.rsplit('/', 1)[0] + '/pcap-inspect.py')
pcap = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pcap)

TCP_SYN, TCP_ACK, TCP_FIN, TCP_RST = 2, 16, 1, 4


def frame_types(payloads):
    out = []
    for payload in payloads:
        if len(payload) >= 2:
            out.append(struct.unpack('!H', payload[:2])[0])
    return out


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    path = argv[1]
    port = 9339
    if '--port' in argv:
        port = int(argv[argv.index('--port') + 1])
    as_json = '--json' in argv

    flows = defaultdict(lambda: {'c2s': [], 's2c': [], 'syn': None, 'synack': None, 'ttl': None, 'rst': False, 'fin': 0})
    for ts, linktype, data in pcap.read_packets(path):
        ip = pcap.ip_packet(linktype, data)
        tcp = pcap.parse_tcp(ip)
        if not tcp:
            continue
        if port not in (tcp['sport'], tcp['dport']):
            continue
        client_to_server = tcp['dport'] == port
        key = (tcp['sport'], tcp['dport']) if client_to_server else (tcp['dport'], tcp['sport'])
        flow = flows[key]
        ttl = ip[8]
        direction = 'c2s' if client_to_server else 's2c'
        if tcp['flags'] & TCP_SYN and not tcp['flags'] & TCP_ACK:
            flow['syn'] = {'ts': ts, 'opts': pcap.tcp_options(tcp['opts']), 'ttl': ttl, 'window': struct.unpack('!H', tcp['opts'][2:4])[0] if False else None}
        elif tcp['flags'] & TCP_SYN and tcp['flags'] & TCP_ACK:
            flow['synack'] = {'ts': ts, 'opts': pcap.tcp_options(tcp['opts']), 'ttl': ttl}
        if tcp['flags'] & TCP_RST:
            flow['rst'] = True
        if tcp['flags'] & TCP_FIN:
            flow['fin'] += 1
        if tcp['payload']:
            flow[direction].append({'ts': ts, 'len': len(tcp['payload']), 'head': tcp['payload'][:8].hex(), 'frames': frame_types([tcp['payload']])})

    rows = []
    for key, flow in flows.items():
        c2s = flow['c2s']
        server_types = [f for pkt in flow['s2c'] for f in pkt['frames']]
        first = c2s[0] if c2s else None
        kind = 'unknown'
        if first:
            if first['frames'] and first['frames'][0] == 10100:
                kind = 'hello'
            elif first['frames'] and first['frames'][0] == 10101:
                kind = 'login-first'
        rows.append({
            'client_port': key[0],
            'kind': kind,
            'syn_opts': flow['syn']['opts'] if flow['syn'] else None,
            'server_ttl': flow['synack']['ttl'] if flow['synack'] else None,
            'server_syn_opts': flow['synack']['opts'] if flow['synack'] else None,
            'client_first_lens': [pkt['len'] for pkt in c2s[:4]],
            'server_frames': server_types[:8],
            'gaps_ms': [round((c2s[i + 1]['ts'] - c2s[i]['ts']) * 1000) for i in range(min(4, len(c2s) - 1))],
            'rst': flow['rst'],
            'fin': flow['fin'],
            'outcome': 'LoginOk' if 20104 in server_types else ('ServerHello' if 20100 in server_types else 'silent'),
        })

    if as_json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return 0

    for row in rows:
        print(f"port {row['client_port']:<6} {row['kind']:<11} {row['outcome']:<11} "
              f"client_lens={row['client_first_lens']} gaps={row['gaps_ms']}ms")
        print(f"    syn={row['syn_opts']} srv_ttl={row['server_ttl']} srv_syn={row['server_syn_opts']}")
        print(f"    server_frames={row['server_frames']} fin={row['fin']} rst={row['rst']}")
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))