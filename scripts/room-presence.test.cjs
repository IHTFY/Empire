const assert = require('node:assert/strict');
const nodeTest = require('node:test');

/**
 * @typedef {{
 *   start: () => void,
 *   stop: () => Promise<void>,
 *   setName: (name: string) => void
 * }} PresenceHandle
 */
/** @typedef {{ promise: Promise<unknown>, resolve: (value?: unknown) => void }} Deferred */
/** @typedef {{ op: string, key: string | null, reached: Deferred, release: Deferred }} Gate */
/** @typedef {(snapshot: { val: () => unknown }) => Promise<void> | void} ConnectedCallback */

/** @returns {Deferred} */
function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Minimal RTDB stub for public/room-presence.js with controllable async gates on
 * ref.update, onDisconnect().update, and connection.set so reconnect flaps can be interleaved.
 */
async function presenceHarness() {
  /** @type {Map<string, Set<ConnectedCallback>>} */
  const listeners = new Map();
  /** @type {Map<string, Record<string, unknown>>} */
  const connections = new Map();
  /** @type {Record<string, unknown> | null} */
  let onDisconnectPatch = null;
  let onDisconnectCanceled = 0;
  let failNextUpdate = false;
  /** @type {Record<string, unknown>[]} */
  const updatePatches = [];
  /** @type {Record<string, unknown>[]} */
  const disconnectPatches = [];
  let nextKey = 0;
  /** @type {Gate[]} */
  const gates = [];

  const globals = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));
  globals.document = {
    hidden: false,
    addEventListener() {},
  };
  globals.localStorage = { getItem: () => 'Alice' };
  globals.firebase = { database: { ServerValue: { TIMESTAMP: 123 } } };

  /**
   * @param {string} op
   * @param {string} key
   * @param {unknown} payload
   */
  async function waitGate(op, key, payload) {
    const idx = gates.findIndex((g) => g.op === op && (g.key === null || g.key === key));
    if (idx === -1) return;
    const [gate] = gates.splice(idx, 1);
    if (!gate) return;
    gate.reached.resolve(payload);
    await gate.release.promise;
  }

  /** @param {Record<string, unknown>} patch */
  function applyPatch(patch) {
    for (const [entryPath, val] of Object.entries(patch)) {
      if (!entryPath.startsWith('connections/')) continue;
      const key = entryPath.slice('connections/'.length);
      if (val === null) connections.delete(key);
      else connections.set(key, /** @type {Record<string, unknown>} */ (val));
    }
  }

  /**
   * @param {string} op
   * @param {string | null} [key]
   */
  function pause(op, key = null) {
    const reached = deferred();
    const release = deferred();
    gates.push({ op, key, reached, release });
    return { reached: reached.promise, release: release.resolve };
  }

  const db = {
    /** @param {string} path */
    ref(path) {
      if (path === '.info/connected') return { path };
      return {
        path,
        toString() {
          return path;
        },
        /** @param {Record<string, unknown>} patch */
        async update(patch) {
          await waitGate('update', path, patch);
          if (failNextUpdate) {
            failNextUpdate = false;
            throw new Error('PERMISSION_DENIED');
          }
          updatePatches.push(structuredClone(patch));
          applyPatch(patch);
        },
        onDisconnect() {
          return {
            /** @param {Record<string, unknown>} patch */
            async update(patch) {
              await waitGate('onDisconnect', path, patch);
              const copy = structuredClone(patch);
              disconnectPatches.push(copy);
              onDisconnectPatch = copy;
            },
            cancel() {
              onDisconnectCanceled += 1;
              onDisconnectPatch = null;
              return Promise.resolve();
            },
          };
        },
        /** @param {string} sub */
        child(sub) {
          assert.equal(sub, 'connections');
          return {
            push() {
              const key = `c${String(++nextKey)}`;
              return {
                key,
                /** @param {Record<string, unknown>} value */
                async set(value) {
                  await waitGate('set', key, value);
                  connections.set(key, structuredClone(value));
                },
                /** @param {Record<string, unknown>} value */
                update(value) {
                  const existing = connections.get(key);
                  if (existing) Object.assign(existing, value);
                  return Promise.resolve();
                },
              };
            },
          };
        },
      };
    },
  };

  const imported = /** @type {unknown} */ (
    await import(`../public/room-presence.js?t=${String(Date.now())}-${String(Math.random())}`)
  );
  const mod = /** @type {{ createRoomPresence: (opts: unknown) => PresenceHandle }} */ (imported);
  const presence = mod.createRoomPresence({
    db,
    getRoom: () => ({ id: 'room-1' }),
    getUid: () => 'uid-1',
    /**
     * @param {{ path: string }} ref
     * @param {ConnectedCallback} callback
     */
    listen(ref, callback) {
      let set = listeners.get(ref.path);
      if (!set) {
        set = new Set();
        listeners.set(ref.path, set);
      }
      set.add(callback);
    },
  });

  /** @param {boolean} connected */
  function emitConnected(connected) {
    const callbacks = listeners.get('.info/connected');
    if (!callbacks) return Promise.resolve([]);
    return Promise.all([...callbacks].map((cb) => Promise.resolve(cb({ val: () => connected }))));
  }

  function simulateDisconnect() {
    if (onDisconnectPatch) applyPatch(onDisconnectPatch);
    onDisconnectPatch = null;
  }

  return {
    presence,
    connections,
    updatePatches,
    disconnectPatches,
    pause,
    emitConnected,
    simulateDisconnect,
    rejectNextUpdate() {
      failNextUpdate = true;
    },
    connectionKeys: () => [...connections.keys()].sort((a, b) => a.localeCompare(b)),
    get onDisconnectCanceled() {
      return onDisconnectCanceled;
    },
  };
}

