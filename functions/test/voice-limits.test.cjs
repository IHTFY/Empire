// @ts-nocheck -- existing strict-lint exception, tracked in #266
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./support/functions.cjs');

// The numbers here are the promises made to players, written out so a changed limit fails.
const PLAYER_CHARS = 3000;
const ROOM_CHARS = 10000;
const DAY_CHARS = 29000;
const DAY = '2026-10-20';
const MONTH = '2026-10';

function clock(start) {
  let now = Date.parse(start);
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  return { Clock, set: time => { now = Date.parse(time); } };
}

// The real recording code, with speech requests answered here instead of by Google.
function voice(data = {}, answer = text => `clip:${text}`) {
  const paid = [];
  const waits = []; // how long each wait for someone else's recording would have been
  const wait = (resolve, ms) => { waits.push(ms); setImmediate(resolve); };
  const time = clock(`${DAY}T18:00:00Z`);
  const fetch = async (url, { body }) => {
    const { text } = JSON.parse(body).input;
    paid.push(text);
    const audioContent = await answer(text);
    return { ok: true, json: async () => ({ audioContent }) };
  };
  // The "Empire" sample for the volume slider is already made, as in the live game.
  const meta = { voiceSampleVoice: 'en-US-Chirp3-HD-Enceladus', ...data.meta };
  const h = harness({ ...data, meta }, {}, { fetch, Date: time.Clock, setTimeout: wait });
  // The write to a secret that triggers a recording: `by` made it, for the entry at `owner`.
  const save = (name, { by = 'mallory', owner = by, room = 'room' } = {}) => h.exports.prepareVoice(
    { before: h.snapshot(null), after: h.snapshot(name) },
    { auth: { uid: by }, params: { gameId: room, userId: owner } });
  const chars = () => paid.join('').length;
  const cached = () => Object.keys(h.data.meta.voice?.['en-US-Chirp3-HD-Enceladus']?.cache || {}).length;
  return { ...h, h, paid, waits, chars, cached, save, setTime: time.set };
}

const word = i => `word ${i}`.padEnd(24, 'x');
// Runs `step` for 0 to count - 1, one after the other.
const inTurn = (count, step) => Array.from({ length: count })
  .reduce((before, _, i) => before.then(() => step(i)), Promise.resolve());

test('one player who keeps changing their name cannot use up the month', async () => {
  const v = voice();
  await inTurn(1000, i => v.save(word(i)));
  assert.ok(v.chars() <= PLAYER_CHARS, `paid for ${v.chars()} characters`);
  assert.equal(v.data.meta.tts[MONTH], v.chars());
  assert.equal(v.cached(), v.paid.length, 'every recording is cached and nothing else is');
});

test('names set for bots and names in other rooms count against the player who set them', async () => {
  const v = voice();
  await inTurn(300, i => v.save(word(i), { owner: `-bot${i}`, room: `room${i}` }));
  assert.ok(v.chars() <= PLAYER_CHARS, `paid for ${v.chars()} characters`);
});

test('many players in one room share the room limit', async () => {
  const v = voice();
  await inTurn(600, i => v.save(word(i), { by: `player${i}` }));
  assert.ok(v.chars() <= ROOM_CHARS, `paid for ${v.chars()} characters`);
});

test('many players in many rooms can use only the days of the month so far', async () => {
  const share = DAY_CHARS * 20;
  const v = voice({ meta: { tts: { [MONTH]: share - 30 } } });
  await inTurn(5, i => v.save(word(i), { by: `player${i}`, room: `room${i}` }));
  assert.equal(v.chars(), 24);
  v.setTime('2026-10-21T00:00:01Z');
  await v.save(word(9), { by: 'player9', room: 'room9' });
  assert.equal(v.chars(), 48, 'the next day has its own share');
  assert.ok(DAY_CHARS * 31 < 1000000, 'a whole month stays inside the free tier');
});

