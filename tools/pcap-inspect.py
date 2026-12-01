#!/usr/bin/env python3
"""Минимальный разбор pcap (LINKTYPE_RAW 101 / Ethernet 1) без внешних зависимостей.

Зачем: в Termux нет tshark, а присланные PCAPdroid-дампы нужны для сверки
TCP-отпечатка игрового клиента с Node.

Команды:
    pcap-tcp.py <file> summary
    pcap-tcp.py <file> syn   [--port N] [--host IP]
    pcap-tcp.py <file> flow  --port N [--host IP] [--max-bytes N]
    pcap-tcp.py <file> conv  [--top N]

Скрипт читает потоково и печатает только то, что просили: без pandas, без scapy.
"""

import socket
import struct
import sys
from collections import Counter, defaultdict

TCP_FIN, TCP_SYN, TCP_RST, TCP_PSH, TCP_ACK = 1, 2, 4, 8, 16


def read_packets(path):
    with open(path, 'rb') as fh:
        header = fh.read(24)
        if len(header) < 24:
            return
        magic = header[:4]
        if magic in (b'\xd4\xc3\xb2\xa1', b'\x4d\x3c\xb2\xa1'):
            endian = '<'
        elif magic in (b'\xa1\xb2\xc3\xd4', b'\xa1\xb2\x3c\x4d'):
            endian = '>'
        else:
            raise SystemExit('not a pcap file: %r' % magic)
        linktype = struct.unpack(endian + 'I', header[20:24])[0]
        nano = magic in (b'\x4d\x3c\xb2\xa1', b'\xa1\xb2\x3c\x4d')
        while True:
            rec = fh.read(16)
            if len(rec) < 16:
                return
            ts_sec, ts_frac, incl, _orig = struct.unpack(endian + 'IIII', rec)
            data = fh.read(incl)
            if len(data) < incl:
                return
            ts = ts_sec + (ts_frac / 1e9 if nano else ts_frac / 1e6)
            yield ts, linktype, data


def ip_packet(linktype, data):
    if linktype == 101:  # RAW
        return data if data and data[0] >> 4 == 4 else None
    if linktype == 1:  # Ethernet
        if len(data) < 14:
            return None
        ethertype = struct.unpack('!H', data[12:14])[0]
        if ethertype != 0x0800:
            return None
        return data[14:]
    if linktype == 113:  # Linux cooked v1
        return data[16:] if len(data) > 16 else None
    if linktype == 276:  # Linux cooked v2
        return data[20:] if len(data) > 20 else None
    return None


def parse_tcp(ip):
    if not ip or len(ip) < 20:
        return None
    ihl = (ip[0] & 0x0F) * 4
    if ip[9] != 6 or len(ip) < ihl + 20:
        return None
    src = socket.inet_ntoa(ip[12:16])
    dst = socket.inet_ntoa(ip[16:20])
    tcp = ip[ihl:]
    sport, dport = struct.unpack('!HH', tcp[0:4])
    seq, ack = struct.unpack('!II', tcp[4:12])
    off = (tcp[12] >> 4) * 4
    flags = tcp[13]
    opts = tcp[20:off]
    # Граница полезной нагрузки — IP total length, а не размер Ethernet-кадра:
    # в дампах PCAPdroid после сегмента лежит служебный трейлер (34 B с именем
    # пакета), который иначе приклеивается к каждому payload.
    total = struct.unpack('!H', ip[2:4])[0]
    end = max(0, min(len(ip), total) - ihl)
    payload = tcp[off:end] if end > off else b''
    return {
        'src': src, 'dst': dst, 'sport': sport, 'dport': dport,
        'seq': seq, 'ack': ack, 'flags': flags, 'opts': opts, 'payload': payload,
    }


