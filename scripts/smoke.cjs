const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const requireFunctions = createRequire(path.join(__dirname, '../functions/package.json'));
const { initializeApp, deleteApp } = requireFunctions('firebase-admin/app');
const { getDatabase } = requireFunctions('firebase-admin/database');

const project = 'demo-empire-local';
const namespace = `${project}-default-rtdb`;
const dbHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!dbHost || !authHost) throw new Error('Run this scenario with pnpm test:integration.');
const apps = [];
async function signIn(name) {
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true })
  });
  assert.equal(response.status, 200);
  const user = await response.json();
  const app = initializeApp({ projectId: project, databaseURL: `https://${namespace}.firebaseio.com`, databaseAuthVariableOverride: { uid: user.localId } }, name);
  apps.push(app);
  return { uid: user.localId, token: user.idToken, db: getDatabase(app) };
}
async function call(user, gameId) {
  const response = await fetch(`http://127.0.0.1:15001/${project}/us-central1/flashNames`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ data: { text: gameId } })
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.result, true);
}
async function read(target, admin = false) {
  const response = await fetch(`http://${dbHost}/${target}.json?ns=${namespace}`, { headers: admin ? { Authorization: 'Bearer owner' } : {} });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function waitFor(target, predicate) {
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    const value = await read(target, true);
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${target}`);
}
async function join(user, id, name, secret) {
  await user.db.ref(`games/${id}`).update({ [`users/${user.uid}`]: { real: name, clan: name }, [`secrets/${user.uid}`]: secret });
}
async function create(user, name) {
  const id = user.db.ref('games').push().key;
  await user.db.ref().update({
    [`games/${id}`]: { state: 'waiting', createdAt: Date.now(), name, pass: 'ABCDEF' },
    [`roomNames/${name}/ABCDEF`]: id
  });
  return id;
}
async function addBot(user, id) {
  const bot = user.db.ref(`games/${id}/users`).push().key;
  await user.db.ref(`games/${id}`).update({
    [`users/${bot}`]: { real: `Bot ${bot}`, clan: 'Bot', fakeBadge: true }, [`secrets/${bot}`]: 'heron'
  });
  return bot;
}
const seats = room => Object.keys(room.users || {}).length;
// The thirty-player limit with the real rules and trigger.
async function playerLimit(alice, bob, guest, late) {
  const id = await create(alice, `full-${Date.now()}`);
  await join(alice, id, 'Alice', 'otter');
  const bots = await Promise.all(Array.from({ length: 28 }, () => addBot(alice, id)));
  // Two people take the last seat at the same moment; afterward, thirty are in the room.
  await Promise.allSettled([join(bob, id, 'Bob', 'apple'), join(guest, id, 'Guest', 'pear')]);
  const crowded = await waitFor(`games/${id}`, room => room.full === true && seats(room) === 30);
  assert.deepEqual(Object.keys(crowded.secrets).sort(), Object.keys(crowded.users).sort());
  await assert.rejects(join(late, id, 'Late', 'plum'), /permission/i);
  await assert.rejects(addBot(alice, id), /permission/i);
  // A removed bot frees its seat.
  const spare = bots.find(bot => crowded.users[bot]);
  await alice.db.ref(`games/${id}`).update({ [`users/${spare}`]: null, [`secrets/${spare}`]: null });
  await waitFor(`games/${id}`, room => room.full === undefined && seats(room) === 29);
  await addBot(alice, id);
  await waitFor(`games/${id}`, room => room.full === true && seats(room) === 30);
  await call(alice, id);
  await waitFor(`games/${id}`, room => room.state === 'playing' && room.names.length === 30);
  await alice.db.ref(`games/${id}/state`).set('resetting');
  await waitFor(`games/${id}`, room => room.state === 'waiting' && !room.users && !room.full);
  await join(late, id, 'Late', 'plum');
  await late.db.ref(`games/${id}/state`).set('deleting');
  await waitFor(`games/${id}`, room => room === null);
}
async function run() {
  const hosting = await fetch('http://127.0.0.1:15000');
  assert.equal(hosting.status, 200);
  const html = await hosting.text();
  assert.match(html, /firebase-emulators\.js/);
  const versionResponse = await fetch('http://127.0.0.1:15000/version.json');
  assert.equal(versionResponse.status, 200);
  const { version } = await versionResponse.json();
  assert.match(version, /^[a-f0-9]{64}$/);
  const bundle = await fetch('http://127.0.0.1:15000/assets/script.js').then(response => response.text());
  assert.ok(bundle.includes(version), 'The bundle must identify the deployed version');
  // Check the actual bundles, since Hosting rewrites missing assets to index.html.
  for (const [asset, type] of [['script.js', 'javascript'], ['style.css', 'css']]) {
    assert.ok(html.includes(`assets/${asset}`));
    const response = await fetch(`http://127.0.0.1:15000/assets/${asset}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type')?.includes(type), `Missing built asset: ${asset}`);
  }
  const [alice, bob, outsider, late] = await Promise.all(['alice', 'bob', 'outsider', 'late'].map(signIn));
  const name = `smoke-${Date.now()}`;
  const id = await create(alice, name);
  assert.equal(await read(`roomNames/${name}/ABCDEF`), id);
  await Promise.all([join(alice, id, 'Alice', 'otter'), join(bob, id, 'Bob', 'apple')]);
  await assert.rejects(outsider.db.ref(`games/${id}/state`).set('resetting'), /permission/i);
  await assert.rejects(outsider.db.ref(`games/${id}/state`).set('deleting'), /permission/i);
  await call(alice, id);
  const first = await waitFor(`games/${id}`, room => room?.state === 'playing');
  assert.deepEqual([...first.names].sort(), ['apple', 'otter']);
  assert.equal(first.locked, true);
  assert.equal(first.replay.count, 2);
  assert.equal(first.voice, undefined);
  await assert.rejects(alice.db.ref(`games/${id}/nameOwners`).once('value'), /permission/i);
  await assert.rejects(alice.db.ref(`games/${id}/state`).set('waiting'), /permission/i);
  await assert.rejects(join(outsider, id, 'Late Guest', 'pear'), /permission/i);
  await alice.db.ref(`games/${id}/state`).set('resetting');
  await waitFor(`games/${id}`, room => room?.state === 'waiting' && !room.users && !room.locked);
  await Promise.all([join(alice, id, 'Alice', 'tiger'), join(bob, id, 'Bob', 'pear')]);
  await call(bob, id);
  const second = await waitFor(`games/${id}`, room => room?.state === 'playing');
  assert.deepEqual([...second.names].sort(), ['pear', 'tiger']);
  assert.notEqual(second.roundId, first.roundId);
  // Ending with no page left to remove the room: the server finishes it and frees the name.
  await bob.db.ref(`games/${id}/state`).set('deleting');
  await waitFor(`games/${id}`, room => room === null);
  await waitFor(`roomNames/${name}/ABCDEF`, room => room === null);
  // A page that saw End too may still send its own cleanup afterward.
  await bob.db.ref().update({ [`games/${id}`]: null, [`roomNames/${name}/ABCDEF`]: null });
  await playerLimit(alice, bob, outsider, late);
  console.log('Whole-game smoke passed: create, invitation lookup, join, authenticated reveal, outsider denial, reset, new round, end, and the player limit.');
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await Promise.all(apps.map(app => deleteApp(app))); });
