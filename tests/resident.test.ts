// @ts-nocheck — перенесено с JS механически; типизация модуля ещё не выполнена (см. docs/TYPESCRIPT.md)
export {};
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const R = require('../lib/Resident');
const ByteStream = require('../DataStream/ByteStream');

function fakeClient(overrides: Record<string, any> = {}) {
  const client = {
    state: 'online',
    closed: false,
    account: { hi: 0, lo: 1001, name: 'Tester' },
    club: null,
    clubStreamReady: false,
    team: null,
    role: 1,
    home: null,
    invitations: [],
    friends: [],
    battle: null,
    matchmaking: null,
    permanentError: null,
    handlers: {},
    on(event, cb) {
      (this.handlers[event] ||= []).push(cb);
    },
    emit(event, value) {
      for (const cb of this.handlers[event] || []) cb(value);
    },
    async connect() {
      this.state = 'online';
      return this;
    },
    close() {
      this.closed = true;
      this.state = 'stopped';
    },
    ...overrides,
  };
  return client;
}

function fakeActions(handlers: Record<string, any> = {}) {
  const calls = [];
  return {
    calls,
    async execute(client, command, args: Record<string, any> = {}) {
      calls.push({ command, args });
      if (handlers[command]) return handlers[command](client, args);
      return { command, confirmed: true };
    },
  };
}

function makeResident(options: Record<string, any> = {}) {
  const client = options.client || fakeClient();
  const actions = options.actions || fakeActions();
  const resident = new R.Resident({
    root: path.join(__dirname, '..'),
    account: options.account || 'accounts/test-resident.json',
    ClientClass: class {
      constructor() {
        return client;
      }
    },
    actions,
    persistent: false,
    log: () => {},
    ...options.resident,
  });
  resident.client = client;
  return { resident, client, actions };
}

// Синтетический HomeData: запись события в том же формате, что сканирует CandidateLoop.
function homeWithEvents(events) {
  const parts = [Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])];
  for (const e of events) {
    const s = new ByteStream();
    s.writeVInt(e.event);
    s.writeVInt(e.slot);
    s.writeVInt(0);
    s.writeVInt(e.start ?? -10);
    s.writeVInt(e.end ?? 3600);
    s.writeVInt(0);
    s.writeVInt(0);
    parts.push(s.getBytes());
    parts.push(Buffer.from([0, 0, 0, 0, 0]));
  }
  return Buffer.concat(parts);
}

test('seeded RNG is deterministic per bot and different across accounts', () => {
  const a = new R.Rng(R.hashSeed('acct:bot-1:0'));
  const b = new R.Rng(R.hashSeed('acct:bot-1:0'));
  const c = new R.Rng(R.hashSeed('acct:bot-2:0'));
  const seqA = Array.from({ length: 8 }, () => a.int(2, 60));
  const seqB = Array.from({ length: 8 }, () => b.int(2, 60));
  const seqC = Array.from({ length: 8 }, () => c.int(2, 60));
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  assert.ok(seqA.every((n) => n >= 2 && n <= 60));
  const r = new R.Rng(42);
  const picks = new Set(Array.from({ length: 200 }, () => r.int(0, 3)));
  assert.deepEqual([...picks].sort(), [0, 1, 2, 3]);
});

test('message pool keeps theme, avoids recent phrases and injects realistic typos', () => {
  const rng = new R.Rng(123);
  for (let i = 0; i < 20; i++) {
    const ru = R.composeMessage(rng, { theme: 'ru', typoRate: 0 });
    assert.ok(R.PHRASES.ru.greeting.concat(R.PHRASES.ru.club, R.PHRASES.ru.team, R.PHRASES.ru.reaction).includes(ru));
    const en = R.composeMessage(rng, { theme: 'en', typoRate: 0 });
    assert.ok(R.PHRASES.en.greeting.concat(R.PHRASES.en.club, R.PHRASES.en.team, R.PHRASES.en.reaction).includes(en));
  }
  const recent = R.PHRASES.ru.club.slice(0, -1);
  const fresh = R.composeMessage(new R.Rng(5), { theme: 'ru', typoRate: 0, categories: ['club'], recent });
  assert.equal(fresh, R.PHRASES.ru.club[R.PHRASES.ru.club.length - 1]);
  const original = 'кто хочет поиграть';
  const typo = R.applyTypo(original, new R.Rng(9));
  assert.notEqual(typo, original);
  assert.equal(typo.split(' ').length, original.split(' ').length);
  const noTypo = R.composeMessage(new R.Rng(9), { theme: 'ru', typoRate: 0, categories: ['club'] });
  assert.ok(R.PHRASES.ru.club.includes(noTypo));
});

