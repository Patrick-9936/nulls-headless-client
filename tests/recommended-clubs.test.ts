// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const ByteStream = require('../DataStream/ByteStream'),
  Decode = require('../lib/Decode');
const Protocol = require('../lib/Protocol'),
  Actions = require('../lib/Actions'),
  Client = require('../lib/Client'),
  Tag = require('../utils/TagCodec'),
  AccountLanguage = require('../lib/AccountLanguage'),
  ClubContext = require('../lib/ClubContext');
function response() {
  const s = new ByteStream();
  s.writeVInt(2);
  for (const [lo, name] of [
    [48607939, 'КочБратаны'],
    [48607940, 'Другой клуб'],
  ]) {
    s.writeLong(0, lo);
    s.writeString(name);
    s.writeDataReference(8, 1);
    for (const n of [1, 12, 30000, 1000]) s.writeVInt(n);
    s.writeDataReference(14, 125);
    s.writeString('KZ');
    s.writeVInt(0);
    s.writeVInt(0);
    s.writeBoolean(true);
    s.writeVInt(0);
    s.writeVInt(1);
    s.writeVInt(2);
    s.writeVInt(3);
    s.writeVInt(0);
  }
  return s.getBytes();
}
test('recommendations use 14303 v9 with the native default selector and preserve complete server club records in order', () => {
  const packet = Protocol.encode('club-recommendations');
  assert.equal(packet.id, 14303);
  assert.equal(packet.version, 9);
  assert.equal(packet.payload.toString('hex'), '00');
  const clubs = Decode.recommendedClubs(response());
  assert.deepEqual(
    clubs.map((c) => c.name),
    ['КочБратаны', 'Другой клуб'],
  );
  assert.equal(clubs[0].tag, require('../utils/TagCodec').logicLongToTag(0, 48607939));
  assert.equal(clubs[0].memberCount, 12);
  assert.equal(clubs[0].requiredTrophies, 1000);
  assert.deepEqual(clubs[0].region, { class: 14, index: 125 });
  assert.deepEqual(clubs[0].seasonFields, [2, 3]);
  assert.equal(clubs[0].familyFriendly, true);
  assert.deepEqual(Decode.recommendedClubs(Buffer.from([0])), []);
  assert.deepEqual(Decode.recommendedClubs(Buffer.from([0x7f])), []);
});
test('recommendations reject incomplete records, invalid counts and unknown tails', () => {
  const payload = response();
  for (let i = 0; i < payload.length; i++) assert.throws(() => Decode.recommendedClubs(payload.subarray(0, i)));
  assert.throws(() => Decode.recommendedClubs(Buffer.concat([payload, Buffer.from([0])])), /Лишние данные/);
  for (const n of [-2, 1001]) {
    const s = new ByteStream();
    s.writeVInt(n);
    assert.throws(() => Decode.recommendedClubs(s.getBytes()), /размер списка/);
  }
});
test('fresh 24304 confirms recommendations; malformed reply, refusal and disconnect fail the action', async () => {
  const client = new Client({ root: path.resolve(__dirname, '..') });
  client.state = 'online';
  const warnings = [];
  client.on('warning', (e) => warnings.push(e));
  client.messaging = {
    send(id) {
      assert.equal(id, 14303);
      client._packet(24304, response());
    },
  };
  const result = await Actions.execute(client, 'club-recommendations');
  assert.equal(result.confirmed, true);
  assert.equal(result.source, 'server-recommendations');
  assert.equal(result.response, 24304);
  assert.deepEqual(client.recommendedClubs, result.clubs);
  client.messaging.send = () => client._packet(24304, Buffer.from([1]));
  await assert.rejects(Actions.execute(client, 'club-recommendations'), /EOF/);
  client.messaging.send = () => client._packet(24332, Buffer.from([1]));
  await assert.rejects(Actions.execute(client, 'club-recommendations'), /отклонил/);
  client.messaging.send = () => {
    for (const item of [...client.pending]) item.reject(new Error('Соединение прервано'));
  };
  await assert.rejects(Actions.execute(client, 'club-recommendations'), /прервано/);
  assert.equal(client.pending.size, 0);
  assert.equal(warnings.length, 1);
});

