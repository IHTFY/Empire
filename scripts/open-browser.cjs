const { chromium } = require('playwright');

// Time limits, in milliseconds. Without them, one stuck test holds up the whole run and is never named.
// The slowest test but one takes 17 s in CI; the full layout test takes about 80 s, so it has its own limit.
const testLimit = { timeout: 60_000 };
const longTestLimit = { timeout: 180_000 };
const cleanupLimit = { timeout: 10_000 };

// server.close() alone waits for every open connection. Chromium sometimes opens a spare one and sends nothing
// on it, so the wait only ends when the browser closes.
const closeServer = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

// Launches Chromium for a test and closes it, and the server that feeds it, when the test ends.
async function openBrowser(t, server) {
  t.after(() => closeServer(server), cleanupLimit);
  const browser = await chromium.launch();
  t.after(() => browser.close(), cleanupLimit);
  return browser;
}

module.exports = { closeServer, openBrowser, testLimit, longTestLimit };
