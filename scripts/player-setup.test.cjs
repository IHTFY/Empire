// @ts-nocheck -- existing strict-lint exception, tracked in #266
const assert = require('node:assert/strict');
const { test } = require('node:test');

const FULL = 'This room is full. It holds 30 players, bots included.';
const NOT_SAVED = 'Could not save your names. Try again.';

// Mounts the real name form with both names filled in, and returns its submit action.
async function mount(users, save = async () => {}) {
  const elements = new Map();
  const element = () => {
    const handlers = {};
    return { value: '', textContent: '', style: {}, children: [], handlers,
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener: (type, handler) => { handlers[type] = handler; } };
  };
  const $ = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  global.document = { getElementById: $ };
  global.localStorage = { getItem: () => null, setItem() {} };
  const room = { id: 'A', state: 'waiting', locked: false, users };
  const writes = [];
  const toasts = [];
  const screens = [];
  const db = { ref: () => ({ update: async value => { writes.push(value); await save(room); }, set: async () => {} }) };
  const { createPlayerSetup } = await import('../public/player-setup.js?' + Math.random());
  createPlayerSetup({ db, getRoom: () => room, getUid: () => 'me', savePresenceName() {}, crestPicker: { value: () => '' },
    ui: { show: screen => screens.push(screen), toast: message => toasts.push(message) } });
  $('realName').value = 'Dana';
  $('secretName').value = 'otter';
  return { submit: () => $('namesForm').handlers.submit({ preventDefault() {} }), writes, toasts, screens };
}
const crowd = count => Object.fromEntries(Array.from({ length: count }, (_, i) => [`player${i}`, { real: `Player ${i}` }]));

test('joining a full room says so and sends nothing', async () => {
  const t = await mount(crowd(30));
  await t.submit();
  assert.deepEqual([t.writes.length, t.toasts, t.screens], [0, [FULL], []]);
});

test('the last free seat can be taken', async () => {
  const t = await mount(crowd(29));
  await t.submit();
  assert.deepEqual([t.writes.length, t.toasts, t.screens], [1, [], ['lobby']]);
});

test('a player in a full room can still change their names', async () => {
  const t = await mount({ ...crowd(29), me: { real: 'Dana' } });
  await t.submit();
  assert.deepEqual([t.writes.length, t.toasts, t.screens], [1, [], ['lobby']]);
});

test('a refused join names the full room only when that is the reason', async () => {
  const late = await mount(crowd(29), async room => {
    room.users.rival = { real: 'Rival' };
    throw new Error('PERMISSION_DENIED');
  });
  await late.submit();
  assert.deepEqual([late.toasts, late.screens], [[FULL], []]);
  const other = await mount(crowd(5), async () => { throw new Error('PERMISSION_DENIED'); });
  await other.submit();
  assert.deepEqual([other.toasts, other.screens], [[NOT_SAVED], []]);
});
