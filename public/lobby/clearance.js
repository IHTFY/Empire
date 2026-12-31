// @ts-nocheck -- existing strict-lint exception, tracked in #266
// Keeps every piece of every seat (crest, name, remove and capture buttons) clear of the
// pieces of the other seats and of the center disc. Rings may sit at any angle, so a fixed
// layout cannot promise that; instead each ring is turned a little from where its players
// already sit, and each name goes above or below its crest, until nothing touches.
// The turns are tried on a fixed grid and every answer is remembered, so a join, leave, or
// capture costs a few table lookups once the table has been seen.

const GAP = 2; // clear space kept between pieces, in stage units
const CELL = 22; // the round remove and capture buttons
const MAX_HIT_PAD = 11; // expanded touch target inset around a 22px button in lobby.css
const BTN_BORDER = 2; // .seat-x and .seat-cap have a 2px border; ::before inset starts at the padding box
const STEP = 2; // degrees between the ring turns that are tried
const STAGE = 390;
const MID = STAGE / 2;

const rad = d => (d * Math.PI) / 180;
export const labelHeight = L => Math.round(L.f * 1.3);

// Returns the largest CSS inset padding (in 0..MAX_HIT_PAD) for each active button so no
// button's expanded ::before hit area touches another active button's hit area or visible circle.
export function buttonHitPads(buttons) {
  return buttons.map((a, i) => {
    let minGap = Infinity;
    for (let j = 0; j < buttons.length; j++) {
      if (i === j) continue;
      const b = buttons[j];
      const dx = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
      const dy = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
      minGap = Math.min(minGap, Math.max(dx, dy));
    }
    if (!Number.isFinite(minGap)) return MAX_HIT_PAD;
    // Leave at least 1 stage px between neighboring hit areas to stay clear after viewport scaling.
    return Math.min(MAX_HIT_PAD, Math.max(0, Math.floor((minGap - 1) / 2) + BTN_BORDER));
  });
}

// The pieces of one seat in stage coordinates, matching how the lobby places them.
function seatBoxes(L, a, R, above, size = L.S) {
  const x = MID + R * Math.sin(rad(a));
  const y = MID - R * Math.cos(rad(a));
  const lh = labelHeight(L);
  const box = (kind, left, top, width, height) => ({ kind, left, top, right: left + width, bottom: top + height });
  return [
    box('crest', x - size / 2, y - size / 2, size, size),
    box('name', x - L.lw / 2, above ? y - size / 2 - lh - 3 : y + size / 2 + 3, L.lw, lh),
    box('remove', x + size / 2 - 12, y - size / 2 - 6, CELL, CELL),
    box('capture', x - size / 2 - 10, y - size / 2 - 6, CELL, CELL)
  ];
}

// Whether two seats' pieces overlap, with the gap kept between them.
function touching(a, b) {
  return a.some(p => b.some(q => Math.min(p.right, q.right) - Math.max(p.left, q.left) + GAP > 0 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) + GAP > 0));
}

// Whether a seat's pieces leave the stage or enter the center disc (crest and name only).
function offTable(L, boxes) {
  return boxes.some(p => {
    if (p.left < 0 || p.top < 0 || p.right > STAGE || p.bottom > STAGE) return true;
    if (p.kind !== 'crest' && p.kind !== 'name') return false;
    const near = Math.hypot(Math.max(p.left, Math.min(MID, p.right)) - MID, Math.max(p.top, Math.min(MID, p.bottom)) - MID);
    return near < L.disc + GAP;
  });
}

// A seat with its name above (variant 0) or below (variant 1) the crest.
function seatAt(L, a, R) {
  const variants = [true, false].map(above => seatBoxes(L, a, R, above));
  const boxes = variants.flat();
  return {
    variants,
    allowed: variants.map(parts => !offTable(L, parts)),
    first: Math.cos(rad(a)) > 0.05 ? 0 : 1, // outside the ring, so names do not crowd the center
    near: {
      left: Math.min(...boxes.map(p => p.left)) - GAP, top: Math.min(...boxes.map(p => p.top)) - GAP,
      right: Math.max(...boxes.map(p => p.right)) + GAP, bottom: Math.max(...boxes.map(p => p.bottom)) + GAP
    }
  };
}

const close = (p, q) => p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom;
const clashes = (p, q, u, v) => touching(p.variants[u], q.variants[v]);

// Chooses above or below for every name so that nothing touches, or returns null when no choice
// does. Each name has two places and each touching pair rules out combinations, so this is
// 2-satisfiability: settle one name, follow what it forces on the others, and undo if that fails.
function placeNames(seats, stats) {
  if (stats) stats.solves += 1;
  const ruledOut = seats.map(() => [[], []]); // [seat][place] -> [other seat, place] pairs
  seats.forEach((p, i) => {
    for (let j = i + 1; j < seats.length; j++) {
      if (!close(p.near, seats[j].near)) continue;
      for (const u of [0, 1]) {
        for (const v of [0, 1]) {
          if (!clashes(p, seats[j], u, v)) continue;
          ruledOut[i][u].push([j, v]);
          ruledOut[j][v].push([i, u]);
        }
      }
    }
  });
  const place = seats.map(() => -1);
  const settle = (start, at) => {
    const stack = [[start, at]], done = [];
    while (stack.length) {
      const [i, u] = stack.pop();
      if (place[i] === u) continue;
      if (place[i] !== -1 || !seats[i].allowed[u]) { done.forEach(k => { place[k] = -1; }); return false; }
      place[i] = u;
      done.push(i);
      for (const [j, v] of ruledOut[i][u]) stack.push([j, 1 - v]);
    }
    return true;
  };
  for (let i = 0; i < seats.length; i++) {
    if (place[i] === -1 && !settle(i, seats[i].first) && !settle(i, 1 - seats[i].first)) return null;
  }
  return place;
}

