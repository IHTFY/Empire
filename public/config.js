// Client limits and playback timing. Keep validation limits aligned with database.rules.json,
// and MAX_PLAYERS with functions/room-lifecycle.js, which enforces it.
export const MAX_PLAYERS = 30;
export const ROOM_FULL = `This room is full. It holds ${MAX_PLAYERS} players, bots included.`;
export const OFFLINE_KICK_MS = 10 * 60 * 1000;
export const AWAY_AFTER_MS = 2 * 60 * 1000;
export const COUNTDOWN_MS = 1000;
export const NAME_MS = 2500;
