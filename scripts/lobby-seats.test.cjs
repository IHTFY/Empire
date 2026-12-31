// @ts-nocheck -- existing strict-lint exception, tracked in #266
/* global document, window, getComputedStyle */
const { openBrowser, testLimit } = require('./open-browser.cjs');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const root = path.join(__dirname, '../public');

const NAMES = ['Roseanne', 'Marybelle', 'Lilian', 'Taryn', 'Zorina', 'Deva', 'Bartholomew', 'Ann', 'Ben', 'Cy', 'Wilhelmina', 'Ottoline'];
const SIZES = [[390, 844], [360, 640], [844, 390], [1366, 768]];
const COUNTS = [5, 12, 16, 22, 30];
// Bots show a remove button; once the table is locked, every human shows a capture button.
const MODES = [
  { name: 'bots', locked: false, bots: true, button: '.seat-x' },
  { name: 'locked humans', locked: true, bots: false, button: '.seat-cap' }
];

test('Seats never overlap each other and stay inside the table, however many players sit', testLimit, async t => {
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://x').pathname;
      let body = await readFile(path.join(root, name === '/' ? 'index.html' : name));
      if (name === '/') body = body.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
      const types = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
      res.writeHead(200, { 'Content-Type': types[path.extname(name)] || 'text/html' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await openBrowser(t, server);

  for (const [width, height] of SIZES) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, reducedMotion: 'reduce' });
    t.after(() => page.close());
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(async NAMES => {
      const { createLobby } = await import('/lobby/render.js');
      document.querySelectorAll('.screen').forEach(el => el.hidden = el.id !== 'lobbyScreen');
      window.room = { id: 'many', state: 'waiting', users: {}, presence: {} };
      window.lobby = createLobby({ getRoom: () => window.room, getUid: () => 'p0', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, serverNow: () => Date.now(), isRevealing: () => false });
      window.populate = (n, { locked, bots }) => {
        window.room.locked = locked;
        window.room.captures = {};
        window.room.users = Object.fromEntries(Array.from({ length: n }, (_, i) => ['p' + i, { real: NAMES[i % NAMES.length], clan: 'x', fakeBadge: bots && i > 0 }]));
        window.room.presence = Object.fromEntries(Array.from({ length: n }, (_, i) => ['p' + i, { online: true }]));
        window.lobby.render();
      };
    }, NAMES);

    for (const mode of MODES) {
      for (const count of COUNTS) {
        const label = `${width}x${height}, ${count} ${mode.name}`;
        const found = await page.evaluate(async ({ count, mode }) => {
          window.populate(count, mode);
          // Seats of the previous table fade out first.
          for (let wait = 0; wait < 60 && document.querySelectorAll('#seats .seat').length !== count; wait++) await new Promise(resolve => setTimeout(resolve, 50));
          await new Promise(resolve => setTimeout(resolve, 250));
          const view = document.querySelector('#tableView').getBoundingClientRect();
          const parts = [];
          document.querySelectorAll('#seats .seat').forEach((seat, index) => {
            for (const selector of ['.avatar', '.seat-label', '.seat-x', '.seat-cap']) {
              const el = seat.querySelector(selector);
              if (!el || el.hidden || getComputedStyle(el).display === 'none') continue;
              const box = el.getBoundingClientRect();
              parts.push({ seat: index, part: selector, left: box.left, top: box.top, right: box.right, bottom: box.bottom });
            }
          });
          const overlaps = [];
          for (let i = 0; i < parts.length; i++) {
            for (let j = i + 1; j < parts.length; j++) {
              const a = parts[i], b = parts[j];
              if (a.seat === b.seat) continue;
              if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) overlaps.push(`seat ${a.seat} ${a.part} over seat ${b.seat} ${b.part}`);
            }
          }
          const outside = parts.filter(p => p.left < view.left - 0.5 || p.right > view.right + 0.5 || p.top < view.top - 0.5 || p.bottom > view.bottom + 0.5).map(p => `seat ${p.seat} ${p.part}`);
          return { seats: document.querySelectorAll('#seats .seat').length, buttons: parts.filter(p => p.part === mode.button).length, overlaps, outside };
        }, { count, mode });
        assert.equal(found.seats, count, `${label}: every player has a seat`);
        assert.ok(found.buttons > 0, `${label}: the ${mode.button} buttons were measured`);
        assert.deepEqual(found.overlaps, [], `${label}: seats overlap`);
        assert.deepEqual(found.outside, [], `${label}: seats leave the table`);
      }
    }
    assert.deepEqual(errors, []);
  }
});