const evenSeats = (L, ring, offset) => Array.from({ length: ring.count }, (_, j) => seatAt(L, (j * 360) / ring.count + offset, ring.R));

// The answer for the given turns: names placed, or cost 1 with the usual places when they cannot be.
function attempt(L, rings, offsets, stats) {
  const seats = rings.flatMap((ring, r) => evenSeats(L, ring, offsets[r]));
  const place = placeNames(seats, stats);
  let next = 0;
  const above = rings.map(ring => {
    const mine = (place || seats.map(seat => seat.first)).slice(next, (next += ring.count));
    return mine.map(u => u === 0);
  });
  return { cost: place ? 0 : 1, offsets, above };
}

// Whether the rings' turns can stay as they are, judged on one ring against another.
function apart(a, b) {
  return a.every(p => b.every(q => !close(p.near, q.near) || [0, 1].some(u => [0, 1].some(v => p.allowed[u] && q.allowed[v] && !clashes(p, q, u, v)))));
}

// What is known about one layout and one set of ring sizes: which turns of each ring on the grid
// clear themselves (true/false), which pairs of those turns can sit together, and whether the
// first few rings, each at a grid turn, can all be given names.
const known = new WeakMap();
function tableFor(L, rings) {
  if (!known.has(L)) known.set(L, new Map());
  const key = rings.map(ring => `${ring.count}@${ring.R}`).join('|');
  if (!known.get(L).has(key)) known.get(L).set(key, { turns: rings.map(ring => new Array(Math.ceil(360 / ring.count / STEP)).fill(undefined)), pairs: new Map(), sets: new Map() });
  return known.get(L).get(key);
}

const wrap = (turn, period) => turn - period * Math.round(turn / period); // into [-period / 2, period / 2]

// rings: [{ count, R, offset }], each ring's evenly spaced seats starting at `offset` degrees.
// Returns the offsets to use (as close to the given ones as it can manage; cost 0 when nothing
// touches) and, per ring, whether each seat's name goes above its crest.
export function clearSeats(L, rings, stats) {
  const wanted = rings.map(ring => ring.offset);
  const direct = attempt(L, rings, wanted, stats);
  if (direct.cost === 0) return direct;

  const table = tableFor(L, rings);
  const ringSeats = rings.map(() => new Map());
  const seatsAt = (r, g) => {
    if (!ringSeats[r].has(g)) ringSeats[r].set(g, evenSeats(L, rings[r], g * STEP));
    return ringSeats[r].get(g);
  };
  const candidates = rings.map((ring, r) => {
    const list = [];
    for (let g = 0; g < table.turns[r].length; g++) {
      if (table.turns[r][g] === undefined) {
        const seats = evenSeats(L, ring, g * STEP);
        const ok = placeNames(seats, stats) !== null;
        table.turns[r][g] = ok;
        if (ok) ringSeats[r].set(g, seats);
      }
      if (table.turns[r][g]) list.push({ g, turn: wrap(g * STEP - wanted[r], 360 / ring.count) });
    }
    return list.sort((a, b) => Math.abs(a.turn) - Math.abs(b.turn));
  });
  const fits = (r, g, s, h) => {
    const key = ((r * 4 + s) * 256 + g) * 256 + h;
    if (!table.pairs.has(key)) table.pairs.set(key, apart(seatsAt(r, g), seatsAt(s, h)));
    return table.pairs.get(key);
  };

  // Whether the first `count` chosen rings can all be named at once; the answer depends only on
  // which grid turns they sit at, so it is remembered.
  const together = count => {
    const key = chosen.slice(0, count).map(pick => pick.g).join();
    if (!table.sets.has(key)) {
      const seats = chosen.slice(0, count).flatMap((pick, r) => seatsAt(r, pick.g));
      table.sets.set(key, placeNames(seats, stats) !== null);
    }
    return table.sets.get(key);
  };

  // Prefer the answer whose biggest turn is smallest (then the smallest turns overall): allow
  // turns up to a limit, raising the limit one reachable turn at a time until something is clear.
  let best = null, bestMove = Infinity, limit = 0;
  const chosen = [];
  const visit = (r, move) => {
    if (stats) stats.steps += 1;
    if (r >= 2 && !together(r)) return;
    if (r === rings.length) {
      const tried = attempt(L, rings, chosen.map((pick, ring) => wanted[ring] + pick.turn), stats);
      if (tried.cost === 0) { best = tried; bestMove = move; }
      return;
    }
    for (const pick of candidates[r]) {
      const turn = Math.abs(pick.turn);
      if (turn > limit || move + turn >= bestMove) break;
      if (chosen.slice(0, r).every((before, s) => fits(s, before.g, r, pick.g))) {
        chosen[r] = pick;
        visit(r + 1, move + turn);
      }
    }
  };
  const limits = [...new Set(candidates.flatMap(list => list.map(pick => Math.abs(pick.turn))))].sort((a, b) => a - b);
  for (const next of limits) {
    limit = next;
    visit(0, 0);
    if (best) return best;
  }
  return direct;
}