test('Start does not pay for names past the limits, and the game still plays', async () => {
  const users = {}, secrets = {};
  for (let i = 0; i < 29; i++) {
    users[`-bot${i}`] = { real: `Bot ${i}`, fakeBadge: true };
    secrets[`-bot${i}`] = word(i);
  }
  users.mallory = { real: 'Mallory' };
  // Mallory has 100 characters left today, enough for four of the names.
  const v = voice({ meta: { spent: { [DAY]: { players: { mallory: PLAYER_CHARS - 100 } } } },
    games: { room: { state: 'waiting', users, secrets } } });
  await v.exports.flashNames({ text: 'room' }, { auth: { uid: 'mallory' } });
  assert.equal(v.paid.length, 4);
  const { room } = v.data.games;
  assert.equal(room.state, 'playing');
  assert.equal(room.names.length, 29);
  assert.equal(Object.keys(room.voice).length, 4, 'the rest have no clip, so the page speaks them');
});

test('thirty players who each correct two names are voiced, four rounds running', async () => {
  const v = voice();
  await inTurn(4 * 30 * 3, i => v.save(word(i), { by: `player${i % 30}` }));
  assert.equal(v.paid.length, 360);
});

test('one player filling a room with bots is voiced, five rounds running', async () => {
  const v = voice();
  await inTurn(5 * 29, i => v.save(`bot ${i}`.padEnd(18, 'x'), { by: 'alice', owner: `-bot${i}` }));
  await inTurn(5 * 3, i => v.save(word(i), { by: 'alice' }));
  assert.equal(v.paid.length, 160);
});

test('a player past the limit still hears names that are already recorded', async () => {
  const v = voice();
  await v.save('otter', { by: 'alice' });
  await inTurn(200, i => v.save(word(i)));
  const before = v.chars();
  assert.equal(await v.voice.recording('otter', { uid: 'mallory', gameId: 'room' }), 'clip:otter');
  assert.equal(await v.voice.recording(word(999), { uid: 'mallory', gameId: 'room' }), null);
  assert.equal(await v.voice.recording(word(999), { uid: 'alice', gameId: 'room' }), `clip:${word(999)}`);
  assert.equal(v.chars(), before + 24, 'only the new word was paid for');
});

test('a very short name counts as ten characters, so the limit also bounds the recordings', async () => {
  const v = voice();
  await inTurn(400, i => v.save(String.fromCodePoint(0x4e00 + i)));
  assert.equal(v.paid.length, PLAYER_CHARS / 10);
});

test('a recording refused by one limit is not charged to the others', async () => {
  const v = voice({ meta: { spent: { [DAY]: { rooms: { room: ROOM_CHARS } } } } });
  await v.save(word(1), { by: 'alice' });
  assert.deepEqual([v.paid, v.data.meta.spent[DAY].players, v.data.meta.tts], [[], undefined, undefined]);
  await v.save(word(1), { by: 'alice', room: 'elsewhere' });
  assert.equal(v.data.meta.spent[DAY].players.alice, 24);
});

test('two recordings at once with room for one charge only the one that is made', async () => {
  const before = ROOM_CHARS - 24;
  const v = voice({ meta: { spent: { [DAY]: { players: { bob: 100 }, rooms: { room: before } } }, tts: { [MONTH]: 500 } } });
  await Promise.all([v.save(word(1), { by: 'alice' }), v.save(word(2), { by: 'bob' })]);
  assert.equal(v.paid.length, 1);
  const { players, rooms } = v.data.meta.spent[DAY];
  assert.equal(rooms.room, ROOM_CHARS);
  assert.equal((players.alice || 0) + players.bob, 100 + 24);
  assert.ok(players.bob >= 100, 'what was spent before stays charged');
  assert.equal(v.data.meta.tts[MONTH], 500 + 24);
});

