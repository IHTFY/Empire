// @ts-nocheck -- existing strict-lint exception, tracked in #266
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./support/functions.cjs');

test('server reset clears the roster and opens a room without requiring remaining members', async () => {
  const h = harness({ games: { room: { state: 'resetting', users: { alice: { real: 'Alice' } }, secrets: { alice: 'otter' }, names: ['otter'], voice: { 0: 'clip' }, locked: true, startedAt: 1, eliminated: { bot: true }, name: 'room', pass: 'ABCDEF', presence: { alice: { online: true } } } } });
  await h.exports.roomState({ before: h.snapshot('waiting'), after: h.snapshot('resetting') }, { params: { gameId: 'room' } });
  const room = h.data.games.room;
  assert.equal(room.state, 'waiting');
  for (const key of ['users', 'secrets', 'names', 'voice', 'locked', 'startedAt', 'eliminated']) assert.equal(room[key], undefined);
  assert.equal(room.name, 'room');
  assert.equal(room.pass, 'ABCDEF');
  assert.equal(room.presence.alice.online, true);
});

test('delayed reset handler cannot clear an already reopened room or recreate a deleted room', async () => {
  const h = harness({ games: { room: { state: 'waiting', users: { alice: { real: 'New Alice' } }, secrets: { alice: 'pear' } } } });
  const event = { before: h.snapshot('playing'), after: h.snapshot('resetting') };
  await h.exports.roomState(event, { params: { gameId: 'room' } });
  assert.equal(h.data.games.room.secrets.alice, 'pear');
  await h.ref('games/room').set(null);
  await h.exports.roomState(event, { params: { gameId: 'room' } });
  assert.equal(h.data.games.room, undefined);
});

test('the server finishes ending a room that no page is open to finish', async () => {
  const room = { state: 'deleting', name: 'audit', pass: 'ABCDEF', users: { alice: { real: 'Alice', clan: 'Alice' } }, secrets: { alice: 'apple' } };
  const end = (h, gameId = 'room') => h.exports.roomState({ before: h.snapshot('waiting'), after: h.snapshot('deleting') }, { params: { gameId } });
  // As in the real database, a transaction first runs on an empty local cache, and only an
  // answer other than undefined goes to the server, which retries it with the stored value.
  let h;
  const database = { ref: target => {
    const base = h.ref(target);
    return { ...base, transaction: async callback => callback(null) === undefined ? { committed: false } : base.transaction(callback) };
  } };
  h = harness({ games: { room }, roomNames: { audit: { ABCDEF: 'room' } }, meta: { seen: { room: 1 } } }, {}, { database });
  await end(h);
  assert.equal(h.data.games.room, undefined);
  assert.equal(h.data.roomNames.audit.ABCDEF, undefined);
  assert.equal(h.data.meta.seen.room, undefined);

  // A delayed or repeated event, after a page ended the room and someone reused the name,
  // leaves the new room and its name alone.
  const next = { state: 'waiting', name: 'audit', pass: 'ABCDEF', users: { bob: { real: 'Bob', clan: 'Bob' } } };
  const reused = harness({ games: { room2: next }, roomNames: { audit: { ABCDEF: 'room2' } } });
  await end(reused);
  assert.deepEqual(reused.data, { games: { room2: next }, roomNames: { audit: { ABCDEF: 'room2' } } });

  // A room that is not being ended stays, and a name that points at another room is kept.
  const stray = harness({ games: { room: { ...room, state: 'waiting' }, other: { ...room } }, roomNames: { audit: { ABCDEF: 'room' } } });
  await end(stray);
  assert.equal(stray.data.games.room.state, 'waiting');
  await end(stray, 'other');
  assert.equal(stray.data.games.other, undefined);
  assert.equal(stray.data.roomNames.audit.ABCDEF, 'room');
});

