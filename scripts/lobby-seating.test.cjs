// @ts-nocheck -- existing strict-lint exception, tracked in #266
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
// thread inside render. Bound deterministic solver work rather than wall-clock or CPU time
// so CI never flakes under runner load: measured worst is 349 name solves (cold, filling the
// tables in the first ten calls), 63 solves after, and 3,940 search steps per call.
const COLD_SOLVES = 500;
const WARM_SOLVES = 150;
const MAX_STEPS = 6000;
// A join may move a seat already on the table by up to one step of its ring: the ring is
// re-spaced for one more seat (at most half a step) and the solver wraps each ring turn into
// [-period/2, period/2] (at most half a step). Measured worst: 0.78 steps / 30 degrees when
// players join one by one, and 0.96 steps / 40 degrees when players also leave in between.
const JOIN_STEPS = 1;
const JOIN_DEGREES = 32;
const MIXED_STEPS = 1;
const MIXED_DEGREES = 45;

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

test('the worst solve at 16 to 30 players stays bounded in work, cold and warm', async () => {
  let coldSolves = 0;
  let warmSolves = 0;
  let maxSteps = 0;
  for (let n = 16; n <= MAX_PLAYERS; n++) {
    const m = await load(`cold-${n}`);
    for (let k = 0; k < STARTS; k++) {
      const { L, rings } = ringsFor(m, n, k);
      const stats = { solves: 0, steps: 0 };
      const out = m.clearSeats(L, rings, stats);
      assert.equal(out.cost, 0, `${n} players, start ${k}`);
      if (k < FILLING) coldSolves = Math.max(coldSolves, stats.solves);
      else warmSolves = Math.max(warmSolves, stats.solves);
      maxSteps = Math.max(maxSteps, stats.steps);
    }
  }
  console.log(`worst solve work: first ${FILLING} ${coldSolves} solves, after ${warmSolves} solves, max ${maxSteps} steps`);
  assert.ok(coldSolves <= COLD_SOLVES, `cold ${coldSolves} solves`);
  assert.ok(warmSolves <= WARM_SOLVES, `warm ${warmSolves} solves`);
  assert.ok(maxSteps <= MAX_STEPS, `${maxSteps} steps`);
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

test('joins between leaves stay within one step of their ring', async () => {
  const m = await load('mixed');
  let seed = 11;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let worstSteps = 0;
  let worstDegrees = 0;
  for (let run = 0; run < 40; run++) {
    let size = 0;
    const steps = Array.from({ length: 120 }, () => {
      const joins = size <= 3 || (size < MAX_PLAYERS && random() >= 0.35);
      size += joins ? 1 : -1;
      return joins;
    });
    const worst = worstJoin(m, steps, length => Math.floor(random() * length));
    worstSteps = Math.max(worstSteps, worst.steps);
    worstDegrees = Math.max(worstDegrees, worst.degrees);
  }
  console.log(`largest move on a join among leaves: ${worstSteps.toFixed(2)} steps, ${worstDegrees.toFixed(1)} degrees`);
  assert.ok(worstSteps <= MIXED_STEPS, `${worstSteps} steps`);
  assert.ok(worstDegrees <= MIXED_DEGREES, `${worstDegrees} degrees`);
});

test('buttonHitPads keeps neighboring expanded hit areas apart while preserving sparse 44px targets', async () => {
  const m = await load('hit-pads');
  assert.deepEqual(m.buttonHitPads([{ left: 100, top: 100, right: 122, bottom: 122 }]), [11]);
  // Two buttons 4 px apart: protrusion is (pad - 2) per side, so hit boxes never touch.
  const close = [
    { left: 100, top: 100, right: 122, bottom: 122 },
    { left: 126, top: 100, right: 148, bottom: 122 }
  ];
  const closePads = m.buttonHitPads(close);
  assert.deepEqual(closePads, [3, 3]);
  // Two buttons touching on the same seat (gap 0): pad <= 2 so neither ::before extends past its border box.
  const touching = [
    { left: 100, top: 100, right: 122, bottom: 122 },
    { left: 122, top: 100, right: 144, bottom: 122 }
  ];
  const touchingPads = m.buttonHitPads(touching);
  assert.ok(touchingPads.every(p => p <= 2), `expected pad <= 2, got ${touchingPads}`);
});
