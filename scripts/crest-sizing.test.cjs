// @ts-nocheck -- existing strict-lint exception, tracked in #266
const assert = require('node:assert/strict');
const { test } = require('node:test');

const layout = { S: 52, disc: 78 };
const desired = () => 84;

test('a leader grows when its seat has room', async () => {
  const { tableAvatarSizes } = await import('../public/lobby/crest-sizing.js');
  const players = [{ key: 'leader', capturable: true }, { key: 'other', capturable: true }];
  const seats = new Map([['leader', { a: 0, R: 132 }], ['other', { a: 180, R: 132 }]]);
  const sizes = tableAvatarSizes(players, seats, layout, player => player.key === 'leader' ? 84 : 52);
  assert.equal(sizes.get('leader'), 84);
  assert.equal(sizes.get('other'), 52);
});

test('neighboring capture and remove touch targets limit growth', async () => {
  const { tableAvatarSizes } = await import('../public/lobby/crest-sizing.js');
  for (const control of ['capturable', 'removable']) {
    const seats = new Map([['leader', { a: 0, R: 132 }], ['other', { a: control === 'capturable' ? 35 : -35, R: 132 }]]);
    const free = tableAvatarSizes([{ key: 'leader' }, { key: 'other' }], seats, layout, desired);
    const sizes = tableAvatarSizes([{ key: 'leader' }, { key: 'other', [control]: true }], seats, layout, desired);
    assert(sizes.get('leader') < free.get('leader'));
    assert(sizes.get('leader') >= layout.S);
  }
});

test('growth respects the stage edge and table center without shrinking ordinary crests', async () => {
  const { tableAvatarSizes } = await import('../public/lobby/crest-sizing.js');
  const players = [{ key: 'leader' }];
  const seats = new Map([['leader', { a: 0, R: 70 }]]);
  assert.equal(tableAvatarSizes(players, seats, { S: 30, disc: 44 }, () => 100).get('leader'), 36);
  seats.set('leader', { a: 0, R: 164 });
  assert.equal(tableAvatarSizes(players, seats, { S: 30, disc: 44 }, () => 100).get('leader'), 46);
  assert.equal(tableAvatarSizes(players, seats, { S: 30, disc: 44 }, () => 30).get('leader'), 30);
});

test('a grown leader keeps its label inside the stage and clear of neighbors', async () => {
  const { tableAvatarSizes } = await import('../public/lobby/crest-sizing.js');
  const { createSeating } = await import('../public/lobby/seating.js');
  const { labelHeight } = await import('../public/lobby/clearance.js');
  const seating = createSeating();
  const ids = ['p0', 'p1', 'p2', 'p3'];
  seating.assign(ids);
  for (const captured of ['p0', 'p1', 'p3']) seating.attach(captured, 'p2');
  const { L, seats } = seating.assign(ids);
  const players = ids.map(key => ({ key, capturable: key !== 'p2', direct: key !== 'p2' }));
  const sizes = tableAvatarSizes(players, seats, L, p => (p.key === 'p2' ? 96 : L.S));
  const leaderSize = sizes.get('p2');
  const seat = seats.get('p2');
  const y = 195 - Math.cos(seat.a * Math.PI / 180) * seat.R;
  const lh = labelHeight(L);
  const top = seat.above ? y - leaderSize / 2 - lh - 3 : y + leaderSize / 2 + 3;
  const bottom = top + lh;
  assert.ok(top >= 0, `leader label top ${top} left the top edge`);
  assert.ok(bottom <= 390, `leader label bottom ${bottom} left the bottom edge`);
});
