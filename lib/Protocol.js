const { AppError } = require('./Errors');
const ByteStream = require('../DataStream/ByteStream');
const Tag = require('../utils/TagCodec');
const TeamCode = require('../utils/TeamCode');
const Club = require('../utils/ClubProtocol');

const roles = { member: 1, president: 2, senior: 3, vice: 4 };
function integer(value, name, min = 0, max = 0x7fffffff) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new AppError('INVALID_ARGUMENT', `${name}: требуется число ${min}–${max}`);
  return n;
}
function text(value, name, maximum = 500, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || Buffer.byteLength(value) > maximum) {
    throw new AppError('INVALID_ARGUMENT', `${name}: требуется текст до ${maximum} байт`);
  }
  return value;
}
function reference(stream, value, expectedClass) {
  if (value == null || value === 0) return stream.writeVInt(0);
  const parts = typeof value === 'object' ? [value.class, value.index] : String(value).split(':');
  if (parts.length === 1) parts.unshift(expectedClass);
  const cls = integer(parts[0], 'класс', 1, 100);
  if (expectedClass && cls !== expectedClass)
    throw new AppError('INVALID_ARGUMENT', `Ожидается DataReference класса ${expectedClass}`);
  stream.writeDataReference(cls, integer(parts[1], 'индекс'));
}
// 14375 несёт числовой id бойца, а не DataReference. В TeamData (24124) боец участника
// приходит как DataReference класса 16 с индексом каталога data/brawlers.json — живая
// проба 21.11.2026: у нового гостя в лобби {class:16,index:0} (ShotgunGirl/Shelly).
// Числовой id на проводе = 16000000 + index: так персонажи пронумерованы в каталоге
// клиента (encode 0xf35ba8 берёт id из LogicData-записи, 0xe037a0; см.
// docs/native/team-brawler-native.txt). Число НЕ подтверждено ответом сервера — сервер
// 14375 не применяет (docs/REQUESTS.md), поэтому это реконструкция по каталогу, а не
// наблюдение на проводе.
const BRAWLER_CLASS = 16;
const BRAWLER_ID_BASE = 16000000;
// CLI args arrive as strings ("--flag false"); treat those as false, not truthy.
function flagValue(value) {
  if (typeof value === 'string') return !['false', '0', 'no', 'off', ''].includes(value.trim().toLowerCase());
  return !!value;
}
const brawlerCatalog = require('../data/brawlers.json');
function brawlerIndex(value) {
  const text = String(value ?? '').trim();
  if (!text) throw new AppError('INVALID_ARGUMENT', 'brawler: нужен id 16000005, ссылка 16:5 или имя бойца');
  const ref = new RegExp(`^${BRAWLER_CLASS}:(\\d+)$`).exec(text);
  if (ref) return integer(ref[1], 'индекс бойца');
  if (!/^\d+$/.test(text)) {
    const name = text.toLowerCase();
    const found = brawlerCatalog.find((b) => b.name.toLowerCase() === name);
    if (found) return found.index;
    const similar = brawlerCatalog.filter((b) => b.name.toLowerCase().includes(name)).map((b) => b.name);
    throw new AppError(
      'INVALID_ARGUMENT',
      `Неизвестный боец ${JSON.stringify(text)}` +
        (similar.length ? `; похожие: ${similar.slice(0, 5).join(', ')}` : '; список: data/brawlers.json'),
    );
  }
  const number = integer(text, 'brawler', 1);
  return number >= BRAWLER_ID_BASE ? number - BRAWLER_ID_BASE : number;
}
function brawlerNumber(value) {
  return BRAWLER_ID_BASE + brawlerIndex(value);
}
function readReference(s) {
  const cls = s.readVInt();
  return cls ? { class: cls, index: s.readVInt() } : null;
}
function target(value) {
  if (value && typeof value === 'object' && Number.isInteger(value.hi) && Number.isInteger(value.lo))
    return { hi: value.hi, lo: value.lo };
  if (!value) throw new AppError('INVALID_ARGUMENT', 'Нужен тег #...');
  const id = Tag.tagToLogicLong(value);
  return { hi: id.hi, lo: id.lo };
}
function encodeBody(command, args = {}) {
  const s = new ByteStream();
  const long = (value) => {
    const id = target(value);
    s.writeLong(id.hi, id.lo);
  };
  // EndClientTurn 14102 v9 (libg v70.877: encode 0x107276c, decode 0x107283c,
  // type getter 0x10730a0, version 9): bool(false), VInt tick, VInt count=1,
  // VInt commandId, 4 x VInt base(0), body..., nullable trailing byte array.
  // 525/560/520 share this envelope; the inner command ids are the type getters
  // 0xee2de8 (0x20d), 0xeda6e0 (0x230) and 0xed8c6c (0x208).
  const endTurn = (commandId, writeBody) => {
    s.writeBoolean(false);
    s.writeVInt(integer(args.tick ?? 1, 'tick'));
    s.writeVInt(1);
    s.writeVInt(commandId);
    for (let i = 0; i < 4; i++) s.writeVInt(0);
    writeBody(s);
    s.writeOptionalByteArray(null);
    return { id: 14102, payload: s.getBytes() };
  };
  let id;
  switch (command) {
    case 'account-region':
    case 'set-region':
      id = 12998;
      // 12998 несёт только DataReference класса 14: VInt класс + VInt индекс.
      if (!args.region)
        throw new AppError('INVALID_ARGUMENT', `${command}: нужен регион {class:14,index} или "14:N"`);
      reference(s, args.region, 14);
      break;
    case 'friend':
      id = 10502;
      long(args.tag);
      s.writeInt(integer(args.reason ?? 0, 'reason'));
      s.writeInt(integer(args.reasonDetails ?? 0, 'reason-details'));
      break;
    case 'friends':
      id = 10504;
      break;
    case 'accept-friend':
      id = 10501;
      long(args.tag);
      break;
    case 'remove-friend':
      id = 10506;
      long(args.tag);
      break;
    case 'team-request':
      id = 14881;
      long(args.tag);
      {
        const t = TeamCode.decode(args.code);
        s.writeLong(t.hi, t.lo);
      }
      break;
    case 'team-cancel-request':
      id = 14880;
      break;
    case 'team-request-answer':
      id = 14882;
      long(args.tag);
      s.writeBoolean(!!args.accept);
      s.writeBoolean(!!args.spectator);
      break;
    case 'buy-brawler':
      // 560 LogicPurchaseBrawlerCommand: DataReference(16, index) внутри 14102 v9.
      return endTurn(560, (b) => {
        b.writeVInt(BRAWLER_CLASS);
        b.writeVInt(brawlerIndex(args.brawler));
      });
    case 'level-up-brawler':
      // 520 LogicLevelUpCommand: DataReference(16, index) + bool (bit-packed), внутри 14102 v9.
      return endTurn(520, (b) => {
        b.writeVInt(BRAWLER_CLASS);
        b.writeVInt(brawlerIndex(args.brawler));
        b.writeBoolean(flagValue(args.flag));
      });
    case 'equip-brawler':
    case 'select-brawler':
      // 525 LogicSelectCharacterCommand: DataReference(16, index) + int8 loadout/slot.
      // Actions.equip-brawler wraps this with leave-room → 525 → join-room; direct
      // encode is also what `--dry-run` prints.
      return endTurn(525, (b) => {
        b.writeVInt(BRAWLER_CLASS);
        b.writeVInt(brawlerIndex(args.brawler));
        b.writeByte(integer(args.loadout ?? 0, 'loadout', 0, 255));
      });
    case 'team-brawler':
      // 14375: int32 слот участника + int32 числовой id бойца.
      // Источник: libg encode 0xf35ba8 / decode 0xf35bdc / getter 0xf35c14 (0x3827),
      // writer 0x5b7334 (writeInt32, big-endian), отправитель 0x9c3864.
      id = 14375;
      s.writeInt(integer(args.slot ?? 0, 'slot', 0, 2));
      s.writeInt(brawlerNumber(args.brawler));
      break;
    case 'team-answer':
      id = 14368;
      s.writeVInt(integer(args.response ?? (args.accept ? 1 : 0), 'response', 0, 10));
      s.writeVInt(integer(args.extra ?? 0, 'extra'));
      break;
    case 'invite-answer':
      id = 14479;
      s.writeVInt(args.accept ? 1 : 2);
      {
        const room = args.team || (args.code ? TeamCode.decode(args.code) : null);
        if (!room) throw new AppError('INVALID_ARGUMENT', 'Ответ на приглашение требует ID команды или --code');
        long(room);
      }
      s.writeBoolean(!!args.spectator);
      break;
    case 'team-cancel-invite':
      id = 14367;
      long(args.tag);
      break;
    case 'top':
      id = 14403;
      s.writeBoolean(!!args.local);
      s.writeVInt(integer(args.type ?? 0, 'type'));
      reference(s, args.brawler ?? '16:0', 16);
      s.writeVInt(integer(args.extra ?? 0, 'extra'));
      break;
    case 'spectate':
      // v70.877 libg decoder 0x108f460 / encoder 0x108f420: LogicLong targetId,
      // Boolean brawlTv, then a nullable byte array (max 36 bytes, int32 length -1 = null).
      // Brawl TV callsite 0x82005c passes null; ordinary spectate callsites 0x933438/0x933568
      // pass an optional blob. Without the trailing int32 the server rejects the packet.
      id = 14104;
      long(args.tag);
      s.writeBoolean(!!(args.brawlTv ?? args.afterDeath));
      s.writeOptionalByteArray(args.spectateData ? Buffer.from(String(args.spectateData), 'hex') : null);
      break;
    case 'brawl-tv':
      id = 14104;
      long(args.tag);
      s.writeBoolean(true);
      s.writeOptionalByteArray(args.spectateData ? Buffer.from(String(args.spectateData), 'hex') : null);
      break;
    case 'brawl-tv-channels':
      id = 14700;
      s.writeVInt(-1);
      s.writeBoolean(true);
      break;
    case 'brawl-tv-next':
      id = 14701;
      s.writeVInt(integer(args.channel, 'channel'));
      s.writeVInt(integer(args.previous ?? -1, 'previous', -1));
      break;
    case 'stop-spectate':
      id = 14107;
      break;
    case 'cancel-matchmake':
      id = 14106;
      break;
    case 'create-club': {
      let regionRef = null;
      if (args.region !== undefined && args.region !== null && args.region !== '') {
        const catalog = require('../data/regions.json');
        const raw = String(args.region).trim();
        const upper = raw.toUpperCase();
        const found =
          catalog.find((r) => r.Name === upper) ||
          catalog.find((r) => r.reference === raw) ||
          catalog.find((r) => String(r.index) === raw) ||
          catalog.find((r) => String(r.DisplayName || '').toLowerCase() === raw.toLowerCase());
        if (!found) throw new AppError('INVALID_ARGUMENT', `Неизвестный регион ${JSON.stringify(raw)}`);
        regionRef = { class: 14, index: found.index };
      }
      return { id: 14301, payload: Club.create(text(args.clubName, 'club-name', 60), regionRef) };
    }
    case 'join-club':
      return { id: 14305, payload: Club.join(target(args.clubTag)) };
    case 'club-info':
      return { id: 14302, payload: Club.info(target(args.clubTag)) };
    case 'club-recommendations':
      id = 14303;
      s.writeVInt(0);
      break;
    case 'club-stream':
      throw new AppError('INVALID_ARGUMENT', 'Лента приходит в 24311 при входе; используйте Actions/CLI club-stream');
    case 'leave-club':
      id = 14308;
      s.writeBoolean(false);
      break;
    case 'club-chat':
      id = 14315;
      s.writeRequiredString(text(args.text, 'text'));
      break;
    case 'club-role':
      id = 14306;
      long(args.tag);
      s.writeVInt(integer(roles[args.role] ?? args.role, 'role', 1, 4));
      break;
    case 'club-kick':
      id = 14307;
      long(args.tag);
      s.writeRequiredString(text(args.text ?? '', 'text', 500, true));
      break;
    case 'club-invite':
      id = 14322;
      long(args.tag);
      break;
    case 'club-request':
      id = 14317;
      long(args.clubTag);
      s.writeRequiredString(text(args.text, 'text', 500));
      break;
    case 'club-answer':
      id = 14321;
      if (!args.entryId) throw new AppError('INVALID_ARGUMENT', 'Ответ требует ID записи заявки из ленты клуба');
      long(args.entryId);
      s.writeBoolean(!!args.accept);
      break;
    case 'club-settings':
      id = 14316;
      if (!args.settings) throw new AppError('INVALID_ARGUMENT', 'Сначала нужно получить текущие настройки клуба');
      s.writeRequiredString(text(args.settings.description ?? '', 'description', 1000, true));
      reference(s, args.settings.badge, 8);
      reference(s, args.settings.region, 14);
      s.writeVInt(integer(args.settings.type, 'club-type', 1, 3));
      s.writeVInt(integer(args.settings.requiredTrophies, 'required-trophies', 0, 1000000));
      s.writeBoolean(!!args.settings.familyFriendly);
      break;
    case 'create-room':
      id = 12541;
      s.writeLong(0, 0);
      s.writeVInt(integer(args.type ?? 0, 'type', 0, 10));
      s.writeVInt(-1);
      s.writeVInt(-1);
      break;
    case 'join-room': {
      id = 14358;
      const t = TeamCode.decode(args.code);
      s.writeVInt(t.hi);
      s.writeVInt(t.lo);
      s.writeVInt(1);
      break;
    }
    case 'leave-room':
      id = 14353;
      break;
    case 'chat':
      id = 14049;
      s.writeRequiredString(text(args.text, 'text'));
      break;
    case 'ready':
    case 'unready':
      id = 14355;
      s.writeBoolean(command === 'ready');
      break;
    case 'team-event':
      id = 14362;
      s.writeVInt(integer(args.event, 'event'));
      s.writeVInt(integer(args.slot ?? 0, 'slot'));
      s.writeVInt(integer(args.modifier ?? 0, 'modifier', -1));
      // v70.877: после трёх VInt идут bool и VInt (libg.so 70.877: энкодер 0x1059e90,
      // декодер 0x1059ee8, конструктор 0x1059f58 ставит flag=false и extra=-1).
      // Без этих двух полей сервер рвёт TCP на 14362.
      s.writeBoolean(flagValue(args.flag));
      s.writeVInt(integer(args.extra ?? -1, 'extra', -1));
      break;
    case 'team-location': {
      id = 14363;
      reference(s, args.location, 15);
      const modifiers = args.modifiers ?? [];
      if (!Array.isArray(modifiers) || modifiers.length > 32)
        throw new AppError('INVALID_ARGUMENT', 'modifiers: максимум 32');
      s.writeVInt(modifiers.length);
      for (const value of modifiers) s.writeVInt(integer(value, 'modifier'));
      break;
    }
    case 'team-kick':
      id = 14352;
      {
        const t = target(args.tag);
        s.writeVInt(t.hi);
        s.writeVInt(t.lo);
      }
      break;
    case 'team-advertise':
      id = 14360;
      s.writeVInt(integer(args.type ?? 0, 'type'));
      break;
    case 'team-status':
      id = 14361;
      s.writeVInt(integer(args.status, 'status', 0, 10));
      break;
    case 'team-invite':
      id = 14365;
      {
        const t = target(args.tag);
        s.writeVInt(t.hi);
        s.writeVInt(t.lo);
      }
      s.writeVInt(integer(args.slot ?? 0, 'slot'));
      s.writeVInt(integer(args.type ?? 0, 'type'));
      s.writeBoolean(!!args.spectator);
      break;
    case 'team-bot':
      id = 14373;
      s.writeInt(integer(args.slot, 'slot', 0, 9));
      s.writeBoolean(!!args.disabled);
      break;
    case 'practice':
      id = 14356;
      break;
    case 'player-status':
      id = 14366;
      s.writeVInt(integer(args.status, 'status', 0, 10));
      s.writeVInt(integer(args.extra ?? 0, 'extra'));
      break;
    default:
      throw new AppError('INVALID_ARGUMENT', `Неизвестная команда: ${command}`);
  }
  return { id, payload: s.getBytes() };
}
function encode(command, args) {
  const message = encodeBody(command, args);
  message.version = require('../docs/protocol-evidence.json')[message.id]?.version || 0;
  return message;
}
module.exports = { encode, target, readReference, reference, integer, text, roles, brawlerNumber, brawlerIndex };
