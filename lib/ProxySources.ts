// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
'use strict';
export {};
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseProxy } = require('../utils/ProxyConnect');

// Public proxy lists, lifted from Patrick-9936/nulls-proxy-farm/scripts/harvest.mjs.
// socks5, socks4 и http: utils/ProxyConnect умеет все три (SOCKS4a для доменов).
const sourceRows = [
  ['proxifly-socks5', 'socks5', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks5/data.txt'],
  ['monosans-socks5', 'socks5', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt'],
  ['monosans-all', 'socks5', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/all.txt'],
  ['proxifly-all', 'socks5', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt'],
  ['speedx-socks5', 'socks5', 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt'],
  ['hookzof-socks5', 'socks5', 'https://raw.githubusercontent.com/hookzof/socks5_list/master/proxy.txt'],
  ['jetkai-socks5', 'socks5', 'https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks5.txt'],
  ['roosterkid-socks5', 'socks5', 'https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS5_RAW.txt'],
  ['mmpx12-socks5', 'socks5', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks5.txt'],
  ['elliott-socks5', 'socks5', 'https://raw.githubusercontent.com/elliottophellia/proxylist/master/results/socks5/global/socks5_checked.txt'],
  ['zloi-socks5', 'socks5', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks5.txt'],
  ['shiftytr-socks5', 'socks5', 'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/socks5.txt'],
  ['prxchk-socks5', 'socks5', 'https://raw.githubusercontent.com/prxchk/proxy-list/main/socks5.txt'],
  ['vakhov-socks5', 'socks5', 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt'],
  ['aliilapro-socks5', 'socks5', 'https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks5.txt'],
  ['murongpig-socks5', 'socks5', 'https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks5.txt'],
  ['rdavydov-socks5', 'socks5', 'https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/socks5.txt'],
  ['b4rc0de-socks5', 'socks5', 'https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/SOCKS5.txt'],
  ['zevtyardt-socks5', 'socks5', 'https://raw.githubusercontent.com/zevtyardt/proxy-list/main/socks5.txt'],
  ['zaeem20-socks5', 'socks5', 'https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/socks5.txt'],
  ['openproxylist-socks5', 'socks5', 'https://api.openproxylist.xyz/socks5.txt'],
  ['proxyscrape-github-socks5', 'socks5', 'https://raw.githubusercontent.com/proxyscrape/free-proxy-list/main/proxies/protocols/socks5/data.txt'],
  ['iplocate-socks5', 'socks5', 'https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/socks5.txt'],
  ['anonym0us-socks5', 'socks5', 'https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/socks5_proxies.txt'],
  ['proxyspace-socks5', 'socks5', 'https://proxyspace.pro/socks5.txt'],
  ['proxyscrape-socks5', 'socks5', 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=socks5&proxy_format=ipport&format=text'],
  ['proxyscrape-socks4', 'socks4', 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=socks4&proxy_format=ipport&format=text'],
  ['proxyscrape-v2-socks4', 'socks4', 'https://api.proxyscrape.com/v2/?request=getproxies&protocol=socks4&timeout=10000&country=all'],
  ['proxyscrape-v2-socks5', 'socks5', 'https://api.proxyscrape.com/v2/?request=getproxies&protocol=socks5&timeout=10000&country=all'],
  ['proxyscrape-v2-http', 'http', 'https://api.proxyscrape.com/v2/?request=getproxies&protocol=http&timeout=10000&country=all'],
  ['geonode-socks5', 'socks5', 'https://proxylist.geonode.com/api/proxy-list?limit=500&page=1&sort_by=lastChecked&sort_type=desc&protocols=socks5'],
  ['databay-socks5', 'socks5', 'https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/socks5.txt'],
  ['proxifly-http', 'http', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt'],
  ['monosans-http', 'http', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt'],
  ['speedx-http', 'http', 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt'],
  ['jetkai-http', 'http', 'https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-http.txt'],
  ['roosterkid-https', 'http', 'https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt'],
  ['mmpx12-http', 'http', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/http.txt'],
  ['elliott-http', 'http', 'https://raw.githubusercontent.com/elliottophellia/proxylist/master/results/http/global/http_checked.txt'],
  ['zloi-http', 'http', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/http.txt'],
  ['zloi-https', 'http', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/https.txt'],
  ['mmpx12-https', 'http', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/https.txt'],
  ['clarketm', 'http', 'https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt'],
  ['shiftytr-http', 'http', 'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt'],
  ['prxchk-http', 'http', 'https://raw.githubusercontent.com/prxchk/proxy-list/main/http.txt'],
  ['vakhov-http', 'http', 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/http.txt'],
  ['aliilapro-http', 'http', 'https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/http.txt'],
  ['murongpig-http', 'http', 'https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/http.txt'],
  ['rdavydov-http', 'http', 'https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/http.txt'],
  ['b4rc0de-http', 'http', 'https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/HTTP.txt'],
  ['zevtyardt-http', 'http', 'https://raw.githubusercontent.com/zevtyardt/proxy-list/main/http.txt'],
  ['zaeem20-http', 'http', 'https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/http.txt'],
  ['saisuiu-http', 'http', 'https://raw.githubusercontent.com/saisuiu/Lionkings-Http-Proxys-Proxies/main/cnfree.txt'],
  ['openproxylist-http', 'http', 'https://api.openproxylist.xyz/http.txt'],
  ['proxy4parsing-http', 'http', 'https://raw.githubusercontent.com/proxy4parsing/proxy-list/main/http.txt'],
  ['iplocate-http', 'http', 'https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/http.txt'],
  ['anonym0us-http', 'http', 'https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/http_proxies.txt'],
  ['proxyspace-http', 'http', 'https://proxyspace.pro/http.txt'],
  ['proxyscrape-http', 'http', 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http&proxy_format=ipport&format=text'],
  ['geonode-http', 'http', 'https://proxylist.geonode.com/api/proxy-list?limit=500&page=1&sort_by=lastChecked&sort_type=desc&protocols=http'],
  ['databay-http', 'http', 'https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/http.txt'],
  ['speedx-socks4', 'socks4', 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks4.txt'],
  ['monosans-socks4', 'socks4', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks4.txt'],
  ['proxifly-socks4', 'socks4', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks4/data.txt'],
  ['anonym0us-socks4', 'socks4', 'https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/socks4_proxies.txt'],
  ['jetkai-socks4', 'socks4', 'https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks4.txt'],
  ['mmpx12-socks4', 'socks4', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks4.txt'],
  ['roosterkid-socks4', 'socks4', 'https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS4_RAW.txt'],
  ['shiftytr-socks4', 'socks4', 'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/socks4.txt'],
  ['b4rc0de-socks4', 'socks4', 'https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/SOCKS4.txt'],
  ['rdavydov-socks4', 'socks4', 'https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/socks4.txt'],
  ['zloi-socks4', 'socks4', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks4.txt'],
  ['aliilapro-socks4', 'socks4', 'https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks4.txt'],
  ['murongpig-socks4', 'socks4', 'https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks4.txt'],
  ['zevtyardt-socks4', 'socks4', 'https://raw.githubusercontent.com/zevtyardt/proxy-list/main/socks4.txt'],
  ['vakhov-socks4', 'socks4', 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks4.txt'],
  ['saisuiu-all', 'http', 'https://raw.githubusercontent.com/saisuiu/uiu/main/free.txt'],
  ['sunny9577-socks5', 'socks5', 'https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/socks5_proxies.txt'],
  ['sunny9577-http', 'http', 'https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/http_proxies.txt'],
];

const sources = sourceRows.map(([name, protocol, url]) => ({ name, protocol, url }));
const DEFAULT_ROOT = path.join(os.homedir(), 'nulls');
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isPrivateIPv4(host) {
  if (!IPV4.test(host)) return false;
  const ip = host.split('.').map(Number);
  if (ip.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return (
    [0, 10, 127].includes(ip[0]) ||
    ip[0] >= 224 ||
    (ip[0] === 169 && ip[1] === 254) ||
    (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
    (ip[0] === 192 && ip[1] === 168) ||
    (ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127)
  );
}

// Normalizes a single `[scheme://]host:port` value. Public lists never need
// credentials or access to local/private networks unless explicitly allowed.
function normalize(value, protocol = 'socks5', options: Record<string, any> = {}) {
  try {
    if (value && typeof value === 'object') value = value.url || value.proxy;
    if (typeof value !== 'string') return null;
    let text = value.trim();
    if (!text) return null;
    if (!text.includes('://')) text = `${protocol}://${text}`;
    // parseProxy understands socks5://, socks4:// and http://; normalize socks5h/4a hints away.
    text = text.replace(/^socks5h:\/\//i, 'socks5://').replace(/^socks4a:\/\//i, 'socks4://');
    // A proxy endpoint has no path/query/hash; reject URLs such as http://host:80/path
    // (the URL parser in parseProxy silently drops the path, so check before it).
    const parsedUrl = new URL(text);
    if ((parsedUrl.pathname && parsedUrl.pathname !== '/') || parsedUrl.search || parsedUrl.hash) return null;
    const p = parseProxy(text),
      ip = p.host.split('.').map(Number);
    if (!IPV4.test(p.host) || ip.some((n) => n < 0 || n > 255)) return null;
    if (!options.allowPrivate && isPrivateIPv4(p.host)) return null;
    if (!options.auth && (p.username || p.password)) return null;
    if (p.username && p.username.length > 255) return null;
    if (p.password && p.password.length > 255) return null;
    const auth =
      options.auth && p.username
        ? `${encodeURIComponent(p.username)}:${encodeURIComponent(p.password || '')}@`
        : '';
    return `${p.type}://${auth}${p.host}:${p.port}`;
  } catch {
    return null;
  }
}

async function download(source, signal, maxBytes = 2 * 1024 * 1024) {
  const response = await fetch(source.url, {
    signal,
    redirect: 'follow',
    headers: {
      'user-agent': 'nulls-proxy-pool/1.0 (+nulls-headless-client)',
      accept: 'text/plain, application/json, */*',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.getReader();
  let length = 0;
  const parts = [];
  let truncated = false;
  try {
    while (length < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value.subarray(0, maxBytes - length);
      parts.push(Buffer.from(chunk));
      length += chunk.length;
      if (length === maxBytes) {
        truncated = true;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  let text = Buffer.concat(parts, length).toString('utf8');
  if (truncated) text = text.slice(0, Math.max(0, text.lastIndexOf('\n')));
  return { text, truncated, bytes: length };
}

function collectJson(node, protoHint, add, options) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJson(item, protoHint, add, options);
    return;
  }
  const ip = node.ip || node.host || node.address || node.ipAddress;
  const port = node.port ?? node.proxy_port;
  if (ip && port) {
    const protocols = Array.isArray(node.protocols)
      ? node.protocols
      : Array.isArray(node.protocol)
        ? node.protocol
        : null;
    let proto = protoHint;
    if (protocols && protocols.length) {
      const p = String(protocols[0]).toLowerCase();
      if (p.startsWith('socks5')) proto = 'socks5';
      else if (p.startsWith('http')) proto = 'http';
      else if (p.startsWith('socks4')) proto = 'socks4';
    }
    if (['socks5', 'http', 'socks4'].includes(proto)) add(proto, ip, port, node.username || node.user, node.password || node.pass);
  }
  if (typeof node.proxy === 'string') {
    const url = normalize(node.proxy, protoHint, options);
    if (url) add(url, null, null);
  }
  for (const [key, value] of Object.entries(node)) {
    if (['ip', 'port', 'host', 'address', 'ipAddress', 'proxy_port'].includes(key)) continue;
    if (value && typeof value === 'object') collectJson(value, protoHint, add, options);
  }
}

// Extracts proxies from plain text, CSV-ish lines, `proto://...` URLs and JSON
// payloads (geonode / proxyscrape-style APIs). Returns de-duplicated URLs.
function parseText(text, protocol = 'socks5', options: Record<string, any> = {}) {
  const allowPrivate = !!options.allowPrivate;
  const allowAuth = !!options.auth;
  const maxEntries =
    Number.isFinite(options.maxEntries) && options.maxEntries > 0 ? Math.floor(options.maxEntries) : Infinity;
  const opts = { allowPrivate, auth: allowAuth };
  const found = new Map();
  const addUrl = (url) => {
    if (found.size >= maxEntries) return;
    const normalized = normalize(url, protocol, opts);
    if (normalized && !found.has(normalized)) found.set(normalized, normalized);
  };
  const add = (proto, rawHost, rawPort, username, password) => {
    const host = String(rawHost || '').trim();
    const port = Number(rawPort);
    if (!IPV4.test(host) || isPrivateIPv4(host)) {
      if (!(allowPrivate && IPV4.test(host))) return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    if (!['socks5', 'http', 'socks4'].includes(proto)) return;
    let auth = '';
    if (allowAuth && username) {
      auth = `${encodeURIComponent(String(username))}:${encodeURIComponent(String(password || ''))}@`;
    }
    addUrl(`${proto}://${auth}${host}:${port}`);
  };

  const trimmed = String(text || '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const json = JSON.parse(trimmed);
      const before = found.size;
      collectJson(json, protocol, (proto, host, port, user, pass) => {
        if (host && port) add(proto, host, port, user, pass);
        else if (proto && /^[a-z0-9]+:\/\//i.test(proto)) addUrl(proto);
      }, opts);
      if (found.size > before) return [...found.values()];
    } catch {
      // not JSON; fall through to text parsing
    }
  }

  // Explicit schemes: socks5://1.2.3.4:1080, http://user:pass@host:port
  const schemeRe = /\b(socks5h?|socks4a?|https?):\/\/(?:([^@\s/]+)@)?((?:\d{1,3}\.){3}\d{1,3}):(\d{2,5})\b/gi;
  for (const m of String(text || '').matchAll(schemeRe)) {
    const scheme = m[1].toLowerCase();
    const proto = scheme.startsWith('socks5') ? 'socks5' : scheme.startsWith('socks4') ? 'socks4' : 'http';
    let user, pass;
    if (m[2] && allowAuth) {
      const idx = m[2].indexOf(':');
      user = idx >= 0 ? decodeURIComponent(m[2].slice(0, idx)) : decodeURIComponent(m[2]);
      pass = idx >= 0 ? decodeURIComponent(m[2].slice(idx + 1)) : '';
    }
    add(proto, m[3], m[4], user, pass);
  }
  // Plain host:port entries, also inside CSV-ish lines (`1.2.3.4:8080,US,...`).
  const plainRe = /(?:^|[\s,;'"|([{])((?:\d{1,3}\.){3}\d{1,3}):(\d{2,5})(?=$|[\s,;'"|\])}])/gm;
  for (const m of String(text || '').matchAll(plainRe)) add(protocol, m[1], m[2]);
  return [...found.values()];
}

// Picks up to `limit` unique candidates: previous survivors first, then
// round-robin across sources so one huge list cannot starve the others.
function select(groups, previous, limit, cycle = 0) {
  const result = [],
    seen = new Set();
  const add = (value) => {
    const normalized = normalize(value);
    if (normalized && !seen.has(normalized) && result.length < limit) {
      seen.add(normalized);
      result.push(normalized);
    }
  };
  previous.slice(0, Math.floor(limit / 3)).forEach((value) => add(value));
  for (let offset = 0; result.length < limit && offset < Math.max(0, ...groups.map((g) => g.length)); offset++) {
    for (const g of groups) if (offset < g.length) add(g[(offset + cycle * 37) % g.length]);
  }
  return result;
}

function expandPorts(spec, max) {
  if (Array.isArray(spec)) return spec.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536).slice(0, max);
  const ports = [];
  for (const part of String(spec || '').split(',')) {
    const piece = part.trim();
    if (!piece) continue;
    const range = piece.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Number(range[1]),
        b = Math.min(Number(range[2]), a + max - ports.length - 1);
      for (let p = a; p <= b && ports.length < max; p++) if (p > 0 && p < 65536) ports.push(p);
    } else {
      const p = Number(piece);
      if (Number.isInteger(p) && p > 0 && p < 65536) ports.push(p);
    }
    if (ports.length >= max) break;
  }
  return ports;
}

// `<root>/.runtime/proxy-sources.json`: array of configured remote sources
// {name, protocol, url, allowPrivate?, auth?, enabled?} and/or local farm slots
// {name, protocol:'socks5', host, ports:'30000-30799', allowPrivate:true}.
function loadConfig(root) {
  const file = path.join(root, '.runtime', 'proxy-sources.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('proxy-sources.json must contain an array');
  return parsed
    .filter((entry) => entry && entry.enabled !== false)
    .map((entry) => ({
      name: String(entry.name || (entry.url ? 'custom' : 'local')),
      protocol: ['socks5', 'socks4', 'http'].includes(entry.protocol) ? entry.protocol : 'socks5',
      url: entry.url ? String(entry.url) : null,
      host: entry.host ? String(entry.host) : null,
      ports: entry.ports,
      allowPrivate: !!entry.allowPrivate,
      auth: !!entry.auth,
    }));
}

function collectLocal({ config = [], maxPorts = 4096 } = {}) {
  const result = [];
  let remaining = maxPorts;
  for (const entry of config) {
    if (!entry || !entry.host || !entry.ports || remaining <= 0) continue;
    const protocol = ['socks5', 'socks4', 'http'].includes(entry.protocol) ? entry.protocol : 'socks5';
    const host = entry.host === 'localhost' ? '127.0.0.1' : entry.host;
    for (const port of expandPorts(entry.ports, remaining)) {
      const url = normalize(`${protocol}://${host}:${port}`, protocol, { allowPrivate: true, auth: true });
      if (url) {
        result.push(url);
        remaining--;
        if (remaining <= 0) break;
      }
    }
  }
  return result;
}

module.exports = { sources, normalize, parseText, download, select, loadConfig, collectLocal, DEFAULT_ROOT };
