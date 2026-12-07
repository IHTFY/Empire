// @ts-nocheck -- existing strict-lint exception, tracked in #ISSUE
/* global document, window, Element, addEventListener, dispatchEvent, PointerEvent, MouseEvent, Touch, TouchEvent */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const root = path.join(__dirname, '../public');

// Playwright can't open a page as an installed app, so the head script's display-mode query answers yes.
const installed = () => {
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = query => query.includes('display-mode') ? { matches: true, media: query } : matchMedia(query);
};

// Slow every animation and timer tenfold, so a step surely lands during the exit even on a loaded machine.
const slow = () => {
  const setTimeout = window.setTimeout;
  window.setTimeout = (callback, delay, ...args) => setTimeout(callback, delay * 10, ...args);
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    const animation = animate.call(this, keyframes, options);
    animation.playbackRate = 0.1;
    return animation;
  };
};

// Home with only the launch scripts: the Sound button counts its clicks instead of opening its dialog.
test('a tap or key during the installed launch only skips it', async t => {
  const server = createServer(async (request, response) => {
    try {
      const name = new URL(request.url, 'http://localhost').pathname;
      let body = await readFile(path.join(root, name === '/' ? 'index.html' : name));
      if (name === '/') body = body.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, script => script.includes('launch') ? script : '');
      const type = name.endsWith('.css') ? 'text/css' : name.endsWith('.png') ? 'image/png' : 'text/html';
      response.writeHead(200, { 'Content-Type': type }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = `http://127.0.0.1:${server.address().port}/`;

  const launch = async options => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.addInitScript(installed);
    await page.addInitScript(slow);
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById('launch-icon')?.getAnimations().length > 0);
    await page.evaluate(() => {
      window.clicks = 0;
      document.querySelector('#homeScreen .sound-btn').addEventListener('click', () => window.clicks++);
    });
    return page;
  };
  const ended = page => page.waitForFunction(() => !document.getElementById('launch') && !document.documentElement.classList.contains('launching'), null, { timeout: 5000 });

  await t.test('a touch reaches nothing behind the copy, and the next touch works', async () => {
    const page = await launch({ hasTouch: true, isMobile: true });
    const box = await page.locator('#homeScreen .sound-btn').boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('#launch')?.id, [x, y]), 'launch');
    await page.touchscreen.tap(x, y);
    await ended(page);
    // A click that would reach the button comes right after the tap.
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.clicks), 0);
    await page.touchscreen.tap(x, y);
    await page.waitForFunction(() => window.clicks === 1, null, { timeout: 2000 });
    await page.close();
  });

  await t.test('a touch held for over a second while the page loads is still covered when it lifts', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.addInitScript(installed);
    // Holds Home's launchExit call back, as if the rest of the page were still on its way.
    await page.addInitScript(() => {
      let exit;
      Object.defineProperty(window, 'launchExit', {
        get: () => play => { window.release = () => exit(play); },
        set: fn => { exit = fn; }
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.release);
    await page.evaluate(() => {
      window.clicks = 0;
      document.querySelector('#homeScreen .sound-btn').addEventListener('click', () => window.clicks++);
    });
    const box = await page.locator('#homeScreen .sound-btn').boundingBox();
    const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
    // The page finishes loading while the finger is still down, so the copy goes at once.
    await page.evaluate(() => window.release());
    await ended(page);
    await page.waitForTimeout(1500);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.clicks), 0);
    // The guard drops a second after the release, so the same touch then works.
    await page.waitForTimeout(1200);
    await page.touchscreen.tap(touchPoints[0].x, touchPoints[0].y);
    await page.waitForFunction(() => window.clicks === 1, null, { timeout: 2000 });
    await page.close();
  });

  await t.test('a touch that starts on the copy is canceled, so it makes no click at all', async () => {
    const page = await launch({ hasTouch: true, isMobile: true });
    const box = await page.locator('#homeScreen .sound-btn').boundingBox();
    // Runs after the copy's own listener, so it sees whether that canceled the touch.
    await page.evaluate(() => document.getElementById('launch').addEventListener('touchstart', event => { window.canceled = event.defaultPrevented; }));
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await ended(page);
    assert.equal(await page.evaluate(() => window.canceled), true);
    await page.close();
  });

  await t.test('a touch that starts while the page loads is canceled too', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.addInitScript(installed);
    // Holds Home's launchExit call back, as if the rest of the page were still on its way.
    await page.addInitScript(() => {
      let exit;
      Object.defineProperty(window, 'launchExit', {
        get: () => play => { window.release = () => exit(play); },
        set: fn => { exit = fn; }
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.release);
    const box = await page.locator('#homeScreen .sound-btn').boundingBox();
    // Runs after the guard's own listener, so it sees whether that canceled the touch.
    await page.evaluate(() => addEventListener('touchstart', event => { window.canceled = event.defaultPrevented; }));
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await page.evaluate(() => window.canceled), true);
    await page.close();
  });

  await t.test('a click with no pointerId after a touch that started while the page loads is eaten', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.addInitScript(installed);
    await page.addInitScript(() => {
      let exit;
      Object.defineProperty(window, 'launchExit', {
        get: () => play => { window.release = () => exit(play); },
        set: fn => { exit = fn; }
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.release);
    await page.evaluate(() => {
      window.clicks = 0;
      document.querySelector('#homeScreen .sound-btn').addEventListener('click', () => window.clicks++);
      document.getElementById('launch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 2, isPrimary: true, button: 0 }));
      window.release();
    });
    await ended(page);
    // Older Safari sends a touch's click as a plain MouseEvent, so it has no pointerId.
    await page.evaluate(() => {
      const button = document.querySelector('#homeScreen .sound-btn');
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 2, isPrimary: true, button: 0 }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    assert.equal(await page.evaluate(() => window.clicks), 0);
    // The eaten click ended the guard, so the next one works.
    await page.evaluate(() => document.querySelector('#homeScreen .sound-btn').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })));
    assert.equal(await page.evaluate(() => window.clicks), 1);
    await page.close();
  });

  await t.test('a click with pointerId -1 after a pen tap during the exit is eaten, and a keyboard click is not', async () => {
    const page = await launch();
    await page.evaluate(() => document.getElementById('launch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 })));
    await ended(page);
    await page.evaluate(() => {
      const button = document.querySelector('#homeScreen .sound-btn');
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 }));
      // A keyboard's click has detail 0 and goes through.
      button.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: -1, detail: 0 }));
    });
    assert.equal(await page.evaluate(() => window.clicks), 1);
    // The pen's click has detail 1.
    await page.evaluate(() => document.querySelector('#homeScreen .sound-btn').dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: -1, detail: 1 })));
    assert.equal(await page.evaluate(() => window.clicks), 1);
    await page.close();
  });

  await t.test('a mouse press while a pen is still down leaves the pen\'s click eaten', async () => {
    const page = await launch();
    await page.evaluate(() => document.getElementById('launch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 })));
    await ended(page);
    await page.evaluate(() => {
      const button = document.querySelector('#homeScreen .sound-btn');
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: -1, detail: 1 }));
    });
    assert.equal(await page.evaluate(() => window.clicks), 0);
    await page.close();
  });

  await t.test('a mouse lifting after the pen keeps its own click with no pointerId, and the pen\'s stays eaten', async () => {
    const page = await launch();
    await page.evaluate(() => document.getElementById('launch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 })));
    await ended(page);
    await page.evaluate(() => {
      const button = document.querySelector('#homeScreen .sound-btn');
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0 }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    assert.equal(await page.evaluate(() => window.clicks), 1);
    await page.evaluate(() => document.querySelector('#homeScreen .sound-btn').dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: 5, detail: 1 })));
    assert.equal(await page.evaluate(() => window.clicks), 1);
    await page.close();
  });

  await t.test('a right-button release while a pen is down leaves the pen\'s click with pointerId -1 eaten', async () => {
    const page = await launch();
    await page.evaluate(() => document.getElementById('launch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 })));
    await ended(page);
    await page.evaluate(() => {
      const button = document.querySelector('#homeScreen .sound-btn');
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 5, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 2 }));
      button.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: -1, detail: 1 }));
    });
    assert.equal(await page.evaluate(() => window.clicks), 0);
    await page.close();
  });

  await t.test('a touchstart alone while the page loads skips the exit', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.addInitScript(installed);
    await page.addInitScript(() => {
      let exit;
      Object.defineProperty(window, 'launchExit', {
        get: () => play => { window.release = () => exit(overlay => { window.played = true; return play(overlay); }); },
        set: fn => { exit = fn; }
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.release);
    await page.evaluate(() => {
      const touch = new Touch({ identifier: 1, target: document.getElementById('launch'), clientX: 10, clientY: 10 });
      document.getElementById('launch').dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
      window.release();
    });
    await ended(page);
    assert.equal(await page.evaluate(() => window.played), undefined);
    await page.close();
  });

  await t.test('a new press with the same id drops a guard whose release never arrived', async () => {
    const page = await launch({ hasTouch: true, isMobile: true });
    await page.evaluate(() => document.getElementById('launch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0 })));
    await ended(page);
    await page.evaluate(() => {
      const button = document.querySelector('#homeScreen .sound-btn');
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0 }));
      button.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: 7, detail: 1 }));
    });
    assert.equal(await page.evaluate(() => window.clicks), 1);
    await page.close();
  });

  await t.test('a touch that makes no click leaves the next touch working', async () => {
    const page = await launch({ hasTouch: true, isMobile: true });
    const box = await page.locator('#homeScreen .sound-btn').boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    // A press with no click after it, as when the browser drops a touch's click.
    await page.evaluate(() => dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 })));
    await ended(page);
    // A keyboard's click is not the touch's, so the guard lets it through.
    await page.focus('#homeScreen .sound-btn');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.clicks), 1);
    // The guard's own timeout runs tenfold here, so only the next press can drop it.
    await page.touchscreen.tap(x, y);
    await page.waitForFunction(() => window.clicks === 2, null, { timeout: 2000 });
    await page.close();
  });

  await t.test('a mouse click reaches nothing behind the copy, and the next click works', async () => {
    const page = await launch();
    const box = await page.locator('#homeScreen .sound-btn').boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.click(x, y);
    await ended(page);
    assert.equal(await page.evaluate(() => window.clicks), 0);
    // Well inside the second a touch's click would be waited for.
    await page.mouse.click(x, y);
    await page.waitForFunction(() => window.clicks === 1, null, { timeout: 2000 });
    await page.close();
  });

  await t.test('a click alone, as from a screen reader, reaches nothing behind the copy', async () => {
    const page = await launch();
    await page.evaluate(() => document.querySelector('#homeScreen .sound-btn').click());
    await ended(page);
    assert.equal(await page.evaluate(() => window.clicks), 0);
    await page.close();
  });

  await t.test('a key while the page is still loading reaches nothing, and the copy goes without its exit', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.addInitScript(installed);
    // Holds Home's launchExit call back, as if the rest of the page were still on its way.
    await page.addInitScript(() => {
      let exit;
      Object.defineProperty(window, 'launchExit', {
        get: () => play => { window.release = () => exit(overlay => { window.played = true; return play(overlay); }); },
        set: fn => { exit = fn; }
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.release);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('launching')), true);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    await page.evaluate(() => window.release());
    assert.equal(await page.evaluate(() => !document.getElementById('launch') && !document.documentElement.classList.contains('launching')), true);
    assert.equal(await page.evaluate(() => window.played), undefined);
    await page.close();
  });

  await t.test('a key reaches nothing behind the copy', async () => {
    const page = await launch();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await ended(page);
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    assert.equal(await page.evaluate(() => window.clicks), 0);
    await page.close();
  });
});