test('an allowance that cannot be charged gives the others back', async () => {
  const v = voice({ meta: { spent: { [DAY]: { players: { alice: 100 } } } } });
  const database = { ref: target => target === `meta/tts/${MONTH}`
    ? { ...v.ref(target), transaction: () => Promise.reject(new Error('maxretry')) } : v.ref(target) };
  const failing = harness({}, {}, { database, Date: clock(`${DAY}T18:00:00Z`).Clock });
  await assert.rejects(failing.voice.recording('otter', { uid: 'alice', gameId: 'room' }), /maxretry/);
  assert.deepEqual(v.data.meta.spent[DAY], { players: { alice: 100 }, rooms: {} });
});

test('players past their limit neither wait nor hold up someone who is not', async () => {
  const v = voice({ meta: { spent: { [DAY]: { players: { mallory: PLAYER_CHARS } } } } });
  const refused = Array.from({ length: 80 }, () => v.save('otter'));
  await v.save('otter', { by: 'alice' });
  await Promise.all(refused);
  assert.deepEqual([v.paid, v.waits], [['otter'], []]);
});

test('nobody waits longer for a recording than one can take', async () => {
  const v = voice({}, () => new Promise(() => {}));
  v.save('otter', { by: 'bob' });
  assert.equal(await v.voice.recording('otter', { uid: 'alice', gameId: 'room' }), null);
  assert.equal(v.waits.reduce((sum, ms) => sum + ms, 0), 15000);
});

test('two rooms that need the same new word at once pay for it once', async () => {
  // Answers slowly enough for a second request to reach the speech service too.
  const v = voice({}, () => inTurn(10, () => new Promise(setImmediate)).then(() => 'clip'));
  const first = v.voice.recording('otter', { uid: 'alice', gameId: 'one' });
  const second = v.voice.recording('otter', { uid: 'bob', gameId: 'two' });
  assert.deepEqual(await Promise.all([first, second]), ['clip', 'clip']);
  assert.deepEqual(v.paid, ['otter']);
  assert.equal(v.data.meta.tts[MONTH], 10);
});

test('a failed recording leaves the word free for the next request', async () => {
  let failures = 1;
  const v = voice({}, text => {
    if (failures-- > 0) throw new Error('Speech is down');
    return `clip:${text}`;
  });
  await assert.rejects(v.voice.recording('otter', { uid: 'alice', gameId: 'room' }), /Speech is down/);
  assert.equal(await v.voice.recording('otter', { uid: 'alice', gameId: 'room' }), 'clip:otter');
});

test('a recording that fails after its time ran out leaves the one that replaced it', async () => {
  let fail;
  const v = voice({}, text => fail ? `clip:${text}` : new Promise((_, reject) => { fail = reject; }));
  const slow = v.voice.recording('otter', { uid: 'alice', gameId: 'room' });
  await inTurn(10, () => new Promise(setImmediate));
  assert.deepEqual(v.paid, ['otter']);
  v.setTime(`${DAY}T18:00:16Z`);
  assert.equal(await v.voice.recording('otter', { uid: 'bob', gameId: 'room' }), 'clip:otter');
  fail(new Error('Speech is down'));
  await assert.rejects(slow, /Speech is down/);
  assert.equal(await v.voice.recording('otter', { uid: 'cara', gameId: 'room' }), 'clip:otter');
  assert.equal(v.paid.length, 2, 'the word was paid for again');
});

test('a recording that never finished is tried again', async () => {
  const v = voice();
  await v.save('otter');
  const cache = v.data.meta.voice['en-US-Chirp3-HD-Enceladus'].cache;
  cache[Object.keys(cache)[0]] = { until: Date.parse(`${DAY}T17:59:59Z`) };
  assert.equal(await v.voice.recording('otter', { uid: 'bob', gameId: 'room' }), 'clip:otter');
  assert.equal(v.paid.length, 2);
});

test('the daily cleanup forgets what was spent on earlier days', async () => {
  const v = voice();
  await v.save('otter');
  v.setTime('2026-10-21T18:00:00Z');
  await v.save('badger');
  await v.exports.dailySweep();
  assert.deepEqual(Object.keys(v.data.meta.spent), ['2026-10-21']);
  assert.equal(v.data.meta.tts[MONTH], 20);
});
