export {};
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../lib/Decode');

const read = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));

test('captured 24124 for X4DCCS3 decodes custom-map settings, all five members and v70 tails', () => {
  const team = D.team(read('team-custom-map.bin'));
  assert.equal(team.code, 'X4DCCS3');
  assert.equal(team.type, 1);
  assert.equal(team.maxMembers, 6);
  assert.deepEqual(team.flags, [true, true]);
  assert.equal(team.location, null);
  assert.equal(team.parseWarning, undefined);
  assert.equal(team.complete, true);

  const settings = team.settings;
  assert.equal(team.customMap, settings);
  assert.deepEqual(settings.mapId, { hi: 0, lo: 67511831, tag: '#CRVY2YU0G' });
  assert.equal(settings.name, 'ов');
  assert.equal(settings.field10, 3);
  assert.deepEqual(settings.references, [
    { class: 48, index: 3 },
    { class: 54, index: 1 },
  ]);
  assert.deepEqual(settings.creator, { hi: 0, lo: 281386080, tag: '#9LCPVQUQUU' });
  assert.equal(settings.creatorName, 'FUT|Shokh★');
  assert.equal(settings.version, 1);
  assert.deepEqual(settings.extraPairs, []);
  assert.equal(settings.unknownFields, 0);
  assert.equal(settings.blob.length, 48);
  assert.equal(settings.blob.declaredSize, 734);
  assert.equal(settings.blob.uncompressedSize, 734);
  assert.match(settings.blob.decoded, /^0\n21\n33\n/);

  assert.equal(team.members.length, 5);
  assert.deepEqual(
    team.members.map((m) => m.name),
    ['FUT|Shokh★', 'ПердёжДжанет🤎', 'вседышащий', 'стаllkеr🛫🛬 ', 'Братан'],
  );
  assert.equal(team.members[0].leader, true);
  assert.equal(team.members[0].lo, settings.creator.lo);
  assert.equal(team.members.filter((m) => m.leader).length, 1);
  const own = team.members.find((m) => m.lo === 281403112);
  assert.ok(own);
  assert.equal(own.name, 'Братан');
  assert.deepEqual(own.brawler, { class: 16, index: 6 });

  assert.deepEqual(team.pendingInvites, []);
  assert.deepEqual(team.requests, []);
  assert.deepEqual(team.disabledSlots, [5]);
  assert.deepEqual(team.stateFields, []);
  assert.deepEqual(team.stateFlags, [true, true, false]);
  assert.deepEqual(team.modifiers, []);
  assert.equal(team.extraFlag, false);
  assert.equal(team.extraField, -1);
  assert.deepEqual(team.extraList, []);
});

test('legacy no-settings 24124 keeps the original layout without customMap fields', () => {
  const team = D.team(read('team-bot-disabled-v69.bin'));
  assert.equal(team.code, 'XNB2FQH');
  assert.equal(team.parseWarning, undefined);
  assert.equal(team.complete, true);
  assert.equal(team.settings, undefined);
  assert.equal(team.customMap, undefined);
  assert.deepEqual(team.disabledSlots, [1]);
  assert.equal(team.extraFlag, undefined);
});
