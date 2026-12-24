const { db } = require('./firebase');
const { VOICE, VOICE_DIR } = require('./voice');

const IDLE_MS = 12 * 60 * 60 * 1000;
const VOICE_KEEP_MS = 60 * 24 * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 30 * 60 * 1000;
// Everything that belongs to one round; a reset clears it and keeps the room's name and presence.
// activeAt, the time of the last automatic reset, stays: it is the room's last sign of use
// when its last player has left.
const ROUND_KEYS = ['users', 'secrets', 'names', 'startedAt', 'revealEndsAt', 'roundId', 'revealId', 'nameOwners', 'replay', 'locked', 'voice', 'eliminated', 'captures', 'claims'];

function openNextRound(game) {
  for (const key of ROUND_KEYS) delete game[key];
  game.state = 'waiting';
  game.activeAt = Date.now();
  return game;
}

// Room lifecycle: a new round unlocks the room and forgets the old order; creating a
// room also sweeps away rooms nobody has been connected to for 12 hours.
async function roomState(change, context) {
  const before = change.before.val();
  const after = change.after.val();
  if (after === 'resetting' && before !== 'resetting') {
    // Clients cannot return to waiting after their membership is cleared. Finish the reset
    // here, and ignore a delayed trigger if the room has already moved on.
    const room = db.ref(`games/${context.params.gameId}`);
    await room.once('value');
    await room.transaction(game => {
      // Ask the server to retry an empty local cache before checking the room state.
      if (game === null) return null;
      if (!game || game.state !== 'resetting') return undefined;
      return openNextRound(game);
    });
  }
  if (after === 'deleting' && before !== 'deleting') {
    // A page that sees End removes the room and frees its name, but the last member may have
    // closed the page first. Finish it here, and ignore a delayed trigger for a room already gone.
    await deleteRoom(context.params.gameId, game => game.state === 'deleting');
  }
  if (!change.before.exists() && change.after.exists()) {
    await sweepAbandonedRooms(context.params.gameId);
  }
  return null;
}

// Older pages can leave capture references behind. Filter current and historical vias just
// as the client's departurePlan does, using the roster inside the room transaction.
function cleanCaptures(game) {
  const users = game.users || {};
  let changed = false;
  Object.entries(game.captures || {}).forEach(([id, capture]) => {
    if (!users[id] || !users[capture.leader]) {
      delete game.captures[id];
      changed = true;
      return;
    }
    const history = [capture.via, ...(capture.back ? capture.back.split('/') : [])];
    const [via = id, ...back] = history.filter(via => users[via]);
    if (via === capture.via && back.join('/') === (capture.back || '')) return;
    game.captures[id] = back.length ? { leader: capture.leader, via, back: back.join('/') } : { leader: capture.leader, via };
    changed = true;
  });
  return changed;
}

// A pending claim on a departed player, or naming one as the leader, can never be confirmed.
function cleanClaims(game) {
  const users = game.users || {};
  let changed = false;
  Object.entries(game.claims || {}).forEach(([id, claim]) => {
    if (users[id] && claim && users[claim.leader]) return;
    delete game.claims[id];
    changed = true;
  });
  return changed;
}

// Both cleanups run, so one pass repairs captures and claims together.
function cleanDepartures(game) {
  const captures = cleanCaptures(game);
  const claims = cleanClaims(game);
  return captures || claims;
}

// Bots sit on push-id keys, as the database rules require (sign-in ids never start with "-").
// A room from before that rule can hold the bot marker on a player's own entry, and that
// entry is still a player.
const BOT_KEY = /^-[-0-9A-Za-z_]{19}$/;
const isBot = (id, user) => user.fakeBadge === true && BOT_KEY.test(id);

// Only members can reset a room, and nobody can join one whose names were revealed, so a
// revealed room that its last player leaves would stay stuck, holding its name, until the
// sweep. Open the next round instead. Bots don't count as players.
async function roomEmptied(snapshot, context) {
  const room = db.ref(`games/${context.params.gameId}`);
  if ((await room.child('locked').once('value')).val() !== true) return null;
  const hasPlayers = users => Object.entries(users || {}).some(([id, user]) => user && !isBot(id, user));
  const [users, captures, claims] = await Promise.all(['users', 'captures', 'claims'].map(key => room.child(key).once('value')));
  const known = { users: users.val(), captures: captures.val(), claims: claims.val() };
  if (hasPlayers(known.users) && !cleanDepartures(known)) return null;
  await room.transaction(game => {
    // Ask the server to retry an empty local cache before checking the room.
    if (game === null) return null;
    if (!game || game.locked !== true || game.state === 'resetting' || game.state === 'deleting') return undefined;
    if (hasPlayers(game.users)) return cleanDepartures(game) ? game : undefined;
    return openNextRound(game);
  });
  return null;
}

// Creating a room is what normally triggers the sweep, so quiet spells would leave abandoned
// rooms (and bot-only ones) around indefinitely. This runs it once a day regardless.
async function dailySweep() {
  await sweepAbandonedRooms(null);
  return null;
}

