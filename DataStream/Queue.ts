// Буфер входящих байтов сокета: накопление, чтение, освобождение прочитанного.
class Queue {
  private _data: Buffer;

  constructor() {
    this._data = Buffer.alloc(0);
  }

  add(buffer: Buffer): void {
    this._data = Buffer.concat([this._data, buffer]);
  }

  get(): Buffer {
    return this._data;
  }

  size(): number {
    return this._data.length;
  }

  release(size: number): void {
    this._data = this._data.slice(size);
  }

  reset(): void {
    this._data = Buffer.alloc(0);
  }
}

export = Queue;
