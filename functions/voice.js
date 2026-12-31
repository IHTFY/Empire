// @ts-nocheck -- existing strict-lint exception, tracked in #266
const { createHash, randomUUID } = require('node:crypto');
const { db, functions, emulated, applicationDefault } = require('./firebase');
const { updateReveal } = require('./reveal-state');

// Google Cloud Text-to-Speech (Chirp 3 HD voices), called over REST with the function's
// own service account so it needs no extra package.
//
// It must stay free: Google's free tier covers 1M characters a month, and every recorded word
// is cached so the same word is never paid for twice. Anyone can sign in and set a name, so
// what one player, one room and one day can use is limited too. Past a limit, names that are
// not in the cache are read by the device's own voice.
const VOICE = { languageCode: 'en-US', name: 'en-US-Chirp3-HD-Enceladus' };
// Recordings are kept per voice, so changing VOICE never serves or keeps the old voice.
const VOICE_DIR = `meta/voice/${VOICE.name}`;
const VOICE_WAIT_MS = 12000;
const VOICE_JOBS = 4; // recordings made at once, so a big room doesn't hit Google's rate limit
const RECORD_MS = 15000; // a recording still unfinished after this long has failed
const RECORD_POLL_MS = 500;
// Characters. DAY_CHARS is added to the month's allowance each day, so 31 days give 899,000 and
// a rush today never uses tomorrow's share. A player's limit covers five rounds of 29 bots with
// the longest listed names (18) plus three tries at their own (24): 5 * (522 + 72) = 2,970. A
// room's covers four rounds of 30 players who each send three names of 24: 4 * 2,160 = 8,640.
const DAY_CHARS = 29000;
const PLAYER_CHARS = 3000;
const ROOM_CHARS = 10000;
// Shorter names count as this many, so a limit also bounds how many recordings are made and kept.
const MIN_CHARS = 10;