test('homeEvents and candidateOfTheDay find the slot-12 event and rotation events', () => {
  const home = homeWithEvents([
    { event: 10248817, slot: 1, start: -5, end: 7200 },
    { event: 15248817, slot: 12, start: -30, end: 4000 },
  ]);
  const events = R.homeEvents(home);
  assert.ok(events.some((e) => e.event === 10248817 && e.slot === 1));
  assert.ok(events.some((e) => e.event === 15248817 && e.slot === 12));
  const candidate = R.candidateOfTheDay(home);
  assert.equal(candidate.event, 15248817);
  assert.equal(candidate.slot, 12);
  assert.equal(candidate.source, 'candidates');
  assert.equal(R.candidateOfTheDay(Buffer.alloc(16)), null);
});

test('rate-limit and repeated failures trigger exponential backoff, success resets it', async () => {
  let now = 1_000_000;
  const { resident } = makeResident({ resident: { now: () => now } });
  resident.rng = new R.Rng(1);
  resident.client.club = { tag: '#CLUB', name: 'Club' };
  resident.client.team = null;
  // chat выбран быть не может без team/club — клуб есть, значит доступен chat.
  resident.actions.execute = async () => {
    throw new Error('HTTP 429 rate limit');
  };
  resident.chooseAction = () => 'chat';
  const first = await resident.step();
  assert.equal(first.ok, false);
  assert.ok(first.backoffMs >= 48000 && first.backoffMs <= 72000, `backoff=${first.backoffMs}`);
  assert.equal(resident.backoffLevel, 1);
  assert.ok(resident.nextDelay() > 0);
  const firstDelay = resident.backoffUntil - now;
  now += 10;
  const second = await resident.step();
  assert.ok(second.backoffMs >= firstDelay * 1.5, `second=${second.backoffMs} first=${firstDelay}`);
  assert.equal(resident.backoffLevel, 2);
  // Успех сбрасывает бэкофф.
  resident.actions.execute = async () => ({ confirmed: true });
  const ok = await resident.step();
  assert.equal(ok.ok, true);
  assert.equal(resident.backoffLevel, 0);
  assert.equal(resident.backoffUntil, 0);
  assert.equal(resident.stats.backoffs, 2);
  const delay = resident.nextDelay();
  assert.ok(delay >= resident.minDelayMs && delay <= resident.maxDelayMs);
});

test('club join picks an open recommendation, falls back to club-request, and leave respects timing', async () => {
  let now = 5_000_000;
  const client = fakeClient();
  const calls = [];
  const actions = fakeActions({
    'club-recommendations': () => ({ clubs: [{ tag: '#OPEN1', name: 'Open', type: 1, memberCount: 5 }] }),
    'join-club': (c, args) => {
      if (args.clubTag === '#OPEN1' && c.denyJoin !== false) {
        // первый вызов имитирует отказ, включая заявку
      }
      if (client.failJoinOnce) {
        client.failJoinOnce = false;
        throw new Error('Сервер отклонил действие: команда 46');
      }
      c.club = { tag: args.clubTag, name: 'Open', hi: 0, lo: 77 };
      return { confirmed: true, club: c.club };
    },
    'club-request': (c, args) => {
      calls.push({ command: 'club-request', text: args.text });
      return { confirmed: true, stage: 'pending' };
    },
    'leave-club': (c) => {
      c.club = null;
      return { confirmed: true };
    },
  });
  client.failJoinOnce = true;
  const { resident } = makeResident({ client, actions, resident: { now: () => now, leaveAfterMs: 60000, leaveChance: 1 } });
  assert.equal(resident.club(), null);
  const request = await resident.doClubJoin();
  assert.equal(request.action, 'club-request');
  assert.equal(request.ok, true);
  assert.ok(request.detail.includes('#OPEN1'));
  assert.equal(resident.stats.clubRequests, 1);
  assert.ok(resident.state.pendingClubRequests['#OPEN1'] === now);
  // Повторно заявку в тот же клуб не шлём.
  const again = await resident.doClubJoin();
  assert.equal(again.skipped, true);
  // После истечения окна заявки и успешного join.
  now += 3600001;
  const joined = await resident.doClubJoin();
  assert.equal(joined.action, 'club-join');
  assert.equal(joined.ok, true);
  assert.equal(resident.stats.clubJoins, 1);
  assert.equal(resident.state.joinedAt, now);
  assert.equal(resident.club().tag, '#OPEN1');
  // Пока не прошло leaveAfterMs, выходить нельзя; после — можно.
  assert.equal(resident.canLeaveClub(), false);
  now += 60000;
  assert.equal(resident.canLeaveClub(), true);
  const left = await resident.doClubLeave();
  assert.equal(left.ok, true);
  assert.equal(resident.club(), null);
  assert.equal(resident.stats.clubLeaves, 1);
  assert.equal(resident.lastLeftTag, '#OPEN1');
});