test('captured 24304 decodes all 50 recommended clubs without losing server order', () => {
  const clubs = Decode.recommendedClubs(fs.readFileSync(path.join(__dirname, 'fixtures/recommended-clubs.bin')));
  assert.equal(clubs.length, 50);
  assert.equal(clubs[0].tag, '#GPYJ2R998');
  assert.equal(clubs.at(-1).tag, '#GLVR99Q98');
  assert.equal(clubs[0].name, 'Став. и Мат. Вз');
  assert.equal(clubs[0].memberCount, 13);
  assert.equal(clubs[0].trophies, 911150);
  assert.equal(clubs[0].requiredTrophies, 0);
  assert.equal(clubs[0].type, 1);
  assert.deepEqual(clubs[0].badge, { class: 8, index: 18 });
  assert.equal(clubs[0].region, null);
  assert.equal(clubs.at(-1).name, 'Need For Speed');
  assert.equal(clubs.at(-1).memberCount, 11);
  assert.equal(clubs.at(-1).trophies, 2290079);
  assert.ok(clubs.every((c) => c.complete && c.tag && typeof c.name === 'string'));
});

test('club-info uses the v70.877 request version 11 and decodes the real club behind a recommendation', () => {
  const target = '#GLVU80P28';
  const packet = Protocol.encode('club-info', { clubTag: target });
  assert.equal(packet.id, 14302);
  assert.equal(packet.version, 11);
  const s = Decode.stream(packet.payload);
  const targetId = s.readLong();
  assert.equal(require('../utils/TagCodec').logicLongToTag(targetId.hi, targetId.lo), target);
  assert.equal(s.readBoolean(), false);
  assert.equal(s.remaining(), 0);
  const live = fs.readFileSync(path.join(__dirname, 'fixtures/recommended-clubs.bin'));
  const listed = Decode.recommendedClubs(live).find((c) => c.tag === target);
  assert.equal(listed.type, 1); // 24304 в v70.877 не отдаёт настоящий join-тип
  const info = Decode.club(24301, fs.readFileSync(path.join(__dirname, 'fixtures/club-info-v70-live.bin')));
  assert.equal(info.tag, target);
  assert.equal(info.name, 'onyстalllеnный');
  assert.equal(info.type, 2);
  assert.equal(info.memberCount, 1);
  assert.equal(info.requiredTrophies, 0);
  assert.equal(info.secondaryName, 'RU');
  assert.equal(info.description, 'anлack');
  assert.equal(info.members.length, 1);
  assert.equal(info.members[0].role, 2);
});

test('join-club treats club response 24333 as an immediate server refusal', async () => {
  const client = new Client({ root: path.resolve(__dirname, '..') });
  client.state = 'online';
  client.messaging = {
    send(id) {
      assert.equal(id, 14305);
      client._packet(24333, Buffer.from('2b00', 'hex'));
    },
  };
  await assert.rejects(
    () => Actions.execute(client, 'join-club', { clubTag: '#GLVU80P28' }),
    (error) => {
      assert.match(error.message, /ответ клуба 43/);
      assert.equal(error.kind, 'server');
      assert.equal(error.details.serverCode, 43);
      assert.equal(error.details.clubCode, 43);
      return true;
    },
  );
  assert.equal(client.pending.size, 0);
});

