// v146: capture the game's HTTP traffic.
// connect() showed the game talks plain HTTP to 188.165.168.60:80 before opening
// the game socket. The wildcat script fetch lives there, and any attestation
// reporting is likely a POST on the same channel. Dump the first request and the
// response bytes so the flow can be reproduced for our cpk.
const BOOT = '/sdcard/Android/data/org.nb.container/files/boot.log';
const DIR = '/sdcard/Android/data/org.nb.container/files/';

function note(m) { try { const f = new File(BOOT, 'ab'); f.write('[' + Process.id + '] ' + m + '\n'); f.close(); } catch (e) {} }
function save(name, buf) { try { const f = new File(DIR + name, 'wb'); f.write(buf); f.close(); note(name + '=' + buf.length); } catch (e) {} }
function exportOf(name) {
    let addr = null;
    try { if (Module.getGlobalExportByName) addr = Module.getGlobalExportByName(name); } catch (e) {}
    if (!addr) { try { addr = Process.getModuleByName('libc.so').findExportByName(name); } catch (e) {} }
    return addr;
}

note('v146 start');
const fdPort = new Map();

const connectAddr = exportOf('connect');
if (connectAddr) {
    Interceptor.attach(connectAddr, {
        onEnter(args) {
            try {
                const sa = args[1];
                if (!sa.isNull() && sa.readU16() === 2) {
                    const port = (sa.add(2).readU8() << 8) | sa.add(3).readU8();
                    fdPort.set(args[0].toInt32(), port);
                    note('connect fd=' + args[0].toInt32() + ' port=' + port);
                }
            } catch (e) {}
        },
    });
}

let reqSaved = 0;
function hook(name) {
    const a = exportOf(name);
    if (!a) return;
    Interceptor.attach(a, {
        onEnter(args) {
            try {
                const fd = args[0].toInt32();
                if (fdPort.get(fd) !== 80) return;
                const len = args[2].toInt32();
                if (len < 8 || len > 4096) return;
                const b = new Uint8Array(args[1].readByteArray(Math.min(len, 64)));
                const txt = String.fromCharCode.apply(null, b.slice(0, 8));
                if (!/^(GET|POST|HEAD|PUT)/.test(txt)) return;
                if (reqSaved >= 2) return;
                reqSaved++;
                save('http_req' + reqSaved + '.bin', new Uint8Array(args[1].readByteArray(len)));
            } catch (e) {}
        },
    });
    note('hook ' + name);
}
hook('write');
hook('sendto');
note('v146 armed');