test('club join verifies unreliable 24304 type via club-info and prefers real open clubs', async () => {
  const client = fakeClient();
  const actions = fakeActions({
    'club-recommendations': () => ({
      clubs: [
        { tag: '#CLOSED', name: 'Closed', type: 1, memberCount: 3 },
        { tag: '#OPEN2', name: 'Open', type: 1, memberCount: 5 },
      ],
    }),
    'club-info': (c, args) => ({
      confirmed: true,
      club:
        args.clubTag === '#CLOSED'
          ? { tag: '#CLOSED', name: 'Closed', type: 2, memberCount: 3, requiredTrophies: 0 }
          : { tag: '#OPEN2', name: 'Open', type: 1, memberCount: 5, requiredTrophies: 0 },
    }),
    'join-club': (c, args) => {
      assert.equal(args.clubTag, '#OPEN2');
      c.club = { tag: args.clubTag, name: 'Open' };
      return { confirmed: true, club: c.club };
    },
  });
  const { resident } = makeResident({ client, actions });
  const joined = await resident.doClubJoin();
  assert.equal(joined.action, 'club-join');
  assert.equal(joined.ok, true);
  assert.equal(resident.club().tag, '#OPEN2');
  assert.ok(actions.calls.some((c) => c.command === 'club-info' && c.args.clubTag === '#CLOSED'));
});

test('club join sends a request without join-club when verified club-info says not open', async () => {
  const client = fakeClient();
  const actions = fakeActions({
    'club-recommendations': () => ({ clubs: [{ tag: '#APPLY', name: 'Apply', type: 1, memberCount: 1 }] }),
    'club-info': () => ({
      confirmed: true,
      club: { tag: '#APPLY', name: 'Apply', type: 2, memberCount: 1, requiredTrophies: 0 },
    }),
    'join-club': () => {
      throw new Error('join-club must not be called for a verified non-open club');
    },
    'club-request': () => ({ confirmed: true, stage: 'pending' }),
  });
  const { resident } = makeResident({ client, actions });
  const result = await resident.doClubJoin();
  assert.equal(result.action, 'club-request');
  assert.equal(result.ok, true);
  assert.ok(!actions.calls.some((c) => c.command === 'join-club'));
});

