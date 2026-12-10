// Keeps every piece of every seat (crest, name, remove and capture buttons) clear of the
// pieces of the other seats and of the center disc. Rings may sit at any angle, so a fixed
// layout cannot promise that; instead each ring is turned a little from where its players
// already sit, and each name goes above or below its crest, until nothing touches.

const GAP = 2; // clear space kept between pieces, in stage units
const CELL = 22; // the round remove and capture buttons
const STEP = 2; // degrees tried when turning a ring
const STAGE = 390;
const MID = STAGE / 2;

const rad = d => (d * Math.PI) / 180;
export const labelHeight = L => Math.round(L.f * 1.3);

// The pieces of one seat in stage coordinates, matching how the lobby places them.
export function seatBoxes(L, a, R, above, size = L.S) {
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

// Total overlap (0 when clear) between two seats' pieces.
function between(a, b) {
  let cost = 0;
  for (const p of a) {
    for (const q of b) {
      const across = Math.min(p.right, q.right) - Math.max(p.left, q.left) + GAP;
      const down = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) + GAP;
      if (across > 0 && down > 0) cost += 10 + Math.min(across, down);
    }
  }
  return cost;
}

// Overlap of one seat with the stage edge and the center disc.
function alone(L, boxes) {
  let cost = 0;
  for (const p of boxes) {
    if (p.left < 0 || p.top < 0 || p.right > STAGE || p.bottom > STAGE) cost += 100;
    if (p.kind === 'crest' || p.kind === 'name') {
      const near = Math.hypot(Math.max(p.left, Math.min(MID, p.right)) - MID, Math.max(p.top, Math.min(MID, p.bottom)) - MID);
      if (near < L.disc + GAP) cost += 50 + (L.disc + GAP - near);
    }
  }
  return cost;
}

// Picks above or below for each name (starting from "outside the ring" and flipping while that helps).
function placeNames(L, seats) {
  const variants = seats.map(s => [true, false].map(above => seatBoxes(L, s.a, s.R, above)));
  const side = seats.map(s => Math.cos(rad(s.a)) > 0.05);
  const pick = above => (above ? 0 : 1);
  const of = i => variants[i][pick(side[i])];
  const costOf = (i, above) => {
    const mine = variants[i][pick(above)];
    let cost = alone(L, mine);
    for (let j = 0; j < seats.length; j++) if (j !== i) cost += between(mine, of(j));
    return cost;
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    let changed = false;
    for (let i = 0; i < seats.length; i++) {
      if (costOf(i, !side[i]) < costOf(i, side[i])) { side[i] = !side[i]; changed = true; }
    }
    if (!changed) break;
  }
  let cost = 0;
  for (let i = 0; i < seats.length; i++) {
    cost += alone(L, of(i));
    for (let j = i + 1; j < seats.length; j++) cost += between(of(i), of(j));
  }
  return { cost, side };
}

function attempt(L, rings, offsets) {
  const seats = [];
  rings.forEach((ring, r) => {
    for (let j = 0; j < ring.count; j++) seats.push({ a: (j * 360) / ring.count + offsets[r], R: ring.R });
  });
  const { cost, side } = placeNames(L, seats);
  let next = 0;
  return { cost, offsets, above: rings.map(ring => side.slice(next, (next += ring.count))) };
}

const remembered = new Map();

// rings: [{ count, R, offset }], each ring's evenly spaced seats starting at `offset` degrees.
// Returns the offsets to use (as close to the given ones as it can manage) and, per ring, whether
// each seat's name goes above its crest.
export function clearSeats(L, rings) {
  const key = [L.R.join(','), L.S, L.lw, ...rings.map(ring => `${ring.count}@${Math.round(ring.offset)}`)].join('|');
  if (remembered.has(key)) return remembered.get(key);

  const wanted = rings.map(ring => ring.offset);
  let best = attempt(L, rings, wanted);
  // Turn one ring at a time, nearest turns first; a ring repeats itself every 360 / count degrees.
  for (let pass = 0; pass < 3 && best.cost > 0; pass++) {
    rings.forEach((ring, r) => {
      const half = 180 / ring.count;
      for (let turn = STEP; turn <= half && best.cost > 0; turn += STEP) {
        for (const sign of [1, -1]) {
          const offsets = best.offsets.slice();
          offsets[r] = wanted[r] + sign * turn;
          const tried = attempt(L, rings, offsets);
          if (tried.cost < best.cost) best = tried;
        }
      }
    });
  }
  // Still touching: look at every combination of turns.
  if (best.cost > 0) {
    const grid = rings.map(ring => Array.from({ length: Math.ceil(360 / ring.count / STEP) }, (_, i) => i * STEP));
    const visit = (r, offsets) => {
      if (best.cost === 0) return;
      if (r === rings.length) {
        const tried = attempt(L, rings, offsets);
        if (tried.cost < best.cost) best = tried;
        return;
      }
      grid[r].forEach(turn => visit(r + 1, offsets.concat(wanted[r] + turn)));
    };
    visit(0, []);
  }

  if (remembered.size > 200) remembered.clear();
  remembered.set(key, best);
  return best;
}