async function sweepAbandonedRooms(skipId) {
  const now = Date.now();
  const claim = await db.ref('meta/lastSweep').transaction(last => (last && now - last < SWEEP_EVERY_MS ? undefined : now));
  if (!claim.committed) {
    return;
  }
  // Names are read before rooms: a room is created together with its name, so every name
  // read here has its room in the later read unless the room is really gone.
  const roomNames = (await db.ref('roomNames').once('value')).val() || {};
  const [gamesSnap, seenSnap, voiceSnap, voiceNameSnap, spentSnap] = await Promise.all([
    db.ref('games').once('value'), db.ref('meta/seen').once('value'),
    db.ref(`${VOICE_DIR}/used`).once('value'), db.ref('meta/voiceName').once('value'),
    db.ref('meta/spent').once('value')
  ]);
  const games = gamesSnap.val() || {};
  const seen = seenSnap.val() || {};
  const updates = {};

  // Only the current voice is kept: after a voice change, the previous voice's recordings
  // are deleted, along with the shared store used before recordings were kept per voice.
  const previousVoice = voiceNameSnap.val();
  if (previousVoice !== VOICE.name) {
    if (previousVoice) updates[`meta/voice/${previousVoice}`] = null;
    updates['meta/voiceCache'] = null;
    updates['meta/voiceUsed'] = null;
    updates['meta/voiceName'] = VOICE.name;
  }

  // Recordings nobody has needed for 60 days are dropped so the cache stays small.
  Object.entries(voiceSnap.val() || {}).forEach(([key, last]) => {
    if (now - last > VOICE_KEEP_MS) {
      updates[`${VOICE_DIR}/cache/${key}`] = null;
      updates[`${VOICE_DIR}/used/${key}`] = null;
    }
  });

  // What players and rooms spent on recordings is only needed for the current day.
  const today = new Date(now).toISOString().slice(0, 10);
  Object.keys(spentSnap.val() || {}).forEach(day => {
    if (day < today) updates[`meta/spent/${day}`] = null;
  });

  const candidates = [];
  Object.entries(games).forEach(([id, game]) => {
    if (id === skipId || !game) {
      return;
    }
    const status = activityStatus(game, seen[id], now);
    if (status === 'live') {
      if (seen[id]) updates[`meta/seen/${id}`] = null;
    } else if (status === 'unknown') {
      // No sign of activity yet (a room from before presence tracking): start its clock now.
      updates[`meta/seen/${id}`] = now;
    } else if (status === 'idle') {
      candidates.push(id);
    }
  });
  // Names whose room has gone some other way.
  Object.entries(roomNames).forEach(([name, passes]) => {
    Object.entries(passes || {}).forEach(([pass, id]) => {
      if (!games[id]) updates[`roomNames/${name}/${pass}`] = null;
    });
  });
  Object.keys(seen).forEach(id => {
    if (!games[id]) updates[`meta/seen/${id}`] = null;
  });

  if (Object.keys(updates).length > 0) {
    await db.ref().update(updates);
  }
  await Promise.all(candidates.map(id => deleteIfStillIdle(id, seen[id], now)));
}

// 'live' (someone is connected), 'unknown' (no timestamps yet), 'idle' (past the threshold)
// or 'recent'.
function activityStatus(game, seenAt, now) {
  const presence = Object.values(game.presence || {}).filter(Boolean);
  if (presence.some(p => p.version === 2 ? Object.keys(p.connections || {}).length > 0 : p.online)) {
    return 'live';
  }
  const times = presence.map(p => p.lastSeen).concat([game.startedAt, game.activeAt, game.createdAt, seenAt])
    .filter(t => typeof t === 'number');
  if (times.length === 0) return 'unknown';
  return now - Math.max(...times) > IDLE_MS ? 'idle' : 'recent';
}

// The sweep's snapshot can be stale by the time it deletes: a player may have reconnected
// since, so the room is rechecked when it is removed.
function deleteIfStillIdle(id, seenAt, now) {
  return deleteRoom(id, game => activityStatus(game, seenAt, now) === 'idle');
}

// Remove a room if it still qualifies inside the transaction that removes it, then free its
// name only if that deletion happened and the name still points at this room.
async function deleteRoom(id, qualifies) {
  let deleted = null;
  await db.ref(`games/${id}`).transaction(game => {
    deleted = null;
    // An empty local cache is retried against the server; a missing room needs no change.
    if (!game) return game;
    if (!qualifies(game)) return undefined;
    deleted = game;
    return null;
  });
  if (!deleted) return;
  const { name, pass } = deleted;
  if (name && pass) {
    // The first attempt sees an empty local cache: answering null makes the server retry with
    // the stored value, which is freed only while it still points at this room.
    await db.ref(`roomNames/${name}/${pass}`).transaction(current => (current === null || current === id ? null : undefined));
  }
  await db.ref(`meta/seen/${id}`).set(null);
}

module.exports = { roomEmptied, roomState, dailySweep, sweepAbandonedRooms };
