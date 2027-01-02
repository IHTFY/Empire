// @ts-nocheck -- existing strict-lint exception, tracked in #266
function copyWithSelection(text) {
  /** @type {Partial<Document>} */
  const doc = document;
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- legacy fallback when navigator.clipboard is absent or blocked
  if (typeof doc.execCommand !== 'function' || !doc.body) return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  doc.body.appendChild(area);
  /** @type {{ focus?: (options?: { preventScroll?: boolean }) => void } | null} */
  const previous = document.activeElement;
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- legacy fallback when navigator.clipboard is absent or blocked
    return doc.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    previous?.focus?.({ preventScroll: true });
  }
}

async function copyLink(link, toast) {
  /** @type {Partial<Navigator>} */
  const nav = navigator;
  if (typeof nav.clipboard?.writeText === 'function') {
    try {
      await nav.clipboard.writeText(link);
      toast('Link copied');
      return;
    } catch {
      // Fall through to legacy copy or showing the link directly.
    }
  }
  toast(copyWithSelection(link) ? 'Link copied' : link);
}

function shareMessage(room) {
  return room.pass
    ? `Join my Empire game: ${room.name} (password ${room.pass})`
    : `Join my Empire game: ${room.name}`;
}

async function tryDeviceShare(room, link) {
  if (typeof navigator.share !== 'function') return false;
  try {
    await navigator.share({ title: 'Empire', text: shareMessage(room), url: link });
    return true;
  } catch (err) {
    return err?.name === 'AbortError' || err?.name === 'InvalidStateError';
  }
}

// Use device sharing when available, otherwise copy the current room link.
export function initializeSharing({ getRoom, roomLink, toast }) {
  document.querySelectorAll('.share-btn').forEach(btn => btn.addEventListener('click', async () => {
    const room = getRoom();
    if (!room.id) return;
    const link = roomLink();
    if (await tryDeviceShare(room, link)) return;
    await copyLink(link, toast);
  }));
}