function recommendedPayload(clubs) {
  const s = new ByteStream();
  s.writeVInt(clubs.length);
  for (const club of clubs) {
    s.writeLong(0, club.lo);
    s.writeString(club.name);
    s.writeDataReference(8, club.badge ?? 1);
    for (const n of [1, club.memberCount ?? 5, club.trophies ?? 1000, club.requiredTrophies ?? 0]) s.writeVInt(n);
    s.writeDataReference(14, club.regionIndex ?? 0);
    s.writeString(club.secondaryName || '');
    s.writeVInt(0);
    s.writeVInt(0);
    s.writeBoolean(false);
    s.writeVInt(0);
    s.writeVInt(0);
    s.writeVInt(0);
  }
  return s.getBytes();
}
function clubInfoPayload(club) {
  const s = new ByteStream();
  s.writeBoolean(true);
  s.writeLong(0, club.lo);
  s.writeString(club.name);
  s.writeDataReference(8, 1);
  for (const n of [club.type ?? 1, club.memberCount ?? 5, club.trophies ?? 1000, club.requiredTrophies ?? 0])
    s.writeVInt(n);
  s.writeDataReference(0, 0);
  s.writeString(club.secondaryName || '');
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeBoolean(false);
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeVInt(0);
  s.writeString(club.description || '');
  s.writeVInt(0);
  return s.getBytes();
}
function filterFixture({ clubs, infos, account = { hi: 0, lo: 1, name: 'Bot', country: 'TR', lang: 'tr' }, language = 'tr', root } = {}) {
  const requests = [];
  const client = {
    root,
    state: 'online',
    account: { ...account },
    homeRegion: account.country ? { country: account.country, host: 'nulls.gg' } : null,
    language,
    config: { preferredLanguage: language },
    async request(command, args, options: Record<string, any> = {}) {
      requests.push({ command, args });
      if (command === 'club-recommendations') {
        const payload = recommendedPayload(clubs);
        if (options.check) assert.equal(options.check({ type: 24304, payload }), true);
        return { command, confirmed: true, response: 24304 };
      }
      if (command === 'club-info') {
        const tag = Tag.logicLongToTag(args.clubTag.hi, args.clubTag.lo);
        const info = infos[tag];
        if (!info || info.fail) throw new Error('club-info timeout');
        const payload = clubInfoPayload(info);
        if (options.check) assert.equal(options.check({ type: 24301, payload }), true);
        return { command, confirmed: true, response: 24301 };
      }
      throw new Error(`unexpected ${command}`);
    },
  };
  return { client, requests };
}
const filterClubs = [
  { lo: 1001, name: 'Galatasaray Aslanları', secondaryName: 'TR', description: 'aktif klan', type: 1 },
  { lo: 1002, name: 'Fenerbahce Klubu', secondaryName: 'TR', description: 'sohbet', type: 2 },
  { lo: 1003, name: 'Братаны', secondaryName: 'RU', description: 'русский клуб', type: 1 },
  { lo: 1004, name: 'Достар', secondaryName: 'KZ', description: 'клан', type: 1 },
  { lo: 1005, name: 'Need For Speed', secondaryName: 'TR', description: 'club for speed', type: 1 },
];
const filterInfos = Object.fromEntries(
  filterClubs.map((club) => [Tag.logicLongToTag(0, club.lo), club]),
);

test('account language resolves codes/tags and defaults by country', () => {
  assert.equal(AccountLanguage.resolve('tr').locale, 'tr-TR');
  assert.equal(AccountLanguage.resolve('TR-tr').preferredLanguage, 'tr');
  assert.equal(AccountLanguage.resolve('Türkçe').lang, 'tr');
  assert.equal(AccountLanguage.resolve('kk').locale, 'kk-KZ');
  assert.equal(AccountLanguage.resolve('zz'), null);
  assert.equal(AccountLanguage.fromAccount({ lang: 'tr' }).lang, 'tr');
  assert.equal(AccountLanguage.fromCountry('KZ').lang, 'ru');
  assert.equal(AccountLanguage.fromCountry('TR').lang, 'tr');
  assert.equal(ClubContext.detectTextLanguage('Братаны'), 'ru');
  assert.equal(ClubContext.detectTextLanguage('Galatasaray Aslanları'), 'tr');
  assert.equal(ClubContext.detectTextLanguage('Need For Speed'), 'en');
  assert.equal(ClubContext.detectTextLanguage('Батырлар әлемі'), 'kk');
});