test('a revealed room that its last player leaves opens the next round', async () => {
  const room = extra => ({
    state: 'waiting', locked: true, name: 'room', pass: 'ABCDEF', names: ['otter'], startedAt: 1,
    users: { '-NbotKey000000000001': { real: 'Bot', clan: 'Bot', fakeBadge: true } },
    secrets: { '-NbotKey000000000001': 'apple' }, captures: { x: { leader: 'y', via: 'x' } }, ...extra
  });
  const left = { params: { gameId: 'room', userId: 'alice' } };
  const h = harness({ games: { room: room() } });
  await h.exports.roomEmptied(h.snapshot({ real: 'Alice', clan: 'Alice' }), left);
  const game = h.data.games.room;
  assert.equal(game.state, 'waiting');
  for (const key of ['users', 'secrets', 'names', 'locked', 'startedAt', 'captures']) assert.equal(game[key], undefined);
  assert.equal(game.name, 'room');

  // A player still in the room, a room that is not revealed, or one already closing stays as it is.
  await Promise.all([
    { users: { bob: { real: 'Bob', clan: 'Bob' } }, captures: {} },
    { locked: undefined },
    { state: 'resetting' },
    { state: 'deleting' }
  ].map(async extra => {
    const other = harness({ games: { room: room(extra) } });
    const before = structuredClone(other.data.games.room);
    await other.exports.roomEmptied(other.snapshot({ real: 'Alice', clan: 'Alice' }), left);
    assert.deepEqual(other.data.games.room, before);
  }));
  // A deleted room stays deleted.
  const gone = harness({ games: {} });
  await gone.exports.roomEmptied(gone.snapshot({ real: 'Alice', clan: 'Alice' }), left);
  assert.equal(gone.data.games.room, undefined);
});

test('a human entry carrying a bot marker from an older page still counts as a player', async () => {
  // Bots sit on push-id keys. Rooms from before the rules required that can still hold the
  // marker on a signed-in player's entry.
  const h = harness({ games: { room: {
    state: 'waiting', locked: true, name: 'room', pass: 'ABCDEF', names: ['otter', 'apple'], startedAt: 1, roundId: 'round',
    users: { bob: { real: 'Bob', clan: 'Bob', fakeBadge: true }, '-NbotKey000000000001': { real: 'Bot', clan: 'Bot', fakeBadge: true } },
    secrets: { bob: 'otter', '-NbotKey000000000001': 'apple' }
  } } });
  const before = structuredClone(h.data.games.room);
  await h.exports.roomEmptied(h.snapshot({ real: 'Alice', clan: 'Alice' }), { params: { gameId: 'room', userId: 'alice' } });
  assert.deepEqual(h.data.games.room, before);
});

test('the deletion trigger repairs captures left by an older page and preserves the next Undo', async () => {
  const { capturePlan, departurePlan, releasePlan } = await import('../../public/captures.js');
  const users = Object.fromEntries(['alice', 'bob', 'cara', 'dan'].map(id => [id, { real: id, clan: id }]));
  const h = harness({ games: { room: { state: 'waiting', locked: true, users } } });
  const room = h.ref('games/room');
  await room.update(capturePlan({}, 'alice', 'bob'));
  await room.update(capturePlan(h.data.games.room.captures, 'bob', 'cara'));
  await room.update(capturePlan(h.data.games.room.captures, 'cara', 'dan'));
  const before = structuredClone(h.data.games.room.captures);
  const expected = departurePlan(before, 'bob');
  await room.update({ 'users/bob': null });
  await h.exports.roomEmptied(h.snapshot(users.bob), { params: { gameId: 'room', userId: 'bob' } });
  const game = h.data.games.room;
  for (const [path, capture] of Object.entries(expected)) {
    const id = path.slice('captures/'.length);
    assert.deepEqual(game.captures[id], capture === null ? undefined : capture);
  }
  assert.deepEqual(game.captures.alice, { leader: 'dan', via: 'cara', back: 'alice' });
  await room.update(releasePlan(game.captures, 'cara', game.users));
  assert.deepEqual(game.captures.alice, { leader: 'cara', via: 'alice' });
  // Duplicate delivery and a delayed event after Bob rejoins must preserve valid captures.
  await room.update({ 'users/bob': { real: 'Bob', clan: 'Bob' }, ...capturePlan(game.captures, 'bob', 'dan') });
  const rejoined = structuredClone(game);
  await h.exports.roomEmptied(h.snapshot(users.bob), { params: { gameId: 'room', userId: 'bob' } });
  assert.deepEqual(h.data.games.room, rejoined);
});

test('the deletion trigger frees a departed leader\'s followers and normalizes a missing current via', async () => {
  const h = harness({ games: { room: {
    state: 'waiting', locked: true,
    users: { alice: { real: 'Alice' }, cara: { real: 'Cara' }, eve: { real: 'Eve' } },
    captures: { alice: { leader: 'cara', via: 'bob', back: 'alice' }, eve: { leader: 'bob', via: 'eve' }, bob: { leader: 'cara', via: 'bob' } }
  } } });
  await h.exports.roomEmptied(h.snapshot({ real: 'Bob' }), { params: { gameId: 'room', userId: 'bob' } });
  assert.deepEqual(h.data.games.room.captures, { alice: { leader: 'cara', via: 'alice' } });
  await h.exports.roomEmptied(h.snapshot({ real: 'Bob' }), { params: { gameId: 'room', userId: 'bob' } });
  assert.deepEqual(h.data.games.room.captures, { alice: { leader: 'cara', via: 'alice' } });
});

