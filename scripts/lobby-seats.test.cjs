/* global document, window, getComputedStyle */
const { chromium } = require('playwright');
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

test('Seats never overlap each other and stay inside the table, however many players sit', async t => {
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
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch();
  t.after(() => browser.close());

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
      window.lobby = createLobby({ getRoom: () => window.room, getUid: () => 'p0', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, isRevealing: () => false });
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
