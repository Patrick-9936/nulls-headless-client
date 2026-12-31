export {};
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/Protocol');
const D = require('../lib/Decode');
const A = require('../lib/Actions');
const HomeRegion = require('../lib/HomeRegion');
const Args = require('../lib/Args');
const Client = require('../lib/Client');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// HomeData: u32 2, код страны, u32 длина, хост. Вокруг — мусор, как в живом пакете.
function home(country, host = 'nulls.gg', prefix = Buffer.from([0x00, 0x00, 0x02, 0x00])) {
  const body = Buffer.alloc(10 + host.length);
  body.writeUInt32BE(2, 0);
  body.write(country, 4, 'ascii');
  body.writeUInt32BE(host.length, 6);
  body.write(host, 10, 'ascii');
  return Buffer.concat([prefix, body]);
}
function fakeClient({ homeData = home('RU'), afterReconnect = null, code = 0 } = {}) {
  const calls = [];
  const client: Record<string, any> = {
    state: 'online',
    home: homeData,
    account: { hi: 0, lo: 280650486, name: 'Probe' },
    club: null,
    team: null,
    regionResult: null,
    calls,
    async request(command, args, options) {
      calls.push({ type: 'request', command, args, options });
      const ref = args.region;
      this.regionResult = { code, region: ref, at: new Date().toISOString() };
      return { command, confirmed: true, response: 24178 };
    },
    async reconnect() {
      calls.push({ type: 'reconnect' });
      if (afterReconnect) this.home = afterReconnect;
    },
    save() {
      calls.push({ type: 'save' });
      this.saved = (this.saved || 0) + 1;
    },
  };
  return client;
}

test('12998 кодирует только DataReference класса 14: VInt класс + VInt индекс', () => {
  const kz = P.encode('account-region', { region: { class: 14, index: 125 } });
  assert.equal(kz.id, 12998);
  assert.equal(kz.version, 9);
  assert.equal(kz.payload.toString('hex'), '0ebd01');
  assert.equal(P.encode('account-region', { region: '14:249' }).payload.toString('hex'), '0eb903');
  assert.equal(P.encode('account-region', { region: { class: 14, index: 126 } }).payload.toString('hex'), '0ebe01');
  assert.throws(() => P.encode('account-region', {}), /регион/);
  assert.throws(() => P.encode('account-region', { region: '15:125' }), /класса 14/);
});

test('24178 читается как VInt код + DataReference, а не как строка', () => {
  const s = D.stream(Buffer.from('000ebd01', 'hex'));
  assert.equal(s.readVInt(), 0);
  assert.deepEqual(P.readReference(s), { class: 14, index: 125 });
  assert.equal(s.remaining(), 0);
});

test('регион выбирается по коду, индексу и отображаемому имени', async () => {
  for (const [value, index] of [
    ['KZ', 125],
    ['kz', 125],
    [125, 125],
    ['14:125', 125],
    ['Kazakhstan', 125],
    ['Kenya', 126],
  ]) {
    const client = fakeClient({ homeData: home('KZ') });
    const result = await A.execute(client, 'account-region', { region: value, verify: false });
    assert.equal(client.calls[0].args.region.index, index, String(value));
    assert.equal(client.calls[0].args.region.class, 14);
    assert.equal(result.country, index === 125 ? 'KZ' : 'KE');
    assert.deepEqual(result.region, { class: 14, index });
  }
});

test('неизвестный регион отклоняется со списком стран', async () => {
  await assert.rejects(
    () => A.execute(fakeClient(), 'account-region', { region: 'ZZ' }),
    (error) => {
      assert.match(error.message, /Неизвестный регион/);
      assert.match(error.message, /KZ/);
      assert.match(error.message, /14:N/);
      return true;
    },
  );
  await assert.rejects(() => A.execute(fakeClient(), 'account-region', {}), /Укажите регион/);
});

test('подтверждение: код 0 и та же ссылка, страна сверяется с Home', async () => {
  const client = fakeClient({ homeData: home('RU'), afterReconnect: home('KZ') });
  const result = await A.execute(client, 'account-region', { region: 'KZ' });
  assert.deepEqual(
    client.calls.map((c) => c.type),
    ['request', 'reconnect', 'save'],
  );
  assert.equal(client.calls[0].args.region.index, 125);
  assert.deepEqual(result.region, { class: 14, index: 125 });
  assert.equal(result.country, 'KZ');
  assert.equal(result.confirmed, true);
  assert.equal(result.countryVerified, true);
  assert.equal(result.homeCountry, 'KZ');
});