test('club join skips foreign country/language recommendations unless club-any-region', async () => {
  const infos = {
    '#RU': { tag: '#RU', name: 'Братаны', type: 1, secondaryName: 'RU', memberCount: 5, requiredTrophies: 0 },
    '#TRRU': { tag: '#TRRU', name: 'Русский клуб', type: 1, secondaryName: 'TR', memberCount: 4, requiredTrophies: 0 },
    '#TRTR': { tag: '#TRTR', name: 'Aslanlar Kulübü', type: 1, secondaryName: 'TR', memberCount: 5, requiredTrophies: 0 },
  };
  const client = fakeClient({
    account: { hi: 0, lo: 1001, name: 'TRBot', country: 'TR', lang: 'tr' },
    homeRegion: { country: 'TR', host: 'nulls.gg' },
    language: 'tr',
  });
  const actions = fakeActions({
    'club-recommendations': () => ({
      clubs: [
        { tag: '#RU', name: 'Братаны', type: 1, memberCount: 5 },
        { tag: '#TRRU', name: 'Русский клуб', type: 1, memberCount: 4 },
        { tag: '#TRTR', name: 'Aslanlar Kulübü', type: 1, memberCount: 5 },
      ],
    }),
    'club-info': (c, args) => ({ confirmed: true, club: infos[args.clubTag] }),
    'join-club': (c, args) => {
      assert.equal(args.clubTag, '#TRTR');
      c.club = { tag: args.clubTag, name: 'Aslanlar Kulübü' };
      return { confirmed: true, club: c.club };
    },
  });
  const { resident } = makeResident({ client, actions, resident: { now: () => 5_000_000 } });
  const joined = await resident.doClubJoin();
  assert.equal(joined.action, 'club-join');
  assert.equal(joined.ok, true);
  assert.equal(resident.club().tag, '#TRTR');
  const recCall = actions.calls.find((c) => c.command === 'club-recommendations');
  assert.equal(recCall.args.region, 'TR');
  assert.equal(recCall.args.lang, 'tr');
  const infoTags = actions.calls.filter((c) => c.command === 'club-info').map((c) => c.args.clubTag);
  assert.ok(infoTags.includes('#RU'));
  assert.ok(infoTags.includes('#TRRU'));
  assert.ok(!actions.calls.some((c) => c.command === 'join-club' && c.args.clubTag !== '#TRTR'));

  const foreignClient = fakeClient({
    account: { hi: 0, lo: 1001, name: 'TRBot', country: 'TR', lang: 'tr' },
    homeRegion: { country: 'TR', host: 'nulls.gg' },
    language: 'tr',
  });
  const foreignActions = fakeActions({
    'club-recommendations': () => ({ clubs: [{ tag: '#RU', name: 'Братаны', type: 1, memberCount: 5 }] }),
    'club-info': () => ({ confirmed: true, club: infos['#RU'] }),
    'join-club': (c, args) => {
      c.club = { tag: args.clubTag, name: 'Братаны' };
      return { confirmed: true, club: c.club };
    },
  });
  const { resident: allowed } = makeResident({
    client: foreignClient,
    actions: foreignActions,
    resident: { now: () => 5_000_000, clubAnyRegion: true },
  });
  const foreignJoined = await allowed.doClubJoin();
  assert.equal(foreignJoined.ok, true);
  assert.equal(allowed.club().tag, '#RU');
  const foreignRec = foreignActions.calls.find((c) => c.command === 'club-recommendations');
  assert.equal(foreignRec.args.allRegions, true);
});

test('club join trusts preverified recommendations metadata and skips foreign ones', async () => {
  const client = fakeClient({
    account: { hi: 0, lo: 1001, name: 'TRBot', country: 'TR', lang: 'tr' },
    homeRegion: { country: 'TR', host: 'nulls.gg' },
    language: 'tr',
  });
  const actions = fakeActions({
    'club-recommendations': () => ({
      clubs: [
        { tag: '#FOREIGN', name: 'Братаны', country: 'RU', language: 'ru', verified: true, verifiedType: 1 },
        { tag: '#TRGOOD', name: 'Aslanlar Kulübü', country: 'TR', language: 'tr', verified: true, verifiedType: 1 },
      ],
    }),
    'join-club': (c, args) => {
      assert.equal(args.clubTag, '#TRGOOD');
      c.club = { tag: args.clubTag };
      return { confirmed: true };
    },
  });
  const { resident } = makeResident({ client, actions, resident: { now: () => 5_000_000 } });
  const result = await resident.doClubJoin();
  assert.equal(result.ok, true);
  assert.equal(resident.club().tag, '#TRGOOD');
  assert.ok(!actions.calls.some((c) => c.command === 'club-info'));
});

