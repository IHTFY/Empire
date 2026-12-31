// @ts-nocheck -- existing strict-lint exception, tracked in #266
import { labelHeight } from './clearance.js';

const STAGE = 390;
const MID = STAGE / 2;

function footprint(player, seat, size, layout) {
  const angle = seat.a * Math.PI / 180;
  const x = MID + Math.sin(angle) * seat.R;
  const y = MID - Math.cos(angle) * seat.R;
  const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
  const boxes = [box(x - size / 2 - 2, y - size / 2 - 2, size + 4, size + 4)];
  if (layout.lw && layout.f) {
    const lh = labelHeight(layout);
    const above = seat.above ?? Math.cos(angle) > 0.05;
    boxes.push(box(x - layout.lw / 2, above ? y - size / 2 - lh - 3 : y + size / 2 + 3, layout.lw, lh));
  }
  // Include the controls' expanded touch targets, not just their visible circles.
  if (player.capturable || player.direct) boxes.push(box(x - size / 2 - 21, y - size / 2 - 17, 44, 44));
  if (player.removable) boxes.push(box(x + size / 2 - 23, y - size / 2 - 17, 44, 44));
  return boxes;
}

// Keep the enlarged crest, its label, and its visible buttons inside the stage and off the center disc.
function insideTable(player, seat, size, boxes, layout) {
  const angle = seat.a * Math.PI / 180;
  const x = MID + Math.sin(angle) * seat.R;
  const y = MID - Math.cos(angle) * seat.R;
  if (layout.lw && layout.f) {
    const label = boxes[1];
    if (label.left < 0 || label.top < 0 || label.right > STAGE || label.bottom > STAGE) return false;
    const near = Math.hypot(Math.max(label.left, Math.min(MID, label.right)) - MID, Math.max(label.top, Math.min(MID, label.bottom)) - MID);
    if (near < layout.disc + 2) return false;
  }
  if ((player.capturable || player.direct) && (x - size / 2 - 10 < 0 || y - size / 2 - 6 < 0 || x - size / 2 + 12 > STAGE || y - size / 2 + 16 > STAGE)) return false;
  if (player.removable && (x + size / 2 - 12 < 0 || y - size / 2 - 6 < 0 || x + size / 2 + 10 > STAGE || y - size / 2 + 16 > STAGE)) return false;
  return true;
}

const overlaps = (a, b) => a.left < b.right + 2 && a.right + 2 > b.left && a.top < b.bottom + 2 && a.bottom + 2 > b.top;

export function tableAvatarSizes(players, seats, layout, desiredSize) {
  const sizes = new Map(players.map(player => [player.key, layout.S]));
  const occupied = new Map(players.map(player => [player.key, footprint(player, seats.get(player.key), layout.S, layout)]));
  for (const player of players) {
    const seat = seats.get(player.key);
    // Keep the enlarged crest clear of the center and the edge of the stage.
    const limit = Math.floor(Math.min(desiredSize(player), 2 * (seat.R - layout.disc - 8), 2 * (195 - seat.R - 8)));
    for (let size = limit; size > layout.S; size--) {
      const boxes = footprint(player, seat, size, layout);
      if (!insideTable(player, seat, size, boxes, layout)) continue;
      const collision = [...occupied].some(([key, other]) => key !== player.key && boxes.some(box => other.some(target => overlaps(box, target))));
      if (collision) continue;
      sizes.set(player.key, size);
      occupied.set(player.key, boxes);
      break;
    }
  }
  return sizes;
}