test('совпавший Home не требует переподключения, --no-verify его отключает', async () => {
  const current = fakeClient({ homeData: home('KZ') });
  const result = await A.execute(current, 'account-region', { region: 'KZ' });
  assert.deepEqual(
    current.calls.map((c) => c.type),
    ['request', 'save'],
  );
  assert.equal(result.countryVerified, true);
  const skipped = fakeClient({ homeData: home('RU') });
  const value = await A.execute(skipped, 'account-region', { region: 'KZ', verify: false });
  assert.equal(value.countryVerified, false);
  assert.equal(value.homeCountry, null);
});

test('постоянный бот fleet не переподключается без --verify', async () => {
  const client = fakeClient({ homeData: home('RU'), afterReconnect: home('KZ') });
  client.options = { reconnect: true };
  const result = await A.execute(client, 'account-region', { region: 'KZ' });
  assert.deepEqual(
    client.calls.map((c) => c.type),
    ['request', 'save'],
  );
  assert.equal(result.countryVerified, false);
  assert.match(result.note, /fleet/);
  const explicit = fakeClient({ homeData: home('RU'), afterReconnect: home('KZ') });
  explicit.options = { reconnect: true };
  const checked = await A.execute(explicit, 'account-region', { region: 'KZ', verify: true });
  assert.deepEqual(
    explicit.calls.map((c) => c.type),
    ['request', 'reconnect', 'save'],
  );
  assert.equal(checked.countryVerified, true);
});

test('код отказа сервера и чужой регион попадают в ошибку', async () => {
  await assert.rejects(() => A.execute(fakeClient({ code: 7 }), 'account-region', { region: 'KZ' }), /код 7/);
  const wrong = fakeClient({ homeData: home('KZ') });
  wrong.request = (async () => {
    wrong.regionResult = { code: 0, region: { class: 14, index: 126 }, at: new Date().toISOString() };
    return { confirmed: true, response: 24178 };
  }) as any;
  await assert.rejects(() => A.execute(wrong, 'account-region', { region: 'KZ' }), /14:126 вместо 14:125/);
});

test('HomeRegion находит страну рядом с хостом и не путает её с возрастом', () => {
  assert.deepEqual(HomeRegion(home('KZ')), { country: 'KZ', host: 'nulls.gg', offset: 4 });
  const age = Buffer.concat([
    Buffer.from([0, 0, 0, 2]),
    Buffer.from('RU'),
    Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([1, 15, 1]),
  ]);
  assert.equal(HomeRegion(age), null);
  assert.equal(HomeRegion(Buffer.alloc(0)), null);
});

test('create-account с --region применяет регион после входа и проверяет Home', async () => {
  const client = fakeClient({ homeData: home('RU'), afterReconnect: home('KZ') });
  const result = await A.execute(client, 'create-account', { region: 'KZ', name: 'Probe' });
  assert.deepEqual(
    client.calls.map((c) => c.type),
    ['request', 'reconnect', 'save'],
  );
  assert.equal(client.calls[0].command, 'account-region');
  assert.equal(result.command, 'create-account');
  assert.equal(result.confirmed, true);
  assert.equal(result.country, 'KZ');
  assert.equal(result.countryVerified, true);
  assert.equal(result.account.name, 'Probe');
  assert.equal(result.account.country, 'KZ');
  assert.deepEqual(result.account.region, { class: 14, index: 125 });
  assert.equal(client.account.country, 'KZ');
  assert.deepEqual(client.account.region, { class: 14, index: 125 });
  assert.equal(client.account.countryVerified, true);
  assert.equal(client.saved, 1);
  const plain = fakeClient();
  const login = await A.execute(plain, 'create-account', { name: 'Probe' });
  assert.deepEqual(plain.calls, []);
  assert.equal(login.confirmed, true);
});