test('club-recommendations filters by account country and language after club-info verification', async () => {
  const { client, requests } = filterFixture({ clubs: filterClubs, infos: filterInfos });
  const result = await Actions.execute(client, 'club-recommendations', { cache: false });
  assert.equal(result.totalBeforeFilter, 5);
  assert.equal(result.country, 'TR');
  assert.equal(result.language, 'tr');
  assert.equal(result.locale, 'tr-TR');
  assert.deepEqual(result.clubs.map((c) => c.lo), [1001, 1002]);
  assert.equal(result.filteredOut, 3);
  assert.equal(result.filteredByRegion, 2);
  assert.equal(result.filteredByLanguage, 1);
  assert.equal(result.verifiedCount, 5);
  assert.equal(result.unknownRegion, 0);
  assert.equal(result.unknownLanguage, 0);
  assert.equal(result.counts.byCountry.TR, 3);
  assert.equal(result.counts.byCountry.RU, 1);
  assert.equal(result.counts.byCountry.KZ, 1);
  assert.equal(result.counts.byLanguage.tr, 2);
  assert.equal(result.counts.byLanguage.en, 1);
  assert.equal(result.counts.byLanguage.ru, 2);
  assert.equal(result.clubs[0].country, 'TR');
  assert.equal(result.clubs[0].language, 'tr');
  assert.equal(result.clubs[0].verified, true);
  assert.equal(result.clubs[0].verifiedType, 1);
  assert.equal(result.clubs[1].verifiedType, 2);
  assert.equal(requests.filter((r) => r.command === 'club-info').length, 5);
  assert.ok(requests.every((r) => r.command !== 'club-recommendations' || r.args.region === undefined));
});

test('club-recommendations supports --region/--country, --lang, --all-regions and --no-verify-region', async () => {
  const { client } = filterFixture({ clubs: filterClubs, infos: filterInfos });
  const tr = await Actions.execute(client, 'club-recommendations', {
    region: 'TR',
    lang: 'tr',
    cache: false,
  });
  assert.deepEqual(tr.clubs.map((c) => c.lo), [1001, 1002]);
  assert.equal(tr.country, 'TR');
  const kz = await Actions.execute(client, 'club-recommendations', { country: '14:125', cache: false });
  assert.equal(kz.country, 'KZ');
  assert.equal(kz.language, 'ru');
  assert.deepEqual(kz.clubs.map((c) => c.lo), [1004]);
  const kk = await Actions.execute(client, 'club-recommendations', {
    region: 'Kazakhstan',
    lang: 'kk',
    cache: false,
  });
  assert.equal(kk.country, 'KZ');
  assert.equal(kk.language, 'kk');
  assert.deepEqual(kk.clubs, []);
  assert.match(kk.note, /--all-regions/);
  const all = await Actions.execute(client, 'club-recommendations', { allRegions: true, cache: false });
  assert.equal(all.clubs.length, 5);
  assert.equal(all.filteredOut, 0);
  assert.equal(all.country, null);
  assert.equal(all.language, null);
  const off = await Actions.execute(client, 'club-recommendations', { verifyRegion: false, cache: false });
  assert.equal(off.clubs.length, 5);
  assert.equal(off.verified, false);
  assert.match(off.warning, /отключена/);
});

test('club-recommendations counts unknown regions and caches verified country/language per tag', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-rec-cache-'));
  try {
    const infos = { ...filterInfos, [Tag.logicLongToTag(0, 1002)]: { ...filterInfos[Tag.logicLongToTag(0, 1002)], fail: true } };
    const { client, requests } = filterFixture({ clubs: filterClubs, infos, root });
    const first = await Actions.execute(client, 'club-recommendations', {});
    assert.equal(first.clubs.length, 1);
    assert.equal(first.clubs[0].lo, 1001);
    assert.equal(first.unknownRegion, 1);
    assert.equal(first.verifiedCount, 4);
    assert.equal(requests.filter((r) => r.command === 'club-info').length, 5);
    assert.equal(fs.existsSync(path.join(root, '.runtime/club-regions.json')), true);
    const before = requests.filter((r) => r.command === 'club-info').length;
    const second = await Actions.execute(client, 'club-recommendations', {});
    assert.deepEqual(second.clubs.map((c) => c.lo), [1001]);
    assert.equal(second.cachedCount, 4);
    assert.equal(requests.filter((r) => r.command === 'club-info').length, before + 1);
    assert.equal(second.allRegions, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