test('the deletion trigger removes claims on a departed player or naming them as leader', async () => {
  const h = harness({ games: { room: {
    state: 'waiting', locked: true,
    users: { alice: { real: 'Alice' }, cara: { real: 'Cara' }, dan: { real: 'Dan' } },
    claims: { bob: { leader: 'alice', by: 'bob' }, cara: { leader: 'bob', by: 'alice' }, dan: { leader: 'alice', by: 'bob' } }
  } } });
  await h.exports.roomEmptied(h.snapshot({ real: 'Bob' }), { params: { gameId: 'room', userId: 'bob' } });
  assert.deepEqual(h.data.games.room.claims, { dan: { leader: 'alice', by: 'bob' } });
  // A delayed or repeated event after Bob is back keeps a new claim on him.
  await h.ref('games/room').update({ 'users/bob': { real: 'Bob' }, 'claims/bob': { leader: 'cara', by: 'alice' } });
  const before = structuredClone(h.data.games.room);
  await h.exports.roomEmptied(h.snapshot({ real: 'Bob' }), { params: { gameId: 'room', userId: 'bob' } });
  assert.deepEqual(h.data.games.room, before);
});

test('a departure with valid captures avoids a whole-room transaction', async () => {
  let ref;
  let transactions = 0;
  const database = { ref: target => ref(target) };
  const h = harness({ games: { room: {
    state: 'waiting', locked: true, users: { alice: { real: 'Alice' }, cara: { real: 'Cara' } },
    captures: { alice: { leader: 'cara', via: 'alice' } }, voice: { 0: 'clip' }, replay: { count: 2 }
  } } }, {}, { database });
  ref = target => {
    const base = h.ref(target);
    return { ...base, transaction: callback => { transactions++; return base.transaction(callback); } };
  };
  const before = structuredClone(h.data.games.room);
  await h.exports.roomEmptied(h.snapshot({ real: 'Bob' }), { params: { gameId: 'room', userId: 'bob' } });
  assert.equal(transactions, 0);
  assert.deepEqual(h.data.games.room, before);
});

test('capture cleanup rechecks the roster after the preliminary reads', async () => {
  let ref;
  let transactions = 0;
  const database = { ref: target => ref(target) };
  const captures = { alice: { leader: 'cara', via: 'bob', back: 'alice' } };
  const h = harness({ games: { room: {
    state: 'waiting', locked: true, users: { alice: { real: 'Alice' }, cara: { real: 'Cara' } }, captures
  } } }, {}, { database });
  ref = target => {
    const base = h.ref(target);
    return { ...base, transaction: async callback => {
      transactions++;
      // A delayed deletion event races with Bob rejoining before the transaction.
      await base.update({ 'users/bob': { real: 'Bob' } });
      return base.transaction(callback);
    } };
  };
  await h.exports.roomEmptied(h.snapshot({ real: 'Bob' }), { params: { gameId: 'room', userId: 'bob' } });
  assert.equal(transactions, 1);
  assert.deepEqual(h.data.games.room.captures, captures);
  assert.equal(h.data.games.room.users.bob.real, 'Bob');
});

test('a room emptied after its reveal stays a full idle spell, however old it is', async () => {
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const room = extra => ({
    state: 'waiting', locked: true, name: 'room', pass: 'ABCDEF', names: ['otter'],
    createdAt: now - 13 * hour, startedAt: now - 5 * 60 * 1000, ...extra
  });
  const h = harness({ games: { room: room() }, roomNames: { room: { ABCDEF: 'room' } } });
  // The last player leaves, taking their presence entry, and the server opens the next round.
  await h.exports.roomEmptied(h.snapshot({ real: 'Alice', clan: 'Alice' }), { params: { gameId: 'room', userId: 'alice' } });
  assert.equal(h.data.games.room.startedAt, undefined);
  await h.exports.dailySweep();
  assert.equal(h.data.games.room?.name, 'room');
  assert.equal(h.data.roomNames.room?.ABCDEF, 'room');

  // A room whose last activity is past the threshold still goes.
  const idle = harness({ games: { room: room({ startedAt: undefined, activeAt: now - 13 * hour }) }, roomNames: { room: { ABCDEF: 'room' } } });
  await idle.exports.dailySweep();
  assert.equal(idle.data.games.room, undefined);
  assert.equal(idle.data.roomNames.room?.ABCDEF, undefined);
});

