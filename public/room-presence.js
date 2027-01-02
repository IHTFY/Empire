// @ts-nocheck -- existing strict-lint exception, tracked in #266
import { readStored } from './storage.js';
import { AWAY_AFTER_MS } from './config.js';

// Owns one room connection and its away timer; the room controller owns subscription cleanup.
export function createRoomPresence({ db, getRoom, getUid, listen }) {
  let presenceRef = null;
  let presenceConnection = null;
  let ownedKeys = new Set();
  let awayTimer = null;

  function stopPresence() {
    const ref = presenceRef;
    const keys = [...ownedKeys];
    presenceRef = presenceConnection = null;
    ownedKeys = new Set();
    clearTimeout(awayTimer);
    if (!ref) return Promise.resolve();
    // Remove every connection key this tab created on this ref before canceling the disconnect hook.
    // Omit version so a late cleanup cannot recreate a deleted room or watcher presence node.
    const patch = { lastSeen: firebase.database.ServerValue.TIMESTAMP };
    for (const key of keys) patch[`connections/${key}`] = null;
    const remove = keys.length ? ref.update(patch).catch(err => console.error(err)) : Promise.resolve();
    return remove.then(() => ref.onDisconnect().cancel()).catch(err => console.error(err));
  }

  async function cancelStaleDisconnect(ref) {
    if (!presenceRef || ref.toString() !== presenceRef.toString()) await ref.onDisconnect().cancel();
  }

  async function publishConnection(ref, refKeys, connection, staleKeys) {
    const name = (readStored('realName') || 'Guest').slice(0, 100);
    // Establish the schema and clear any earlier key from this tab before registering a new
    // disconnect hook. No online entry is published until its cleanup is registered.
    const initPatch = { version: 2, name, lastSeen: firebase.database.ServerValue.TIMESTAMP };
    for (const key of staleKeys) initPatch[`connections/${key}`] = null;
    await ref.update(initPatch);
    for (const key of staleKeys) refKeys.delete(key);
    if (ref !== presenceRef || presenceConnection !== connection) return;
    await ref.onDisconnect().update({ [`connections/${connection.key}`]: null, lastSeen: firebase.database.ServerValue.TIMESTAMP });
    if (ref !== presenceRef) {
      await cancelStaleDisconnect(ref);
      return;
    }
    if (presenceConnection !== connection) return;
    await connection.set({ away: document.hidden, name });
    if (ref !== presenceRef || presenceConnection !== connection) {
      await ref.update({ [`connections/${connection.key}`]: null, lastSeen: firebase.database.ServerValue.TIMESTAMP });
      refKeys.delete(connection.key);
    }
  }

  function startPresence() {
    presenceRef = db.ref(`games/${getRoom().id}/presence/${getUid()}`);
    ownedKeys = new Set();
    const ref = presenceRef;
    const refKeys = ownedKeys;
    listen(db.ref('.info/connected'), async snapshot => {
      if (snapshot.val() !== true || ref !== presenceRef) return;
      const connection = ref.child('connections').push();
      const staleKeys = [...refKeys];
      refKeys.add(connection.key);
      presenceConnection = connection;
      try {
        await publishConnection(ref, refKeys, connection, staleKeys);
      } catch (err) { console.error(err); }
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (!presenceConnection) return;
    clearTimeout(awayTimer);
    const connection = presenceConnection;
    if (document.hidden) {
      awayTimer = setTimeout(() => {
        if (connection === presenceConnection) connection.update({ away: true }).catch(() => {});
      }, AWAY_AFTER_MS);
    } else {
      connection.update({ away: false }).catch(() => {});
    }
  });

  function setName(name) {
    if (presenceConnection) presenceConnection.update({ name }).catch(() => {});
  }

  return { start: startPresence, stop: stopPresence, setName };
}
