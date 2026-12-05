// -----------------------------------------------------------------------------
// Every limit of the integration in one place. The manifest repeats some of
// them (test/manifest.test.js checks they agree).
// -----------------------------------------------------------------------------

export const ACTIONS = Object.freeze({ TEST: 'test_bot', LIST: 'list_spaces' });
export const SCENE_ACTIONS = Object.freeze({ SEND: 'send_to_space' });

/** The spaces of the configuration: `<slot>_id` and `<slot>_name` keys. */
export const SPACE_SLOTS = Object.freeze(['space_1', 'space_2', 'space_3']);
export const MAX_SPACE_NAME_CHARS = 40;

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** Cap of the messages sent over the last 24 hours (sliding), whatever the target. */
export const DAILY_CAP = Object.freeze({ default: 50, min: 1, max: 500 });

/**
 * When the reservation of a message cannot be written to /data in time
 * (unreadable, slow, write failing), at most this many messages leave per
 * 24 h, counted in memory only.
 */
export const FALLBACK_BUDGET = 2;
/** Time given to /data to keep the reservation before the message leaves. */
export const SAVE_BUDGET_MS = 1_000;

/** One request at a time, two starts at least this far apart. */
export const MIN_GAP_MS = 500;

/** Gladys waits 5 s for the ack of a message: the answer is given before. */
export const MESSAGE_BUDGET_MS = 3_500;
/** Scene action and buttons: declared timeout 30 s in the manifest. */
export const ACTION_TIMEOUT_S = 30;
export const ACTION_BUDGET_MS = 20_000;
/** A request never lasts longer than this, whatever the budget. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** Below this remaining budget, a request is not started at all. */
export const MIN_REQUEST_MS = 1_000;
/** The identity read before the first message of a token: its own budget, at most this long. */
export const IDENTITY_BUDGET_MS = 8_000;
/** The buttons that read Webex (identity, spaces) are not run faster than this. */
export const BUTTON_GAP_MS = 5_000;

/** Webex refuses a text or markdown above 7439 bytes: the message stays under this. */
export const MAX_MESSAGE_BYTES = 7_000;
/** Gladys texts are 4096 characters at most; the scene field is cut there too. */
export const MAX_TEXT_CHARS = 4_096;
export const MAX_TITLE_CHARS = 200;
/** Answers read at most this far (an error body, the identity). */
export const MAX_RESPONSE_BYTES = 16_384;
/** The list of spaces (100 spaces of about 600 bytes each). */
export const MAX_LIST_BYTES = 262_144;
/** Spaces asked to Webex and shown under the button. */
export const MAX_SPACES_LISTED = 100;
export const MAX_SPACES_SHOWN = 25;

/** Pauses after a 429 or a 5xx: bounded, persisted, never a storm. */
export const PAUSE = Object.freeze({
  min: 60_000,
  max: 6 * HOUR,
  /** Without a readable Retry-After, the pause doubles from `min` up to this. */
  stepMax: HOUR,
});

/** A space or a person refused by Webex (403, 404) is not used again for 24 h. */
export const REFUSAL_MS = 24 * HOUR;
/** Marks (refusal, pause) of targets remembered in /data at most. */
export const MAX_MARKS = 64;

/** /data: read again on this timer while unreadable; writes grouped. */
export const STORE = Object.freeze({
  file: 'state.json',
  retryMs: 10_000,
  saveDelayMs: 1_000,
  /** A larger file is not read (unreadable, never taken as empty). */
  maxBytes: 1_048_576,
  /** stop() waits for the last write this long at most. */
  stopBudgetMs: 2_000,
});

/** getConfig() failing in `connected`: retried, spaced from 5 s to 60 s. */
export const CONFIG_RETRY = Object.freeze({ min: 5_000, max: 60_000 });

/** The Webex REST API (developer.webex.com). */
export const API_BASE = 'https://webexapis.com/v1';