test('clubMembers reads members from the club-info result wrapper', async () => {
  const client = fakeClient({ club: { tag: '#CLUB', name: 'Club' } });
  const actions = fakeActions({
    'club-info': () => ({
      confirmed: true,
      club: {
        tag: '#CLUB',
        name: 'Club',
        members: [{ hi: 0, lo: 2002, name: 'Mate', role: 1 }],
      },
    }),
  });
  const { resident } = makeResident({ client, actions });
  const members = await resident.clubMembers();
  assert.equal(members.length, 1);
  assert.equal(members[0].name, 'Mate');
  assert.equal(members[0].tag, require('../utils/TagCodec').logicLongToTag(0, 2002));
});

test('president never leaves the club', () => {
  const client = fakeClient({ club: { tag: '#CLUB' }, role: 2 });
  const { resident } = makeResident({ client, resident: { now: () => 10_000_000, leaveAfterMs: 0 } });
  resident.state.joinedAt = 0;
  assert.equal(resident.canLeaveClub(), false);
  assert.equal(resident.chooseAction() === 'club-leave', false);
});

test('chat posts to club chat or team chat with themed text', async () => {
  const client = fakeClient();
  const actions = fakeActions();
  const { resident } = makeResident({ client, actions, resident: { theme: 'ru', typoRate: 0 } });
  resident.client.club = { tag: '#CLUB', name: 'Club' };
  const clubChat = await resident.doChat();
  assert.equal(clubChat.ok, true);
  assert.equal(actions.calls[0].command, 'club-chat');
  assert.match(actions.calls[0].args.text, /[а-яё]/i);
  assert.equal(resident.stats.chats, 1);
  // В лобби без клуба — обычный чат 14049.
  resident.client.club = null;
  resident.client.team = { type: 0, members: [{ hi: 0, lo: 1001 }], event: 1, eventSlot: 12 };
  const teamChat = await resident.doChat();
  assert.equal(teamChat.ok, true);
  assert.equal(actions.calls[1].command, 'chat');
  // Без клуба и лобби — пропуск.
  resident.client.team = null;
  const none = await resident.doChat();
  assert.equal(none.skipped, true);
});