test('Visible seat buttons are never intercepted by a neighboring button hit area, grown leader labels stay on the table, and label side flips do not glide across crests', testLimit, async t => {
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://x').pathname;
      let body = await readFile(path.join(root, name === '/' ? 'index.html' : name));
      if (name === '/') body = body.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
      const types = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
      res.writeHead(200, { 'Content-Type': types[path.extname(name)] || 'text/html' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await openBrowser(t, server);

  // 1. Hit-area check on 27- and 30-player locked tables with removable offline players (both Capture and Remove visible).
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' });
  t.after(() => page.close());
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const hitResult = await page.evaluate(async NAMES => {
    const { createLobby } = await import('/lobby/render.js');
    document.querySelectorAll('.screen').forEach(el => el.hidden = el.id !== 'lobbyScreen');
    window.room = { id: 'hit', state: 'waiting', locked: true, host: 'p0', users: {}, presence: {}, captures: {} };
    const lobby = createLobby({ getRoom: () => window.room, getUid: () => 'p0', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, serverNow: () => Date.now(), isRevealing: () => false });
    const intercepted = [];
    const counts = {};
    for (const count of [27, 30]) {
      window.room.users = Object.fromEntries(Array.from({ length: count }, (_, i) => ['p' + i, { real: NAMES[i % NAMES.length], clan: 'x' }]));
      window.room.presence = Object.fromEntries(Array.from({ length: count }, (_, i) => ['p' + i, i % 2 === 0 ? { online: true } : { online: false, lastSeen: 0 }]));
      lobby.render();
      await new Promise(resolve => setTimeout(resolve, 100));
      const buttons = [...document.querySelectorAll('#seats .seat-x, #seats .seat-cap')].filter(el => !el.hidden && getComputedStyle(el).display !== 'none');
      counts[count] = {
        remove: buttons.filter(el => el.classList.contains('seat-x')).length,
        capture: buttons.filter(el => el.classList.contains('seat-cap')).length
      };
      for (const btn of buttons) {
        const box = btn.getBoundingClientRect();
        const points = [
          [(box.left + box.right) / 2, (box.top + box.bottom) / 2],
          [box.left + 2, box.top + 2],
          [box.right - 2, box.top + 2],
          [box.left + 2, box.bottom - 2],
          [box.right - 2, box.bottom - 2]
        ];
        for (const [px, py] of points) {
          const hit = document.elementFromPoint(px, py);
          if (!hit || !btn.contains(hit)) {
            intercepted.push(`${count}p ${btn.className}[${btn.dataset.key}] hit ${hit ? `${hit.className}[${hit.dataset?.key}]` : 'null'}`);
            break;
          }
        }
      }
    }
    return { intercepted, counts };
  }, NAMES);
  assert.ok(hitResult.counts[27].remove > 0 && hitResult.counts[27].capture > 0, '27p fixture must render both remove and capture buttons');
  assert.ok(hitResult.counts[30].remove > 0 && hitResult.counts[30].capture > 0, '30p fixture must render both remove and capture buttons');
  assert.deepEqual(hitResult.intercepted, [], 'neighboring button hit area intercepted a visible button');

  // 2. Grown leader in a 4-player game actually enlarges and keeps its label inside the table.
  const leaderResult = await page.evaluate(async () => {
    const { createLobby } = await import('/lobby/render.js');
    document.querySelector('#seats').replaceChildren();
    window.room = {
      id: 'grow', state: 'waiting', locked: true, host: 'p0',
      users: { p0: { real: 'Roseanne', clan: 'x' }, p1: { real: 'Marybelle', clan: 'x' }, p2: { real: 'Lilian', clan: 'x' }, p3: { real: 'Taryn', clan: 'x' } },
      presence: { p0: { online: true }, p1: { online: true }, p2: { online: true }, p3: { online: true } },
      captures: {}
    };
    const lobby = createLobby({ getRoom: () => window.room, getUid: () => 'p2', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, serverNow: () => Date.now(), isRevealing: () => false });
    lobby.render();
    for (const victim of ['p0', 'p1', 'p3']) {
      window.room.captures[victim] = { leader: 'p2', via: victim };
      lobby.render();
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    const view = document.querySelector('#tableView').getBoundingClientRect();
    const leaderSeat = [...document.querySelectorAll('#seats .seat')].find(el => el.querySelector('.seat-label')?.textContent === 'Lilian');
    const leaderSize = parseFloat(leaderSeat.querySelector('.avatar').style.width);
    const outside = [...document.querySelectorAll('#seats .seat-label')].filter(el => {
      const box = el.getBoundingClientRect();
      return box.left < view.left - 0.5 || box.right > view.right + 0.5 || box.top < view.top - 0.5 || box.bottom > view.bottom + 0.5;
    }).map(el => el.textContent);
    return { leaderSize, outside };
  });
  assert.ok(leaderResult.leaderSize > 52, `expected leader crest to grow above 52, got ${leaderResult.leaderSize}`);
  assert.deepEqual(leaderResult.outside, [], 'grown leader label left the table');

  // 3. Label side flips snap top without transitioning through the crest and stay clear while the crest shrinks,
  //    and removing a player in a locked 23-player lobby keeps buttons unintercepted throughout the glide.
  const animPage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  t.after(() => animPage.close());
  await animPage.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await animPage.goto(`http://127.0.0.1:${server.address().port}/`);
  const animResult = await animPage.evaluate(async NAMES => {
    const { createLobby } = await import('/lobby/render.js');
    document.querySelectorAll('.screen').forEach(el => el.hidden = el.id !== 'lobbyScreen');
    window.room = { id: 'flip', state: 'waiting', locked: false, users: {}, presence: {}, captures: {} };
    const lobby = createLobby({ getRoom: () => window.room, getUid: () => 'p0', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, serverNow: () => Date.now(), isRevealing: () => false });
    const prevSide = new Map();
    let flips = 0;
    const animatedTopFlips = [];
    const crestOverlaps = [];
    for (let n = 1; n <= 16; n++) {
      window.room.users['p' + (n - 1)] = { real: NAMES[(n - 1) % NAMES.length], clan: 'x', fakeBadge: n > 1 };
      window.room.presence['p' + (n - 1)] = { online: true };
      lobby.render();
      document.querySelectorAll('#seats .seat').forEach(seat => {
        const key = seat.querySelector('.seat-x')?.dataset.key;
        const label = seat.querySelector('.seat-label');
        const avatar = seat.querySelector('.avatar');
        const side = label.style.top.startsWith('calc') ? 'below' : 'above';
        const before = prevSide.get(key);
        if (before !== undefined && before !== side) {
          flips += 1;
          const topAnims = label.getAnimations().filter(a => a.transitionProperty === 'top');
          if (topAnims.length) animatedTopFlips.push(`${n}p ${key}`);
          const lb = label.getBoundingClientRect(), av = avatar.getBoundingClientRect();
          if (Math.min(lb.bottom, av.bottom) - Math.max(lb.top, av.top) > 0.5) crestOverlaps.push(`${n}p ${key}`);
        }
        prevSide.set(key, side);
      });
    }

    // Locked 23-player table with alternating removable offline players: remove p1 and probe during the glide.
    lobby.reset();
    window.room = {
      id: 'glide', state: 'waiting', locked: true, host: 'p0', captures: {},
      users: Object.fromEntries(Array.from({ length: 23 }, (_, i) => ['p' + i, { real: NAMES[i % NAMES.length], clan: 'x' }])),
      presence: Object.fromEntries(Array.from({ length: 23 }, (_, i) => ['p' + i, i % 2 === 0 ? { online: true } : { online: false, lastSeen: 0 }]))
    };
    lobby.render();
    await new Promise(resolve => setTimeout(resolve, 650));
    delete window.room.users.p1;
    delete window.room.presence.p1;
    lobby.render();
    const glideIntercepted = [];
    for (const wait of [0, 50, 120, 200, 200, 250]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      const buttons = [...document.querySelectorAll('#seats .seat:not(.gone) .seat-x, #seats .seat:not(.gone) .seat-cap')]
        .filter(el => !el.hidden && getComputedStyle(el).display !== 'none');
      for (const btn of buttons) {
        const box = btn.getBoundingClientRect();
        const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || !btn.contains(hit)) {
          glideIntercepted.push(`t+${wait} ${btn.className}[${btn.dataset.key}] hit ${hit ? `${hit.className}[${hit.dataset?.key}]` : 'null'}`);
        }
      }
    }
    return { flips, animatedTopFlips, crestOverlaps, glideIntercepted };
  }, NAMES);
  assert.ok(animResult.flips > 0, 'expected at least one label side flip across 1..16 joins');
  assert.deepEqual(animResult.animatedTopFlips, [], 'label top transitioned across the crest on a side flip');
  assert.deepEqual(animResult.crestOverlaps, [], 'flipped label overlapped its own crest during height transition');
  assert.deepEqual(animResult.glideIntercepted, [], 'neighboring hit area intercepted a button during the 23p leave glide');

  // 4. During rapid joins, tapping a button's center never removes a different player,
  //    even when two buttons briefly cross each other mid-glide.
  const crossPage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  t.after(() => crossPage.close());
  await crossPage.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await crossPage.goto(`http://127.0.0.1:${server.address().port}/`);
  const crossResult = await crossPage.evaluate(async NAMES => {
    const { createLobby } = await import('/lobby/render.js');
    document.querySelectorAll('.screen').forEach(el => el.hidden = el.id !== 'lobbyScreen');
    window.room = { id: 'cross', state: 'waiting', locked: false, host: 'p0', users: {}, presence: {}, captures: {} };
    const kicked = [];
    const lobby = createLobby({
      getRoom: () => window.room, getUid: () => 'p0',
      ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} },
      serverNow: () => Date.now(),
      isRevealing: () => false,
      removePlayer(key, done) { kicked.push(key); done(); }
    });
    for (let i = 0; i < 2; i++) {
      window.room.users['p' + i] = { real: NAMES[i % NAMES.length], clan: 'x', fakeBadge: i > 0 };
      window.room.presence['p' + i] = { online: true };
    }
    lobby.render();
    let testedNonOverlap = 0;
    const wrongKicks = [];
    for (let i = 2; i < 16; i++) {
      await new Promise(resolve => setTimeout(resolve, 40));
      window.room.users['p' + i] = { real: NAMES[i % NAMES.length], clan: 'x', fakeBadge: true };
      window.room.presence['p' + i] = { online: true };
      lobby.render();
      await new Promise(resolve => window.requestAnimationFrame(resolve));
      const buttons = [...document.querySelectorAll('#seats .seat:not(.gone) .seat-x:not([hidden])')];
      for (const btn of buttons) {
        const r = btn.getBoundingClientRect();
        const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
        const hit = document.elementFromPoint(cx, cy)?.closest('button');
        if (!hit || hit.disabled) continue;
        const before = kicked.length;
        hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: cx, clientY: cy }));
        const removed = kicked[before];
        if (hit === btn) {
          if (removed === btn.dataset.key) testedNonOverlap += 1;
        } else if (removed && removed !== btn.dataset.key) {
          wrongKicks.push(`${i}p intended=${btn.dataset.key} kicked=${removed}`);
        }
      }
    }
    // Deterministic overlap check: place two enabled buttons on the exact same coordinates and tap their center.
    const seats = [...document.querySelectorAll('#seats .seat:not(.gone)')].filter(el => !el.querySelector('.seat-x').hidden);
    const [firstSeat, secondSeat] = seats;
    const firstBtn = firstSeat.querySelector('.seat-x');
    const secondBtn = secondSeat.querySelector('.seat-x');
    firstSeat.style.transition = 'none';
    firstBtn.style.transition = 'none';
    secondSeat.style.transition = 'none';
    secondSeat.style.transform = firstSeat.style.transform;
    secondSeat.style.top = firstSeat.style.top;
    secondBtn.style.transition = 'none';
    secondBtn.style.left = firstBtn.style.left;
    void secondBtn.offsetWidth;
    const r = firstBtn.getBoundingClientRect();
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    const topHit = document.elementFromPoint(cx, cy)?.closest('button');
    const deterministicHit = Boolean(topHit && !topHit.disabled && (topHit === firstBtn || topHit === secondBtn));
    const beforeDet = kicked.length;
    if (deterministicHit) {
      topHit.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: cx, clientY: cy }));
      if (kicked.length > beforeDet) wrongKicks.push(`deterministic overlap kicked=${kicked[beforeDet]}`);
    }
    return { testedNonOverlap, deterministicHit, wrongKicks };
  }, NAMES);
  assert.ok(crossResult.testedNonOverlap > 0, 'expected non-overlapping glide taps to remove the tapped player');
  assert.equal(crossResult.deterministicHit, true, 'expected the forced overlap tap to hit one of the two enabled buttons');
  assert.deepEqual(crossResult.wrongKicks, [], 'tapping a button center during a join glide removed a different player');
});