nodeTest.test('a reconnect flap while connection.set() is in flight does not leak a ghost connection', async () => {
  const h = await presenceHarness();
  h.presence.start();

  // Pause c1 right before connection.set() completes.
  const c1Set = h.pause('set', 'c1');
  const first = h.emitConnected(true);
  await c1Set.reached;

  // Network flaps and .info/connected emits true again before c1.set() finishes: c2 takes over onDisconnect().
  await h.emitConnected(true);
  assert.deepEqual(h.connectionKeys(), ['c2']);

  // Now c1.set() resolves late: it must immediately remove c1 so c1 is never orphaned without onDisconnect.
  c1Set.release();
  await first;
  assert.deepEqual(h.connectionKeys(), ['c2']);

  // When the user later disconnects, no ghost connection remains.
  h.simulateDisconnect();
  assert.deepEqual(h.connectionKeys(), []);
});

nodeTest.test('a second connected event cleans up an earlier connection from this tab without touching other tabs', async () => {
  const h = await presenceHarness();
  // Another open tab of the same user already holds a connection key.
  h.connections.set('otherTab', { away: false, name: 'Alice' });

  h.presence.start();
  await h.emitConnected(true);
  assert.deepEqual(h.connectionKeys(), ['c1', 'otherTab']);

  // A rapid reconnect runs before c1's server onDisconnect fired; c2 must remove c1 while leaving otherTab alone.
  await h.emitConnected(true);
  assert.deepEqual(h.connectionKeys(), ['c2', 'otherTab']);

  // Stopping presence removes c2 and preserves otherTab.
  await h.presence.stop();
  assert.deepEqual(h.connectionKeys(), ['otherTab']);
  assert.equal(h.onDisconnectCanceled, 1);
});

nodeTest.test('stopPresence during a reconnect race cleans up both the earlier and newer keys from this tab', async () => {
  const h = await presenceHarness();
  h.presence.start();
  await h.emitConnected(true);
  assert.deepEqual(h.connectionKeys(), ['c1']);

  // Pause c2 at its initial ref.update() before it cleans up c1, then leave the room.
  const c2Update = h.pause('update', 'games/room-1/presence/uid-1');
  const second = h.emitConnected(true);
  await c2Update.reached;

  await h.presence.stop();
  c2Update.release();
  await second;
  assert.deepEqual(h.connectionKeys(), []);
});

nodeTest.test('disconnect hooks keep version: 2 while cleanup patches omit version', async () => {
  const h = await presenceHarness();
  h.presence.start();

  const c1Set = h.pause('set', 'c1');
  const first = h.emitConnected(true);
  await c1Set.reached;
  await h.emitConnected(true);
  c1Set.release();
  await first;
  await h.presence.stop();

  assert.equal(h.disconnectPatches.length, 2);
  for (const patch of h.disconnectPatches) assert.equal(patch.version, 2);
  // Only the two init patches (which carry name) include version: 2; cleanup patches omit it.
  const cleanupPatches = h.updatePatches.filter((patch) => !('name' in patch));
  assert.ok(cleanupPatches.length >= 2);
  for (const patch of cleanupPatches) assert.equal('version' in patch, false);
});

nodeTest.test('stopPresence still cancels onDisconnect when the cleanup update rejects', async () => {
  const h = await presenceHarness();
  h.presence.start();
  await h.emitConnected(true);
  assert.deepEqual(h.connectionKeys(), ['c1']);

  const logged = [];
  const origError = console.error;
  console.error = (...args) => logged.push(args);
  try {
    h.rejectNextUpdate();
    await h.presence.stop();
  } finally {
    console.error = origError;
  }
  assert.equal(h.onDisconnectCanceled, 1);
  assert.equal(logged.length, 1);
});