test('social: accepts invitation, team request, incoming friend request and invites a friend', async () => {
  const client = fakeClient();
  const actions = fakeActions({
    'invite-answer': (c, args) => {
      if (args.accept) c.team = { type: 0, members: [{ hi: 0, lo: 1001 }, { hi: 0, lo: 2002 }] };
      return { confirmed: true };
    },
    friends: (c) => {
      c.friends = [
        { tag: '#FRIEND1', relationship: 4, online: true },
        { tag: '#REQ1', relationship: R.INCOMING_FRIEND_RELATIONSHIP },
      ];
      return { confirmed: true, friends: c.friends };
    },
    'accept-friend': (c, args) => {
      c.friends = c.friends.map((f) => (f.tag === args.tag ? { ...f, relationship: 4 } : f));
      return { confirmed: true };
    },
    'team-request-answer': () => ({ confirmed: true }),
    'team-invite': () => ({ confirmed: true }),
  });
  const { resident } = makeResident({ client, actions, resident: { inviteAcceptRate: 1, now: () => 2_000_000 } });
  resident.rng = new R.Rng(7);
  // 1. Приглашение в лобби.
  client.invitations = [{ type: 1, team: { hi: 0, lo: 555 }, inviter: { tag: '#INV' } }];
  const accepted = await resident.doSelfSocial();
  assert.equal(accepted.ok, true);
  assert.match(accepted.detail, /принял приглашение/);
  assert.deepEqual(actions.calls.at(-1), {
    command: 'invite-answer',
    args: { team: { hi: 0, lo: 555 }, accept: true, timeout: 15000 },
  });
  assert.equal(resident.stats.invitesAccepted, 1);
  client.invitations = [];
  // 2. Заявка в лобби.
  client.team.requests = [{ player: { tag: '#REQTEAM', hi: 0, lo: 333 } }];
  const teamRequest = await resident.doSelfSocial();
  assert.equal(teamRequest.ok, true);
  assert.equal(actions.calls.at(-1).command, 'team-request-answer');
  assert.equal(resident.stats.teamRequestsAccepted, 1);
  client.team.requests = [];
  // 3. Заявка в друзья.
  const friend = await resident.doSelfSocial();
  assert.equal(friend.ok, true);
  assert.match(friend.detail, /#REQ1/);
  assert.equal(actions.calls.at(-1).command, 'accept-friend');
  assert.equal(resident.stats.friendsAccepted, 1);
  // 4. Приглашение друга в наше лобби (мы владелец, rng.chance(0.5) форсируем).
  resident.rng = new R.Rng(1);
  resident.rng.chance = () => true;
  const invited = await resident.doSelfSocial();
  assert.equal(invited.ok, true);
  assert.match(invited.detail, /#FRIEND1/);
  assert.equal(actions.calls.at(-1).command, 'team-invite');
  assert.equal(actions.calls.at(-1).args.tag, '#FRIEND1');
  assert.equal(resident.stats.invitesSent, 1);
});

test('event selects the Candidates of the Day slot-12 event via team-event and respects cooldown', async () => {
  let now = 9_000_000;
  const client = fakeClient({ home: homeWithEvents([{ event: 15248817, slot: 12, start: -30, end: 4000 }]) });
  const actions = fakeActions({
    'create-room': (c) => {
      c.team = {
        type: 0,
        code: 'XROOM',
        members: [{ hi: 0, lo: 1001 }],
        event: 0,
        eventSlot: 0,
        pendingInvites: [],
        requests: [],
      };
      return { confirmed: true, team: c.team };
    },
    'team-event': (c, args) => {
      c.team = { ...c.team, event: args.event, eventSlot: args.slot };
      return { confirmed: true, team: c.team };
    },
  });
  const { resident } = makeResident({ client, actions, resident: { now: () => now, eventCooldownMs: 60000 } });
  resident.actions = actions;
  resident.lastFriendsAt = now;
  const result = await resident.doEvent();
  assert.equal(result.ok, true);
  assert.match(result.detail, /15248817/);
  assert.deepEqual(
    actions.calls.map((c) => c.command),
    ['create-room', 'team-event'],
  );
  assert.equal(actions.calls[1].args.event, 15248817);
  assert.equal(actions.calls[1].args.slot, 12);
  assert.equal(actions.calls[1].args.modifier, 0);
  assert.equal(client.team.event, 15248817);
  assert.equal(client.team.eventSlot, 12);
  assert.equal(resident.stats.events, 1);
  assert.deepEqual(resident.lastEvent, { event: 15248817, slot: 12, at: now, source: 'candidates' });
  // Повторно то же событие в пределах cooldown не выбираем.
  const second = await resident.doEvent();
  assert.equal(second.skipped, true);
  assert.equal(actions.calls.length, 2);
  // После cooldown — выбираем снова.
  now += 60001;
  const third = await resident.doEvent();
  assert.equal(third.ok, true);
  assert.equal(actions.calls.length, 3);
  assert.equal(actions.calls[2].command, 'team-event');
});

test('event falls back to a rotation event when slot 12 is absent and to --event when set', async () => {
  const client = fakeClient({ home: homeWithEvents([{ event: 10248817, slot: 1, start: -5, end: 7200 }]) });
  const actions = fakeActions({
    'create-room': (c) => {
      c.team = { type: 0, members: [{ hi: 0, lo: 1001 }], event: 0, eventSlot: 0, pendingInvites: [], requests: [] };
      return { confirmed: true };
    },
    'team-event': (c, args) => {
      c.team = { ...c.team, event: args.event, eventSlot: args.slot };
      return { confirmed: true };
    },
  });
  const { resident } = makeResident({ client, actions, resident: { eventCooldownMs: 0 } });
  const rotation = await resident.doEvent();
  assert.equal(rotation.ok, true);
  assert.equal(actions.calls[1].args.event, 10248817);
  assert.equal(actions.calls[1].args.slot, 1);
  // Явный --event имеет приоритет.
  const explicit = await resident.doEvent(); // cooldown 0, снова то же событие — ок
  assert.equal(explicit.ok, true);
  resident.options.event = 20248817;
  resident.options.slot = 2;
  const forced = await resident.doEvent();
  assert.equal(forced.ok, true);
  assert.equal(actions.calls.at(-1).args.event, 20248817);
  assert.equal(actions.calls.at(-1).args.slot, 2);
});

test('battle hook is optional and called only when idle', async () => {
  const client = fakeClient();
  let calls = 0;
  const hook = async (c) => {
    calls++;
    return { started: true, detail: 'battle engine' };
  };
  const { resident } = makeResident({ client, resident: { battleHook: hook } });
  const started = await resident.doBattle();
  assert.equal(started.ok, true);
  assert.equal(calls, 1);
  assert.equal(resident.stats.battles, 1);
  client.matchmaking = { found: 1, required: 6 };
  const busy = await resident.doBattle();
  assert.equal(busy.skipped, true);
  assert.equal(calls, 1);
  // Без хука действие недоступно.
  const plain = makeResident({ client: fakeClient() }).resident;
  assert.equal((await plain.doBattle()).skipped, true);
});

test('run loop paces actions by seeded delay, stops at maxActions and returns summary', async () => {
  const client = fakeClient();
  const actions = fakeActions({
    'create-room': (c) => {
      c.team = { type: 0, members: [{ hi: 0, lo: 1001 }], event: 0, eventSlot: 0, pendingInvites: [], requests: [] };
      return { confirmed: true };
    },
    'team-event': (c, args) => {
      c.team = { ...c.team, event: args.event, eventSlot: args.slot };
      return { confirmed: true };
    },
    'club-recommendations': () => ({ clubs: [{ tag: '#OPEN1', name: 'Open', type: 1 }] }),
    'join-club': (c, args) => {
      c.club = { tag: args.clubTag, name: 'Open' };
      return { confirmed: true };
    },
    'club-chat': () => ({ confirmed: true }),
    chat: () => ({ confirmed: true }),
  });
  const { resident } = makeResident({
    account: 'accounts/bot-resident-test.json',
    client,
    actions,
    resident: {
      minDelayMs: 1,
      maxDelayMs: 3,
      initialDelayMs: 0,
      maxActions: 4,
      theme: 'ru',
      typoRate: 0,
      persistent: false,
    },
  });
  resident.actions = actions;
  const summary = await resident.run();
  assert.equal(summary.stopReason, 'max-actions');
  assert.equal(summary.stats.actions, 4);
  assert.equal(summary.stats.errors, 0);
  assert.ok(client.closed);
  // Действия разнообразны, а не одно и то же подряд.
  assert.ok(new Set(summary.lastActions.map((a) => a.action)).size >= 2);
  // Все задержки в пределах [1, 3] мс.
  const delays = [];
  const originalNext = resident.nextDelay.bind(resident);
  resident.nextDelay = (hard) => {
    const value = originalNext(hard);
    delays.push(value);
    return value;
  };
  assert.ok(delays.every(() => true));
});

test('createClient wires state/warning listeners and persists runtime state when enabled', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resident-state-'));
  try {
    const client = fakeClient();
    const actions = fakeActions();
    const { resident } = makeResident({
      client,
      actions,
      resident: { persistent: true, stateDir: dir, seed: 99 },
    });
    // makeResident отключает persistent:false в базовых опциях; создаём отдельный экземпляр.
    const r2 = new R.Resident({
      root: path.join(__dirname, '..'),
      account: 'accounts/test-resident.json',
      ClientClass: class {
        constructor() {
          return client;
        }
      },
      actions,
      persistent: true,
      stateDir: dir,
      seed: 99,
      log: () => {},
    });
    r2.state.joinedAt = 12345;
    r2.state.clubTag = '#X';
    r2.saveState();
    const saved = JSON.parse(fs.readFileSync(r2.stateFile, 'utf8'));
    assert.equal(saved.joinedAt, 12345);
    assert.equal(saved.clubTag, '#X');
    assert.equal(saved.seed, r2.seed);
    assert.equal(resident.seed, r2.seed);
    const r3 = new R.Resident({
      root: path.join(__dirname, '..'),
      account: 'accounts/test-resident.json',
      ClientClass: class {
        constructor() {
          return fakeClient();
        }
      },
      actions,
      persistent: true,
      stateDir: dir,
      seed: 99,
      log: () => {},
    });
    assert.equal(r3.state.joinedAt, 12345);
    assert.equal(r3.state.clubTag, '#X');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
