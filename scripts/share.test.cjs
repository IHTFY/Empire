const assert = require('node:assert/strict');
const nodeTest = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const shareUrl = pathToFileURL(path.join(__dirname, '../public/share.js')).href;

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

nodeTest.afterEach(() => {
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
});

/**
 * @param {{ share?: (...args: unknown[]) => Promise<void>, clipboard?: { writeText?: (text: string) => Promise<void> }, execCommand?: (cmd: string) => boolean }} options
 */
async function setup({ share, clipboard, execCommand } = {}) {
  /** @type {Array<() => Promise<void>>} */
  const clicks = [];
  /** @type {string[]} */
  const toasts = [];
  let copiedText = '';
  let removed = false;
  let restoredFocus = false;

  const button = {
    addEventListener(/** @type {string} */ type, /** @type {() => Promise<void>} */ fn) {
      if (type === 'click') clicks.push(fn);
    },
    focus() {
      restoredFocus = true;
    }
  };
  const area = {
    value: '',
    style: /** @type {Record<string, string>} */ ({}),
    setAttribute() {},
    select() {
      copiedText = area.value;
    },
    setSelectionRange() {},
    remove() {
      removed = true;
    }
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      activeElement: button,
      body: { appendChild() {} },
      createElement: () => area,
      execCommand,
      querySelectorAll: () => [button]
    }
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { share, clipboard }
  });

  const loaded = /** @type {Promise<{ initializeSharing: (opts: unknown) => void }>} */ (
    import(shareUrl)
  );
  const mod = await loaded;
  mod.initializeSharing({
    getRoom: () => ({ id: 'room-1', name: 'Test Room', pass: '' }),
    roomLink: () => 'https://empire.ihtfy.com/?room=room-1',
    toast: (/** @type {string} */ msg) => toasts.push(msg)
  });

  return {
    click: async () => {
      const handler = clicks[0];
      assert.ok(handler);
      await handler();
    },
    toasts,
    copiedText: () => copiedText,
    removed: () => removed,
    restoredFocus: () => restoredFocus
  };
}

nodeTest.test('falls back cleanly without throwing when navigator.clipboard is undefined', async () => {
  const h = await setup({});
  await assert.doesNotReject(() => h.click());
  assert.deepEqual(h.toasts, ['https://empire.ihtfy.com/?room=room-1']);
});

nodeTest.test('uses execCommand copy fallback when navigator.clipboard is unavailable or rejects', async () => {
  const h = await setup({
    clipboard: { writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
    execCommand: cmd => cmd === 'copy'
  });
  await h.click();
  assert.equal(h.copiedText(), 'https://empire.ihtfy.com/?room=room-1');
  assert.equal(h.removed(), true);
  assert.equal(h.restoredFocus(), true);
  assert.deepEqual(h.toasts, ['Link copied']);
});

nodeTest.test('ignores InvalidStateError and AbortError from navigator.share without copying or toasting', async () => {
  for (const name of ['AbortError', 'InvalidStateError']) {
    let copied = false;
    const h = await setup({
      share: () => Promise.reject(new DOMException('busy', name)),
      clipboard: {
        writeText: () => {
          copied = true;
          return Promise.resolve();
        }
      }
    });
    await h.click();
    assert.equal(copied, false, name);
    assert.deepEqual(h.toasts, [], name);
  }
});

nodeTest.test('falls back to clipboard when navigator.share fails with another error', async () => {
  /** @type {string[]} */
  const written = [];
  const h = await setup({
    share: () => Promise.reject(new DOMException('not allowed', 'NotAllowedError')),
    clipboard: {
      writeText: text => {
        written.push(text);
        return Promise.resolve();
      }
    }
  });
  await h.click();
  assert.deepEqual(written, ['https://empire.ihtfy.com/?room=room-1']);
  assert.deepEqual(h.toasts, ['Link copied']);
});
