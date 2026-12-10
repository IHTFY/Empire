// Unit checks for the lobby seat solver: every player count clears, the worst
// solve stays fast whatever the starting angles, and a join barely moves the
// seats already on the table. Runs in plain node against the ES modules.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const lobbyUrl = (file, tag) => `${pathToFileURL(path.join(__dirname, '..', 'public', 'lobby', file)).href}${tag ? `?${tag}` : ''}`;

const MAX_PLAYERS = 30;
const STARTS = 120;
// The first few solves for a new set of ring sizes fill the solver's tables.
const FILLING = 10;
// Every join, leave, or capture changes the starting angles, so the solve runs on the main
// thread inside render. Measured as CPU time on a machine with a load average near 70: the
// worst of the first ten solves for a set of ring sizes (which fill the solver's tables) was
// under 100 ms and the worst later solve under 30 ms, with a median under 1 ms; the same
// scan took 493 ms before the solver was reworked. The limits leave room for slow CI machines.
const COLD_LIMIT_MS = 250;
const WARM_LIMIT_MS = 80;
// A join may move a seat already on the table by up to one step of its ring: the ring is
// re-spaced for one more seat (at most half a step) and the solver may turn it to clear
// names (at most half a step, the largest the half-step passes use). Measured worst: 0.8 of
// a step when players join one by one, 1.9 steps when players also leave in between.
const JOIN_STEPS = 1;
const MIXED_STEPS = 2;
// Measured 30 degrees (the 3-seat ring at three players); the first review round found 46 and
// 51 degrees at 22 and 25 players when the solver only turned rings one way.
const JOIN_DEGREES = 32;

function starts(count, k) {
  return ((k * 0.6180339887) % 1) * (360 / count);
}

async function load(tag) {
  const seating = await import(lobbyUrl('seating.js', tag));
  const clearance = await import(lobbyUrl('clearance.js', tag));
  return { ...seating, ...clearance };
}

function ringsFor(m, n, k) {
  const L = m.layoutFor(n);
  const counts = m.seatsFor(n);
  return { L, rings: counts.map((count, r) => ({ count, R: L.R[r], offset: starts(count, k + r * 7) })) };
}

test('every player count finds a clear arrangement from any starting angle', async () => {
  const m = await load('clear');
  for (let n = 2; n <= MAX_PLAYERS; n++) {
    for (let k = 0; k < STARTS; k++) {
      const { L, rings } = ringsFor(m, n, k);
      assert.equal(m.clearSeats(L, rings).cost, 0, `${n} players, start ${k}`);
    }
  }
});

test('the worst solve at 16 to 30 players stays fast, cold and warm', async () => {
  let coldWorst = 0;
  let warmWorst = 0;
  for (let n = 16; n <= MAX_PLAYERS; n++) {
    const m = await load(`cold-${n}`);
    for (let k = 0; k < STARTS; k++) {
      const { L, rings } = ringsFor(m, n, k);
      const t = process.cpuUsage();
      m.clearSeats(L, rings);
      const used = process.cpuUsage(t);
      const ms = (used.user + used.system) / 1000;
      if (k < FILLING) coldWorst = Math.max(coldWorst, ms);
      else warmWorst = Math.max(warmWorst, ms);
    }
  }
  console.log(`worst solve: first ${FILLING} ${coldWorst.toFixed(1)} ms, after ${warmWorst.toFixed(1)} ms`);
  assert.ok(coldWorst < COLD_LIMIT_MS, `cold ${coldWorst} ms`);
  assert.ok(warmWorst < WARM_LIMIT_MS, `warm ${warmWorst} ms`);
});

const apart = (a, b) => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
};

// Plays the steps (true joins a player, false removes one) and returns the largest move of a seat
// that stays on its ring after a join, in ring steps and in degrees.
function worstJoin(m, steps, pick) {
  const seating = m.createSeating();
  const ids = [];
  let previous = new Map();
  let worst = 0;
  let degrees = 0;
  steps.forEach((joins, step) => {
    if (joins) ids.push(`p${step}`);
    else ids.splice(pick(ids.length), 1);
    const { seats } = seating.assign(ids.slice());
    const counts = m.seatsFor(ids.length);
    const rings = m.layoutFor(ids.length).R;
    if (joins) {
      for (const [id, seat] of seats) {
        const before = previous.get(id);
        if (before && before.R === seat.R) {
          const moved = apart(before.a, seat.a);
          worst = Math.max(worst, moved / (360 / counts[rings.indexOf(seat.R)]));
          degrees = Math.max(degrees, moved);
        }
      }
    }
    previous = new Map(seats);
  });
  return { steps: worst, degrees };
}

test('players joining one by one move seats by less than a step of their ring', async () => {
  const m = await load('joins');
  const worst = worstJoin(m, Array(MAX_PLAYERS).fill(true), () => 0);
  console.log(`largest move on a join: ${worst.steps.toFixed(2)} steps, ${worst.degrees.toFixed(1)} degrees`);
  assert.ok(worst.steps <= JOIN_STEPS, `${worst.steps} steps`);
  assert.ok(worst.degrees <= JOIN_DEGREES, `${worst.degrees} degrees`);
});

test('joins between leaves move seats by at most two steps of their ring', async () => {
  const m = await load('mixed');
  let seed = 11;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let worst = 0;
  for (let run = 0; run < 40; run++) {
    let size = 0;
    const steps = Array.from({ length: 120 }, () => {
      const joins = size <= 3 || (size < MAX_PLAYERS && random() >= 0.35);
      size += joins ? 1 : -1;
      return joins;
    });
    worst = Math.max(worst, worstJoin(m, steps, length => Math.floor(random() * length)).steps);
  }
  console.log(`largest move on a join among leaves: ${worst.toFixed(2)} steps`);
  assert.ok(worst <= MIXED_STEPS, `${worst} steps`);
});