const botKey = i => `-${String(i).padStart(19, '0')}`;
const roster = (humans, bots = 0) => Object.fromEntries([
  ...Array.from({ length: humans }, (_, i) => [`player${i}`, { real: `Player ${i}` }]),
  ...Array.from({ length: bots }, (_, i) => [botKey(i), { real: `Bot ${i}`, fakeBadge: true }])
]);
const seated = (users, extra = {}) => ({
  state: 'waiting', users, secrets: Object.fromEntries(Object.keys(users).map(id => [id, 'otter'])), ...extra
});
// Changes the roster in one write, and returns the trigger that write starts.
const rosterWrite = (h, { add = {}, remove = [] }) => {
  const { users, secrets } = h.data.games.room;
  const before = h.snapshot(structuredClone(users));
  Object.entries(add).forEach(([id, user]) => { users[id] = user; secrets[id] = 'otter'; });
  remove.forEach(id => { delete users[id]; delete secrets[id]; });
  const after = h.snapshot(structuredClone(users));
  const timestamp = new Date().toISOString();
  return () => h.exports.roomSeats({ before, after }, { params: { gameId: 'room' }, timestamp });
};
const joins = (h, ...ids) => ids.map(id => rosterWrite(h, { add: { [id]: { real: id } } }));
const bot = i => ({ [botKey(i)]: { real: `Bot ${i}`, fakeBadge: true } });
const ids = room => Object.keys(room.users).sort();

test('the thirtieth player marks the room full, and a free seat clears the mark', async () => {
  const h = harness({ games: { room: seated(roster(28)) } });
  await joins(h, 'lee')[0]();
  assert.equal(h.data.games.room.full, undefined);
  await rosterWrite(h, { add: bot(0) })();
  assert.equal(h.data.games.room.full, true);
  await rosterWrite(h, { remove: ['player3'] })();
  assert.equal(h.data.games.room.full, undefined);
  assert.equal(ids(h.data.games.room).length, 29);
});

test('players who joined in time keep their seats, whatever order the triggers run in', async () => {
  const orders = [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 4, 0, 3, 1]];
  await Promise.all(orders.map(async order => {
    const h = harness({ games: { room: seated(roster(28)) } });
    const triggers = joins(h, 'lee', 'mia', 'ned', 'ola', 'pam');
    await order.reduce((previous, i) => previous.then(triggers[i]), Promise.resolve());
    const { room } = h.data.games;
    assert.deepEqual(ids(room), [...Object.keys(roster(28)), 'lee', 'mia'].sort());
    assert.equal(room.full, true);
  }));
});

test('a late player keeps the seat when someone else has left by then', async () => {
  const h = harness({ games: { room: seated(roster(30)) } });
  const [late] = joins(h, 'lee');
  const left = rosterWrite(h, { remove: ['player3'] });
  await late();
  await left();
  assert.ok(h.data.games.room.users.lee);
  assert.equal(ids(h.data.games.room).length, 30);
  assert.equal(h.data.games.room.full, true);
});

test('bots past the limit are removed newest first, and never the ones already there', async () => {
  const crowded = harness({ games: { room: seated(roster(5)) } });
  await rosterWrite(crowded, { add: Object.assign({ lee: { real: 'Lee' } }, ...Array.from({ length: 500 }, (_, i) => bot(i))) })();
  const { room } = crowded.data.games;
  assert.deepEqual(ids(room), ['lee', ...Object.keys(roster(5, 24))].sort());
  assert.deepEqual(Object.keys(room.secrets).sort(), ids(room));
  assert.equal(room.full, true);
  // A script can pick a key that sorts before the bots already in the room.
  const full = harness({ games: { room: seated(roster(5, 25)) } });
  await rosterWrite(full, { add: { [`-${'-'.repeat(19)}`]: { real: 'Bot', fakeBadge: true } } })();
  assert.deepEqual(ids(full.data.games.room), Object.keys(roster(5, 25)).sort());
});

test('a crowd of bots is removed in writes small enough for Firebase to accept', async () => {
  const store = harness({ games: { room: seated(roster(5)) } });
  const removals = { users: [], secrets: [] };
  const wrap = (ref, name) => {
    const transaction = async change => {
      const count = () => Object.keys(store.data.games.room[name]).length;
      const before = count();
      const result = await ref.transaction(change);
      removals[name]?.push(before - count());
      return result;
    };
    const update = change => {
      removals[name]?.push(Object.keys(change).length);
      return ref.update(change);
    };
    return { ...ref, child: key => wrap(ref.child(key), key), transaction, update };
  };
  const database = { ref: target => wrap(store.ref(target)) };
  const h = { ...harness({}, {}, { database }), data: store.data };
  await rosterWrite(h, { add: Object.assign({}, ...Array.from({ length: 1100 }, (_, i) => bot(i))) })();
  const { room } = h.data.games;
  assert.equal(ids(room).length, 30);
  assert.deepEqual(Object.keys(room.secrets).sort(), ids(room));
  const total = counts => counts.reduce((sum, count) => sum + count, 0);
  assert.equal(total(removals.users), 1075);
  assert.equal(total(removals.secrets), 1075);
  // One write may start at most 1,000 functions: one for each seat and one for the roster, or two for each secret.
  assert.ok(removals.users.every(removed => removed + 1 <= 1000), `removed ${removals.users}`);
  assert.ok(removals.secrets.every(removed => removed * 2 <= 1000), `cleared ${removals.secrets}`);
});

test('a revealed round and a room from before the limit keep their players', async () => {
  const h = harness({ games: { room: seated(roster(32, 4), { state: 'playing', locked: true }) } });
  await rosterWrite(h, { remove: ['player31'] })();
  assert.deepEqual(ids(h.data.games.room), Object.keys(roster(31, 4)).sort());
  h.data.games.room = seated(roster(34));
  await rosterWrite(h, { remove: ['player33'] })();
  assert.deepEqual(ids(h.data.games.room), Object.keys(roster(33)).sort());
  assert.equal(h.data.games.room.full, true);
});

// Runs `between` just before the first write of the flag, after the roster was read.
const interrupted = (initial, between) => {
  const store = harness(initial);
  let pending = between;
  const wrap = ref => ({ ...ref, child: key => {
    const child = wrap(ref.child(key));
    if (key !== 'full') return child;
    return { ...child, set: async value => {
      const run = pending;
      pending = null;
      await run?.(store);
      return child.set(value);
    } };
  } });
  const h = harness({}, {}, { database: { ref: target => wrap(store.ref(target)) } });
  return { ...h, data: store.data };
};

test('a seat freed while the room is being marked full does not leave it marked', async () => {
  const h = interrupted({ games: { room: seated(roster(29)) } }, store => rosterWrite(store, { remove: ['player3'] })());
  await joins(h, 'lee')[0]();
  assert.equal(ids(h.data.games.room).length, 29);
  assert.equal(h.data.games.room.full, undefined);
});

test('a room deleted while it is being marked full does not come back', async () => {
  const h = interrupted({ games: { room: seated(roster(29)) } }, store => { delete store.data.games.room; });
  await joins(h, 'lee')[0]();
  assert.equal(h.data.games.room?.full, undefined);
});

test('writes that never stop elsewhere in the room cannot keep the limit from being applied', async () => {
  // The Admin SDK gives up on a transaction after 25 conflicts; this is what it throws.
  const store = harness({ games: { room: seated(roster(30)) } });
  const database = { ref: target => ({ ...store.ref(target), transaction: () => Promise.reject(new Error('maxretry')) }) };
  const h = { ...harness({}, {}, { database }), data: store.data };
  await joins(h, 'lee')[0]();
  assert.deepEqual(ids(h.data.games.room), Object.keys(roster(30)).sort());
  assert.equal(h.data.games.room.full, true);
});

// Changes how the transaction that removes late players runs. Waits pass at once.
const removing = (users, transact, waits = []) => {
  const wait = (resolve, ms) => { waits.push(ms); setImmediate(() => resolve()); };
  const store = harness({ games: { room: { ...seated(users), secrets: Object.fromEntries(Object.keys(users).map(id => [id, `${id}-name`])) } } },
    { recording: async () => null });
  const wrap = (ref, name) => ({ ...ref, child: key => wrap(ref.child(key), key),
    transaction: change => name === 'users' ? transact(() => ref.transaction(change), store) : ref.transaction(change) });
  return { ...harness({}, {}, { database: { ref: target => wrap(store.ref(target)) }, setTimeout: wait }), data: store.data };
};
const begin = store => store.exports.flashNames({ text: 'room' }, { auth: { uid: 'player0' } });

test('nobody is removed when someone leaves and the round starts first', async () => {
  let left;
  const h = removing(roster(30), async (remove, store) => {
    left = rosterWrite(store, { remove: ['player3'] });
    await begin(store);
    return remove();
  });
  await joins(h, 'lee')[0]();
  await left();
  const { room } = h.data.games;
  assert.equal(room.locked, true);
  assert.ok(room.users.lee);
  assert.equal(ids(room).length, 30);
  assert.deepEqual([...room.nameOwners].sort(), ids(room));
});

test('a round started right after a late player is removed reveals only players in the room', async () => {
  const h = removing(roster(30), async (remove, store) => {
    store.data.games.room.secrets.lee = 'lee-name';
    const result = await remove();
    await begin(store);
    return result;
  });
  await joins(h, 'lee')[0]();
  const { room } = h.data.games;
  assert.equal(room.locked, true);
  assert.deepEqual(ids(room), Object.keys(roster(30)).sort());
  assert.deepEqual([...room.nameOwners].sort(), ids(room));
  assert.deepEqual([...room.names].sort(), ids(room).map(id => `${id}-name`).sort());
});

test('a player who joins again right after being removed keeps the new secret', async () => {
  let removals = 0;
  const h = removing(roster(30), async (remove, store) => {
    const result = await remove();
    if (removals++ > 0) return result;
    const { room } = store.data.games;
    delete room.users.player3;
    room.users.lee = { real: 'Lee', clan: 'Lee' };
    room.secrets.lee = 'plum';
    return result;
  });
  await joins(h, 'lee')[0]();
  assert.ok(h.data.games.room.users.lee);
  assert.equal(h.data.games.room.secrets.lee, 'plum');
});

test('a late player is still removed when a crowd of joins uses up the retries', async () => {
  let refusals = 2;
  const h = removing(roster(30), remove => refusals-- > 0 ? Promise.reject(new Error('maxretry')) : remove());
  await joins(h, 'lee')[0]();
  assert.deepEqual(ids(h.data.games.room), Object.keys(roster(30)).sort());
  // It gives up in the end, and other errors are not retried.
  await Promise.all([['maxretry', 6], ['disconnect', 1]].map(async ([message, expected]) => {
    let runs = 0;
    const waits = [];
    const failing = removing(roster(30), () => { runs++; return Promise.reject(new Error(message)); }, waits);
    await assert.rejects(joins(failing, 'lee')[0](), new RegExp(message));
    assert.equal(runs, expected);
    // Long enough in all for a crowd to finish joining, and within the function's 60 seconds.
    assert.deepEqual(waits, message === 'maxretry' ? [500, 1000, 2000, 4000, 8000] : []);
  }));
});

test('a reset while a late removal waits to try again keeps everyone in the next round', async () => {
  const h = removing(roster(30), (remove, store) => {
    if (store.data.games.room.activeAt) return remove();
    // The room is reset, and as many join again, before the next try.
    store.data.games.room = seated({ ...roster(30), lee: { real: 'Lee' } }, { activeAt: Date.now() + 1 });
    return Promise.reject(new Error('maxretry'));
  });
  await joins(h, 'lee')[0]();
  assert.equal(ids(h.data.games.room).length, 31);
});

test('one failed write leaves at most one batch of secrets from removed bots', async () => {
  const crowd = Object.assign({}, ...Array.from({ length: 1100 }, (_, i) => bot(i)));
  // Refuses the second write of one kind.
  const refusing = async kind => {
    const store = harness({ games: { room: seated(roster(5)) } });
    let writes = 0;
    const wrap = (ref, name) => {
      const run = method => change => name === kind && ++writes === 2 ? Promise.reject(new Error('disconnect')) : ref[method](change);
      return { ...ref, child: key => wrap(ref.child(key), key), transaction: run('transaction'), update: run('update') };
    };
    const h = { ...harness({}, {}, { database: { ref: target => wrap(store.ref(target)) } }), data: store.data };
    await assert.rejects(rosterWrite(h, { add: crowd })(), /disconnect/);
    const { room } = store.data.games;
    return { seats: ids(room).length, left: Object.keys(room.secrets).filter(id => !room.users[id]).length };
  };
  assert.deepEqual(await refusing('secrets'), { seats: 30, left: 300 });
  assert.deepEqual(await refusing('users'), { seats: 805, left: 0 });
});

