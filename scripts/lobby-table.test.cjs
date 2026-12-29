/* global document, window, MutationObserver, getComputedStyle, requestAnimationFrame */
const { closeServer, openBrowser, testLimit } = require('./open-browser.cjs');
const { createServer } = require('node:http');
const { connect } = require('node:net');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const root = path.join(__dirname, '../public');

async function openLobby(t) {
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://x').pathname;
      let body = await readFile(path.join(root, name === '/' ? 'index.html' : name));
      if (name === '/') body = body.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
      const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
      res.writeHead(200, { 'Content-Type': type }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await openBrowser(t, server);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async () => {
    const { createLobby } = await import('/lobby/render.js');
    document.querySelectorAll('.screen').forEach(el => el.hidden = el.id !== 'lobbyScreen');
    window.room = { id: 'table', state: 'waiting', users: {}, presence: {} };
    window.lobby = createLobby({ getRoom: () => window.room, getUid: () => 'sage', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, isRevealing: () => false });
    window.seat = keys => {
      const names = { sage: 'Sage', quinn: 'Quinn', riley: 'Riley' };
      window.room.users = Object.fromEntries(keys.map(key => [key, { real: names[key], clan: names[key] }]));
      window.room.presence = Object.fromEntries(keys.map(key => [key, { online: true }]));
      window.lobby.render();
    };
  });
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

test('The test server closes while a connection that sent nothing is still open', testLimit, async () => {
  const server = createServer();
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const accepted = once(server, 'connection');
  const socket = connect(server.address().port, '127.0.0.1');
  await accepted;
  let timer;
  const waited = new Promise(resolve => { timer = setTimeout(resolve, 2000, false); });
  const closed = await Promise.race([closeServer(server).then(() => true), waited]);
  clearTimeout(timer);
  socket.destroy();
  assert.ok(closed);
});

test('A player who leaves the table and comes straight back keeps one seat', testLimit, async t => {
  const page = await openLobby(t);
  const labels = () => page.locator('#seats .seat-label').evaluateAll(els => els.map(el => el.textContent).sort());

  await page.evaluate(() => window.seat(['sage', 'quinn']));
  // A new round clears the roster, then both players sit back down before Quinn's seat
  // finishes fading out.
  await page.evaluate(() => { window.seat(['sage']); window.seat(['sage', 'quinn']); });
  // A longer page timer, set after the fade-out's, fires after it.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 600)));
  await page.evaluate(() => window.lobby.render());
  assert.deepEqual(await labels(), ['Quinn', 'Sage']);
  assert.equal(await page.evaluate(() => window.lobby.getSeats().size), 2);
});

test('Table joins preserve unchanged roster content and keep the hidden list current', testLimit, async t => {
  const page = await openLobby(t);
  const result = await page.evaluate(() => {
    const { lobby } = window;
    window.seat(['sage']);
    const seat = lobby.getSeats().get('sage');
    const row = lobby.getRows().get('sage').el;
    const name = row.querySelector('.row-name');
    const seatText = seat.label.firstChild;
    const rowText = name.firstChild;
    let measurements = 0;
    const measure = row.getBoundingClientRect.bind(row);
    row.getBoundingClientRect = () => { measurements++; return measure(); };
    const observer = new MutationObserver(() => {});
    observer.observe(row, { attributes: true, childList: true, subtree: true });
    observer.observe(seat.avatar, { attributes: true, childList: true, subtree: true });

    window.seat(['sage', 'quinn']);
    const unchangedContent = observer.takeRecords().length === 0;
    observer.disconnect();
    const preservedText = seat.label.firstChild === seatText && name.firstChild === rowText;
    window.room.users.sage.real = 'Sam';
    lobby.render();
    const hiddenMeasurements = measurements;
    const names = [...document.querySelectorAll('#nameList .row-name')].map(el => el.textContent);
    document.querySelector('#tableView').hidden = true;
    document.querySelector('#listView').hidden = false;
    window.room.captures = { sage: { leader: 'quinn', via: 'sage' } };
    lobby.render();
    return {
      unchangedContent,
      preservedText,
      hiddenMeasurements,
      measuredVisibleList: measurements > hiddenMeasurements,
      seatName: seat.label.textContent,
      names,
      rankedNames: [...document.querySelectorAll('#nameList .row-name')].map(el => el.textContent)
    };
  });
  assert.deepEqual(result, {
    unchangedContent: true,
    preservedText: true,
    hiddenMeasurements: 0,
    measuredVisibleList: true,
    seatName: 'Sam',
    names: ['Sam', 'Quinn'],
    rankedNames: ['Quinn', 'Sam']
  });
});

test('Capture and remove buttons travel with their avatar while the view morphs', testLimit, async t => {
  const page = await openLobby(t);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const result = await page.evaluate(async () => {
    const { createLobbyTransitions } = await import('/lobby/transitions.js');
    const { lobby } = window;
    window.room.locked = true;
    window.seat(['sage', 'quinn', 'riley']);
    window.room.presence.riley = { online: false, lastSeen: 0 };
    window.room.captures = { sage: { leader: 'quinn', via: 'sage' } };
    lobby.render();
    const transitions = createLobbyTransitions({ lobby });
    const seat = lobby.getSeats().get('sage'), row = lobby.getRows().get('sage');
    const riley = lobby.getRows().get('riley');
    const state = () => ({
      realCapHidden: getComputedStyle(row.cap).visibility === 'hidden',
      realXHidden: getComputedStyle(riley.x).visibility === 'hidden',
      layerCaps: document.querySelectorAll('.morph-layer .row-cap').length,
      layerXs: document.querySelectorAll('.morph-layer .row-x').length,
      clickable: [...document.querySelectorAll('.row-cap, .seat-cap')].filter(el => el.getBoundingClientRect().width && getComputedStyle(el).visibility !== 'hidden' && el.closest('.morph-layer') === null && !el.closest('[hidden]')).length
    });
    const capCount = [...lobby.getRows().values()].filter(entry => !entry.cap.hidden).length;
    const hasCap = !seat.cap.hidden && !row.cap.hidden;
    const hasX = !riley.x.hidden;
    transitions.setView('list');
    const mid = state();
    while (document.querySelector('.morph-layer')) await new Promise(r => setTimeout(r, 50));
    return { hasCap, hasX, capCount, mid, end: state() };
  });
  assert.equal(result.hasCap, true);
  assert.equal(result.hasX, true);
  assert.deepEqual(result.mid, { realCapHidden: true, realXHidden: true, layerCaps: result.capCount, layerXs: 1, clickable: result.mid.clickable });
  assert.equal(result.mid.clickable, 0);
  assert.deepEqual(result.end, { realCapHidden: false, realXHidden: false, layerCaps: 0, layerXs: 0, clickable: result.end.clickable });
  assert.ok(result.end.clickable > 0);
});

test('A released player loses the capture flash, and a played flash does not replay when a view is shown again', testLimit, async t => {
  const page = await openLobby(t);
  const flags = () => page.evaluate(() => {
    const seat = window.lobby.getSeats().get('sage'), row = window.lobby.getRows().get('sage');
    return [seat.avatar.classList.contains('captured-in'), row.avatar.classList.contains('captured-in')];
  });
  await page.evaluate(() => {
    window.room.locked = true;
    window.seat(['sage', 'quinn']);
    window.room.captures = { sage: { leader: 'quinn', via: 'sage' } };
    window.lobby.render();
  });
  assert.deepEqual(await flags(), [true, true]);

  // Undoing the capture clears the class on both views before they are shown again.
  await page.evaluate(() => { window.room.captures = {}; window.lobby.render(); });
  assert.deepEqual(await flags(), [false, false]);

  // A capture whose flash has finished drops the class, so hiding and showing a view cannot replay it.
  await page.evaluate(() => {
    window.room.captures = { sage: { leader: 'quinn', via: 'sage' } };
    window.lobby.render();
  });
  await page.waitForFunction(() => !window.lobby.getSeats().get('sage').avatar.classList.contains('captured-in'));
  const replay = await page.evaluate(async () => {
    const seat = window.lobby.getSeats().get('sage');
    const byId = id => document.getElementById(id);
    byId('tableView').hidden = true; byId('listView').hidden = false;
    await new Promise(r => setTimeout(r, 1100));
    byId('listView').hidden = true; byId('tableView').hidden = false;
    await new Promise(r => requestAnimationFrame(r));
    return seat.avatar.getAnimations().some(a => a.animationName === 'captured-in');
  });
  assert.equal(replay, false);
});

test('Switching views does not replay a capture flash left on the hidden view', testLimit, async t => {
  const page = await openLobby(t);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const playing = await page.evaluate(async () => {
    const { createLobbyTransitions } = await import('/lobby/transitions.js');
    const { lobby } = window;
    window.room.locked = true;
    window.seat(['sage', 'quinn', 'riley']);
    const transitions = createLobbyTransitions({ lobby });
    const flashing = avatar => avatar.getAnimations().some(a => a.animationName === 'captured-in');
    const capture = leader => {
      window.room.captures = { sage: { leader, via: 'sage' } };
      lobby.render();
    };
    const result = {};
    for (const [first, other, leader] of [['table', 'list', 'quinn'], ['list', 'table', 'riley']]) {
      transitions.setView(first);
      // The other view is hidden, so its flash never runs or ends.
      capture(leader);
      // Let the visible flash finish.
      const shown = (first === 'table' ? lobby.getSeats() : lobby.getRows()).get('sage').avatar;
      await Promise.all(shown.getAnimations().map(a => a.finished));
      transitions.setView(other);
      const avatar = (other === 'list' ? lobby.getRows() : lobby.getSeats()).get('sage').avatar;
      const copies = [...document.querySelectorAll('.morph-layer .avatar')];
      await new Promise(r => requestAnimationFrame(r));
      result[`hidden ${other}`] = [avatar, ...copies].some(flashing);
    }
    // A flash cut short by a switch must not start over on the way back.
    transitions.setView('table');
    capture('quinn');
    transitions.setView('list');
    transitions.setView('table');
    await new Promise(r => requestAnimationFrame(r));
    result.interrupted = flashing(lobby.getSeats().get('sage').avatar);
    return result;
  });
  assert.deepEqual(playing, { 'hidden list': false, 'hidden table': false, interrupted: false });
});

test('Returning to the lobby does not play a capture flash painted while it was hidden', testLimit, async t => {
  const page = await openLobby(t);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const playing = await page.evaluate(async () => {
    const { createUI } = await import('/ui.js');
    const { lobby } = window;
    const noop = () => {};
    const ui = createUI({ resetHomeForm: noop, fitTable: noop, refreshLobby: lobby.render, openHome: noop, closeHome: noop });
    window.room.locked = true;
    window.seat(['sage', 'quinn', 'riley']);
    const flashing = () => lobby.getSeats().get('sage').avatar.getAnimations().some(a => a.animationName === 'captured-in');
    const capture = leader => {
      window.room.captures = { sage: { leader, via: 'sage' } };
      lobby.render();
    };
    ui.show('setup');
    capture('quinn');
    ui.show('lobby');
    await new Promise(r => requestAnimationFrame(r));
    const afterReturn = flashing();
    // Showing the lobby that is already up leaves a live flash running.
    capture('riley');
    ui.show('lobby');
    await new Promise(r => requestAnimationFrame(r));
    return { afterReturn, live: flashing() };
  });
  assert.deepEqual(playing, { afterReturn: false, live: true });
});

test('Changed player state repaints both table and list views and replays capture flash', testLimit, async t => {
  const page = await openLobby(t);
  const result = await page.evaluate(() => {
    const { lobby } = window;
    window.room.locked = true;
    window.seat(['sage', 'quinn', 'riley']);
    const sageSeat = lobby.getSeats().get('sage');
    const sageRow = lobby.getRows().get('sage');
    const quinnSeat = lobby.getSeats().get('quinn');
    const quinnRow = lobby.getRows().get('quinn');
    const rileySeat = lobby.getSeats().get('riley');
    const rileyRow = lobby.getRows().get('riley');

    // Capture Sage into Quinn's empire (with a crest) and mark Riley offline long enough to remove.
    window.room.users.quinn.crest = '0,0,0,0';
    window.room.captures = { sage: { leader: 'quinn', via: 'sage' } };
    window.room.presence.riley = { online: false, lastSeen: 0 };
    lobby.render();

    const firstCapture = {
      seatCaptured: sageSeat.el.classList.contains('captured'),
      rowCaptured: sageRow.el.classList.contains('captured'),
      seatEmpire: sageSeat.avatar.dataset.empire,
      rowEmpire: sageRow.avatar.dataset.empire,
      seatHasCrest: sageSeat.avatar.classList.contains('has-crest'),
      rowHasCrest: sageRow.avatar.classList.contains('has-crest'),
      seatFlash: sageSeat.avatar.classList.contains('captured-in'),
      rowFlash: sageRow.avatar.classList.contains('captured-in'),
      leaderSeatBadge: [quinnSeat.avatar.querySelector('.empire-badge').hidden, quinnSeat.avatar.querySelector('.empire-badge').textContent],
      leaderRowBadge: [quinnRow.avatar.querySelector('.empire-badge').hidden, quinnRow.avatar.querySelector('.empire-badge').textContent],
      rowStatus: sageRow.el.querySelector('.row-status').textContent,
      seatCap: [sageSeat.cap.hidden, sageSeat.cap.dataset.mode, sageSeat.cap.getAttribute('aria-label')],
      rowCap: [sageRow.cap.hidden, sageRow.cap.dataset.mode, sageRow.cap.getAttribute('aria-label')],
      rileySeatDim: rileySeat.el.classList.contains('dim'),
      rileyRowDim: rileyRow.el.classList.contains('dim'),
      rileySeatX: [rileySeat.x.hidden, rileySeat.x.dataset.key, rileySeat.x.getAttribute('aria-label')],
      rileyRowX: [rileyRow.x.hidden, rileyRow.x.dataset.key, rileyRow.x.getAttribute('aria-label')]
    };

    // Re-capture Sage into Riley's empire while captured-in is still set: the flash must replay.
    const flashAnim = () => sageSeat.avatar.getAnimations().find(a => a.animationName === 'captured-in');
    const firstAnim = flashAnim();
    const seatOldClasses = [];
    const rowOldClasses = [];
    const obs = new MutationObserver(() => {});
    obs.observe(sageSeat.avatar, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    obs.observe(sageRow.avatar, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    window.room.captures = { sage: { leader: 'riley', via: 'sage' } };
    lobby.render();
    const secondAnim = flashAnim();
    for (const r of obs.takeRecords()) {
      if (r.target === sageSeat.avatar) seatOldClasses.push(r.oldValue || '');
      if (r.target === sageRow.avatar) rowOldClasses.push(r.oldValue || '');
    }
    obs.disconnect();
    const replayed = (oldValues, el) =>
      oldValues.some(v => v.split(/\s+/).includes('captured-in'))
      && oldValues.some(v => !v.split(/\s+/).includes('captured-in'))
      && el.classList.contains('captured-in');

    return {
      firstCapture,
      secondEmpire: [sageSeat.avatar.dataset.empire, sageRow.avatar.dataset.empire],
      replayedFlash: [replayed(seatOldClasses, sageSeat.avatar), replayed(rowOldClasses, sageRow.avatar)],
      restartedSeatAnimation: Boolean(firstAnim && secondAnim && secondAnim !== firstAnim),
      secondLeaderBadge: [rileySeat.avatar.querySelector('.empire-badge').textContent, quinnSeat.avatar.querySelector('.empire-badge').hidden]
    };
  });
  assert.deepEqual(result, {
    firstCapture: {
      seatCaptured: true,
      rowCaptured: true,
      seatEmpire: 'quinn',
      rowEmpire: 'quinn',
      seatHasCrest: true,
      rowHasCrest: true,
      seatFlash: true,
      rowFlash: true,
      leaderSeatBadge: [false, '2'],
      leaderRowBadge: [false, '2'],
      rowStatus: 'Captured by Quinn',
      seatCap: [false, 'undo', 'Undo capture of Sage'],
      rowCap: [false, 'undo', 'Undo capture of Sage'],
      rileySeatDim: true,
      rileyRowDim: true,
      rileySeatX: [false, 'riley', 'Remove Riley'],
      rileyRowX: [false, 'riley', 'Remove Riley']
    },
    secondEmpire: ['riley', 'riley'],
    replayedFlash: [true, true],
    restartedSeatAnimation: true,
    secondLeaderBadge: ['2', true]
  });
});

test('Mid-glide buttons stay at 0px hit-pad even when the glide starts or passes through 0 active buttons', testLimit, async t => {
  const page = await openLobby(t);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:00Z'));

  const visiblePads = () => page.evaluate(() =>
    [...document.querySelectorAll('#seats .seat:not(.gone) .seat-x, #seats .seat:not(.gone) .seat-cap')]
      .filter(el => !el.hidden)
      .map(el => el.style.getPropertyValue('--hit-pad'))
  );

  // 1. Unlocked human lobby: glide begins with 0 active buttons, then locking shows capture flags mid-glide.
  await page.evaluate(() => {
    window.room.locked = false;
    window.room.captures = {};
    window.seat(['sage', 'quinn']);
    window.seat(['sage', 'quinn', 'riley']);
  });
  await page.clock.runFor(200);
  await page.evaluate(() => {
    window.room.locked = true;
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), ['0px', '0px', '0px'], 'capture flags appearing mid-glide must start at 0px');
  await page.clock.runFor(500);
  assert.deepEqual(await visiblePads(), ['0px', '0px', '0px'], 'hit pads must remain 0px until the glide finishes');
  await page.clock.runFor(100);
  assert.deepEqual(await visiblePads(), ['11px', '11px', '11px'], 'hit pads must settle once the glide finishes');

  // 2. Glide starts with an offline kick button, drops to 0 buttons mid-glide, then buttons reappear mid-glide.
  await page.evaluate(() => {
    window.lobby.reset();
    window.room.locked = false;
    window.room.captures = {};
    window.room.users = {
      sage: { real: 'Sage', clan: 'Sage' },
      quinn: { real: 'Quinn', clan: 'Quinn' }
    };
    window.room.presence = {
      sage: { online: true },
      quinn: { online: false, lastSeen: 0 }
    };
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), ['11px'], 'initial settled kick button starts at 11px');
  await page.evaluate(() => {
    window.room.users.riley = { real: 'Riley', clan: 'Riley' };
    window.room.presence.riley = { online: true };
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), ['0px'], 'active kick button collapses to 0px when seats glide');
  await page.clock.runFor(200);
  await page.evaluate(() => {
    window.room.presence.quinn = { online: true };
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), [], 'all buttons hidden mid-glide');
  await page.clock.runFor(200);
  await page.evaluate(() => {
    window.room.presence.quinn = { online: false, lastSeen: 0 };
    window.room.locked = true;
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), ['0px', '0px', '0px', '0px'], 'reappearing buttons mid-glide must stay at 0px');
  await page.clock.runFor(300);
  assert.deepEqual(await visiblePads(), ['0px', '0px', '0px', '0px'], 'reappearing buttons stay at 0px until the original glide finishes');
  await page.clock.runFor(100);
  assert.deepEqual(await visiblePads(), ['11px', '11px', '11px', '11px'], 'reappearing buttons settle after the glide finishes');

  // 3. Last bot leaves (gliding seats with 0 remaining active buttons), then host locks mid-glide.
  await page.evaluate(() => {
    window.lobby.reset();
    window.room.locked = false;
    window.room.captures = {};
    window.room.users = {
      sage: { real: 'Sage', clan: 'Sage' },
      quinn: { real: 'Quinn', clan: 'Quinn' },
      riley: { real: 'Riley', clan: 'Riley', fakeBadge: true }
    };
    window.room.presence = {
      sage: { online: true },
      quinn: { online: true },
      riley: { online: true }
    };
    window.lobby.render();
    delete window.room.users.riley;
    delete window.room.presence.riley;
    window.lobby.render();
  });
  await page.clock.runFor(200);
  await page.evaluate(() => {
    window.room.locked = true;
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), ['0px', '0px'], 'buttons appearing after last bot leaves must stay at 0px during glide');
  await page.clock.runFor(600);
  assert.deepEqual(await visiblePads(), ['11px', '11px'], 'buttons settle after last-bot leave glide finishes');

  // 4. Buttons disappearing mid-glide clear pendingHitPads without applying stale pads when the timer fires,
  //    and buttons appearing after the glide finishes get settled pads immediately.
  await page.evaluate(() => {
    window.lobby.reset();
    window.room.locked = false;
    window.room.captures = {};
    window.room.users = {
      sage: { real: 'Sage', clan: 'Sage' },
      quinn: { real: 'Quinn', clan: 'Quinn' }
    };
    window.room.presence = {
      sage: { online: true },
      quinn: { online: false, lastSeen: 0 }
    };
    window.lobby.render();
    window.room.users.riley = { real: 'Riley', clan: 'Riley' };
    window.room.presence.riley = { online: true };
    window.lobby.render();
  });
  await page.clock.runFor(200);
  await page.evaluate(() => {
    window.room.presence.quinn = { online: true };
    window.lobby.render();
  });
  await page.clock.runFor(600);
  const hiddenPadAfterTimer = await page.evaluate(() => window.lobby.getSeats().get('quinn').x.style.getPropertyValue('--hit-pad'));
  assert.equal(hiddenPadAfterTimer, '0px', 'cleared pendingHitPads must not write stale pads to a hidden button');
  await page.evaluate(() => {
    window.room.presence.quinn = { online: false, lastSeen: 0 };
    window.lobby.render();
  });
  assert.deepEqual(await visiblePads(), ['11px'], 'buttons appearing after the glide finishes get settled pads immediately');
});

test('Offline removal button and duration follow the provided server clock instead of the device clock', testLimit, async t => {
  const page = await openLobby(t);
  const result = await page.evaluate(async () => {
    const { createLobby } = await import('/lobby/render.js');
    const { OFFLINE_KICK_MS } = await import('/config.js');
    window.lobby.reset();
    let currentServerTime = 0;
    const lobby = createLobby({
      getRoom: () => window.room,
      getUid: () => 'sage',
      ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} },
      isRevealing: () => false,
      now: () => currentServerTime
    });
    const lastSeen = Date.now() - OFFLINE_KICK_MS - 120000; // Device clock thinks Quinn has been offline well past the limit.
    window.room = {
      id: 'clock',
      state: 'waiting',
      users: {
        sage: { real: 'Sage', clan: 'Sage' },
        quinn: { real: 'Quinn', clan: 'Quinn' }
      },
      presence: {
        sage: { online: true },
        quinn: { online: false, lastSeen }
      }
    };

    // Server clock is only 2 minutes past lastSeen: remove button must stay hidden despite fast device clock.
    currentServerTime = lastSeen + 2 * 60000;
    lobby.render();
    const fastDevice = {
      seatRemoveHidden: lobby.getSeats().get('quinn').x.hidden,
      rowRemoveHidden: lobby.getRows().get('quinn').x.hidden,
      status: lobby.getRows().get('quinn').el.querySelector('.row-status').textContent
    };

    // Server clock is past OFFLINE_KICK_MS while device clock is behind lastSeen: remove button must show.
    const futureLastSeen = Date.now() + 600000;
    window.room.presence.quinn = { online: false, lastSeen: futureLastSeen };
    currentServerTime = futureLastSeen + OFFLINE_KICK_MS + 60000;
    lobby.render();
    const slowDevice = {
      seatRemoveHidden: lobby.getSeats().get('quinn').x.hidden,
      rowRemoveHidden: lobby.getRows().get('quinn').x.hidden,
      status: lobby.getRows().get('quinn').el.querySelector('.row-status').textContent
    };

    return { fastDevice, slowDevice, expectedSlowMinutes: Math.floor((OFFLINE_KICK_MS + 60000) / 60000) };
  });

  assert.deepEqual(result.fastDevice, {
    seatRemoveHidden: true,
    rowRemoveHidden: true,
    status: 'Offline · 2m ago'
  });
  assert.deepEqual(result.slowDevice, {
    seatRemoveHidden: false,
    rowRemoveHidden: false,
    status: `Offline · ${result.expectedSlowMinutes}m ago`
  });
});
