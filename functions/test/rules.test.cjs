// @ts-nocheck -- existing strict-lint exception, tracked in #266
const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');

const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!host) throw new Error('Start the database emulator and set FIREBASE_DATABASE_EMULATOR_HOST to run rule checks.');
const namespace = 'demo-empire-rules';
const apps = [];
function client(uid, name = uid) {
  const app = initializeApp({
    projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com`,
    databaseAuthVariableOverride: { uid }
  }, `rules-${name}`);
  apps.push(app);
  return getDatabase(app);
}
const alice = client('alice');
const outsider = client('outsider');
const bobCaptures = client('bob', 'bob-captures');
async function request(target, method, body, admin = false) {
  return fetch(`http://${host}/${target}.json?ns=${namespace}`, {
    method, headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: 'Bearer owner' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}
const player = name => ({ real: name, clan: name });
async function seed(id, extra = {}) {
  const response = await request(`games/${id}`, 'PUT', {
    state: 'waiting', name: id, pass: 'ABCDEF', users: { alice: player('Alice'), bob: player('Bob') },
    secrets: { alice: 'otter', bob: 'apple' }, ...extra
  }, true);
  assert.equal(response.status, 200);
}
before(async () => {
  await request('', 'DELETE', undefined, true);
  const rules = fs.readFileSync(path.join(__dirname, '../../database.rules.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const response = await request('.settings/rules', 'PUT', JSON.parse(rules), true);
  assert.equal(response.status, 200, await response.text());
});
after(async () => { await Promise.all(apps.map(app => deleteApp(app))); });

test('outsiders cannot reset, end, interrupt, or delete a room', async () => {
  await seed('controls', { state: 'playing', startedAt: Date.now(), revealEndsAt: Date.now() + 8000, names: ['otter', 'apple'], locked: true });
  await Promise.all(['resetting', 'deleting', 'waiting'].map(async state => {
    assert.equal((await request('games/controls/state', 'PUT', state)).status, 401);
    await assert.rejects(outsider.ref('games/controls/state').set(state), /permission/i);
  }));
  await assert.rejects(alice.ref('games/controls/state').set('waiting'), /permission/i);
  assert.equal((await request('games/controls', 'DELETE')).status, 401);
  await assert.rejects(outsider.ref('games/controls').remove(), /permission/i);
  await alice.ref('games/controls/state').set('deleting');
  assert.equal((await request('games/controls', 'DELETE')).status, 401);
  await assert.rejects(outsider.ref('games/controls').remove(), /permission/i);
  await alice.ref('games/controls').remove();
});

test('members may reset; client bulk cleanup and reopening are denied', async () => {
  await seed('reset');
  await alice.ref('games/reset/state').set('resetting');
  await assert.rejects(alice.ref('games/reset/state').set('waiting'), /permission/i);
  await assert.rejects(outsider.ref('games/reset/users').remove(), /permission/i);
  await assert.rejects(outsider.ref('games/reset/secrets').remove(), /permission/i);
});

test('only a member can complete an elapsed reveal', async () => {
  await seed('complete', { state: 'playing', names: ['otter', 'apple'], startedAt: Date.now() - 9000, revealEndsAt: Date.now() - 1000, locked: true });
  await assert.rejects(outsider.ref('games/complete/state').set('waiting'), /permission/i);
  await alice.ref('games/complete/state').set('waiting');
});

test('public invitation lookup, authenticated room creation, and joining remain usable', async () => {
  const id = '-review-room-0000001';
  await alice.ref().update({
    [`games/${id}`]: { state: 'waiting', createdAt: Date.now(), name: 'public-invite', pass: 'ABCDEF' },
    'roomNames/public-invite/ABCDEF': id
  });
  assert.equal((await request('roomNames/public-invite/ABCDEF', 'GET')).status, 200);
  assert.equal((await request(`games/${id}/state`, 'GET')).status, 200);
  await outsider.ref(`games/${id}`).update({ 'users/outsider': player('Guest'), 'secrets/outsider': 'pear' });
  await outsider.ref(`games/${id}/state`).set('resetting');
});

test('crest saves accept legacy, trim, emblem color and tone formats, rejecting malformed parts', async () => {
  await seed('crest-formats');
  const crest = alice.ref('games/crest-formats/users/alice/crest');
  await Promise.all(['hoplon.crimson.plain.lion.gold', 'hoplon.crimson.plain.lion.gold.riveted', 'hoplon.crimson.plain.lion.gold.riveted.yellow', 'hoplon.lightvermilion.plain.lion.gold.riveted.darkcrimson'].map(value => crest.set(value)));
  await Promise.all([
    'hoplon.crimson.plain.lion',
    'hoplon.crimson.plain.lion.gold.riveted.yellow.extra',
    'hoplon.crimson.plain.lion.gold.a',
    'hoplon.crimson.plain.lion.gold.abcdefghijklmno',
    'hoplon.crimson.plain.lion.gold.Riveted',
    'hoplon.crimson.plain.lion.gold.riveted1',
    'hoplon.crimson.plain.lion.gold.',
    42
  ].map(value => assert.rejects(crest.set(value), /permission/i)));
});


// Bots live under push ids (public/bots.js); sign-in ids never start with "-".
const botKey = n => `-NbotKey${String(n).padStart(12, '0')}`;

test('only members can manage bots or remove offline players', async () => {
  await seed('players', { presence: { bob: { online: false, lastSeen: Date.now() - 700000 } } });
  const bot = { real: 'Bot', clan: 'Bot', fakeBadge: true };
  const key = botKey(1);
  const add = { [`users/${key}`]: bot, [`secrets/${key}`]: 'robot' };
  await assert.rejects(outsider.ref('games/players').update(add), /permission/i);
  await alice.ref('games/players').update(add);
  await assert.rejects(outsider.ref(`games/players/users/${key}`).remove(), /permission/i);
  await assert.rejects(outsider.ref('games/players/users/bob').remove(), /permission/i);
  await alice.ref('games/players').update({ [`users/${key}`]: null, [`secrets/${key}`]: null });
  await alice.ref('games/players').update({ 'users/bob': null, 'secrets/bob': null });
});

test('no secret can be added for a bot once the room is being reset or ended', async () => {
  const key = botKey(3);
  const users = { alice: player('Alice'), [key]: { real: 'Bot', clan: 'Bot', fakeBadge: true } };
  await Promise.all(['resetting', 'deleting'].map(async state => {
    await seed(`bot-secret-${state}`, { state, users });
    await assert.rejects(alice.ref(`games/bot-secret-${state}/secrets/${key}`).set('robot'), /permission/i);
  }));
  await seed('bot-secret-waiting', { users });
  await alice.ref(`games/bot-secret-waiting/secrets/${key}`).set('robot');
});

test('the bot flag only sits on bot keys, so no member can mark a player as a bot', async () => {
  const bot = { real: 'Cara', clan: 'Cara', fakeBadge: true };
  await seed('flag-other');
  // A member cannot create another player's entry as a bot, with or without a secret.
  await assert.rejects(alice.ref('games/flag-other/users/cara').set(bot), /permission/i);
  await assert.rejects(alice.ref('games/flag-other').update({ 'users/cara': bot, 'secrets/cara': 'pear' }), /permission/i);
  // A player cannot carry the flag on their own entry.
  await assert.rejects(alice.ref('games/flag-other/users/alice/fakeBadge').set(true), /permission/i);
  await assert.rejects(outsider.ref('games/flag-other').update({ 'users/outsider': { ...player('Guest'), fakeBadge: true }, 'secrets/outsider': 'pear' }), /permission/i);
  // An entry flagged before this rule cannot be used to write, remove, or announce that player.
  await seed('flag-legacy', { users: { alice: player('Alice'), bob: player('Bob'), cara: bot } });
  await assert.rejects(alice.ref('games/flag-legacy/secrets/cara').set('pear'), /permission/i);
  await seed('flag-locked', { locked: true, names: ['otter', 'apple', 'pear'], users: { alice: player('Alice'), bob: player('Bob'), cara: bot }, secrets: { alice: 'otter', bob: 'apple', cara: 'pear' } });
  await assert.rejects(alice.ref('games/flag-locked').update({ 'eliminated/cara': true, 'users/cara': null, 'secrets/cara': null }), /permission/i);
  await assert.rejects(alice.ref('games/flag-locked/eliminated/cara').set(true), /permission/i);
  await assert.rejects(alice.ref('games/flag-locked/users/cara').remove(), /permission/i);
});

test('bots on push keys can still be added, removed, and announced after the reveal', async () => {
  const key = botKey(2);
  await seed('bot-life');
  await alice.ref('games/bot-life').update({ [`users/${key}`]: { real: 'Bot', clan: 'Bot', fakeBadge: true }, [`secrets/${key}`]: 'robot' });
  await request('games/bot-life/locked', 'PUT', true, true);
  await alice.ref('games/bot-life').update({ [`eliminated/${key}`]: true, [`users/${key}`]: null, [`secrets/${key}`]: null });
  assert.equal((await alice.ref(`games/bot-life/eliminated/${key}`).once('value')).val(), true);
});

test('a new room cannot carry announcements', async () => {
  const create = (id, extra = {}) => alice.ref().update({
    [`games/${id}`]: { state: 'waiting', createdAt: Date.now(), name: id.slice(1), pass: 'ABCDEF', ...extra },
    [`roomNames/${id.slice(1)}/ABCDEF`]: id
  });
  await create('-forgedannounce00000');
  await assert.rejects(create('-forgedannounce00001', { eliminated: { [botKey(3)]: { name: 'gotcha', at: Date.now() + 1e12 } } }), /permission/i);
  await assert.rejects(create('-forgedannounce00002', { eliminated: { bob: true } }), /permission/i);
});

test('a new room carries only its base fields and the creator\'s own entries', async () => {
  const create = (id, extra = {}) => alice.ref().update({
    [`games/${id}`]: { state: 'waiting', createdAt: Date.now(), name: id.slice(1), pass: 'ABCDEF', ...extra },
    [`roomNames/${id.slice(1)}/ABCDEF`]: id
  });
  const key = botKey(4);
  const bot = { ...player('Bot'), fakeBadge: true };
  const both = { alice: player('Alice'), bob: player('Bob') };
  await Promise.all([
    { eliminated: { [key]: true } },
    { users: both, captures: { bob: { leader: 'alice', via: 'bob' } } },
    { users: both, claims: { bob: { leader: 'alice', by: 'alice' } } },
    { users: { bob: player('Bob') } },
    { users: { alice: player('Alice') }, secrets: { alice: 'otter', bob: 'apple' } },
    { users: { alice: player('Alice'), [key]: bot }, secrets: { alice: 'otter', [key]: 'robot' } },
    { presence: { bob: { version: 2, lastSeen: Date.now() } } }
  ].map((extra, i) => assert.rejects(create(`-seededroom00000000${i}`, extra), /permission/i)));
  const id = '-seededroom000000099';
  await create(id, { users: { alice: player('Alice') }, secrets: { alice: 'otter' }, presence: { alice: { version: 2, lastSeen: Date.now() } } });
  // Bots join once the room exists, as public/bots.js adds them.
  await alice.ref(`games/${id}`).update({ [`users/${key}`]: bot, [`secrets/${key}`]: 'robot' });
});

test('only a player in the room can write their own secret', async () => {
  await seed('secret-members');
  await assert.rejects(outsider.ref('games/secret-members/secrets/outsider').set('pear'), /permission/i);
  await alice.ref('games/secret-members/secrets/alice').set('tiger');
  await outsider.ref('games/secret-members').update({ 'users/outsider': player('Guest'), 'secrets/outsider': 'pear' });
});

test('a start transaction freezes submissions and admits only one concurrent claim', async () => {
  const { harness } = require('./support/functions.cjs');
  const app = initializeApp({ projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com` }, 'rules-admin');
  apps.push(app);
  const database = getDatabase(app);
  await seed('race');
  let calls = 0;
  const h = harness({}, { recordNames: () => { calls++; return { ready: Promise.resolve({}), done: Promise.resolve() }; } }, { database });
  await Promise.all([1, 2].map(() => h.exports.flashNames({ text: 'race' }, { auth: { uid: 'alice' } })));
  const room = (await database.ref('games/race').once('value')).val();
  assert.equal(calls, 1);
  assert.equal(room.locked, true);
  assert.equal(room.state, 'playing');
  assert.deepEqual([...room.names].sort(), ['apple', 'otter']);
  await assert.rejects(outsider.ref('games/race').update({ 'users/outsider': player('Guest'), 'secrets/outsider': 'pear' }), /permission/i);
  await assert.rejects(alice.ref('games/race/secrets/alice').set('tiger'), /permission/i);
  await seed('reset-submit', { state: 'resetting' });
  await assert.rejects(outsider.ref('games/reset-submit').update({ 'users/outsider': player('Guest'), 'secrets/outsider': 'pear' }), /permission/i);
});

test('names saved at the same moment cannot pass the speech limits or pay twice for a word', async () => {
  const { harness } = require('./support/functions.cjs');
  const app = initializeApp({ projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com` }, 'rules-voice');
  apps.push(app);
  const database = getDatabase(app);
  await database.ref('meta/voiceSampleVoice').set('en-US-Chirp3-HD-Enceladus');
  const paid = [];
  // Answers in place of the speech service, which tests never contact.
  const fetch = async (url, { body }) => {
    paid.push(JSON.parse(body).input.text);
    return { ok: true, json: async () => ({ audioContent: 'clip' }) };
  };
  const h = harness({}, {}, { database, fetch });
  const save = (name, uid, gameId) => h.exports.prepareVoice(
    { before: h.snapshot(null), after: h.snapshot(name) }, { auth: { uid }, params: { gameId, userId: uid } });
  await Promise.all(['one', 'two', 'three'].map(room => save('otter', `${room}-host`, room)));
  assert.deepEqual(paid, ['otter']);
  await Promise.all(Array.from({ length: 200 }, (_, i) => save(`word ${i}`.padEnd(24, 'x'), 'mallory', 'voices')));
  const spent = Object.values((await database.ref('meta/spent').once('value')).val());
  const mallory = spent.reduce((sum, day) => sum + (day.players.mallory || 0), 0);
  assert.equal(paid.join('').length, 5 + mallory);
  assert.equal(mallory, 3000);
  await assert.rejects(alice.ref('meta/spent').once('value'), /permission/i);
  await assert.rejects(alice.ref('meta/spent').remove(), /permission/i);
});

test('reveal ownership stays private while the playback indexes remain public', async () => {
  await seed('private-owners', { locked: true, names: ['otter', 'apple'], nameOwners: ['alice', 'bob'], replay: { indexes: [0, 1], count: 2 } });
  assert.equal((await request('games/private-owners/nameOwners', 'GET')).status, 401);
  await assert.rejects(alice.ref('games/private-owners/nameOwners').once('value'), /permission/i);
  assert.equal((await request('games/private-owners/replay', 'GET')).status, 200);
  await assert.rejects(alice.ref('games/private-owners').update({ 'eliminated/bob': true }), /permission/i);
});

async function pollPresence(id, predicate) {
  for (let i = 0; i < 100; i++) {
    // Polling must observe the preceding disconnect; these requests are deliberately sequential.
    // eslint-disable-next-line no-await-in-loop
    const response = await request(`games/${id}/presence/alice`, 'GET');
    // eslint-disable-next-line no-await-in-loop
    const entry = await response.json();
    if (predicate(entry)) return entry;
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Presence did not reach the expected state');
}

test('disconnecting one socket preserves another; removal waits for the final disconnect', async () => {
  await seed('multitab');
  const a = client('alice', 'tab-a');
  const b = client('alice', 'tab-b');
  const bob = client('bob');
  const refs = [a, b].map(db => db.ref('games/multitab/presence/alice'));
  await Promise.all(refs.map(async (ref, i) => {
    const key = i === 0 ? 'a' : 'b';
    await ref.update({ version: 2, name: 'Alice', lastSeen: { '.sv': 'timestamp' } });
    await ref.onDisconnect().update({ version: 2, [`connections/${key}`]: null, lastSeen: { '.sv': 'timestamp' } });
    await ref.update({ version: 2, lastSeen: { '.sv': 'timestamp' }, name: 'Alice', [`connections/${key}`]: { away: i === 0, name: 'Alice' } });
  }));
  // Even an old timestamp cannot make a player removable while a connection remains.
  await request('games/multitab/presence/alice/lastSeen', 'PUT', Date.now() - 700000, true);
  await assert.rejects(bob.ref('games/multitab/users/alice').remove(), /permission/i);
  await assert.rejects(alice.ref('games/multitab/presence/alice').set({ online: false, away: false, lastSeen: Date.now() }), /permission/i);
  b.goOffline();
  const one = await pollPresence('multitab', entry => entry.connections?.a && !entry.connections?.b);
  assert.equal(one.version, 2);
  assert.equal((await a.ref('.info/connected').once('value')).val(), true);
  await assert.rejects(bob.ref('games/multitab/users/alice').remove(), /permission/i);
  a.goOffline();
  const none = await pollPresence('multitab', entry => !entry.connections);
  assert(Date.now() - none.lastSeen < 5000);
  await assert.rejects(bob.ref('games/multitab/users/alice').remove(), /permission/i);
  // Model the ten-minute offline threshold without a ten-minute test delay.
  await request('games/multitab/presence/alice/lastSeen', 'PUT', Date.now() - 700000, true);
  await bob.ref('games/multitab').update({ 'users/alice': null, 'secrets/alice': null });
});

test('members can remove a watcher with connection entries but cannot remove a connected player', async () => {
  await seed('watchers');
  await outsider.ref('games/watchers/presence/outsider').update({ version: 2, lastSeen: Date.now(), connections: { tab: { away: false, name: 'Guest' } } });
  await alice.ref('games/watchers/presence/outsider').remove();
  await alice.ref('games/watchers/presence/alice').update({ version: 2, lastSeen: Date.now(), connections: { tab: { away: false, name: 'Alice' } } });
  await assert.rejects(outsider.ref('games/watchers/presence/alice').remove(), /permission/i);
});

test('presence connections hold only connection entries', async () => {
  await seed('connection-shape');
  const ref = alice.ref('games/connection-shape/presence/alice');
  await ref.set({ version: 2, lastSeen: Date.now(), connections: { tab: { away: false, name: 'Alice' } } });
  await Promise.all(['junk', 5, true].map(async value => {
    await assert.rejects(ref.update({ version: 2, lastSeen: Date.now(), connections: value }), /permission/i);
    await assert.rejects(ref.child('connections').set(value), /permission/i);
  }));
  assert.deepEqual((await ref.child('connections').once('value')).val(), { tab: { away: false, name: 'Alice' } });
});

test('presence cleanup without version updates an existing v2 entry and cannot recreate a missing one', async () => {
  await seed('presence-cleanup');
  const ref = alice.ref('games/presence-cleanup/presence/alice');
  await ref.update({ version: 2, name: 'Alice', lastSeen: Date.now(), 'connections/c1': { away: false, name: 'Alice' } });
  await ref.update({ 'connections/c1': null, lastSeen: Date.now() });
  const cleaned = await (await request('games/presence-cleanup/presence/alice', 'GET')).json();
  assert.equal(cleaned.version, 2);
  assert.equal(cleaned.connections, undefined);
  await request('games/presence-cleanup/presence/alice', 'DELETE', undefined, true);
  await assert.rejects(ref.update({ 'connections/c1': null, lastSeen: Date.now() }), /permission/i);
  assert.equal(await (await request('games/presence-cleanup/presence/alice', 'GET')).json(), null);
});

test('members capture humans into an uncaptured leader\'s empire after the reveal', async () => {
  await seed('capture', { locked: true, users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara'), bot: { ...player('Bot'), fakeBadge: true } } });
  const bob = bobCaptures;
  const clients = { alice, bob };
  const claim = (key, leader, as = clients[key] || alice) => as.ref(`games/capture/captures/${key}`).set({ leader, via: key });
  await assert.rejects(outsider.ref('games/capture/captures/bob').set({ leader: 'alice', via: 'bob' }), /permission/i);
  await assert.rejects(claim('bot', 'alice'), /permission/i);
  await assert.rejects(claim('bob', 'bot'), /permission/i);
  await assert.rejects(claim('bob', 'bob'), /permission/i);
  // Only the captured empire can put a free player in another empire.
  await assert.rejects(claim('bob', 'alice', alice), /permission/i);
  await claim('bob', 'alice');
  await assert.rejects(claim('cara', 'bob'), /permission/i);
  // Bob follows Alice, so Bob can confirm Alice's capture and move with her.
  await bob.ref('games/capture').update({ 'captures/alice': { leader: 'cara', via: 'alice' }, 'captures/bob': { leader: 'cara', via: 'alice', back: 'bob' } });
  await alice.ref('games/capture').update({ 'captures/alice': null, 'captures/bob': { leader: 'alice', via: 'bob' } });
  await assert.rejects(alice.ref('games/capture/captures/bob/extra').set('x'), /permission/i);
  await seed('capture-early', { locked: false });
  await assert.rejects(bob.ref('games/capture-early/captures/bob').set({ leader: 'alice', via: 'bob' }), /permission/i);
});

// Ben leads Cap and Fay, Dan leads Eve, and Mal is free, in a room whose round has started.
const EMPIRES = {
  locked: true,
  users: Object.fromEntries(['ben', 'cap', 'fay', 'dan', 'eve', 'mal'].map(key => [key, player(key)])),
  captures: { cap: { leader: 'ben', via: 'cap' }, fay: { leader: 'ben', via: 'fay' }, eve: { leader: 'dan', via: 'eve' } }
};
const seats = {};
const as = (uid, id) => (seats[uid] ||= client(uid, `${uid}-empires`)).ref(`games/${id}`);
const capturesIn = async id => (await request(`games/${id}/captures`, 'GET', undefined, true)).json();
// Every write is refused, and none leaves a trace.
async function refusesAll(id, writes) {
  const before = await capturesIn(id);
  await Promise.all(Object.entries(writes).map(([name, [uid, update]]) =>
    assert.rejects(as(uid, id).update(update), /permission/i, name)));
  assert.deepEqual(await capturesIn(id), before);
}

test('nobody outside a captured player\'s empire can move them to another leader', async () => {
  await seed('rewrite', EMPIRES);
  await refusesAll('rewrite', {
    'a free member takes a captured player': ['mal', { 'captures/cap': { leader: 'mal', via: 'cap' } }],
    'a free member hands them to someone else': ['mal', { 'captures/cap': { leader: 'dan', via: 'cap' } }],
    'only the leader child': ['mal', { 'captures/cap/leader': 'mal' }],
    'a rival leader': ['dan', { 'captures/cap': { leader: 'dan', via: 'cap' } }],
    'a rival\'s follower': ['eve', { 'captures/cap': { leader: 'dan', via: 'cap' } }],
    'a fellow follower': ['fay', { 'captures/cap': { leader: 'mal', via: 'cap' } }],
    'their own leader': ['ben', { 'captures/cap': { leader: 'dan', via: 'cap' } }],
    'dressed up as a follower moving with a captured leader': ['mal', { 'captures/cap': { leader: 'dan', via: 'ben', back: 'cap' } }],
    'dressed up as an undo': ['mal', { 'captures/cap': { leader: 'mal', via: 'cap', back: 'cap' } }],
    'a legal capture mixed with an illegal one': ['mal', { 'captures/mal': { leader: 'dan', via: 'mal' }, 'captures/cap': { leader: 'dan', via: 'cap' } }],
    'a legal undo mixed with an illegal move': ['mal', { 'captures/eve': null, 'captures/cap': { leader: 'eve', via: 'cap' } }],
    'a leader moved without consent, taking followers along': ['mal', {
      'captures/ben': { leader: 'dan', via: 'ben' }, 'captures/cap': { leader: 'dan', via: 'ben', back: 'cap' }, 'captures/fay': { leader: 'dan', via: 'ben', back: 'fay' }
    }],
    'a visitor who is not a player': ['stranger', { 'captures/cap': { leader: 'dan', via: 'cap' } }]
  });
  // A player in another room is a stranger here.
  await seed('rewrite-elsewhere', { ...EMPIRES, users: { ...EMPIRES.users, zoe: player('Zoe') } });
  await refusesAll('rewrite', { 'a player from another room': ['zoe', { 'captures/cap': { leader: 'dan', via: 'cap' } }] });
  assert.equal((await request('games/rewrite/captures/cap', 'PUT', { leader: 'dan', via: 'cap' })).status, 401);
  // The captured player still decides for themselves.
  await as('cap', 'rewrite').child('captures/cap').set({ leader: 'dan', via: 'cap' });
  assert.deepEqual((await capturesIn('rewrite')).cap, { leader: 'dan', via: 'cap' });
});

test('no single update can rewrite how a captured player got there', async () => {
  const { capturePlan } = await import('../../public/captures.js');
  await seed('history', EMPIRES);
  // Ben joins Dan and brings Cap and Fay.
  await as('ben', 'history').update(capturePlan(EMPIRES.captures, 'ben', 'dan'));
  assert.deepEqual((await capturesIn('history')).cap, { leader: 'dan', via: 'ben', back: 'cap' });
  await refusesAll('history', {
    'via': ['mal', { 'captures/cap/via': 'mal' }],
    'via and leader': ['mal', { 'captures/cap': { leader: 'mal', via: 'ben', back: 'cap' } }],
    'a longer history': ['mal', { 'captures/cap/back': 'eve/cap' }],
    'a junk history': ['mal', { 'captures/cap/back': 'x'.repeat(2000) }],
    'an erased history': ['mal', { 'captures/cap/back': null }],
    'an erased history on a whole record': ['mal', { 'captures/cap': { leader: 'dan', via: 'ben' } }],
    'an erased leader': ['mal', { 'captures/cap/leader': null }],
    'an erased via': ['mal', { 'captures/cap/via': null }],
    'a direct capture turned into a shared one': ['mal', { 'captures/eve': { leader: 'dan', via: 'ben', back: 'eve' } }],
    'a history that skips a player still in the room': ['mal', { 'captures/cap': { leader: 'dan', via: 'cap' } }],
    'an undo that keeps too much': ['mal', { 'captures/ben': null, 'captures/cap': { leader: 'ben', via: 'ben', back: 'cap' } }],
    'an undo that invents history': ['mal', { 'captures/ben': null, 'captures/cap': { leader: 'ben', via: 'cap', back: 'eve' } }],
    'an undo that sends a follower elsewhere': ['mal', { 'captures/ben': null, 'captures/cap': { leader: 'mal', via: 'cap' } }],
    'a move that erases the followers\' leaders': ['mal', { 'captures/ben': null, 'captures/cap/leader': null, 'captures/cap/via': 'dan', 'captures/cap/back': 'ben/cap' }]
  });
});

test('a follower only moves in the same update as their leader\'s own capture', async () => {
  const { capturePlan } = await import('../../public/captures.js');
  await seed('along', EMPIRES);
  const plan = capturePlan(EMPIRES.captures, 'ben', 'dan');
  await refusesAll('along', {
    'the followers alone': ['ben', { 'captures/cap': plan['captures/cap'] }],
    'a follower sent to a different leader': ['ben', { ...plan, 'captures/cap': { leader: 'mal', via: 'ben', back: 'cap' } }],
    'a follower with a false history': ['ben', { ...plan, 'captures/cap': { leader: 'dan', via: 'ben', back: 'eve/cap' } }],
    'a follower without a history': ['ben', { ...plan, 'captures/cap': { leader: 'dan', via: 'ben' } }],
    'a rival\'s follower swept up too': ['ben', { ...plan, 'captures/mal': { leader: 'dan', via: 'ben', back: 'mal' } }]
  });
  // Either Ben or a follower may confirm. Both doing so at once settles on the same records.
  await as('fay', 'along').update(plan);
  await as('ben', 'along').update(plan);
  await as('cap', 'along').update(plan);
  assert.deepEqual(await capturesIn('along'), {
    ben: { leader: 'dan', via: 'ben' }, cap: { leader: 'dan', via: 'ben', back: 'cap' }, fay: { leader: 'dan', via: 'ben', back: 'fay' }, eve: { leader: 'dan', via: 'eve' }
  });
  // A follower left behind by an update that skipped them has no say over where Ben goes next.
  await seed('behind', { ...EMPIRES, captures: { ...EMPIRES.captures, ben: { leader: 'dan', via: 'ben' } } });
  await refusesAll('behind', { 'a follower left behind': ['fay', { 'captures/ben': { leader: 'mal', via: 'ben' } }] });
});

test('nested captures undo one step at a time, by anyone in the room and twice at once', async () => {
  const { capturePlan, releasePlan } = await import('../../public/captures.js');
  await seed('nested', EMPIRES);
  await as('cap', 'nested').update(capturePlan(EMPIRES.captures, 'ben', 'dan'));
  const second = await capturesIn('nested');
  await as('eve', 'nested').update(capturePlan(second, 'dan', 'mal'));
  const third = await capturesIn('nested');
  assert.deepEqual(third.cap, { leader: 'mal', via: 'dan', back: 'ben/cap' });
  const undo = async (key, before) => {
    const update = releasePlan(before, key, EMPIRES.users);
    await as('mal', 'nested').update(update);
    await as('cap', 'nested').update(update);
  };
  await undo('dan', third);
  assert.deepEqual(await capturesIn('nested'), second);
  await undo('ben', second);
  assert.deepEqual(await capturesIn('nested'), EMPIRES.captures);
});

test('cleaning a departed player out of the undo history changes nothing else', async () => {
  const deep = {
    ...EMPIRES,
    captures: {
      cap: { leader: 'mal', via: 'dan', back: 'ben/cap' }, fay: { leader: 'mal', via: 'dan', back: 'ben/fay' },
      ben: { leader: 'mal', via: 'dan', back: 'ben' }, eve: { leader: 'mal', via: 'dan', back: 'eve' }, dan: { leader: 'mal', via: 'dan' }
    }
  };
  await seed('cleanup', deep);
  await refusesAll('cleanup', {
    'dropping someone else who is still here': ['fay', { 'captures/cap': { leader: 'mal', via: 'dan', back: 'cap' } }],
    'dropping several still here at once': ['ben', { 'captures/cap': { leader: 'mal', via: 'cap' } }],
    'dropping yourself while staying': ['ben', { 'captures/cap': { leader: 'mal', via: 'dan', back: 'cap' } }],
    'dropping yourself, the newest, while staying': ['dan', { 'captures/cap': { leader: 'mal', via: 'ben', back: 'cap' } }],
    'dropping yourself and changing the leader': ['ben', { 'captures/cap': { leader: 'eve', via: 'dan', back: 'cap' } }]
  });
  const { users: { ben, dan, ...rest } } = deep;
  // Ben has left: any member may finish the cleanup, but only of Ben.
  await seed('cleanup-second', { ...deep, users: { ...rest, dan } });
  await refusesAll('cleanup-second', { 'dropping a player still here with the departed one': ['fay', { 'captures/cap': { leader: 'mal', via: 'cap' } }] });
  await as('fay', 'cleanup-second').child('captures/cap').set({ leader: 'mal', via: 'dan', back: 'cap' });
  // Dan has left.
  await seed('cleanup-first', { ...deep, users: { ...rest, ben } });
  await refusesAll('cleanup-first', { 'dropping a player still here with the departed one': ['fay', { 'captures/cap': { leader: 'mal', via: 'cap' } }] });
  await as('fay', 'cleanup-first').child('captures/cap').set({ leader: 'mal', via: 'ben', back: 'cap' });
});

test('a departed leader\'s follower can be claimed and can lead once their record is cleared', async () => {
  const cara = client('cara', 'cara-orphans');
  await seed('orphans', {
    locked: true, users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara') },
    captures: { cara: { leader: 'bob', via: 'cara' } }
  });
  const { clearStaleCaptures, departurePlan } = await import('../../public/captures.js');
  // Left behind, the record blocks every claim on Cara although the lobby shows her as free.
  await seed('orphans-left', { locked: true, captures: { cara: { leader: 'bob', via: 'cara' } }, users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara') } });
  await bobCaptures.ref('games/orphans-left').update({ 'users/bob': null, 'secrets/bob': null });
  await assert.rejects(alice.ref('games/orphans-left/claims/cara').set({ leader: 'alice', by: 'alice' }), /permission/i);
  // A claim that clears the record first, as pages now do, goes through.
  const roster = { alice: player('Alice'), cara: player('Cara') };
  assert.equal(await clearStaleCaptures(alice.ref('games/orphans-left'), { cara: { leader: 'bob', via: 'cara' } }, roster, ['cara', 'alice']), true);
  await alice.ref('games/orphans-left/claims/cara').set({ leader: 'alice', by: 'alice' });
  // Bob leaves; the update clears what he led.
  await bobCaptures.ref('games/orphans').update({
    'users/bob': null, 'secrets/bob': null,
    ...departurePlan({ cara: { leader: 'bob', via: 'cara' } }, 'bob')
  });
  await alice.ref('games/orphans/claims/cara').set({ leader: 'alice', by: 'alice' });
  await alice.ref('games/orphans/claims/cara').remove();
  await alice.ref('games/orphans/captures/alice').set({ leader: 'cara', via: 'alice' });
  assert.equal((await cara.ref('games/orphans/captures/alice/leader').once('value')).val(), 'cara');
});

test('a claim from a page with an old roster keeps a capture confirmed since', async () => {
  const cara = client('cara', 'cara-stale-claim');
  const users = { alice: player('Alice'), cara: player('Cara'), dan: player('Dan') };
  await seed('stale-claim', { locked: true, users, captures: { cara: { leader: 'dan', via: 'cara' } } });
  const { clearStaleCaptures } = await import('../../public/captures.js');
  // Alice's page still shows Cara under Bob, who has left, and has not heard that Dan captured her.
  const seen = { cara: { leader: 'bob', via: 'cara' } };
  assert.equal(await clearStaleCaptures(alice.ref('games/stale-claim'), seen, { alice: users.alice, cara: users.cara }, ['cara', 'alice']), false);
  await assert.rejects(alice.ref('games/stale-claim/claims/cara').set({ leader: 'alice', by: 'alice' }), /permission/i);
  assert.deepEqual((await cara.ref('games/stale-claim/captures').once('value')).val(), { cara: { leader: 'dan', via: 'cara' } });
});

test('a leader who leaves keeps a capture their follower made after the page last heard', async () => {
  await seed('departure', {
    locked: true, users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara'), dan: player('Dan') },
    captures: { bob: { leader: 'alice', via: 'bob' }, dan: { leader: 'alice', via: 'dan' } }
  });
  const { writeLeave } = await import('../../public/captures.js');
  const room = alice.ref('games/departure');
  // Alice's page plans her departure from what it last heard.
  const known = (await room.child('captures').once('value')).val();
  // Meanwhile Bob undoes his capture and joins Cara.
  await bobCaptures.ref('games/departure/captures/bob').set({ leader: 'cara', via: 'bob' });
  await writeLeave(room, known, 'alice', { 'users/alice': null, 'secrets/alice': null, 'presence/alice': null });
  const read = async key => (await bobCaptures.ref(`games/departure/${key}`).once('value')).val();
  assert.deepEqual(await read('captures'), { bob: { leader: 'cara', via: 'bob' } });
  assert.equal(await read('users/alice'), null);
});

test('removing a player who came back online leaves their empire as it was', async () => {
  const away = { version: 2, lastSeen: Date.now() - 20 * 60 * 1000 };
  const room = { locked: true, users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara') }, captures: { cara: { leader: 'bob', via: 'cara' } } };
  const { writeRemoval } = await import('../../public/captures.js');
  const read = async (id, key) => (await alice.ref(`games/${id}/${key}`).once('value')).val();
  const rest = { 'users/bob': null, 'secrets/bob': null };
  // Bob has been away long enough to be removed, so Alice's page offers it, but he reconnects first.
  await seed('removal-back', { ...room, presence: { bob: away } });
  const known = await read('removal-back', 'captures');
  await bobCaptures.ref('games/removal-back/presence/bob').update({ lastSeen: Date.now(), connections: { tab: { away: false, name: 'Bob' } } });
  await assert.rejects(writeRemoval(alice.ref('games/removal-back'), known, 'bob', rest), /permission/i);
  assert.deepEqual(await read('removal-back', 'captures'), { cara: { leader: 'bob', via: 'cara' } });
  assert.ok(await read('removal-back', 'users/bob'));
  // Still away, Bob is removed and Cara goes free.
  await seed('removal-away', { ...room, presence: { bob: away } });
  await writeRemoval(alice.ref('games/removal-away'), known, 'bob', rest);
  assert.equal(await read('removal-away', 'captures'), null);
  assert.equal(await read('removal-away', 'users/bob'), null);
});

test('leaving or removing an intermediary keeps nested Undo writes valid without changing consent', async () => {
  const { capturePlan, writeLeave, writeRemoval, releasePlan } = await import('../../public/captures.js');
  const { harness } = require('./support/functions.cjs');
  const cara = client('cara', 'cara-departure');
  const app = initializeApp({ projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com` }, 'rules-departure');
  apps.push(app);
  const server = harness({}, {}, { database: getDatabase(app) });
  await Promise.all(['leave', 'remove'].map(async action => {
    const id = `chain-${action}`;
    await seed(id, {
      locked: true,
      users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara'), dan: player('Dan') },
      presence: { bob: { version: 2, lastSeen: Date.now() - 700000 } }
    });
    const room = alice.ref(`games/${id}`);
    const read = async key => (await room.child(key).once('value')).val();
    await room.update(capturePlan({}, 'alice', 'bob'));
    await bobCaptures.ref(`games/${id}`).update(capturePlan(await read('captures'), 'bob', 'cara'));
    await cara.ref(`games/${id}`).update(capturePlan(await read('captures'), 'cara', 'dan'));
    const known = await read('captures');
    const rest = { 'users/bob': null, 'secrets/bob': null };
    if (action === 'leave') {
      await writeLeave(bobCaptures.ref(`games/${id}`), known, 'bob', { ...rest, 'presence/bob': null });
      await server.exports.roomEmptied(server.snapshot(player('Bob')), { params: { gameId: id, userId: 'bob' } });
    } else await writeRemoval(room, known, 'bob', rest);
    assert.equal(await read('users/bob'), null);
    assert.deepEqual(await read('captures/alice'), { leader: 'dan', via: 'cara', back: 'alice' });
    const update = releasePlan(await read('captures'), 'cara', await read('users'));
    await assert.rejects(outsider.ref(`games/${id}`).update(update), /permission/i);
    await room.update(update);
    assert.deepEqual(await read('captures'), { alice: { leader: 'cara', via: 'alice' } });
    // A departed via is still rejected, even when the capture already exists.
    await assert.rejects(room.child('captures/alice/via').set('bob'), /permission/i);
    await room.update(releasePlan(await read('captures'), 'alice', await read('users')));
    assert.equal(await read('captures'), null);
    // Undo did not grant another empire consent to capture a now-free Alice.
    await assert.rejects(cara.ref(`games/${id}`).update(capturePlan({}, 'alice', 'dan')), /permission/i);
  }));
});

test('Undo filters a departed via from legacy history before submitting to the rules', async () => {
  const { releasePlan } = await import('../../public/captures.js');
  await seed('legacy-undo', {
    locked: true,
    users: { alice: player('Alice'), cara: player('Cara'), dan: player('Dan') },
    captures: { alice: { leader: 'dan', via: 'cara', back: 'bob/alice' }, cara: { leader: 'dan', via: 'cara' } }
  });
  const room = alice.ref('games/legacy-undo');
  const captures = (await room.child('captures').once('value')).val();
  const users = (await room.child('users').once('value')).val();
  await assert.rejects(room.update({ 'captures/cara': null, 'captures/alice': { leader: 'cara', via: 'bob', back: 'alice' } }), /permission/i);
  await room.update(releasePlan(captures, 'cara', users));
  assert.deepEqual((await room.child('captures').once('value')).val(), { alice: { leader: 'cara', via: 'alice' } });
});

test('Undo works for a captive whose only earlier empire has left, before the server tidies up', async () => {
  const { releasePlan } = await import('../../public/captures.js');
  const users = Object.fromEntries(['alice', 'cara', 'dan', 'eve'].map(id => [id, player(id)]));
  // Bob, whose empire Eve came from, has just left.
  const captures = { cara: { leader: 'dan', via: 'cara' }, eve: { leader: 'dan', via: 'cara', back: 'bob' } };
  await seed('undo-departed', { locked: true, users, captures });
  const room = alice.ref('games/undo-departed');
  const read = async () => (await room.child('captures').once('value')).val();
  const update = releasePlan(captures, 'cara', users);
  assert.deepEqual(update, { 'captures/cara': null, 'captures/eve': { leader: 'cara', via: 'eve' } });
  await room.update(update);
  assert.deepEqual(await read(), { eve: { leader: 'cara', via: 'eve' } });
  // While Bob is in the room, that would drop him from the history, so it is refused.
  await seed('undo-present', { locked: true, users: { ...users, bob: player('Bob') }, captures });
  await assert.rejects(alice.ref('games/undo-present').update(update), /permission/i);
  // Nor may the same step send Eve to someone else.
  await seed('undo-elsewhere', { locked: true, users, captures });
  await assert.rejects(alice.ref('games/undo-elsewhere').update({ 'captures/cara': null, 'captures/eve': { leader: 'alice', via: 'eve' } }), /permission/i);
});

test('a secret name cannot be stored where the room can read it', async () => {
  await seed('open-secret');
  await assert.rejects(alice.ref('games/open-secret/users/alice/fake').set('pear'), /permission/i);
  await assert.rejects(outsider.ref('games/open-secret').update({ 'users/outsider': { ...player('Guest'), fake: 'pear' } }), /permission/i);
});

for (const scenario of [
  {
    name: 'a departed player in older history', key: 'cara',
    users: { alice: player('Alice'), cara: player('Cara'), dan: player('Dan') },
    captures: { alice: { leader: 'dan', via: 'cara', back: 'bob/alice' }, cara: { leader: 'dan', via: 'cara' } }
  },
  {
    name: 'a leader captured since the page last heard', key: 'bob',
    users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara'), dan: player('Dan') },
    captures: { alice: { leader: 'cara', via: 'bob', back: 'alice' }, cara: { leader: 'dan', via: 'cara' } }
  }
]) {
  for (const action of ['leave', 'remove']) {
    test(`${action} succeeds despite refused capture cleanup with ${scenario.name}`, async () => {
      const { departurePlan, writeLeave, writeRemoval } = await import('../../public/captures.js');
      const id = `refused-${scenario.key}-${action}`;
      const key = scenario.key;
      const leaver = client(key, id);
      await seed(id, {
        locked: true, users: scenario.users, captures: scenario.captures,
        secrets: { [key]: 'pear' },
        presence: { [key]: { version: 2, lastSeen: Date.now() - 700000 } }
      });
      const room = alice.ref(`games/${id}`);
      const known = (await room.child('captures').once('value')).val();
      // The same validation failure must not stop the membership removal.
      await assert.rejects(room.update(departurePlan(known, key)), /permission/i);
      const rest = { [`users/${key}`]: null, [`secrets/${key}`]: null };
      if (action === 'leave') {
        await writeLeave(leaver.ref(`games/${id}`), known, key, { ...rest, [`presence/${key}`]: null });
        assert.equal((await room.child(`presence/${key}`).once('value')).val(), null);
      } else {
        await writeRemoval(room, known, key, rest);
      }
      assert.equal((await room.child(`users/${key}`).once('value')).val(), null);
      const secret = await request(`games/${id}/secrets/${key}`, 'GET', undefined, true);
      assert.equal(secret.status, 200);
      assert.equal(await secret.json(), null);
    });
  }
}

test('nobody outside a revealed room can join or reset it, so the server reopens it once empty', async () => {
  await seed('emptied', { locked: true, users: null, secrets: null });
  await assert.rejects(outsider.ref('games/emptied/state').set('resetting'), /permission/i);
  await assert.rejects(outsider.ref('games/emptied/users/outsider').set(player('Otto')), /permission/i);
});

test('members claim a capture that the captured empire confirms or declines', async () => {
  await seed('claims', { locked: true, users: { alice: player('Alice'), bob: player('Bob'), cara: player('Cara'), bot: { ...player('Bot'), fakeBadge: true } } });
  const bob = bobCaptures;
  const ref = key => alice.ref(`games/claims/claims/${key}`);
  await assert.rejects(outsider.ref('games/claims/claims/bob').set({ leader: 'alice', by: 'outsider' }), /permission/i);
  await assert.rejects(ref('bob').set({ leader: 'alice', by: 'bob' }), /permission/i);
  await assert.rejects(ref('bot').set({ leader: 'alice', by: 'alice' }), /permission/i);
  await assert.rejects(ref('bob').set({ leader: 'bot', by: 'alice' }), /permission/i);
  await assert.rejects(ref('bob').set({ leader: 'bob', by: 'alice' }), /permission/i);
  await ref('bob').set({ leader: 'alice', by: 'alice' });
  await bob.ref('games/claims/claims/bob').remove();
  await ref('bob').set({ leader: 'alice', by: 'alice' });
  await bob.ref('games/claims').update({ 'captures/bob': { leader: 'alice', via: 'bob' }, 'claims/bob': null });
  await assert.rejects(ref('bob').set({ leader: 'cara', by: 'alice' }), /permission/i);
  await assert.rejects(ref('cara').set({ leader: 'bob', by: 'alice' }), /permission/i);
  await seed('claims-early', { locked: false });
  await assert.rejects(alice.ref('games/claims-early/claims/bob').set({ leader: 'alice', by: 'alice' }), /permission/i);
});

const crowd = (humans, bots = 0) => Object.fromEntries([
  ...Array.from({ length: humans }, (_, i) => [i < 2 ? ['alice', 'bob'][i] : `player${i}`, player(`Player ${i}`)]),
  ...Array.from({ length: bots }, (_, i) => [`-${String(i).padStart(19, '0')}`, { ...player(`Bot ${i}`), fakeBadge: true }])
]);

test('a full room refuses new players and bots, and those in it can still change or leave', async () => {
  const id = 'full-room';
  const bot = '-NabcdefghijklmnopqX';
  await seed(id, { users: crowd(25, 5), full: true });
  const joining = { 'users/outsider': player('Guest'), 'secrets/outsider': 'pear' };
  const adding = { [`users/${bot}`]: { ...player('Bot'), fakeBadge: true }, [`secrets/${bot}`]: 'robot' };
  const oldBot = '-0000000000000000000';
  await assert.rejects(outsider.ref(`games/${id}`).update(joining), /permission/i);
  await assert.rejects(outsider.ref(`games/${id}/users/outsider`).set(player('Guest')), /permission/i);
  await assert.rejects(alice.ref(`games/${id}`).update(adding), /permission/i);
  await assert.rejects(alice.ref(`games/${id}`).update({ ...adding, [`users/${oldBot}`]: null, 'users/alice/real': 'Alicia' }), /permission/i);
  await Promise.all([outsider, alice].flatMap(db => [null, false].map(value =>
    assert.rejects(db.ref(`games/${id}/full`).set(value), /permission/i))));
  // Changing names, a crest, and removing a bot or yourself need no free seat.
  await alice.ref(`games/${id}`).update({ 'users/alice/real': 'Alicia', 'users/alice/clan': 'Alicia', 'secrets/alice': 'tiger' });
  await alice.ref(`games/${id}/users/alice/crest`).set('shield.crimson.plain.lion.gold');
  await alice.ref(`games/${id}`).update({ [`users/${oldBot}`]: null, [`secrets/${oldBot}`]: null });
  await client('bob', 'bob-full').ref(`games/${id}`).update({ 'users/bob': null, 'secrets/bob': null });
  // The server clears the mark once a seat is free.
  await request(`games/${id}/full`, 'DELETE', undefined, true);
  await outsider.ref(`games/${id}`).update(joining);
  await alice.ref(`games/${id}`).update(adding);
});

test('players and bots joining at the same moment leave thirty in the room', async () => {
  const { harness } = require('./support/functions.cjs');
  const app = initializeApp({ projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com` }, 'rules-seats');
  apps.push(app);
  const database = getDatabase(app);
  const h = harness({}, {}, { database });
  await seed('rush', { users: crowd(28) });
  // Each write reaches the server before the function has run for any of them.
  const rosters = [crowd(28)];
  const users = i => i % 3 === 2 ? { [`-${String(i).padStart(19, '0')}`]: { ...player(`Bot ${i}`), fakeBadge: true } } : { [`guest${i}`]: player(`Guest ${i}`) };
  for (let i = 0; i < 12; i++) rosters.push({ ...rosters.at(-1), ...users(i) });
  await request('games/rush/users', 'PUT', rosters.at(-1), true);
  await Promise.all(rosters.slice(1).map((after, i) => h.exports.roomSeats(
    { before: h.snapshot(rosters[i]), after: h.snapshot(after) }, { params: { gameId: 'rush' } })));
  const room = (await database.ref('games/rush').once('value')).val();
  // Everything arrived at once, so exactly the two who came first are the ones who stay.
  assert.deepEqual(Object.keys(room.users).sort(), Object.keys(rosters[2]).sort());
  assert.equal(room.full, true);
  await assert.rejects(outsider.ref('games/rush').update({ 'users/outsider': player('Guest'), 'secrets/outsider': 'pear' }), /permission/i);
});