test('a reset empties a full room', async () => {
  const h = harness({ games: { room: seated(roster(30), { state: 'resetting', locked: true, full: true }) } });
  await h.exports.roomState({ before: h.snapshot('playing'), after: h.snapshot('resetting') }, { params: { gameId: 'room' } });
  assert.equal(h.data.games.room.users, undefined);
  assert.equal(h.data.games.room.full, undefined);
});

test('a removal left over from an earlier round leaves the next round alone', async () => {
  const h = harness({ games: { room: seated(roster(30)) } });
  const [late] = joins(h, 'lee');
  // The room is reset, and as many join again before the removal runs.
  h.data.games.room = seated({ ...roster(30), lee: { real: 'Lee' } }, { activeAt: Date.now() + 1 });
  await late();
  assert.ok(h.data.games.room.users.lee);
  assert.equal(ids(h.data.games.room).length, 31);
});

test('a bot added again under the same key keeps its new secret', async () => {
  const h = removing(roster(30), async (remove, store) => {
    const result = await remove();
    // A reset, then a new bot under the old key, before the secrets are cleared.
    store.data.games.room = seated(bot(0));
    store.data.games.room.secrets[botKey(0)] = 'plum';
    return result;
  });
  await rosterWrite(h, { add: bot(0) })();
  assert.equal(h.data.games.room.secrets[botKey(0)], 'plum');
});

const leave = h => h.exports.roomEmptied(h.snapshot({ real: 'Alice' }), { params: { gameId: 'room', userId: 'alice' } });

test('a full waiting room left with only bots opens the next round', async () => {
  const h = harness({ games: { room: seated(roster(0, 30), { full: true, name: 'room' }) } });
  await leave(h);
  const { room } = h.data.games;
  assert.deepEqual([room.state, room.name, room.users, room.secrets, room.full], ['waiting', 'room', undefined, undefined, undefined]);
  // With a seat free, or a player still there, the room stays as it is.
  await Promise.all([roster(0, 29), roster(1, 29)].map(async users => {
    const other = harness({ games: { room: seated(users) } });
    const before = structuredClone(other.data);
    await leave(other);
    assert.deepEqual(other.data, before);
  }));
});

// Refuses, as Firebase does, a write that would start more than 1,000 functions: one for each
// player removed and two for each secret cleared.
const limited = initial => {
  const store = harness(initial);
  const removed = (before, after) => Object.keys(before || {}).filter(id => !after?.[id]).length;
  const read = () => structuredClone(store.data.games || {});
  const started = (before, after) => Object.entries(before).reduce((sum, [id, room]) =>
    sum + removed(room.users, after[id]?.users) + 2 * removed(room.secrets, after[id]?.secrets), 0);
  const guard = method => async change => {
    const before = read();
    const result = method(change); // the write is made before this returns
    if (started(before, read()) <= 1000) return result;
    store.data.games = before;
    throw new Error('TRIGGER_PAYLOAD_TOO_LARGE');
  };
  const wrap = ref => ({ ...ref, child: key => wrap(ref.child(key)),
    set: guard(ref.set), update: guard(ref.update), transaction: guard(ref.transaction) });
  return { ...harness({}, {}, { database: { ref: target => wrap(store.ref(target)) } }), data: store.data };
};
const crowdedRoom = extra => seated(roster(1, 500), { name: 'room', pass: 'ABCDEF', ...extra });
const change = (h, state) => h.exports.roomState({ before: h.snapshot('waiting'), after: h.snapshot(state) }, { params: { gameId: 'room' } });

test('a room with hundreds of bots or leftover secrets can be reset and ended', async () => {
  const leftovers = { ...crowdedRoom({ state: 'resetting' }), users: roster(2) };
  await Promise.all([crowdedRoom({ state: 'resetting' }), leftovers].map(async room => {
    const h = limited({ games: { room } });
    await change(h, 'resetting');
    const { state, users, secrets, name } = h.data.games.room;
    assert.deepEqual([state, users, secrets, name], ['waiting', undefined, undefined, 'room']);
  }));
  const ended = limited({ games: { room: crowdedRoom({ state: 'deleting' }) }, roomNames: { room: { ABCDEF: 'room' } } });
  await change(ended, 'deleting');
  assert.equal(ended.data.games.room, undefined);
  assert.equal(ended.data.roomNames.room.ABCDEF, undefined);
});