def tcp_options(opts):
    out = {}
    i = 0
    while i < len(opts):
        kind = opts[i]
        if kind == 0:
            break
        if kind == 1:
            i += 1
            continue
        if i + 1 >= len(opts):
            break
        length = opts[i + 1]
        if length < 2:
            break
        body = opts[i + 2:i + length]
        if kind == 2 and len(body) == 2:
            out['mss'] = struct.unpack('!H', body)[0]
        elif kind == 3 and len(body) == 1:
            out['ws'] = body[0]
        elif kind == 4:
            out['sackok'] = True
        elif kind == 8 and len(body) == 8:
            val, ecr = struct.unpack('!II', body)
            out['ts'] = (val, ecr)
        elif kind == 19 and len(body) == 18:
            out['md5'] = True
        elif kind == 28:
            out['uto'] = True
        elif kind == 34:
            out['tfo'] = True
        else:
            out['opt%d' % kind] = body.hex()
        i += length
    return out


FLAG_NAMES = [(TCP_SYN, 'S'), (TCP_ACK, 'A'), (TCP_FIN, 'F'), (TCP_RST, 'R'), (TCP_PSH, 'P')]


def flag_str(flags):
    return ''.join(name for bit, name in FLAG_NAMES if flags & bit) or '.'


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    path, cmd = argv[1], argv[2]
    opts = {'port': None, 'host': None, 'max-bytes': 512, 'top': 10}
    i = 3
    while i < len(argv):
        if argv[i].startswith('--'):
            key = argv[i][2:]
            val = argv[i + 1] if i + 1 < len(argv) else ''
            opts[key] = int(val) if key in ('port', 'max-bytes', 'top') else val
            i += 2
        else:
            i += 1
    port, host = opts.get('port'), opts.get('host')

    convs = Counter()
    syn_opts = {}
    flows = defaultdict(list)
    syn_count = 0
    for ts, linktype, data in read_packets(path):
        ip = ip_packet(linktype, data)
        tcp = parse_tcp(ip)
        if not tcp:
            continue
        key = tuple(sorted([(tcp['src'], tcp['sport']), (tcp['dst'], tcp['dport'])]))
        convs[key] += 1
        if port and port not in (tcp['sport'], tcp['dport']):
            continue
        if host and host not in (tcp['src'], tcp['dst']):
            continue
        if tcp['flags'] & TCP_SYN and not tcp['flags'] & TCP_ACK:
            syn_count += 1
            syn_opts[(tcp['src'], tcp['sport'], tcp['dst'], tcp['dport'])] = (ts, tcp_options(tcp['opts']))
        if tcp['payload']:
            flows[key].append((ts, tcp['src'], tcp['sport'], tcp['dst'], tcp['dport'], tcp['flags'], tcp['payload']))

    if cmd == 'summary':
        print('packets in conversations: %d' % sum(convs.values()))
        for (a, b), n in convs.most_common(opts['top']):
            print('%6d  %s:%d <-> %s:%d' % (n, a[0], a[1], b[0], b[1]))
        print('SYN (no ACK) packets: %d' % syn_count)
        return 0

    if cmd == 'conv':
        for (a, b), n in convs.most_common(opts['top']):
            print('%6d  %s:%d <-> %s:%d' % (n, a[0], a[1], b[0], b[1]))
        return 0

    if cmd == 'syn':
        for (src, sport, dst, dport), (ts, o) in sorted(syn_opts.items()):
            print('%.3f %s:%d -> %s:%d  %s' % (ts, src, sport, dst, dport, o))
        return 0

    if cmd == 'flow':
        for key, items in flows.items():
            print('== flow %s:%d <-> %s:%d  packets=%d' % (key[0][0], key[0][1], key[1][0], key[1][1], len(items)))
            for ts, src, sport, dst, dport, flags, payload in items[:40]:
                cut = payload[:opts['max-bytes']]
                print('%.3f %s:%d -> %s:%d [%s] len=%d %s%s' % (
                    ts, src, sport, dst, dport, flag_str(flags), len(payload),
                    cut.hex(), '…' if len(payload) > len(cut) else ''))
        return 0

    print('unknown command %r' % cmd)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv))