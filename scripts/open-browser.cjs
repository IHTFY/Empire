// @ts-nocheck -- existing strict-lint exception, tracked in #266
const { chromium } = require('playwright');

// Time limits, in milliseconds. Without them, one stuck test holds up the whole run and is never named.
// The slowest test but one takes 17 s in CI; the full layout test takes 75 to 90 s, so it has its own limit.
const testLimit = { timeout: 60_000 };
const longTestLimit = { timeout: 180_000 };
const cleanupLimit = { timeout: 10_000 };

// server.close() alone waits for every open connection. Chromium sometimes opens a spare one and sends nothing
// on it, so the wait could only end when the browser closed.
const closeServer = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

// Launches Chromium for a test. When the test ends, it closes the browser first, so no page loses its server
// while it is still running, and then the server.
async function openBrowser(t, server) {
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await closeServer(server);
    }
  }, cleanupLimit);
  browser = await chromium.launch();
  return browser;
}

module.exports = { closeServer, openBrowser, testLimit, longTestLimit };
