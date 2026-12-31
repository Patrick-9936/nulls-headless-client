// Бинарный поток протокола Brawl Stars: VInt, int32/uint32, строки, bool-биты.
// API и семантика полностью совпадают с оригинальным DataStream/ByteStream.js.
class ByteStream {
  payload: Uint8Array;
  offset: number;
  booleanBit: number;

  constructor(size = 0) {
    this.payload = new Uint8Array(size || 0);
    this.offset = 0;
    this.booleanBit = 0;
  }

  set(obj: number | ArrayLike<number> | null | undefined): void {
    if (typeof obj === 'number') this.payload = new Uint8Array(obj);
    else this.payload = new Uint8Array(obj || []);
    this.offset = 0;
    this.booleanBit = 0;
  }

  remaining(): number {
    return this.payload.length - this.offset;
  }

  ensure(extra = 1): void {
    if (this.offset + extra <= this.payload.length) return;
    const next = new Uint8Array(Math.max(this.payload.length * 2 || 64, this.offset + extra));
    next.set(this.payload);
    this.payload = next;
  }

  write(v: number): void {
    this.booleanBit = 0;
    this.ensure(1);
    this.payload[this.offset++] = v & 0xff;
  }

  read(): number {
    this.booleanBit = 0;
    if (this.offset >= this.payload.length) throw new Error('ByteStream EOF');
    return this.payload[this.offset++];
  }

  writeByte(v: number): void {
    this.write(v);
  }

  writeBoolean(v: unknown): void {
    if (!this.booleanBit) this.write(0);
    if (v) this.payload[this.offset - 1] |= 1 << this.booleanBit;
    this.booleanBit = (this.booleanBit + 1) & 7;
  }

  writeInt(v: number): void {
    v = Number(v) >>> 0;
    this.ensure(4);
    this.write(v >>> 24);
    this.write(v >>> 16);
    this.write(v >>> 8);
    this.write(v);
  }

  writeUInt32(v: number): void {
    this.writeInt(v);
  }

  writeLong(hi: number, lo: number): void {
    this.writeInt(hi);
    this.writeInt(lo);
  }

  // Legacy strings encode null, undefined and empty as -1.
  writeString(v: unknown): void {
    if (v === undefined || v === null || v === '') return this.writeInt(0xffffffff);
    const b = Buffer.from(String(v));
    this.writeInt(b.length);
    for (const x of b) this.write(x);
  }

  // Modern strings encode empty as 0 and null as -1.
  writeRequiredString(v: unknown = ''): void {
    const b = Buffer.from(String(v));
    this.writeInt(b.length);
    for (const x of b) this.write(x);
  }

  writeOptionalString(v: unknown): void {
    if (v === undefined || v === null) return this.writeInt(0xffffffff);
    return this.writeRequiredString(v);
  }

  writeByteArray(v: Buffer | Uint8Array | number[] | null | undefined): void {
    const b = Buffer.from(v || []);
    this.writeInt(b.length);
    for (const x of b) this.write(x);
  }

  writeOptionalByteArray(v: Buffer | Uint8Array | number[] | null | undefined): void {
    if (v === undefined || v === null) return this.writeInt(0xffffffff);
    this.writeByteArray(v);
  }

  writeVInt(a1: number): void {
    a1 |= 0;
    let v1 = ((a1 >> 25) & 0x40) | (a1 & 0x3f);
    let v2 = (a1 ^ (a1 >> 31)) >> 6;
    a1 >>= 6;
    if (v2 === 0) return this.writeByte(v1);
    this.writeByte(v1 | 0x80);
    v2 >>= 7;
    let v3 = v2 > 0 ? 0x80 : 0;
    this.writeByte((a1 & 0x7f) | v3);
    a1 >>= 7;
    while (v2 !== 0) {
      v2 >>= 7;
      v3 = v2 > 0 ? 0x80 : 0;
      this.writeByte((a1 & 0x7f) | v3);
      a1 >>= 7;
    }
  }

  writeDataReference(a1: number, a2: number): void {
    this.writeVInt(a1);
    if (a1 !== 0) this.writeVInt(a2);
  }

  readInt(): number {
    return (this.read() << 24) | (this.read() << 16) | (this.read() << 8) | this.read() | 0;
  }

  readUInt32(): number {
    return this.readInt() >>> 0;
  }

  readLong(): { hi: number; lo: number } {
    return { hi: this.readUInt32(), lo: this.readUInt32() };
  }

  readByte(): number {
    return this.read();
  }

  readBytes(size: number): Uint8Array {
    this.booleanBit = 0;
    if (size < 0 || size > this.remaining()) throw new Error(`Invalid byte length ${size}`);
    const out = this.payload.slice(this.offset, this.offset + size);
    this.offset += size;
    return out;
  }

  readBoolean(): boolean {
    if (!this.booleanBit) this.read();
    const value = !!(this.payload[this.offset - 1] & (1 << this.booleanBit));
    this.booleanBit = (this.booleanBit + 1) & 7;
    return value;
  }

  readVInt(): number {
    let b = this.read(),
      result = b & 63,
      shift = 6;
    const negative = !!(b & 64);
    while (b & 128) {
      if (shift >= 32) throw new Error('Invalid VInt');
      b = this.read();
      result |= (b & 127) << shift;
      shift += 7;
    }
    if (negative && shift < 32) result |= -1 << shift;
    return result | 0;
  }

  readString(): string {
    const len = this.readUInt32();
    if (len === 0xffffffff) return '';
    if (len > this.remaining()) throw new Error(`Invalid string length ${len}`);
    return Buffer.from(this.readBytes(len)).toString();
  }

  readOptionalString(): string | null {
    const len = this.readUInt32();
    if (len === 0xffffffff) return null;
    if (len > this.remaining()) throw new Error(`Invalid string length ${len}`);
    return Buffer.from(this.readBytes(len)).toString();
  }

  readByteArray(): Buffer {
    const len = this.readUInt32();
    if (len > this.remaining()) throw new Error(`Invalid byte array length ${len}`);
    return Buffer.from(this.readBytes(len));
  }

  getBytes(): Buffer {
    return Buffer.from(this.payload.slice(0, this.offset));
  }
}

export = ByteStream;