// Every second write to the room gives up, starting with the first or the second one.
const refusing = (store, writes) => {
  const wrap = ref => ({ ...ref, child: key => wrap(ref.child(key)),
    transaction: update => writes++ % 2 ? Promise.reject(new Error('maxretry')) : ref.transaction(update) });
  const ref = target => target.startsWith('games/') ? wrap(store.ref(target)) : store.ref(target);
  return harness({}, {}, { database: { ref }, setTimeout: resolve => { setImmediate(() => resolve()); } });
};

test('a reset still finishes when writes in the room use up the retries', async () => {
  await Promise.all([crowdedRoom({ state: 'resetting' }), seated(roster(2), { state: 'resetting' })].map(async room => {
    const store = harness({ games: { room } });
    await change(refusing(store, 0), 'resetting');
    assert.deepEqual([store.data.games.room.state, store.data.games.room.users], ['waiting', undefined]);
  }));
});

test('ending a room still finishes when writes in the room use up the retries', async () => {
  await Promise.all([crowdedRoom, extra => seated(roster(2), { name: 'room', pass: 'ABCDEF', ...extra })].flatMap(room => [0, 1].map(async first => {
    const store = harness({ games: { room: room({ state: 'deleting' }) }, roomNames: { room: { ABCDEF: 'room' } } });
    await change(refusing(store, first), 'deleting');
    assert.deepEqual([store.data.games.room, store.data.roomNames.room.ABCDEF], [undefined, undefined]);
  })));
});

test('a closed room left with only bots still opens when writes in the room use up the retries', async () => {
  const store = harness({ games: { room: seated(roster(0, 30), { full: true }) } });
  await leave(refusing(store, 1));
  assert.deepEqual([store.data.games.room.state, store.data.games.room.users], ['waiting', undefined]);
});

test('a crowded room that has moved on is not cleared by a delayed reset', async () => {
  const h = limited({ games: { room: crowdedRoom() } });
  const before = structuredClone(h.data);
  await change(h, 'resetting');
  assert.deepEqual(h.data, before);
});

test('a reset delivered twice leaves the next round alone, however late the second one writes', async () => {
  const h = harness({ games: { room: crowdedRoom({ state: 'resetting' }) } });
  let release;
  const released = new Promise(resolve => { release = resolve; });
  const held = ref => {
    const late = method => async change => { await released; return ref[method](change); };
    return { ...ref, child: key => held(ref.child(key)), update: late('update'), transaction: late('transaction') };
  };
  const repeated = harness({}, {}, { database: { ref: target => held(h.ref(target)) } });
  const second = change(repeated, 'resetting');
  await change(h, 'resetting');
  // Everyone joins again before the second run writes anything.
  Object.assign(h.data.games.room, seated(roster(1, 500)));
  const before = structuredClone(h.data);
  release();
  await second;
  assert.deepEqual(h.data, before);
});

test('a crowded room left with only bots is handed to the reset', async () => {
  const h = limited({ games: { room: seated(roster(0, 500), { locked: true }) } });
  await leave(h);
  assert.equal(h.data.games.room.state, 'resetting');
  await change(h, 'resetting');
  assert.deepEqual([h.data.games.room.state, h.data.games.room.users], ['waiting', undefined]);
});

test('the sweep removes a crowded room, and one that fails does not stop it', async () => {
  const store = limited({ games: { stuck: crowdedRoom({ createdAt: 1 }), room: crowdedRoom({ createdAt: 1 }), small: seated(roster(2), { createdAt: 1 }) }, roomNames: { room: { ABCDEF: 'room' } } });
  await store.exports.dailySweep();
  assert.equal(Object.keys(store.data.games).length, 0);
  const base = harness({ games: { stuck: { createdAt: 1 }, room: { createdAt: 1, name: 'room', pass: 'ABCDEF' } }, roomNames: { room: { ABCDEF: 'room' } } });
  const slow = () => new Promise(resolve => { setTimeout(resolve, 5); });
  const database = { ref: target => {
    const ref = base.ref(target);
    if (target === 'games/stuck') return { ...ref, transaction: () => Promise.reject(new Error('disconnect')) };
    return target === 'games/room' ? { ...ref, transaction: fn => slow().then(() => ref.transaction(fn)) } : ref;
  } };
  await harness({}, {}, { database }).exports.dailySweep();
  assert.deepEqual(Object.keys(base.data.games), ['stuck']);
  assert.equal(base.data.roomNames.room.ABCDEF, undefined);
});
