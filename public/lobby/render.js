import { $ } from '../dom.js';
import { MAX_PLAYERS, OFFLINE_KICK_MS } from '../config.js';
import { openSheet, closeSheet } from '../sheets.js';
import { initialOf, botCrest, defaultCrest, parseCrest, crestString, crestSvg } from '../crest.js';
import { createSeating } from './seating.js';
import { labelHeight, buttonHitPads } from './clearance.js';
import { tableAvatarSizes } from './crest-sizing.js';

const SEAT_GLIDE_MS = 700;
const RESIZE_DURATION = '.12s';
const RING_RESIZE_DURATIONS = `${RESIZE_DURATION}, ${RESIZE_DURATION}, ${RESIZE_DURATION}, ${RESIZE_DURATION}, .7s, .7s`;

// Owns the stable roster order and player DOM elements. It renders snapshots and delegates database actions.
export function createLobby({ getRoom, getUid, ui, isRevealing, removePlayer, removeWatcher, capturePlayer, claimCapture, dropClaim, releasePlayer, onCapture }) {
  const startButton = $('revealSecrets');
  const tableCenter = $('tableCenter');
  tableCenter.style.transitionDuration = RING_RESIZE_DURATIONS;
  for (const child of tableCenter.children) child.style.transitionDuration = RESIZE_DURATION;
  const colors = ['#4F63D9', '#0E8A74', '#B5487A', '#C0662B', '#6D4FC2', '#2E7FB8', '#8A7A12', '#A8433F'];
  const { rollNumber, toast } = ui;
  const seating = createSeating();

  let order = [];
  const attached = new Map(); // captured player -> leader already seated beside
  const seatEls = new Map();
  const rowEls = new Map();
  const renderedPlayers = new Map();

  let seenCaptured = null;
  let hitPadTimer = 0;
  let pendingHitPads = null;

  function cancelHitPadSync() {
    if (hitPadTimer) { clearTimeout(hitPadTimer); hitPadTimer = 0; }
    pendingHitPads = null;
  }

  function resetLobby() {
    cancelHitPadSync();
    order = [];
    seenCaptured = null;
    promptedClaims.clear();
    attached.clear();
    seating.reset();
    seatEls.forEach(({ el }) => el.remove());
    rowEls.forEach(({ el }) => el.remove());
    seatEls.clear();
    rowEls.clear();
    renderedPlayers.clear();
  }

  function colorFor(key) {
    let hash = 0;
    for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return colors[hash % colors.length];
  }

  function minutesAgo(time) {
    const minutes = Math.floor((Date.now() - time) / 60000);
    return minutes < 1 ? 'just now' : `${minutes}m ago`;
  }

  function crestFor(key, user) {
    return user.fakeBadge ? botCrest(key) : user.crest ? parseCrest(user.crest) : defaultCrest(key);
  }

  // Captured players belong to the empire of an uncaptured leader who is still in the room.
  function empiresOf(room) {
    const leaderOf = {};
    const size = {};
    Object.entries(room.captures || {}).forEach(([key, c]) => {
      if (c && room.users[key] && room.users[c.leader] && !(room.captures[c.leader])) leaderOf[key] = c.leader;
    });
    Object.keys(room.users).forEach(key => { if (!leaderOf[key]) size[key] = 1; });
    Object.values(leaderOf).forEach(leader => { size[leader]++; });
    return { leaderOf, size };
  }

  // A claim counts while the player is still free and the claimed leader can still lead.
  function claimOn(room, key) {
    const claim = (room.claims || {})[key];
    if (!claim || !room.users[key] || room.users[key].fakeBadge || (room.captures || {})[key]) return null;
    const leader = room.users[claim.leader];
    if (!leader || leader.fakeBadge || claim.leader === key || (room.captures || {})[claim.leader]) return null;
    return claim;
  }

  // The captured player and their followers decide whether the capture stands (as the rules do).
  function onLosingSide(room, key) {
    const uid = getUid();
    const mine = (room.captures || {})[uid];
    return Boolean(room.users[uid]) && (uid === key || Boolean(mine && mine.leader === key));
  }

  function playerInfo(key, user, empires) {
    const room = getRoom();
    const leader = empires.leaderOf[key] || null;
    const leaderUser = leader && room.users[leader];
    const seen = getRoom().presence[key];
    const bot = Boolean(user.fakeBadge);
    const you = key === getUid();
    const offline = !bot && seen && seen.online === false;
    const away = !bot && !offline && seen && seen.away;
    let status = bot ? 'Bot' : offline ? `Offline · ${minutesAgo(seen.lastSeen)}` : away ? 'Away' : 'Online';
    if (you) status = 'You';
    const claim = !leader && room.locked ? claimOn(room, key) : null;
    if (claim) status = `Captured by ${room.users[claim.leader].real}?`;
    if (leader) status = `Captured by ${leaderUser.real}`;
    const crest = leader ? crestFor(leader, leaderUser) : crestFor(key, user);
    return {
      key, bot, you, offline, away, leader,
      captured: Boolean(leader),
      claimed: Boolean(claim),
      direct: Boolean(leader) && room.captures[key].via === key,
      size: leader || empires.size[key] < 2 ? 0 : empires.size[key],
      capturable: room.locked && !bot && !leader && Boolean(room.users[getUid()]),
      name: user.real,
      status,
      color: bot ? '#2B3170' : offline ? '#3A3E63' : colorFor(key),
      crest,
      crestKey: crest ? crestString(crest) : '',
      removable: !you && (bot || (offline && Date.now() - seen.lastSeen > OFFLINE_KICK_MS))
    };
  }

  function avatarHtml() {
    return '<span class="avatar"><span class="crest-slot"></span><span class="initial"></span><svg class="icon bot-icon"><use href="#i-bot" /></svg><span class="dot"></span><span class="empire-badge" hidden></span></span>';
  }

  function avatarSize(p, base, growth) {
    // Growth tapers as the empire expands so crowded tables still have room.
    return Math.round(base * (1 + growth * (1 - 1 / Math.sqrt(p.size || 1))));
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function sizeAvatar(avatar, size) {
    avatar.style.width = `${size}px`;
    avatar.style.height = `${size}px`;
    avatar.style.fontSize = `${Math.round(size * 0.46)}px`;
  }

  function paintAvatar(avatar, p, replayFlashes) {
    avatar.style.background = p.crest ? '' : p.color;
    avatar.classList.toggle('has-crest', Boolean(p.crest));
    const slot = avatar.querySelector('.crest-slot');
    const letter = initialOf(p.name);
    const drawn = p.crest ? [p.crestKey, letter, p.you].join('|') : '';
    // A newly captured player takes on their leader's look with a flash.
    const empire = p.leader || '';
    if (avatar.dataset.empire !== undefined && avatar.dataset.empire !== empire && empire) {
      if (avatar.classList.contains('captured-in')) {
        avatar.classList.remove('captured-in');
        replayFlashes.push(avatar);
      } else {
        avatar.classList.add('captured-in');
      }
    }
    if (avatar.dataset.empire !== empire) avatar.dataset.empire = empire;
    const badge = avatar.querySelector('.empire-badge');
    badge.hidden = !p.size;
    setText(badge, p.size ? String(p.size) : '');
    badge.title = p.size ? `Empire of ${p.size}` : '';
    if (slot.dataset.drawn !== drawn) {
      slot.dataset.drawn = drawn;
      slot.innerHTML = p.crest ? crestSvg(p.crest, { letter, ring: p.you }) : '';
    }
    avatar.classList.toggle('is-bot', p.bot);
    avatar.classList.toggle('is-offline', p.offline);
    avatar.classList.toggle('is-you', p.you);
    setText(avatar.querySelector('.initial'), p.bot ? '' : [...p.name][0].toUpperCase());
    avatar.querySelector('.bot-icon').style.display = p.bot ? '' : 'none';
    const dot = avatar.querySelector('.dot');
    dot.hidden = p.bot;
    dot.classList.toggle('away', Boolean(p.away));
    dot.classList.toggle('offline', Boolean(p.offline));
  }

  // While seats glide across each other, a pointer tap at a crossing pixel could be meant for the
  // button underneath; ignore the ambiguous tap so a remove or capture never fires on the wrong
  // player. Keyboard activations (detail === 0) and list-view buttons are unaffected.
  function isAmbiguousSeatTap(btn, event) {
    if (!event || event.detail === 0 || !btn.closest('#seats')) return false;
    const { clientX: x, clientY: y } = event;
    for (const other of document.querySelectorAll('#seats .seat:not(.gone) .seat-x:not([hidden]), #seats .seat:not(.gone) .seat-cap:not([hidden])')) {
      if (other === btn) continue;
      const r = other.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
    }
    return false;
  }

  function makeRemoveButton(cls) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.innerHTML = '<svg class="icon"><use href="#i-x" /></svg>';
    btn.addEventListener('click', event => {
      if (btn.disabled || isAmbiguousSeatTap(btn, event)) return;
      const key = btn.dataset.key;
      const room = getRoom();
      // Once the round has started, removing a bot reveals its secret name, so ask first.
      if (room.locked && room.users[key] && room.users[key].fakeBadge) {
        pendingBotRemoval = key;
        $('removeBotName').textContent = room.users[key].real;
        openSheet($('confirmRemoveBot'));
        return;
      }
      btn.disabled = true;
      removePlayer(key, () => { btn.disabled = false; });
    });
    return btn;
  }

  // Humans are captured rather than removed: pick the leader whose empire they joined.
  function makeCaptureButton(cls) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.innerHTML = '<svg class="icon"><use href="#i-flag" /></svg>';
    btn.addEventListener('click', event => {
      if (isAmbiguousSeatTap(btn, event)) return;
      const key = btn.dataset.key;
      if (btn.dataset.mode === 'undo') { openRelease(key); return; }
      const room = getRoom();
      if (claimOn(room, key) && onLosingSide(room, key)) { openClaim(key); return; }
      openCapture(key);
    });
    return btn;
  }

  // Undo is one tap away from the flag, so it asks first.
  let pendingRelease = null;
  function openRelease(key) {
    const room = getRoom();
    if (!room.users[key]) return;
    pendingRelease = key;
    $('releaseName').textContent = room.users[key].real;
    $('releaseMore').hidden = !Object.entries(room.captures).some(([id, c]) => id !== key && c && c.via === key && room.users[id]);
    openSheet($('confirmRelease'));
  }
  $('releaseButton').addEventListener('click', () => {
    if (pendingRelease && (getRoom().captures || {})[pendingRelease]) releasePlayer(pendingRelease);
    pendingRelease = null;
  });
  $('confirmRelease').addEventListener('close', () => { pendingRelease = null; });

  // A claim waits for the captured player, or someone in their empire, to confirm it.
  let shownClaim = null; // the claim on the confirm sheet, as captive|leader|by
  const promptedClaims = new Set();
  function claimId(key, claim) { return [key, claim.leader, claim.by].join('|'); }

  function openClaim(key) {
    const room = getRoom();
    const claim = claimOn(room, key);
    if (!claim) return;
    const you = key === getUid();
    const leader = room.users[claim.leader].real;
    const by = claim.by === getUid() ? 'You' : room.users[claim.by] ? room.users[claim.by].real : 'Someone';
    $('claimTitle').textContent = you ? `Were you captured by ${leader}?` : `Was ${room.users[key].real} captured by ${leader}?`;
    $('claimBy').textContent = by;
    $('claimWho').textContent = you ? 'your' : 'their';
    $('claimMore').hidden = !Object.values(empiresOf(room).leaderOf).includes(key);
    shownClaim = claimId(key, claim);
    promptedClaims.add(shownClaim);
    openSheet($('confirmClaim'));
  }
  const shownKey = () => shownClaim && shownClaim.split('|');
  $('claimConfirm').addEventListener('click', () => {
    const [key, leader] = shownKey() || [];
    if (key && claimOn(getRoom(), key)) capturePlayer(key, leader);
  });
  $('claimDecline').addEventListener('click', () => {
    const [key] = shownKey() || [];
    if (key) dropClaim(key);
  });
  $('confirmClaim').addEventListener('close', () => { shownClaim = null; });

  // Ask once per claim; a dismissed prompt can be reopened from the player's flag.
  function promptClaims(room) {
    if (!room.locked || !room.users[getUid()]) return;
    if (shownClaim) {
      const [key] = shownKey();
      const claim = claimOn(room, key);
      if (!claim || claimId(key, claim) !== shownClaim) closeSheet($('confirmClaim'));
    }
    Object.keys(room.claims || {}).forEach(key => {
      const claim = claimOn(room, key);
      if (!claim || claim.by === getUid() || !onLosingSide(room, key) || promptedClaims.has(claimId(key, claim))) return;
      if (shownClaim || isRevealing()) return;
      openClaim(key);
    });
  }

  function openCapture(key) {
    const room = getRoom();
    const empires = empiresOf(room);
    const captive = room.users[key];
    if (!captive) return;
    const decides = onLosingSide(room, key);
    $('captureName').textContent = captive.real;
    $('captureMore').hidden = !Object.values(empires.leaderOf).includes(key);
    $('captureAsk').hidden = decides;
    $('captureWithdraw').hidden = !claimOn(room, key);
    pendingWithdraw = key;
    const mine = empires.leaderOf[getUid()] || getUid();
    const options = Object.keys(empires.size)
      .filter(id => id !== key && !room.users[id].fakeBadge)
      .sort((a, b) => (b === mine) - (a === mine) || empires.size[b] - empires.size[a]);
    $('captureLeaders').replaceChildren(...options.map(id => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost capture-leader';
      btn.textContent = `${room.users[id].real}${id === getUid() ? ' (you)' : ''} · ${empires.size[id]}`;
      btn.addEventListener('click', () => {
        closeSheet($('confirmCapture'));
        if (decides) { capturePlayer(key, id); return; }
        claimCapture(key, id);
        toast(`Asked ${captive.real} to confirm`);
      });
      return btn;
    }));
    if (options.length === 0) { toast('Nobody else can lead an empire yet'); return; }
    openSheet($('confirmCapture'));
  }

  let pendingWithdraw = null;
  $('captureWithdraw').addEventListener('click', () => {
    if (pendingWithdraw) dropClaim(pendingWithdraw);
  });

  let pendingBotRemoval = null;
  $('removeBotButton').addEventListener('click', () => {
    if (pendingBotRemoval && getRoom().users[pendingBotRemoval]) removePlayer(pendingBotRemoval);
    pendingBotRemoval = null;
  });
  $('confirmRemoveBot').addEventListener('close', () => { pendingBotRemoval = null; });

  let lastCenter = null;
  document.fonts.ready.then(() => { centerFit = ''; if (lastCenter) fitCenter(...lastCenter); });

  // The stage is scaled to the table's width: down on narrow phones, up on big screens.
  function fitTable() {
    const width = $('tableView').clientWidth;
    if (width > 0) $('tableInner').style.transform = `scale(${width / 390})`;
    if (width > 0 && lastCenter) fitCenter(...lastCenter);
  }
  new ResizeObserver(fitTable).observe($('tableView'));

  function renderLobby() {
    const room = getRoom();
    const uid = getUid();
    if (!room.id) return;
    const entries = Object.entries(room.users).filter(([, user]) => user && user.real);
    const keys = entries.map(([key]) => key);

    // Stable seating order: first seen first; newcomers are added at the end.
    order = order.filter(key => keys.includes(key));
    keys.filter(key => !order.includes(key)).sort().forEach(key => order.push(key));

    const empires = empiresOf(room);
    const players = order.map(key => playerInfo(key, room.users[key], empires));
    const changedPlayers = new Set(players.filter(player => {
      const previous = renderedPlayers.get(player.key);
      return !previous || Object.keys(player).some(field => field !== 'crest' && player[field] !== previous[field]);
    }));
    announceCaptures(room);
    promptClaims(room);
    const count = players.length;
    const waiting = players.filter(p => p.away || p.offline).map(p => p.name);
    const waitingText = waiting.length === 0 ? (count < 2 ? 'Need 2 to start' : 'Everyone is here')
      : waiting.length <= 2 && count <= 11 ? `Waiting for ${waiting.join(', ')}` : `${waiting.length} away`;

    const spectator = !room.users[uid];
    const watchers = Object.entries(room.presence)
      .filter(([key, seen]) => seen && seen.online && !room.users[key])
      .map(([key, seen]) => ({ key, name: key === uid ? 'You' : seen.name || 'Guest' }));
    $('watching').hidden = watchers.length === 0;
    const chips = $('watchingNames');
    chips.replaceChildren(...watchers.map(({ key, name }) => {
      const chip = document.createElement('span');
      chip.className = 'watch-chip';
      chip.textContent = name;
      if (!spectator && key !== uid) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'watch-remove';
        btn.setAttribute('aria-label', `Remove ${name}`);
        btn.textContent = '×';
        btn.addEventListener('click', () => {
          btn.disabled = true;
          removeWatcher(key).catch(() => {
            toast('Could not remove that watcher');
            btn.disabled = false;
          });
        });
        chip.append(btn);
      }
      return chip;
    }));
    $('botIcon').setAttribute('href', room.locked ? '#i-lock' : '#i-bot');
    $('generateName').hidden = spectator;
    document.querySelectorAll('[data-open="confirmNewGame"], [data-open="confirmDelete"]').forEach(button => { button.hidden = spectator; });
    startButton.hidden = spectator;
    $('generateName').classList.toggle('is-disabled', room.locked);
    $('generateName').title = room.locked ? 'Names are set for this round' : '';
    const preparing = room.state === 'shuffling';
    setText($('revealLabel'), preparing ? 'Getting voices ready' : 'Reveal the names');
    if (preparing) startButton.querySelector('.spinner').hidden = false;
    $('revealIcon').setAttribute('href', room.locked ? '#i-refresh' : '#i-play');
    startButton.classList.toggle('btn-quiet', room.locked);

    rollNumber($('playerCount'), count);
    setText(tableCenter.querySelector('.tc-unit'), count === 1 ? 'player' : 'players');
    setText($('waitingText'), waitingText);
    setText($('listSummary'), `${count} player${count === 1 ? '' : 's'} · ${waitingText.toLowerCase()}`);
    startButton.classList.toggle('is-disabled', (!room.locked && count < 2) || isRevealing() || preparing);
    $('generateName').disabled = count >= MAX_PLAYERS;

    // Rank humans by empire population (including themselves), with bots below them at zero.
    // Each leader is followed by their captured players; ties keep the stable roster order.
    const rank = key => order.indexOf(key);
    const population = player => player.bot ? 0 : empires.size[player.key];
    const listed = players.filter(p => !p.captured).sort((a, b) => population(b) - population(a) || rank(a.key) - rank(b.key))
      .flatMap(leader => [leader, ...players.filter(p => p.leader === leader.key).sort((a, b) => rank(a.key) - rank(b.key))]);
    const replayFlashes = [];
    renderTable(players, changedPlayers, replayFlashes);
    renderList(listed, changedPlayers, replayFlashes);
    if (replayFlashes.length) {
      void $('lobbyScreen').offsetWidth;
      replayFlashes.forEach(avatar => avatar.classList.add('captured-in'));
    }
    renderedPlayers.clear();
    players.forEach(player => renderedPlayers.set(player.key, player));
  }

  function announceCaptures(room) {
    if (!room.capturesReady) return;
    // Only a player who was free is announced; their followers and undo restorations stay quiet.
    const captured = new Set(Object.keys(room.captures).filter(key => room.captures[key]));
    if (seenCaptured) {
      const live = id => room.users[id] && room.captures[id];
      const announce = (key, leader, moved, size) => onCapture({
        name: room.users[key].real, crest: crestFor(key, room.users[key]),
        captor: room.users[leader].real, captorCrest: crestFor(leader, room.users[leader]),
        moved, captorSize: size
      });
      const events = [];
      captured.forEach(key => {
        const c = room.captures[key];
        if (seenCaptured.has(key) || !room.users[key] || !room.users[c.leader]) return;
        if (c.via === key) {
          const moved = Object.keys(room.captures).filter(id => id !== key && room.captures[id] && room.captures[id].via === key && room.users[id]).length;
          events.push({ key, leader: c.leader, moved, size: empiresOf(room).size[c.leader] });
        } else if (c.back === key && !seenCaptured.has(c.via) && live(c.via)) {
          // Several captures arrived in one update (A to B, then B to C): the record only keeps the
          // final leader, so replay the earlier claim of A by B ahead of B's own.
          events.push({ key, leader: c.via, moved: 0, size: 2, earlier: c.via });
        }
      });
      // Earlier claims play first so the chain reads in the order it happened.
      events.sort((a, b) => Boolean(b.earlier) - Boolean(a.earlier));
      events.forEach(e => announce(e.key, e.leader, e.moved, e.size));
    }
    seenCaptured = captured;
  }

  // The status line sits low in the disc, where the circle narrows: pick the largest
  // size (on an invisible copy, so the real one still animates) that stays inside.
  let centerFit = '';
  function fitCenter(center, L) {
    const wait = center.querySelector('.tc-wait');
    const key = [L.disc, wait.textContent].join('|');
    if (key === centerFit || !center.offsetParent) return; // unchanged, or the table isn't showing
    centerFit = key;

    const probe = center.cloneNode(true);
    probe.removeAttribute('id');
    probe.classList.add('measuring');
    Object.assign(probe.style, { width: `${2 * L.disc}px`, height: `${2 * L.disc}px`, left: '0', top: '0' });
    $('tableInner').appendChild(probe);
    const pWait = probe.querySelector('.tc-wait');

    const r = L.disc - 7;
    const inside = el => {
      const x = el.offsetLeft - L.disc, y = el.offsetTop - L.disc, w = el.offsetWidth, h = el.offsetHeight;
      return [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].every(([a, b]) => a * a + b * b <= r * r);
    };
    const apply = (el, o) => Object.assign(el.style, { fontSize: `${o.size}px`, maxWidth: `${o.width}px` });
    const options = [];
    [1.5, 1.35, 1.2].forEach(width => {
      for (let size = L.wait; size >= L.wait * 0.8; size -= 0.5) options.push({ size, width: Math.round(L.disc * width) });
    });
    let chosen = options[options.length - 1];
    for (const o of options) { apply(pWait, o); if (inside(pWait)) { chosen = o; break; } }
    probe.remove();
    apply(wait, chosen);
  }

  function renderTable(players, changedPlayers, replayFlashes) {
    // A captured player takes a seat right beside their leader, once.
    players.forEach(p => {
      if (!p.leader) attached.delete(p.key);
      else if (attached.get(p.key) !== p.leader) { seating.attach(p.key, p.leader); attached.set(p.key, p.leader); }
    });
    const { L, seats } = seating.assign(players.map(p => p.key));
    const sizes = tableAvatarSizes(players, seats, L, p => avatarSize(p, L.S, 0.8));
    const cx = 195, cy = 195;

    const guides = $('ringGuides');
    // Keep guides mounted so adding or removing a ring fades from its current size.
    [...guides.children].forEach((guide, r) => {
      if (r >= L.R.length) {
        guide.style.opacity = '0';
        guide.style.transform = 'scale(.85)';
      }
    });
    L.R.forEach((R, r) => {
      let g = guides.children[r];
      if (!g) {
        g = document.createElement('div');
        g.className = 'ring-guide';
        g.style.transitionDuration = RING_RESIZE_DURATIONS;
        Object.assign(g.style, { left: `${cx - R}px`, top: `${cy - R}px`, width: `${2 * R}px`, height: `${2 * R}px`, opacity: '0', transform: 'scale(.85)' });
        guides.appendChild(g);
        void g.offsetWidth; // Establish the entrance state before transitioning.
      }
      Object.assign(g.style, { left: `${cx - R}px`, top: `${cy - R}px`, width: `${2 * R}px`, height: `${2 * R}px`, opacity: String(1 - r * 0.25), transform: 'none' });
    });

    const center = tableCenter;
    Object.assign(center.style, { left: `${cx - L.disc}px`, top: `${cy - L.disc}px`, width: `${2 * L.disc}px`, height: `${2 * L.disc}px` });
    center.querySelector('.tc-count').style.fontSize = `${L.num}px`;
    center.querySelector('.tc-unit').style.fontSize = `${L.unit}px`;
    lastCenter = [center, L];
    fitCenter(center, L);

    const container = $('seats');
    const live = new Set(players.map(p => p.key));
    seatEls.forEach((entry, key) => {
      if (live.has(key) || entry.leaving) return;
      entry.leaving = true;
      entry.el.classList.remove('pop');
      entry.el.classList.add('gone');
      // The player may have sat back down meanwhile; their new seat stays.
      setTimeout(() => { entry.el.remove(); if (seatEls.get(key) === entry) seatEls.delete(key); }, 420);
    });

    const lh = labelHeight(L);
    const activeButtons = [];
    let moved = false;
    players.forEach(p => {
      const S = sizes.get(p.key);
      let entry = seatEls.get(p.key);
      if (entry && entry.leaving) { entry.el.remove(); seatEls.delete(p.key); entry = null; }
      const fresh = !entry;
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'seat pop';
        el.innerHTML = `<div class="seat-inner">${avatarHtml()}<span class="seat-label"></span></div>`;
        const x = makeRemoveButton('seat-x');
        const cap = makeCaptureButton('seat-cap');
        const avatar = el.querySelector('.avatar');
        const label = el.querySelector('.seat-label');
        // Keep the longer orbital glide. Finish layout-changing transitions
        // together so the label and buttons track the resizing crest.
        el.style.transitionDuration = `${SEAT_GLIDE_MS}ms, ${RESIZE_DURATION}, ${RESIZE_DURATION}, .5s`;
        avatar.style.transitionDuration = `${RESIZE_DURATION}, ${RESIZE_DURATION}, ${RESIZE_DURATION}, .5s, .5s`;
        label.style.transitionDuration = RESIZE_DURATION;
        x.style.transitionDuration = RESIZE_DURATION;
        cap.style.transitionDuration = RESIZE_DURATION;
        el.querySelector('.seat-inner').append(x, cap);
        container.appendChild(el);
        setTimeout(() => el.classList.remove('pop'), 600);
        entry = { el, avatar, label, x, cap };
        seatEls.set(p.key, entry);
      }
      const { a, R, above } = seats.get(p.key);
      const nextTop = `${cy - S / 2}px`;
      const nextHeight = `${S}px`;
      const nextTransform = `rotate(${a.toFixed(2)}deg) translateY(${-R}px) rotate(${(-a).toFixed(2)}deg)`;
      const nextXLeft = `${36 + S / 2 - 12}px`;
      const nextCapLeft = `${36 - S / 2 - 10}px`;
      const geom = `${nextTransform}|${nextTop}|${nextHeight}|${nextXLeft}|${nextCapLeft}`;
      if (entry.geom !== geom) {
        if (!fresh) moved = true;
        entry.geom = geom;
        entry.el.style.top = nextTop;
        entry.el.style.height = nextHeight;
        entry.el.style.transform = nextTransform;
        entry.x.style.left = nextXLeft;
        entry.cap.style.left = nextCapLeft;
      }
      if (entry.size !== S) {
        entry.size = S;
        sizeAvatar(entry.avatar, S);
      }
      // Anchor the label edge nearest the crest so it tracks the crest height
      // and its own line height as they animate. Switching anchors snaps the
      // label to the other side because an inset cannot transition to or from auto.
      if (entry.layout !== L || entry.above !== above) {
        entry.layout = L;
        entry.above = above;
        Object.assign(entry.label.style, {
          left: `${36 - L.lw / 2}px`, width: `${L.lw}px`,
          top: above ? 'auto' : 'calc(100% + 3px)',
          bottom: above ? 'calc(100% + 3px)' : 'auto',
          lineHeight: `${lh}px`, fontSize: `${L.f}px`
        });
      }
      if (fresh || changedPlayers.has(p)) {
        entry.el.classList.toggle('dim', p.away || p.offline);
        entry.el.classList.toggle('captured', p.captured);
        paintAvatar(entry.avatar, p, replayFlashes);
        setText(entry.label, p.name);
        entry.label.classList.toggle('you', p.you);
        entry.x.hidden = !p.removable;
        entry.x.dataset.key = p.key;
        entry.x.setAttribute('aria-label', `Remove ${p.name}`);
        setCaptureButton(entry.cap, p);
      }
      const rad = (a * Math.PI) / 180;
      const sx = cx + R * Math.sin(rad);
      const sy = cy - R * Math.cos(rad);
      if (!entry.x.hidden) activeButtons.push({ el: entry.x, left: sx + S / 2 - 12, top: sy - S / 2 - 6, right: sx + S / 2 + 10, bottom: sy - S / 2 + 16 });
      if (!entry.cap.hidden) activeButtons.push({ el: entry.cap, left: sx - S / 2 - 10, top: sy - S / 2 - 6, right: sx - S / 2 + 12, bottom: sy - S / 2 + 16 });
    });
    syncHitPads(activeButtons, moved);
  }

  function syncHitPads(activeButtons, moved) {
    const settled = buttonHitPads(activeButtons);
    const apply = (buttons, pads) => buttons.forEach((btn, i) => btn.el.style.setProperty('--hit-pad', `${pads[i]}px`));
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!activeButtons.length || reduced) {
      cancelHitPadSync();
      apply(activeButtons, settled);
      return;
    }
    if (!moved && !hitPadTimer) {
      apply(activeButtons, settled);
      return;
    }
    // Collapse expanded hit pads while seats glide so a moving button cannot intercept a neighbor's tap,
    // then restore the latest settled pads once the 700 ms glide finishes without per-frame layout reads.
    activeButtons.forEach(btn => btn.el.style.setProperty('--hit-pad', '0px'));
    pendingHitPads = { buttons: activeButtons, pads: settled };
    if (moved) {
      if (hitPadTimer) clearTimeout(hitPadTimer);
      hitPadTimer = setTimeout(() => {
        hitPadTimer = 0;
        const latest = pendingHitPads;
        pendingHitPads = null;
        if (latest) apply(latest.buttons, latest.pads);
      }, SEAT_GLIDE_MS + 50);
    }
  }

  function setCaptureButton(btn, p) {
    const undo = p.direct;
    btn.hidden = !(p.capturable || undo);
    btn.dataset.key = p.key;
    btn.dataset.mode = undo ? 'undo' : 'capture';
    btn.classList.toggle('pending', !undo && p.claimed);
    btn.setAttribute('aria-label', undo ? `Undo capture of ${p.name}` : p.claimed ? `Capture of ${p.name} awaiting confirmation` : `${p.name} was captured`);
    btn.querySelector('use').setAttribute('href', undo ? '#i-refresh' : '#i-flag');
  }

  const rowGap = list => parseFloat(getComputedStyle(list).rowGap) || 0;

  function renderList(players, changedPlayers, replayFlashes) {
    const list = $('nameList');
    const live = new Set(players.map(p => p.key));
    // Remember where every row is, so rows that shift (when a player leaves or joins)
    // glide to their new place instead of jumping.
    const before = new Map();
    if (!$('listView').hidden && !$('lobbyScreen').hidden) {
      rowEls.forEach(entry => { if (!entry.leaving) before.set(entry.el, entry.el.getBoundingClientRect().top); });
    }
    rowEls.forEach((entry, key) => {
      if (live.has(key) || entry.leaving) return;
      entry.leaving = true;
      // The row burns away in place, so nothing slides under it; only once it's
      // gone does its space close up, carrying the rows below with it.
      const el = entry.el;
      let done = false;
      const close = () => {
        if (done) return;
        done = true;
        const collapse = el.animate([
          { height: `${el.offsetHeight}px` },
          { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', marginBottom: `${-rowGap(list)}px` }
        ], { duration: 260, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
        collapse.onfinish = () => { el.remove(); if (rowEls.get(key) === entry) rowEls.delete(key); };
      };
      el.addEventListener('animationend', e => { if (e.animationName === 'ember') close(); });
      setTimeout(close, 600);
      el.classList.add('gone');
    });
    let nextRow = list.firstElementChild;
    players.forEach(p => {
      while (nextRow?.classList.contains('gone')) nextRow = nextRow.nextElementSibling;
      let entry = rowEls.get(p.key);
      if (entry && entry.leaving) { entry.el.remove(); rowEls.delete(p.key); entry = null; }
      const fresh = !entry;
      if (!entry) {
        const el = document.createElement('li');
        el.className = 'row pop';
        el.innerHTML = `${avatarHtml()}<span class="row-name"></span><span class="row-status"></span>`;
        const x = makeRemoveButton('row-x');
        const cap = makeCaptureButton('row-cap');
        const actions = document.createElement('span');
        actions.className = 'row-actions';
        actions.append(cap, x);
        el.append(actions);
        setTimeout(() => el.classList.remove('pop'), 500);
        entry = { el, avatar: el.querySelector('.avatar'), x, cap };
        rowEls.set(p.key, entry);
      }
      if (nextRow === entry.el) nextRow = nextRow.nextElementSibling;
      else list.insertBefore(entry.el, nextRow);
      if (!fresh && !changedPlayers.has(p)) return;
      entry.el.classList.toggle('you', p.you);
      entry.el.classList.toggle('offline', p.offline);
      entry.el.classList.toggle('dim', p.away || p.offline);
      entry.el.classList.toggle('captured', p.captured);
      sizeAvatar(entry.avatar, avatarSize(p, 38, 0.25));
      paintAvatar(entry.avatar, p, replayFlashes);
      setCaptureButton(entry.cap, p);
      setText(entry.el.querySelector('.row-name'), p.name);
      setText(entry.el.querySelector('.row-status'), p.status);
      entry.x.hidden = !p.removable;
      entry.x.dataset.key = p.key;
      entry.x.setAttribute('aria-label', `Remove ${p.name}`);
    });
    before.forEach((top, el) => {
      if (!el.isConnected) return;
      const dy = top - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 450, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    });
  }

  return {
    render: renderLobby,
    reset: resetLobby,
    fitTable,
    getOrder: () => order,
    getSeats: () => seatEls,
    getRows: () => rowEls
  };
}
