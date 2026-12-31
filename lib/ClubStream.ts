// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const S = require('../DataStream/ByteStream');
const P = require('./Protocol');
const Tag = require('../utils/TagCodec');
const vintLong = (s) => ({ hi: s.readVInt() >>> 0, lo: s.readVInt() >>> 0 });
function display(s) {
  return {
    name: s.readString(),
    fields: Array.from({ length: 4 }, () => s.readVInt()),
    flag: s.readBoolean(),
    extra: [s.readVInt(), s.readVInt()],
  };
}
function list(s, name) {
  const n = s.readVInt();
  if (n < -1 || n > 1000) throw new Error(`Неверный размер списка ${name}`);
  return Math.max(0, n);
}
// Запись ленты типа 9 (v70): две LogicLong, 7 VInt, список вложенных записей
// (по 0x110 байт у нативного декодера libg 0x10622ac), три boolean-опции и VInt.
function type9(s) {
  const value = {
    first: s.readLong(),
    second: s.readLong(),
    fields: Array.from({ length: 7 }, () => s.readVInt()),
  };
  value.items = Array.from({ length: list(s, 'type9') }, () => {
    const item = {
      index: s.readVInt(),
      player: s.readLong(),
      field: s.readVInt(),
      flag: s.readBoolean(),
    };
    item.references = Array.from({ length: list(s, 'type9.references') }, () => ({
      reference: P.readReference(s),
      fields: [s.readVInt(), s.readVInt(), s.readVInt()],
    }));
    item.referenceList = Array.from({ length: list(s, 'type9.referenceList') }, () => P.readReference(s));
    item.value = s.readVInt();
    item.display = {
      text: s.readString(),
      fields: Array.from({ length: 4 }, () => s.readVInt()),
      flag: s.readBoolean(),
      extra: [s.readVInt(), s.readVInt()],
    };
    item.playerLong = s.readBoolean() ? s.readLong() : null;
    item.references3 = Array.from({ length: 3 }, () => P.readReference(s));
    item.values = Array.from({ length: list(s, 'type9.values') }, () => s.readVInt());
    item.tailFields = Array.from({ length: 7 }, () => s.readVInt());
    item.references9 = Array.from({ length: 9 }, () => P.readReference(s));
    return item;
  });
  value.flag = s.readBoolean();
  value.optional1 = s.readBoolean() ? [s.readVInt(), s.readVInt()] : null;
  value.optional2 = s.readBoolean() ? [s.readVInt(), s.readVInt()] : null;
  value.extra = s.readVInt();
  return value;
}
function entry(s) {
  const type = s.readVInt();
  const value = {
    type,
    entryId: vintLong(s),
    player: vintLong(s),
    name: s.readString(),
    role: s.readVInt(),
    age: s.readVInt(),
    flag: s.readBoolean(),
  };
  value.player.tag = Tag.logicLongToTag(value.player.hi, value.player.lo);
  if (type === 2) {
    value.text = s.readString();
    value.pinned = s.readBoolean();
  } else if (type === 3) {
    value.text = s.readString();
    value.responderName = s.readString();
    value.state = s.readVInt();
    value.display = display(s);
  } else if (type === 4) {
    value.event = s.readVInt();
    value.argument = s.readVInt();
    if (s.readBoolean()) {
      value.target = vintLong(s);
      value.targetName = s.readString();
    }
    value.targetRole = s.readVInt();
    value.extra = (s.readByte() << 8) | s.readByte();
  } else if (type === 6) value.reference = P.readReference(s);
  else if (type === 8) {
    value.reference = P.readReference(s);
    if (s.readBoolean()) value.team = s.readLong();
    value.text = s.readString();
    value.fields = [s.readVInt(), s.readVInt()];
  } else if (type === 9) Object.assign(value, type9(s));
  else throw new Error(`Неподдерживаемая запись ленты типа ${type}`);
  return value;
}
function decode(type, bytes) {
  const s = new S();
  s.set(bytes);
  const n = type === 24312 ? 1 : s.readVInt();
  if (n < -1 || n > 1000) throw new Error('Неверный размер ленты клуба');
  const entries = Array.from({ length: Math.max(0, n) }, () => entry(s));
  if (s.remaining()) throw new Error(`Лишние байты ленты: ${s.remaining()}`);
  return { entries, complete: true };
}
module.exports = { decode, entry };
