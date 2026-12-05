// -----------------------------------------------------------------------------
// Configuration checks. The bot token is a secret: never logged, never shown
// in the status, never written to /data. The space ids and the e-mail
// addresses of the users are not logged either (logs say "space 1" or a
// short reference that changes at every start).
// -----------------------------------------------------------------------------

import { DAILY_CAP, MAX_SPACE_NAME_CHARS, SPACE_SLOTS } from './constants.js';

/** Mirrors the defaults of the manifest (the secret has none). */
export const DEFAULT_CONFIG = Object.freeze({ max_messages_per_day: DAILY_CAP.default });

/** Strict integer from a number or a numeric string; anything else: undefined. */
export function toInteger(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : undefined;
  }
  if (typeof value === 'string' && /^\s*\d{1,6}\s*$/.test(value)) {
    return Number(value.trim());
  }
  return undefined;
}

/**
 * A bot token: { ok: true, token } or { ok: false, reason } (empty, invalid).
 * A pasted "Bearer " prefix is dropped; CR, LF, spaces and any character a
 * Webex token does not have are refused (it goes in a header).
 */
export function parseToken(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, reason: 'empty' };
  }
  const token = value.trim().replace(/^Bearer\s+/i, '');
  if (!/^[A-Za-z0-9_-]{20,512}$/.test(token)) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, token };
}

/** The Webex resource type inside an id ("ciscospark://us/ROOM/<uuid>"), when readable. */
export function idType(id) {
  let decoded;
  try {
    decoded = Buffer.from(id, 'base64url').toString('latin1');
  } catch {
    return undefined;
  }
  return /^ciscospark:\/\/[a-z0-9-]{1,20}\/([A-Z_]{2,30})\/[0-9a-fA-F-]{8,64}$/.exec(decoded)?.[1];
}

/**
 * A space (room) id: { ok: true, id } or { ok: false, reason } where reason
 * is empty, invalid, or not_room (the id of a person, a message, a team...).
 */
export function parseRoomId(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, reason: 'empty' };
  }
  const id = value.trim();
  if (!/^[A-Za-z0-9_=-]{16,256}$/.test(id)) {
    return { ok: false, reason: 'invalid' };
  }
  const type = idType(id.replace(/=+$/, ''));
  if (type !== undefined && type !== 'ROOM') {
    return { ok: false, reason: 'not_room' };
  }
  return { ok: true, id };
}

/** The Webex e-mail of a Gladys user ("My account"): lower-cased, or undefined. */
export function parseEmail(value) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const email = value.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[^\s@<>"'(),;:\\[\]]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}$/.test(email)
  ) {
    return undefined;
  }
  return email;
}

/** Space name for the status and the logs: one line, bounded, never the id. */
export function cleanName(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const text = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toWellFormed();
  const chars = Array.from(text);
  return chars.length <= MAX_SPACE_NAME_CHARS
    ? text
    : `${chars.slice(0, MAX_SPACE_NAME_CHARS - 1).join('')}…`;
}

export function normalizeConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const cap = toInteger(config.max_messages_per_day);
  return {
    token: parseToken(config.bot_token),
    spaces: SPACE_SLOTS.map((slot, index) => ({
      slot,
      number: index + 1,
      name: cleanName(config[`${slot}_name`]),
      room: parseRoomId(config[`${slot}_id`]),
    })),
    dailyCap:
      cap === undefined ? DAILY_CAP.default : Math.min(DAILY_CAP.max, Math.max(DAILY_CAP.min, cap)),
  };
}
