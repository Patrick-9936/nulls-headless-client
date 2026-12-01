// v70 login capture agent for the Nulls container (Frida, runtime v8).
//
// Зачем: сервер принимает логин только от сессии живой игры, а подлинный кадр
// в новом соединении отвергает. Единственное различие, которое остаётся, —
// состояние аккаунта на сервере (passToken ротируется при каждом входе) и
// клиентский ключ (csk). Этот агент снимает оба значения прямо в момент, когда
// игра успешно логинится, и складывает их в JSON для headless-клиента.
//
// Данные: /sdcard/Android/data/org.nb.container/files/login-live.json
//
// Раскладка (проверена в docs/V70-HANDOFF.md):
//   libg.so + 0x104befc  TitanLoginMessage::encode (this = args[0])
//                        this+8   -> ByteStream*
//                        ByteStream+0x38 buf, +0x28 size, +0x14 pos
//   libg.so + 0x805f24   приём кадра (args[0] = conn)
//                        conn+0x1b8 nonce, conn+0x1e8 key (64 B), conn+0x208 csk
'use strict';

const OUT = '/sdcard/Android/data/org.nb.container/files/login-live.json';
const BOOT = '/sdcard/Android/data/org.nb.container/files/boot.log';
const RVA_ENCODE = 0x104befc;
const RVA_RECV = 0x805f24;

function note(message) {
  try {
    const file = new File(BOOT, 'ab');
    file.write('[' + Process.id + '] ' + message + '\n');
    file.close();
  } catch (error) {}
}

// Читает память только внутри известного маппинга: произвольный указатель в
// хуке на горячем пути — это SIGSEGV.
function safeRead(address, size) {
  try {
    const range = Process.findRangeByAddress(address);
    if (!range) return null;
    if (address.compare(range.base) < 0) return null;
    if (address.add(size).compare(range.base.add(range.size)) > 0) return null;
    return new Uint8Array(address.readByteArray(size));
  } catch (error) {
    return null;
  }
}

function hex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += ('0' + bytes[i].toString(16)).slice(-2);
  return out;
}

// Тело v70live: int32 hi | int32 lo | OptionalString passToken | ...
// OptionalString — байт-флаг, затем int32 длина. Границы проверяются на каждом
// шаге: тело приходит из живого процесса, доверять его длинам нельзя.
function parseLoginBody(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const result = {};
  if (bytes.length < 8) return result;
  result.accountHi = view.getInt32(offset, false);
  result.accountLo = view.getInt32(offset + 4, false);
  offset += 8;
  if (offset >= bytes.length) return result;
  const present = bytes[offset];
  offset += 1;
  if (present === 1 && offset + 4 <= bytes.length) {
    const length = view.getInt32(offset, false);
    offset += 4;
    if (length >= 0 && length <= 512 && offset + length <= bytes.length) {
      result.passToken = String.fromCharCode.apply(null, bytes.subarray(offset, offset + length));
      offset += length;
    }
  }
  const str = [];
  while (offset + 8 <= bytes.length && str.length < 6) {
    const length = view.getInt32(offset, false);
    if (length < 0 || length > 128 || offset + 4 + length > bytes.length) break;
    offset += 4;
    const chunk = bytes.subarray(offset, offset + length);
    let printable = chunk.length > 0;
    for (let i = 0; i < chunk.length; i++) {
      if (chunk[i] < 0x20 || chunk[i] > 0x7e) {
        printable = false;
        break;
      }
    }
    str.push(printable ? String.fromCharCode.apply(null, chunk) : hex(chunk));
    offset += length;
  }
  result.strings = str;
  return result;
}

let captured = {};

function flush() {
  try {
    const file = new File(OUT, 'wb');
    file.write(JSON.stringify(captured, null, 2));
    file.close();
    note('login-live.json written');
  } catch (error) {
    note('write failed: ' + error);
  }
}

const lib = Process.getModuleByName('libg.so');

Interceptor.attach(lib.base.add(RVA_ENCODE), {
  onEnter(args) {
    // args живут только в onEnter: сохраняем указатель на объект сообщения,
    // тело читаем после возврата, когда ByteStream уже дописан.
    this.selfPtr = args[0];
  },
  onLeave() {
    try {
      const self = this.selfPtr;
      const stream = self.add(8).readPointer();
      const buf = stream.add(0x38).readPointer();
      const size = stream.add(0x28).readU32();
      const pos = stream.add(0x14).readU32();
      const length = Math.max(size, pos);
      if (length === 0 || length > 4096) return;
      const bytes = safeRead(buf, length);
      if (!bytes) return;
      captured.bodyHex = hex(bytes);
      Object.assign(captured, parseLoginBody(bytes));
      captured.bodyLength = bytes.length;
      note('login body ' + bytes.length + ' B token=' + (captured.passToken ? 'yes' : 'none'));
      flush();
    } catch (error) {}
  },
});

Interceptor.attach(lib.base.add(RVA_RECV), {
  onEnter(args) {
    try {
      const conn = args[0];
      const csk = safeRead(conn.add(0x208), 32);
      if (!csk) return;
      captured.cskHex = hex(csk);
      const key = safeRead(conn.add(0x1e8), 64);
      if (key) captured.keyHex = hex(key);
      const nonce = safeRead(conn.add(0x1b8), 24);
      if (nonce) captured.sessionNonceHex = hex(nonce);
      if (captured.passToken) flush();
    } catch (error) {}
  },
});

note('v70 login capture armed');