test('CLI --no-verify и --verify разбираются как булевы флаги', () => {
  assert.equal(Args.parse(['--region', 'KZ', '--no-verify']).options.verify, false);
  assert.equal(Args.parse(['--region', 'KZ', '--verify']).options.verify, true);
  assert.equal(Args.parse(['--region', 'KZ']).options.verify, undefined);
  assert.equal(Args.parse(['--region', 'TR', '--no-verify-region']).options.verifyRegion, false);
  assert.equal(Args.parse(['--all-regions']).options.allRegions, true);
  assert.equal(Args.parse(['--club-any-region']).options.clubAnyRegion, true);
});

test('set-region alias принимает --country/--lang и сообщает regionChanged/languageChanged', async () => {
  const client = fakeClient({ homeData: home('RU'), afterReconnect: home('KZ') });
  Object.assign(client.account, { lang: 'ru', locale: 'ru-RU', preferredLanguage: 'ru' });
  client.language = 'ru';
  client.config = { locale: 'ru-RU', preferredLanguage: 'ru' };
  const result = await A.execute(client, 'set-region', { country: 'Kazakhstan', lang: 'tr' });
  assert.equal(result.command, 'set-region');
  assert.equal(result.previousCountry, 'RU');
  assert.equal(result.regionChanged, true);
  assert.equal(result.country, 'KZ');
  assert.deepEqual(result.region, { class: 14, index: 125 });
  assert.equal(result.language, 'tr');
  assert.equal(result.locale, 'tr-TR');
  assert.equal(result.languageChanged, true);
  assert.equal(client.account.lang, 'tr');
  assert.equal(client.account.locale, 'tr-TR');
  assert.equal(client.account.preferredLanguage, 'tr');
  assert.equal(client.config.locale, 'tr-TR');
  assert.equal(client.config.preferredLanguage, 'tr');
  assert.equal(client.language, 'tr');
  assert.equal(client.saved, 2);
  assert.equal(client.calls[0].args.region.index, 125);
});

test('account-lang/set-lang сохраняют язык, переподключаются и уважают --no-verify', async () => {
  const client = fakeClient();
  Object.assign(client.account, { lang: 'ru', locale: 'ru-RU', preferredLanguage: 'ru' });
  client.language = 'ru';
  client.config = { locale: 'ru-RU', preferredLanguage: 'ru' };
  const result = await A.execute(client, 'set-lang', { lang: 'tr' });
  assert.equal(result.command, 'set-lang');
  assert.equal(result.languageChanged, true);
  assert.equal(result.previousLanguage, 'ru');
  assert.equal(result.language, 'tr');
  assert.equal(result.locale, 'tr-TR');
  assert.equal(result.preferredLanguage, 'tr');
  assert.equal(result.reconnected, true);
  assert.deepEqual(
    client.calls.map((c) => c.type),
    ['save', 'reconnect'],
  );
  assert.equal(client.account.lang, 'tr');
  assert.equal(client.config.locale, 'tr-TR');
  assert.equal(result.account.lang, 'tr');

  const skipped = fakeClient();
  Object.assign(skipped.account, { lang: 'ru', locale: 'ru-RU', preferredLanguage: 'ru' });
  skipped.language = 'ru';
  skipped.config = { locale: 'ru-RU', preferredLanguage: 'ru' };
  const value = await A.execute(skipped, 'account-lang', { lang: 'en', verify: false });
  assert.deepEqual(
    skipped.calls.map((c) => c.type),
    ['save'],
  );
  assert.equal(value.reconnected, false);
  assert.equal(value.language, 'en');
  assert.match(value.note, /--no-verify/);
  await assert.rejects(() => A.execute(fakeClient(), 'account-lang', {}), /Укажите язык/);
  await assert.rejects(() => A.execute(fakeClient(), 'account-lang', { lang: 'zz' }), /Неизвестный язык/);
});