async function synthesize(text) {
  const { access_token: token } = await applicationDefault().getAccessToken();
  const response = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: { text }, voice: VOICE, audioConfig: { audioEncoding: 'MP3' } }),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    throw new Error(`Text-to-Speech ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return (await response.json()).audioContent;
}

// Add characters to a counter; false, leaving it alone, once that would pass the limit.
async function spend(counter, limit, chars) {
  const result = await db.ref(counter).transaction(used => {
    if ((used || 0) + chars > limit) return undefined;
    return (used || 0) + chars;
  });
  return result.committed;
}

// Charge every counter, or none: a refusal or an error gives back what the counters before it took.
async function spendAll([first, ...rest], chars) {
  if (!first) return true;
  if (!await spend(...first, chars)) return false;
  let charged = false;
  try {
    charged = await spendAll(rest, chars);
  } finally {
    if (!charged) await db.ref(first[0]).transaction(used => (used > chars ? used - chars : null));
  }
  return charged;
}

// The counters a recording is charged to, each with its limit. `uid` is the player who set the
// name, or whoever pressed Start for a name that was not recorded by then.
function countersFor({ uid, gameId }) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  return [
    [`meta/spent/${today}/players/${uid}`, PLAYER_CHARS],
    [`meta/spent/${today}/rooms/${gameId}`, ROOM_CHARS],
    [`meta/tts/${today.slice(0, 7)}`, DAY_CHARS * now.getUTCDate()]
  ];
}

// Whether every counter has room, without charging any of them.
async function canSpend(counters, chars) {
  const used = await Promise.all(counters.map(([counter]) => db.ref(counter).once('value')));
  return counters.every(([, limit], i) => (used[i].val() || 0) + chars <= limit);
}

// A recording of `text`, from the cache or newly made; null when a limit has been reached.
// `payer` is the player and room it is for.
async function recording(text, payer, polls = RECORD_MS / RECORD_POLL_MS) {
  // Local games exercise the device-voice fallback without external TTS or credentials.
  if (emulated) return null;
  const key = createHash('sha256').update(`${VOICE.name}|${text}`).digest('hex').slice(0, 40);
  const cached = db.ref(`${VOICE_DIR}/cache/${key}`);
  const used = db.ref(`${VOICE_DIR}/used/${key}`);
  const hit = (await cached.once('value')).val();
  if (typeof hit === 'string') {
    await used.set(Date.now());
    return hit;
  }
  // Checked before marking the word, so a request past its limit holds nobody else up.
  const chars = Math.max(text.length, MIN_CHARS);
  const counters = countersFor(payer);
  if (!await canSpend(counters, chars)) return null;
  // Mark the word as being recorded. A request that finds the mark waits for that recording
  // instead of paying for the same word again.
  const id = randomUUID();
  const claim = await cached.transaction(entry => {
    if (typeof entry === 'string' || entry?.until > Date.now()) return undefined;
    return { id, until: Date.now() + RECORD_MS };
  });
  if (!claim.committed) {
    if (polls <= 0) return null;
    await new Promise(resolve => setTimeout(resolve, RECORD_POLL_MS));
    return recording(text, payer, polls - 1);
  }
  let audio = null;
  try {
    // Requests made at the same moment can all pass the check above; these transactions decide.
    // A recording that then fails stays charged, because Google may have counted it.
    if (await spendAll(counters, chars)) audio = await synthesize(text);
  } finally {
    // Without a recording this clears the mark, so the next request can try. If the mark ran out
    // and another request has taken over the word, that one's mark or recording stays.
    await cached.transaction(entry => (entry === null || entry.id === id ? audio : undefined));
  }
  if (audio) await used.set(Date.now());
  return audio;
}

// Records the names in reveal order, a few at a time. `ready` resolves with the clips made
// within VOICE_WAIT_MS (by reveal index); any clip made later goes straight to the room, and
// `done` resolves once every recording has finished.
function recordNames(gameRef, names, revealId, payer) {
  const clips = {};
  let late = false;
  // At most VOICE_JOBS recordings at once; slots are handed out in reveal order.
  let running = 0;
  const waiting = [];
  const slot = () => new Promise(resolve => {
    if (running < VOICE_JOBS) {
      running++;
      resolve();
    } else {
      waiting.push(resolve);
    }
  });
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
  const made = new Map(); // a word used twice in one game is recorded once
  const jobs = names.map(async (name, i) => {
    if (!made.has(name)) made.set(name, slot().then(() => recording(name, payer)).finally(release));
    const audio = await made.get(name);
    if (!audio) return;
    if (late) {
      await updateReveal(gameRef, revealId, game => {
        game.voice = { ...game.voice, [i]: audio };
        return game;
      });
    } else clips[i] = audio;
  });
  jobs.push(recordSample(payer));
  const done = Promise.allSettled(jobs).then(results => {
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length > 0) {
      functions.logger.warn(`Voice: ${failed.length} of ${results.length} clips failed`, failed[0].reason && failed[0].reason.message);
    }
    return failed.length;
  });
  let timer;
  const ready = Promise.race([done, new Promise(resolve => { timer = setTimeout(resolve, VOICE_WAIT_MS); })]).then(() => {
    clearTimeout(timer);
    late = true;
    return { ...clips };
  });
  return { ready, done };
}

// "Empire" in the current voice, for the voice volume slider. Kept at /voiceSample for good
// (the 60-day cleanup only touches the name cache) and made once per voice.
async function recordSample(payer) {
  const marker = db.ref('meta/voiceSampleVoice');
  if ((await marker.once('value')).val() === VOICE.name) return;
  const audio = await recording('Empire', payer);
  if (audio) await Promise.all([db.ref('voiceSample').set(audio), marker.set(VOICE.name)]);
}

// Who pays for a recording caused by a write to a secret: the player who made the write, which
// for a bot is not the secret's owner. A write from the console has no player.
function payerOf(context) {
  return { uid: context.auth?.uid ?? context.params.userId, gameId: context.params.gameId };
}

// Record a secret name as soon as a player sets it, while the room is still waiting, so the
// recording is usually ready (cached) by the time someone presses Start.
async function prepareVoice(change, context) {
  const name = change.after.val();
  if (typeof name !== 'string' || name.length === 0 || name === change.before.val()) {
    return null;
  }
  const payer = payerOf(context);
  const results = await Promise.allSettled([recording(name, payer), recordSample(payer)]);
  const failed = results.find(r => r.status === 'rejected');
  if (failed) {
    functions.logger.warn('Voice: could not record in advance', failed.reason && failed.reason.message);
  }
  return null;
}

module.exports = { VOICE, VOICE_DIR, recording, recordNames, recordSample, prepareVoice, payerOf };
