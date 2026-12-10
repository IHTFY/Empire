/* global document, window, MutationObserver */
const { chromium } = require('playwright');
const { createServer } = require('node:http');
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
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
      const names = { sage: 'Sage', quinn: 'Quinn' };
      window.room.users = Object.fromEntries(keys.map(key => [key, { real: names[key], clan: names[key] }]));
      window.room.presence = Object.fromEntries(keys.map(key => [key, { online: true }]));
      window.lobby.render();
    };
  });
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

test('A player who leaves the table and comes straight back keeps one seat', async t => {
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

test('Table joins preserve unchanged roster content and keep the hidden list current', async t => {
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
