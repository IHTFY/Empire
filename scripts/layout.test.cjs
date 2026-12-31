// @ts-nocheck -- existing strict-lint exception, tracked in #266
/* global document, window, requestAnimationFrame, innerWidth, innerHeight, scrollX, scrollY, getComputedStyle, matchMedia, DOMMatrix, Element, CSSTransition */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openBrowser, longTestLimit } = require('./open-browser.cjs');
const { createServer } = require('node:http');
const { readFile, mkdir } = require('node:fs/promises');
const path = require('node:path');

const root = path.join(__dirname, '../public');
const sizes = [[320,568], [390,844], [390,400], [480,280], [568,320], [640,360], [667,375], [844,390], [932,430], [1024,600], [768,1024], [1440,900], [2560,1440]];

// Reduced motion shortens transitions to .01 ms, and an element that names no properties transitions all of them. After a resize its size can stay stale for more than two frames.
// Look before waiting, since a short one can end unseen, and look again two frames after each round, since resize observers can start more.
const settle = page => page.evaluate(async () => {
  const running = () => document.getAnimations().filter(animation => animation instanceof CSSTransition);
  let moving = running();
  do {
    await Promise.allSettled(moving.map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    moving = running();
  } while (moving.length);
});

test('Every game screen contains its panels and scrolls only inside them', longTestLimit, async t => {
  const server = createServer(async (request, response) => {
    try {
      const name = new URL(request.url, 'http://localhost').pathname;
      let body = await readFile(path.join(root, name === '/' ? 'index.html' : name));
      if (name === '/') body = body.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
      const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.png') ? 'image/png' : 'text/html';
      response.writeHead(200, { 'Content-Type': type }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await openBrowser(t, server);
  const page = await browser.newPage({ reducedMotion: 'reduce', hasTouch: true });
  if (process.env.LAYOUT_SCREENSHOTS) await mkdir(process.env.LAYOUT_SCREENSHOTS, { recursive: true });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const { createLobby } = await import('/lobby/render.js');
    const { fitRevealText } = await import('/reveal.js');
    const { crestSvg, parseCrest } = await import('/crest.js');
    document.querySelector('#crestPreview').innerHTML = crestSvg(parseCrest('heater.azure.plain.dragon.gold.riveted'));
    const { initializeFullscreen } = await import('/fullscreen.js');
    window.initializeFullscreen = initializeFullscreen;
    window.messages = [];
    initializeFullscreen({ toast: message => window.messages.push(message) });
    window.fitRevealText = fitRevealText;
    window.room = { id: 'layout', state: 'waiting', users: {}, presence: {} };
    window.lobby = createLobby({ getRoom: () => window.room, getUid: () => 'p0', ui: { rollNumber: (el, n) => el.textContent = n, toast: () => {} }, serverNow: () => Date.now(), isRevealing: () => false });
    document.querySelectorAll('.room-name').forEach(el => el.textContent = 'Silver Senate');
    document.querySelector('#roomPassRow').hidden = false;
    document.querySelector('#roomPassText').textContent = 'ABCDEF';
    window.showScreen = id => document.querySelectorAll('.screen, .reveal').forEach(el => el.hidden = el.id !== id);
    window.populate = (count, watchers) => {
      window.room.users = Object.fromEntries(Array.from({ length: count }, (_, i) => ['p' + i, { real: 'Player ' + i, clan: 'Player', fakeBadge: i > 0 }]));
      window.room.presence = Object.fromEntries([...Array.from({ length: count }, (_, i) => ['p' + i, { online: true }]), ...Array.from({ length: watchers }, (_, i) => ['w' + i, { online: true, name: 'Watching guest ' + i }])]);
      window.lobby.render();
    };
  });
  const contains = async (selector, label) => {
    const target = typeof selector === 'string' ? page.locator(selector) : selector;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await target.evaluate(async el => {
      await Promise.all(el.getAnimations().filter(animation => animation.effect.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
    });
    const bounds = await target.evaluate(el => {
      const r = el.getBoundingClientRect();
      const panel = el.closest('form, dialog');
      const p = panel && panel !== el ? panel.getBoundingClientRect() : null;
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight, panel: p && { x: p.x, y: p.y, right: p.right, bottom: p.bottom } };
    });
    assert(bounds.x >= -1 && bounds.y >= -1 && bounds.right <= bounds.vw + 1 && bounds.bottom <= bounds.vh + 1 && bounds.width > 0 && bounds.height > 0, `${label}: ${JSON.stringify(bounds)}`);
    if (bounds.panel) assert(bounds.y >= bounds.panel.y - 1 && bounds.bottom <= bounds.panel.bottom + 1 && bounds.x >= bounds.panel.x - 1 && bounds.right <= bounds.panel.right + 1, `${label} must remain inside its panel: ${JSON.stringify(bounds)}`);
  };
  const noPageScroll = async () => {
    const result = await page.evaluate(() => {
      window.scrollTo(1000,1000);
      return { x: scrollX, y: scrollY, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, vw: innerWidth, vh: innerHeight };
    });
    assert(result.x === 0 && result.y === 0 && result.width <= result.vw && result.height <= result.vh, JSON.stringify(result));
  };
  for (const [width,height] of sizes) {
    await t.test(`${width} × ${height}`, async () => {
      await page.setViewportSize({ width,height });
      await settle(page);
      for (const id of ['homeScreen', 'setupScreen']) {
        await page.evaluate(id => window.showScreen(id), id);
        await page.evaluate(() => document.querySelectorAll('.field-error').forEach(el => el.textContent = ''));
        const panel = id === 'homeScreen' ? '#roomForm' : '#namesForm';
        await contains(panel, id + ' form');
        const scroll = await page.locator(panel).evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight }));
        assert(scroll.scroll <= scroll.height + 1, `${width}x${height} ${id} should fit without scrolling: ${JSON.stringify(scroll)}`);
        if (id === 'homeScreen') {
          await page.evaluate(() => { document.querySelector('#passField').inert = false; document.querySelector('#createHint').inert = true; document.querySelector('#roomForm').dataset.mode = 'join'; });
          const join = await page.locator(panel).evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight }));
          assert(join.scroll <= join.height + 1, `${width}x${height} join form should fit without scrolling: ${JSON.stringify(join)}`);
          await page.evaluate(() => { document.querySelector('#passField').inert = true; document.querySelector('#createHint').inert = false; document.querySelector('#roomForm').dataset.mode = 'create'; });
        }
        if (process.env.LAYOUT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.LAYOUT_SCREENSHOTS, `${id}-${width}x${height}.png`) });
        // Validation messages must remain reachable without growing the screen.
        await page.evaluate(() => document.querySelectorAll('.field-error').forEach(el => el.textContent = 'Please enter a valid name before continuing.'));
        await contains('#' + id, id);
        await contains('#' + id + ' > .bar', id + ' toolbar');
        if (id === 'setupScreen') {
          await contains('.setup-title', 'setup heading');
          await contains('#crestButton', 'crest editor');
          const crest = await page.locator('#crestButton').evaluate(el => el.getBoundingClientRect().width);
          if (width >= 480 && width / height >= 1.25) assert(crest >= Math.min(height - 100, width / 2 - 60, 360), `Landscape crest should fill the right column: ${crest}`);
        }
        if (id === 'homeScreen') {
          for (const selector of ['.hero-logo', '.hero-title']) {
            if (await page.locator(selector).isVisible()) await contains(selector, selector);
          }
          if (width === 390 && height === 844) {
            const logo = await page.locator('.hero-logo').boundingBox();
            assert(logo.width >= 160, `Portrait should retain the large logo: ${logo.width}`);
            const card = await page.locator('#roomForm').boundingBox();
            assert(card.y + card.height >= height - 32, 'Portrait room form should sit at the bottom');
          }
        }
        await contains(panel, id + ' form');
        await contains(id === 'homeScreen' ? '#roomSubmit' : '#submitNames', id + ' submit before any scrolling');
        await noPageScroll();
      }
      // The Home ad (shown after a finished round) is measured in scripts/home-ad.test.cjs.
      await page.evaluate(() => window.showScreen('lobbyScreen'));
      for (const [players, watchers] of [[2,0], [11,3], [30,15]]) {
        await page.evaluate(([n,w]) => window.populate(n,w), [players, watchers]);
        await contains('#tableView', 'table');
        await contains('#revealSecrets', 'reveal button');
        await contains('#lobbyScreen > .bar', 'lobby toolbar');
        if (watchers) await contains('#watching', 'watchers');
        const head = await page.locator('.list-head').evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight }));
        assert(head.scroll <= head.height + 1, `Room details should not scroll: ${JSON.stringify(head)}`);
        if (players === 11 && process.env.LAYOUT_SCREENSHOTS) {
          await page.waitForTimeout(800);
          await page.screenshot({ path: path.join(process.env.LAYOUT_SCREENSHOTS, `lobby-${width}x${height}.png`) });
        }
        const table = await page.evaluate(() => {
          const stage = document.querySelector('.lobby-body').getBoundingClientRect();
          const r = document.querySelector('#tableView').getBoundingClientRect();
          return { size: r.width, expected: Math.min(stage.width,stage.height,1100), y: r.y, bottom: r.bottom, top: stage.y, limit: stage.bottom };
        });
        assert(Math.abs(table.size-table.expected) < 2 && table.y >= table.top-1 && table.bottom <= table.limit+1, JSON.stringify(table));
        if (width >= 480 && width / height >= 1.25) {
          const stage = await page.locator('.lobby-body').evaluate(el => ({ height: el.clientHeight, top: el.getBoundingClientRect().y, screen: el.closest('.screen').getBoundingClientRect().y, padding: parseFloat(getComputedStyle(el.closest('.screen')).paddingTop) }));
          assert(Math.abs(stage.top - stage.screen - stage.padding) < 1 && stage.height >= height - 56, `Landscape table must use the full screen height: ${JSON.stringify(stage)}`);
        }
        await noPageScroll();
      }
      await page.evaluate(() => { document.querySelector('#tableView').hidden = true; document.querySelector('#listView').hidden = false; document.querySelector('#listSummary').hidden = false; });
      await contains('#listView', 'player list border');
      await page.locator('#nameList').evaluate(el => el.scrollTop = el.scrollHeight);
      await contains('#nameList > :last-child', 'last player after inner scroll');
      await noPageScroll();
      await page.evaluate(() => { document.querySelector('#tableView').hidden = false; document.querySelector('#listView').hidden = true; document.querySelector('#listSummary').hidden = true; });
      for (const id of ['revealScreen', 'eliminatedScreen', 'captureScreen']) {
        await page.evaluate(id => {
          window.showScreen(id);
          const screen = document.getElementById(id);
          if (id === 'revealScreen') document.querySelector('#revealStage').innerHTML = '<div class="reveal-name display">A very long secret name</div>';
          screen.querySelectorAll('.eliminated-who').forEach(el => el.textContent = 'Alexandra '.repeat(10));
          screen.querySelectorAll('.eliminated-label').forEach(el => el.textContent = 'was captured by');
          screen.querySelectorAll('.reveal-name').forEach(el => el.textContent = 'A very long secret name');
          screen.querySelectorAll('.capture-count').forEach(el => el.textContent = '30');
          window.fitRevealText(screen);
        }, id);
        await contains('#' + id + ' > div:first-child', id + ' content');
        await noPageScroll();
      }
      await page.evaluate(() => {
        window.showScreen('revealScreen');
        document.querySelector('#revealStage').innerHTML = '<div class="count"><span class="count-num display">3</span></div>';
      });
      await contains('.count', 'countdown');
      await page.evaluate(() => window.showScreen('homeScreen'));
      const dialogs = await page.locator('dialog').evaluateAll(els => els.map(el => el.id));
      for (const id of dialogs) {
        await page.locator('#' + id).evaluate(el => el.showModal());
        await contains('#' + id, id + ' border');
        const actions = page.locator('#' + id + ' > button:not([hidden]), #' + id + ' > .row-2 > button:not([hidden]), #' + id + ' .switch');
        for (let i = 0; i < await actions.count(); i++) await contains(actions.nth(i), id + ' essential action');
        await noPageScroll();
        await page.locator('#' + id).evaluate(el => el.close());
      }
    });
  }
  await t.test('Room modes animate layout, preserve drafts, and respect reduced motion', async () => {
    await page.evaluate(async () => {
      const { createHome } = await import('/home.js');
      createHome({ ui: { show: () => {}, toast: () => {} } });
      document.querySelectorAll('.field-error').forEach(el => el.textContent = '');
      window.showScreen('homeScreen');
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const [width, height] of [[320,568], [390,844], [390,400], [667,375], [1440,900]]) {
      await page.setViewportSize({ width, height });
      await page.locator('#modeCreate').click();
      await page.waitForTimeout(1000);
      for (const mode of ['join', 'create']) {
        const frames = await page.evaluate(async mode => {
          const measure = () => ['#roomForm', '.hero-logo', '.hero-title', '#roomSubmit'].map(selector => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return [r.y, r.width, r.height];
          });
          const frames = [measure()];
          document.querySelector(mode === 'join' ? '#modeJoin' : '#modeCreate').click();
          const start = performance.now();
          while (performance.now() - start < 1000) {
            await new Promise(requestAnimationFrame);
            frames.push(measure());
          }
          return frames;
        }, mode);
        let changed = 0;
        for (let element = 0; element < frames[0].length; element++) {
          for (let property = 0; property < 3; property++) {
            const values = frames.map(frame => frame[element][property]);
            const delta = Math.abs(values.at(-1) - values[0]);
            if (delta < 4) continue;
            changed++;
            const jumps = values.slice(1).map((value, i) => Math.abs(value - values[i]));
            assert(Math.max(...jumps) < delta * .6 + 2, `${width}x${height} ${mode} element ${element} property ${property} jumped: ${values}`);
            assert(values.some(value => Math.abs(value - values[0]) > delta * .15 && Math.abs(value - values.at(-1)) > delta * .15), 'Layout must pass through intermediate positions and sizes');
          }
        }
        assert(changed > 0, 'The mode change should exercise a layout transition');
        await contains('#roomSubmit', `${mode} submit after transition`);
        await noPageScroll();
      }
    }
    await page.locator('#userGameCode').fill('create-draft');
    await page.locator('#modeJoin').click();
    await page.locator('#userGameCode').fill('join-draft');
    await page.locator('#modeCreate').click();
    assert.equal(await page.locator('#userGameCode').inputValue(), 'create-draft');
    await page.locator('#modeCreate').press('ArrowRight');
    assert.equal(await page.locator('#userGameCode').inputValue(), 'join-draft');
    assert.equal(await page.locator('#passField').evaluate(el => el.inert), false);
    assert.equal(await page.locator('#createHint').evaluate(el => el.inert), true);
    await page.locator('#modeJoin').press('ArrowLeft');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#modeJoin').click();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#passField').evaluate(el => el.getAnimations().length), 0);
    await page.locator('#modeCreate').click();
  });
  await t.test('Accent lava moves by transform alone, covers its button, and pauses on an idle page', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 390, height: 844 });
    const lava = await page.evaluate(() => {
      window.showScreen('homeScreen');
      const root = document.documentElement;
      const toggle = document.querySelector('#reverbToggle');
      const submit = document.querySelector('#roomSubmit');
      toggle.setAttribute('aria-checked', 'true');
      document.querySelector('#audioDialog').showModal();
      const states = () => [getComputedStyle(submit, '::before').animationPlayState, getComputedStyle(toggle).animationPlayState];
      root.classList.remove('idle');
      const awake = states();
      root.classList.add('idle');
      const idle = states();
      root.classList.remove('idle');
      const animations = submit.getAnimations({ subtree: true }).filter(animation => animation.animationName === 'lava');
      const animated = animations.flatMap(animation => animation.effect.getKeyframes())
        .flatMap(frame => Object.keys(frame).filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)));
      const ends = [0, 7000].map(time => {
        animations.forEach(animation => { animation.pause(); animation.currentTime = time; });
        const surface = getComputedStyle(submit, '::before');
        const left = new DOMMatrix(surface.transform).e;
        return { left, right: left + parseFloat(surface.width) - submit.clientWidth };
      });
      animations.forEach(animation => animation.play());
      const switchAnimation = getComputedStyle(toggle).animationName;
      submit.style.transition = 'none';
      const shine = [getComputedStyle(submit).boxShadow, getComputedStyle(submit, '::after').boxShadow];
      submit.classList.add('is-disabled');
      const disabledShine = getComputedStyle(submit, '::after').boxShadow;
      submit.classList.remove('is-disabled');
      submit.style.transition = '';
      document.querySelector('#audioDialog').close();
      return { awake, idle, animated: [...new Set(animated)], ends, switchAnimation, shine, disabledShine };
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.deepEqual(lava.awake, ['running', 'running']);
    assert.deepEqual(lava.idle, ['paused', 'paused']);
    assert.deepEqual(lava.animated, ['transform']);
    assert(Math.abs(lava.ends[0].left) < .5 && Math.abs(lava.ends[1].right) < .5, `The lava should stop flush with each edge: ${JSON.stringify(lava.ends)}`);
    assert.equal(lava.switchAnimation, 'switch-lava');
    assert.match(lava.shine[0], /inset/);
    assert.equal(lava.shine[1], lava.shine[0]);
    assert.equal(lava.disabledShine, 'none');
  });
  await t.test('Reveal text gets the same size as a 2 px step-down search, in few measurements', async () => {
    // A transition, even the .01ms one of reduced motion, makes a new font size read back as the old one.
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.eliminated-stage .reveal-name, .eliminated-who')].map(word => getComputedStyle(word).transitionProperty).filter(property => property !== 'none')), []);
    const results = [];
    for (const [motion, width, height] of [['no-preference',320,568], ['no-preference',390,844], ['no-preference',390,400], ['no-preference',480,280], ['no-preference',844,390], ['no-preference',1440,900], ['no-preference',2560,1440], ['reduce',320,568], ['reduce',480,280]]) {
      await page.emulateMedia({ reducedMotion: motion });
      await page.setViewportSize({ width, height });
      results.push(...await page.evaluate(() => {
        // The specification: step each word down by 2 px until it fits, then all of them until the stage fits.
        const stepDown = (screen, stage, words) => {
          const style = getComputedStyle(stage);
          const room = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          for (const word of words) {
            word.style.fontSize = '';
            word.classList.remove('wrap');
            let size = parseFloat(getComputedStyle(word).fontSize);
            while (word.scrollWidth > room && size > 36) word.style.fontSize = `${size = Math.max(36, size - 2)}px`;
            if (word.scrollWidth > room) word.classList.add('wrap');
          }
          const sizes = words.map(word => parseFloat(getComputedStyle(word).fontSize));
          while (stage.getBoundingClientRect().height > screen.clientHeight - 32 && sizes.some(size => size > 12)) {
            words.forEach((word, i) => { if (sizes[i] > 12) word.style.fontSize = `${sizes[i] = Math.max(12, sizes[i] - 2)}px`; });
          }
        };
        const width = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth');
        const measureHeight = Element.prototype.getBoundingClientRect;
        const results = [];
        const motion = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference';
        const names = ['Io', 'Napoleon Bonaparte', 'Supercalifragilisticexpialidocious', 'W'.repeat(60), 'A very long secret name '.repeat(8).trim()];
        for (const id of ['revealScreen', 'eliminatedScreen', 'captureScreen']) {
          window.showScreen(id);
          const screen = document.getElementById(id);
          if (id === 'revealScreen') document.querySelector('#revealStage').innerHTML = '<div class="reveal-name display"></div>';
          const stage = screen.querySelector('.eliminated-stage, .reveal-stage');
          const words = [...screen.querySelectorAll('.reveal-name, .eliminated-who')];
          for (const name of names) {
            words.forEach(word => { word.textContent = name; });
            const read = () => words.map(word => `${getComputedStyle(word).fontSize}${word.classList.contains('wrap') ? ' wrap' : ''}`).join(', ');
            stepDown(screen, stage, words);
            const expected = read();
            let measurements = 0;
            Object.defineProperty(Element.prototype, 'scrollWidth', { ...width, get() { measurements++; return width.get.call(this); } });
            Element.prototype.getBoundingClientRect = function () { measurements++; return measureHeight.call(this); };
            window.fitRevealText(screen);
            Object.defineProperty(Element.prototype, 'scrollWidth', width);
            Element.prototype.getBoundingClientRect = measureHeight;
            results.push({ at: `${motion} ${innerWidth}x${innerHeight} ${id} "${name.slice(0, 40)}"`, expected, actual: read(), measurements });
          }
        }
        return results;
      }));
    }
    for (const { at, expected, actual, measurements } of results) {
      assert.equal(actual, expected, at);
      assert(measurements <= 30, `${at} took ${measurements} measurements`);
    }
    assert(new Set(results.map(result => result.expected)).size > 10, 'The cases should reach many different sizes');
  });
  await t.test('Rotation preserves toolbar anchors and reading order', async () => {
    for (const [width,height] of [[390,844], [844,390], [390,844]]) {
      await page.setViewportSize({ width,height });
      await settle(page);
      await page.evaluate(() => window.showScreen('lobbyScreen'));
      await contains('.bar-logo', 'Empire icon');
      const lobby = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return { logo: rect('.bar-logo').x, room: rect('.list-room').x, roomY: rect('.list-room').y, toolbarBottom: rect('#lobbyScreen > .bar').bottom, toolbarX: rect('#lobbyScreen > .bar').x, toolbarWidth: rect('#lobbyScreen > .bar').width, toggleCenter: rect('#viewToggle').x + rect('#viewToggle').width / 2 };
      });
      assert(Math.abs(lobby.logo - lobby.room) < 1, JSON.stringify(lobby));
      assert(lobby.roomY >= lobby.toolbarBottom && lobby.roomY <= lobby.toolbarBottom + 16, JSON.stringify(lobby));
      assert(Math.abs(lobby.toggleCenter - lobby.toolbarX - lobby.toolbarWidth / 2) < 1, JSON.stringify(lobby));
      await page.evaluate(() => window.showScreen('setupScreen'));
      const setup = await page.evaluate(() => ({ title: document.querySelector('.setup-title').getBoundingClientRect().x, crest: document.querySelector('#crestButton').getBoundingClientRect().x, real: document.querySelector('#realName').getBoundingClientRect().x, secret: document.querySelector('#secretName').getBoundingClientRect().x }));
      assert(setup.title < setup.crest && setup.real <= setup.secret, JSON.stringify(setup));
    }
  });
  await t.test('Tutorial fits phones, distinguishes empires, and closes from its controls', async () => {
    await page.evaluate(async () => {
      window.showScreen('homeScreen');
      const { initializeSheets } = await import('/sheets.js');
      initializeSheets();
    });
    for (const [width, height] of [[320,568], [390,844], [390,400], [480,280], [667,375], [1440,900]]) {
      await page.setViewportSize({ width, height });
      await page.locator('#homeScreen [data-open="rulesDialog"]').click();
      const frame = page.frameLocator('#tutorialFrame');
      await frame.locator('.seat').first().waitFor();
      await contains('#rulesDialog', 'tutorial border');
      const initial = await frame.locator('#table .av').evaluateAll(els => els.map(el => el.innerHTML));
      assert.equal(new Set(initial).size, 5, 'Each initial empire has a distinct crest');
      for (let step = 1; step <= 17; step++) {
        await frame.getByRole('button', { name: `Step ${step}`, exact: true }).click();
        const bounds = await frame.locator('.sheet').evaluate(el => {
          const selectors = ['.stage', '.transport', '.close'];
          return selectors.map(selector => {
            const r = el.querySelector(selector).getBoundingClientRect();
            return { selector, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight };
          });
        });
        for (const r of bounds) assert(r.left >= -1 && r.top >= -1 && r.right <= r.width + 1 && r.bottom <= r.height + 1, JSON.stringify(r));
        if (step === 11) {
          const crestKeys = await frame.locator('#table .av').evaluateAll(els => els.map(el => el.dataset.crest));
          assert.equal(crestKeys[2], crestKeys[3], "Captured Cy takes on Ben's full crest");
        }
      }
      const winningCrests = await frame.locator('#table .av').evaluateAll(els => els.map(el => el.innerHTML.replace(/<span class="badge">.*?<\/span>/g, '')));
      assert.equal(new Set(winningCrests).size, 1, 'The winning empire shares one crest');
      await frame.getByRole('button', { name: 'Close', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('#rulesDialog').open && !document.querySelector('#tutorialFrame').hasAttribute('src'));
      assert.equal(await page.locator('#tutorialFrame').getAttribute('src'), null, 'Closing unloads tutorial timers');
    }
    await page.locator('#homeScreen [data-open="rulesDialog"]').click();
    await page.frameLocator('#tutorialFrame').getByRole('button', { name: 'Next step' }).click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#rulesDialog').open);
  });
  await t.test('Fullscreen enters from a click, exits, and handles rejection', async () => {
    await page.evaluate(() => {
      window.showScreen('homeScreen');
      const request = document.documentElement.requestFullscreen.bind(document.documentElement);
      document.documentElement.requestFullscreen = options => { window.fullscreenOptions = options; return request(options); };
    });
    await page.locator('#homeScreen [data-fullscreen]').click();
    await page.waitForFunction(() => Boolean(document.fullscreenElement));
    assert.equal(await page.evaluate(() => window.fullscreenOptions.navigationUI), 'hide');
    assert.equal(await page.locator('#homeScreen [data-fullscreen]').getAttribute('aria-label'), 'Exit fullscreen');
    await noPageScroll();
    await page.locator('#homeScreen [data-fullscreen]').click();
    await page.waitForFunction(() => !document.fullscreenElement);
    assert.equal(await page.locator('#homeScreen [data-fullscreen]').getAttribute('aria-label'), 'Enter fullscreen');
    await page.evaluate(() => {
      document.documentElement.requestFullscreen = async () => { throw new Error('Denied'); };
      document.querySelector('#optionsDialog').showModal();
    });
    await page.locator('#fullscreenButton').click();
    assert.equal(await page.locator('#fullscreenButton').isEnabled(), true);
    assert.equal(await page.evaluate(() => window.messages.at(-1)), 'Fullscreen is unavailable in this browser.');
    await page.evaluate(() => {
      document.querySelector('#optionsDialog').close();
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
      window.initializeFullscreen({ toast: () => {} });
    });
    assert.equal(await page.locator('[data-fullscreen]:not([hidden])').count(), 0);
  });
  await t.test('The setup button shows its whole label and arrow without the display font', async () => {
    const fallback = await browser.newPage({ reducedMotion: 'reduce', hasTouch: true });
    await fallback.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
    await fallback.goto(`http://127.0.0.1:${server.address().port}/`);
    await fallback.evaluate(async () => {
      await document.fonts.ready;
      document.querySelectorAll('.screen, .reveal').forEach(el => el.hidden = el.id !== 'setupScreen');
    });
    assert.equal(await fallback.evaluate(() => [...document.fonts].filter(font => font.status === 'loaded').length), 0, 'The web fonts must stay unloaded');
    for (const [width,height] of sizes) {
      await fallback.setViewportSize({ width,height });
      await settle(fallback);
      for (const label of ['Enter the lobby', 'Save names']) {
        const boxes = await fallback.evaluate(async text => {
          const label = document.querySelector('#submitLabel');
          label.textContent = text;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const range = document.createRange();
          range.selectNodeContents(label);
          const words = range.getBoundingClientRect();
          const lines = label.getBoundingClientRect();
          const box = target => { const r = target.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; };
          // The text range gives the width of the words. Its height covers each font's full ascent and descent, which capitals do not use, so the line boxes give the height.
          return { button: box(document.querySelector('#submitNames')), label: { x: words.x, y: lines.y, right: words.right, bottom: lines.bottom }, arrow: box(document.querySelector('#submitNames .icon')) };
        }, label);
        for (const part of ['label', 'arrow']) {
          const { button, [part]: inner } = boxes;
          assert(inner.x >= button.x && inner.right <= button.right && inner.y >= button.y && inner.bottom <= button.bottom, `${width}x${height} "${label}" ${part} must stay inside the button: ${JSON.stringify(boxes)}`);
        }
      }
    }
    // A browser text size setting can enlarge the label further, and the button grows to hold its two lines.
    await fallback.setViewportSize({ width: 640, height: 360 });
    await fallback.evaluate(() => {
      document.querySelector('#submitLabel').textContent = 'Enter the lobby';
      document.querySelector('#submitNames').style.fontSize = '28px';
    });
    await settle(fallback);
    const enlarged = await fallback.evaluate(() => {
      const box = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { y: r.y, bottom: r.bottom }; };
      return { button: box('#submitNames'), label: box('#submitLabel'), form: box('#namesForm') };
    });
    assert(enlarged.button.bottom - enlarged.button.y > 44, `Enlarged label should need two lines and a taller button: ${JSON.stringify(enlarged)}`);
    assert(enlarged.label.y >= enlarged.button.y && enlarged.label.bottom <= enlarged.button.bottom, `Enlarged label must stay inside the button: ${JSON.stringify(enlarged)}`);
    assert(enlarged.button.y >= enlarged.form.y && enlarged.button.bottom <= enlarged.form.bottom + 1, `Grown button must stay inside the form: ${JSON.stringify(enlarged)}`);
    await fallback.close();
  });
});