test('Client сохраняет явный --lang в аккаунт и использует его при следующем входе', () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nulls-account-lang-'));
  try {
    const file = path.join(dir, 'account.json');
    fs.writeFileSync(file, JSON.stringify({ hi: 0, lo: 1, name: 'Bot' }));
    const client = new Client({ root, account: file, lang: 'tr', persistLanguage: true, config: { uiLanguage: 'en' } });
    assert.equal(client.language, 'tr');
    assert.equal(client.config.locale, 'tr-TR');
    assert.equal(client.config.preferredLanguage, 'tr');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.lang, 'tr');
    assert.equal(saved.locale, 'tr-TR');
    assert.equal(saved.preferredLanguage, 'tr');
    const again = new Client({ root, account: file, config: { uiLanguage: 'en' } });
    assert.equal(again.language, 'tr');
    assert.equal(again.config.locale, 'tr-TR');
    const noPersist = new Client({ root, account: path.join(dir, 'other.json'), lang: 'tr', config: {} });
    assert.equal(noPersist.config.locale, 'tr-TR');
    assert.equal(fs.existsSync(path.join(dir, 'other.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('create-club по умолчанию берёт страну аккаунта, а не KZ', async () => {
  const calls = [];
  const client: Record<string, any> = {
    account: { hi: 0, lo: 1, country: 'KZ' },
    homeRegion: { country: 'TR' },
    club: null,
    clubInfo: null,
    async request(command, args) {
      calls.push({ command, args: { ...args } });
      if (command === 'create-club') {
        this.club = { hi: 0, lo: 2, name: args.clubName, region: null, secondaryName: args.region };
        return { confirmed: true, response: 24399 };
      }
      if (command === 'club-info') {
        this.clubInfo = {
          hi: 0,
          lo: 2,
          name: 'ProbeClub',
          region: null,
          secondaryName: 'TR',
          badge: { class: 8, index: 0 },
          type: 1,
          requiredTrophies: 0,
          familyFriendly: false,
          complete: true,
          description: '',
          members: [],
        };
        return { confirmed: true, response: 24301 };
      }
      throw new Error(`unexpected ${command}`);
    },
  };
  const result = await A.execute(client, 'create-club', { clubName: 'ProbeClub' });
  assert.deepEqual(calls[0].args.region, 'TR');
  assert.deepEqual(result.requestedRegion, { class: 14, index: 239 });
  assert.deepEqual(result.region, { class: 14, index: 239 });
  assert.equal(result.country, 'TR');
  assert.equal(result.regionVerified, true);
  assert.equal(result.warning, undefined);
  // Без homeRegion (например, после повторного входа без Home) — сохранённая страна аккаунта.
  const other = fakeCreateClubClient({ accountCountry: 'KE', secondaryName: 'KE' });
  const kz = await A.execute(other, 'create-club', { clubName: 'KenyaClub' });
  assert.deepEqual(other.calls[0].args.region, 'KE');
  assert.equal(kz.country, 'KE');
  assert.equal(kz.regionVerified, true);
});

test('create-club отклоняет регион, отличный от запрошенного', async () => {
  const client = fakeCreateClubClient({ accountCountry: 'KZ', secondaryName: 'KZ' });
  await assert.rejects(
    () => A.execute(client, 'create-club', { clubName: 'Wrong', region: 'TR' }),
    /создал клуб в регионе KZ.*вместо TR/,
  );
});

test('club-settings принимает код страны и сохраняет регион из secondaryName', async () => {
  const client = fakeClubSettingsClient({ secondaryName: 'TR' });
  const result = await A.execute(client, 'club-settings', { description: 'new desc' });
  assert.equal(result.confirmed, true);
  assert.equal(result.warning, undefined);
  assert.equal(client.messaging.sent[0].settings.description, 'new desc');
  assert.deepEqual(client.messaging.sent[0].settings.region, { class: 14, index: 239 });

  const changed = fakeClubSettingsClient({ secondaryName: 'TR', applyRegion: 'KZ' });
  const update = await A.execute(changed, 'club-settings', { region: 'KZ' });
  assert.equal(update.confirmed, true);
  assert.deepEqual(changed.messaging.sent[0].settings.region, { class: 14, index: 125 });
  assert.deepEqual(update.region, { class: 14, index: 125 });
  assert.equal(update.regionApplied, true);
});

test('club-settings без --region берёт регион из страны аккаунта, если у клуба нет secondaryName', async () => {
  const client = fakeClubSettingsClient({ secondaryName: '', accountCountry: 'KE' });
  const result = await A.execute(client, 'club-settings', { description: 'x' });
  assert.equal(result.confirmed, true);
  assert.deepEqual(client.messaging.sent[0].settings.region, { class: 14, index: 126 });
});

test('club-settings с --region предупреждает, если сервер не изменил регион', async () => {
  const client = fakeClubSettingsClient({ secondaryName: 'TR', ignoreRegion: true });
  const result = await A.execute(client, 'club-settings', { region: 'KZ' });
  assert.equal(result.confirmed, true);
  assert.equal(result.regionApplied, false);
  assert.deepEqual(result.requestedRegion, { class: 14, index: 125 });
  assert.match(result.warning, /14316 регион не применяет/);
  assert.match(result.warning, /create-club --region KZ/);
});

test('join-club показывает регион клуба из secondaryName', async () => {
  const client: Record<string, any> = {
    account: { hi: 0, lo: 1, club: null },
    club: null,
    async request(command, args) {
      if (command !== 'join-club') throw new Error(`unexpected ${command}`);
      this.club = { hi: 0, lo: 9, name: 'JoinedClub', region: null, secondaryName: 'TR' };
      return { confirmed: true, response: 24399 };
    },
  };
  const result = await A.execute(client, 'join-club', { clubTag: { hi: 0, lo: 9 } });
  assert.equal(result.confirmed, true);
  assert.deepEqual(result.region, { class: 14, index: 239 });
  assert.equal(result.country, 'TR');
  assert.deepEqual(result.club.region, { class: 14, index: 239 });
  assert.equal(result.club.secondaryName, 'TR');
});

function fakeCreateClubClient({ accountCountry, secondaryName }) {
  const calls = [];
  return {
    calls,
    account: { hi: 0, lo: 1, country: accountCountry },
    homeRegion: null,
    club: null,
    clubInfo: null,
    async request(command, args) {
      calls.push({ command, args: { ...args } });
      if (command === 'create-club') {
        this.club = { hi: 0, lo: 2, name: args.clubName, region: null, secondaryName };
        return { confirmed: true, response: 24399 };
      }
      if (command === 'club-info') {
        this.clubInfo = {
          hi: 0,
          lo: 2,
          name: 'Club',
          region: null,
          secondaryName,
          badge: { class: 8, index: 0 },
          type: 1,
          requiredTrophies: 0,
          familyFriendly: false,
          complete: true,
          description: '',
          members: [],
        };
        return { confirmed: true, response: 24301 };
      }
      throw new Error(`unexpected ${command}`);
    },
  };
}

function fakeClubSettingsClient({ secondaryName, accountCountry = 'KZ', applyRegion = null, ignoreRegion = false }) {
  const client: Record<string, any> = {
    account: { hi: 0, lo: 1, country: accountCountry },
    homeRegion: null,
    club: { hi: 0, lo: 2, name: 'Club' },
    clubInfo: null,
    messaging: {
      sent: [],
      send() {
        const settings = client.messaging.sent[client.messaging.sent.length - 1].settings;
        if (applyRegion && !ignoreRegion) client.clubInfo.secondaryName = applyRegion;
        else if (!ignoreRegion && !client.clubInfo.secondaryName && settings.region) {
          const entry = require('../data/regions.json').find((r) => r.index === settings.region.index);
          client.clubInfo.secondaryName = entry?.Name || '';
        }
        client.clubInfo.description = settings.description;
      },
    },
    async request(command, args) {
      if (command === 'club-info') {
        if (!this.clubInfo)
          this.clubInfo = {
            hi: 0,
            lo: 2,
            name: 'Club',
            region: null,
            secondaryName,
            badge: { class: 8, index: 0 },
            type: 1,
            requiredTrophies: 0,
            familyFriendly: false,
            complete: true,
            description: 'old',
            members: [],
          };
        return { confirmed: true, response: 24301 };
      }
      throw new Error(`unexpected ${command}`);
    },
  };
  const send = client.messaging.send;
  (client.messaging as any).send = (id: any, payload: any, version: any) => {
    // Декодируем исходящий 14316, чтобы проверить выбранный регион.
    const S = require('../DataStream/ByteStream');
    const s = new S();
    s.set(payload);
    const settings = {
      description: s.readString(),
      badge: P.readReference(s),
      region: P.readReference(s),
      type: s.readVInt(),
      requiredTrophies: s.readVInt(),
      familyFriendly: s.readBoolean(),
    };
    client.messaging.sent.push({ id, settings });
    send();
  };
  return client;
}
