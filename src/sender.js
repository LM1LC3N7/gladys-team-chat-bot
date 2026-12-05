// -----------------------------------------------------------------------------
// Every request to Webex goes through here. The rules:
//   - a cap of messages over the last 24 hours (sliding), counted BEFORE the
//     message leaves: the reservation is written to /data first. When /data
//     is unreadable, slow (over 1 s) or failing, at most FALLBACK_BUDGET (2)
//     messages leave per 24 h, counted in memory;
//   - one request at a time: two starts at least 500 ms apart, none started
//     when its caller's budget is too short;
//   - per target (space or person): a pause after a 429, a 423, a 5xx or an
//     answer Webex does not document (Retry-After kept, 60 s to 6 h), a
//     refusal (403, 404) that keeps it unused for 24 h unless the test button
//     lifts it. One target in trouble never holds the others;
//   - the token: a 401 on the identity or on a message marks it refused;
//     nothing is sent with it until a new token or a successful test. Its
//     identity (GET /people/me, not counted) is read before the first message
//     and at each new token: the token of a person is refused too, in memory,
//     until another token is saved. An identity that cannot be read is not a
//     refusal (the message goes);
//   - never a second attempt of a request that may have been posted: there
//     is no retry at all.
// Decisions read the monotonic clock once; the wall clock only dates /data.
//
// Targets live in memory under their exact key; /data keeps their marks
// under an 8-bit salted fingerprint, taken back by a target the first time
// it is used after a restart only. The refused token is kept in memory
// exactly (a new value is always tried) and in /data as two 8-bit
// fingerprints under different labels (a new token matches both by chance
// 1 time in 65536).
// -----------------------------------------------------------------------------

import { createHmac, randomBytes } from 'node:crypto';
import { webexRequest } from './http.js';
import {
  DAILY_CAP,
  DAY,
  FALLBACK_BUDGET,
  MAX_MARKS,
  MIN_GAP_MS,
  MIN_REQUEST_MS,
  PAUSE,
  REFUSAL_MS,
  REQUEST_TIMEOUT_MS,
  SAVE_BUDGET_MS,
  IDENTITY_BUDGET_MS,
} from './constants.js';

const defaultTimers = { setTimeout, clearTimeout };

/** Answers of POST /messages that Webex documents as "not processed". */
const REFUSED_TARGET = new Set([403, 404]);
const REFUSED_MESSAGE = new Set([400, 405, 415]);

/**
 * Retry-After in ms: seconds, or an HTTP date read against the Date header of
 * the same answer (never against the local clock). Unreadable: undefined.
 */
export function retryAfterMs(headers = {}) {
  const value = String(headers['retry-after'] ?? '').trim();
  if (/^\d{1,9}$/.test(value)) {
    return Number(value) * 1000;
  }
  const at = Date.parse(value);
  const date = Date.parse(String(headers.date ?? ''));
  if (value && Number.isFinite(at) && Number.isFinite(date)) {
    return Math.max(0, at - date);
  }
  return undefined;
}

const clampPause = (ms) => Math.min(PAUSE.max, Math.max(PAUSE.min, ms));
const nextStep = (step) => (step >= PAUSE.min ? Math.min(step * 2, PAUSE.stepMax) : PAUSE.min);

export class Sender {
  constructor({
    store,
    request = webexRequest,
    monotonic = () => performance.now(),
    wallNow = Date.now,
    timers = defaultTimers,
  } = {}) {
    this.store = store;
    this.request = request;
    this.monotonic = monotonic;
    this.wallNow = wallNow;
    this.timers = timers;
    this.dailyCap = DAILY_CAP.default;
    /** False until the configuration gave the cap: the one kept in /data is used. */
    this.capFromConfig = false;
    /** { mono, wall, fallback } of each message that left, or is about to. */
    this.sends = [];
    this.lastStart = -Infinity;
    /** When the last request really started (lastStart is its reserved slot). */
    this.lastActual = -Infinity;
    /** Never written anywhere: keys the log references. */
    this.runtimeKey = randomBytes(32);
    /** key -> state of one target (see target()). */
    this.targets = new Map();
    /** Marks read from /data not taken back by a target yet. */
    this.marks = [];
    this.salt = undefined;
    this.token = undefined;
    /** The token refused in this run, kept in memory only. */
    this.refusedToken = undefined;
    /** Fingerprints of the refused token read from /data (or written to it). */
    this.tokenMarks = undefined;
    /** The token whose identity was read (or given up on), and the one found to be a person's. */
    this.identityOf = undefined;
    this.personToken = undefined;
    /** The identity read in flight: { token, promise }. */
    this.verifying = undefined;
    this.stopped = false;
    this.sleeps = new Set();
    /** Called after /data was read (the app refreshes its status). */
    this.onLoad = () => {};
    if (store) {
      store.onLoad = (state) => this.load(state);
      store.snapshot = () => this.snapshot();
    }
  }

  setCap(cap) {
    this.dailyCap = cap;
    this.capFromConfig = true;
    this.save();
  }

  // --- Token ------------------------------------------------------------------

  tokenFingerprints(token) {
    const fp = (label) =>
      createHmac('sha256', this.salt).update(`${label}:${token}`).digest('hex').slice(0, 2);
    return { a: fp('token-a'), b: fp('token-b') };
  }

  /** The token of the configuration (undefined when not usable). */
  setToken(token) {
    if (token !== this.token) {
      // A new token: its identity is read again, whatever was learnt before.
      this.identityOf = undefined;
      this.personToken = undefined;
    }
    this.token = token;
    if (this.refusedToken !== undefined && token !== this.refusedToken) {
      // Another value than the one refused in this run: always tried.
      this.refusedToken = undefined;
      this.tokenMarks = undefined;
      this.save();
    }
    this.dropStaleTokenMarks();
  }

  /**
   * The marks read from /data belong to the token refused before the restart.
   * Another token (not matching both fingerprints) is tried and the marks are
   * forgotten: going back to the first one later is tried again, not refused
   * without a request.
   */
  dropStaleTokenMarks() {
    if (
      this.refusedToken === undefined &&
      this.tokenMarks &&
      this.salt &&
      this.token !== undefined &&
      !this.matchesMarks(this.token)
    ) {
      this.tokenMarks = undefined;
      this.save();
    }
  }

  matchesMarks(token) {
    const fp = this.tokenFingerprints(token);
    return fp.a === this.tokenMarks.a && fp.b === this.tokenMarks.b;
  }

  isPersonToken() {
    return this.token !== undefined && this.personToken === this.token;
  }

  /** What the identity of `token` says; ignored when the configuration moved on. */
  noteIdentity(token, type) {
    if (token === undefined || token !== this.token) {
      return;
    }
    this.identityOf = token;
    this.personToken = type === 'bot' ? undefined : token;
  }

  /**
   * Reads GET /people/me once for the current token (not counted in the cap).
   * Resolves { ok: true } when the identity is known or given up on (403,
   * unreadable answer: not a refusal), { ok: false } when it could not be
   * tried in time (busy, stopped); a 401 refuses the token.
   */
  verifyIdentity(budgetMs) {
    const token = this.token;
    if (token === undefined || this.identityOf === token) {
      return Promise.resolve({ ok: true });
    }
    if (this.verifying?.token === token) {
      return this.verifying.promise;
    }
    const promise = (async () => {
      const answer = await this.read('/people/me', { budgetMs });
      if (answer.phase === 'not_sent' && ['busy', 'stopped'].includes(answer.code)) {
        return { ok: false };
      }
      if (token === this.token && answer.phase === 'answered') {
        const json = !answer.truncated && answer.status < 300 ? answer.json : undefined;
        if (answer.status === 401) {
          this.markTokenRefused(token);
        } else if (json && typeof json === 'object') {
          this.noteIdentity(token, json.type);
        } else if (answer.status < 500) {
          // 403, unreadable body: not a refusal of the token, not read again.
          this.noteIdentity(token, 'bot');
        }
        // A 5xx or no answer: the message goes, the identity is read at the next one.
      }
      return { ok: true };
    })().finally(() => {
      if (this.verifying?.promise === promise) {
        this.verifying = undefined;
      }
    });
    this.verifying = { token, promise };
    return promise;
  }

  isTokenRefused() {
    if (this.token === undefined) {
      return false;
    }
    if (this.refusedToken !== undefined) {
      return this.token === this.refusedToken;
    }
    if (!this.tokenMarks || !this.salt) {
      return false;
    }
    return this.matchesMarks(this.token);
  }

  markTokenRefused(token) {
    this.refusedToken = token;
    this.tokenMarks = this.salt ? this.tokenFingerprints(token) : undefined;
    this.save();
  }

  clearTokenRefusal() {
    if (this.refusedToken !== undefined || this.tokenMarks) {
      this.refusedToken = undefined;
      this.tokenMarks = undefined;
      this.save();
    }
  }

  // --- /data ------------------------------------------------------------------

  load(state) {
    const now = this.monotonic();
    const wall = this.wallNow();
    this.salt = state.salt;
    if (!this.capFromConfig && state.cap !== undefined) {
      this.dailyCap = state.cap;
    }
    for (const at of state.sends) {
      const age = wall - at;
      if (age < DAY) {
        // A date in the future (clock set back) counts as a message sent now:
        // the count never goes down because of it.
        const kept = Math.max(0, age);
        this.sends.push({ mono: now - kept, wall: wall - kept, fallback: false });
      }
    }
    this.sends.sort((a, b) => a.mono - b.mono);
    this.marks = state.marks.filter((m) => this.markAlive(m, wall));
    if (this.refusedToken !== undefined) {
      // Refused during this run before the read: keep it, with fingerprints.
      this.tokenMarks = this.tokenFingerprints(this.refusedToken);
    } else {
      this.tokenMarks = state.token;
      this.dropStaleTokenMarks();
    }
    for (const target of this.targets.values()) {
      this.adopt(target, now, wall);
    }
    this.save();
    this.onLoad();
  }

  markAlive(mark, wall) {
    const refused =
      mark.refused !== undefined && wall - mark.refused >= 0 && wall - mark.refused < REFUSAL_MS;
    const paused = mark.pause !== undefined && mark.pause.until > wall;
    return refused || paused;
  }

  snapshot() {
    const now = this.monotonic();
    const wall = this.wallNow();
    const marks = [...this.marks.filter((m) => this.markAlive(m, wall))];
    for (const target of this.targets.values()) {
      if (!target.fp) {
        continue;
      }
      const mark = { fp: target.fp };
      if (this.isRefused(target, now)) {
        mark.refused = target.refusedWall;
      }
      if (this.pausedFor(target, now) > 0) {
        mark.pause = { until: target.pauseWall, step: target.step };
      }
      if (mark.refused !== undefined || mark.pause) {
        marks.push(mark);
      }
    }
    return {
      salt: this.salt,
      cap: this.dailyCap,
      sends: this.window(now).map((s) => s.wall),
      marks: marks.slice(-MAX_MARKS),
      ...(this.tokenMarks ? { token: this.tokenMarks } : {}),
    };
  }

  save() {
    this.store?.scheduleSave();
  }

  // --- Targets ------------------------------------------------------------------

  /** 8-bit salted fingerprint, the only trace of a target in /data. */
  fingerprint(key) {
    return createHmac('sha256', this.salt).update(key).digest('hex').slice(0, 2);
  }

  /** A short reference for the logs, different at every start, never the id. */
  ref(key) {
    return createHmac('sha256', this.runtimeKey).update(key).digest('hex').slice(0, 4);
  }

  /** The state of one target, created at its first use in this run. */
  target(key, { fresh = false } = {}) {
    let target = this.targets.get(key);
    if (!target) {
      target = {
        key,
        fp: undefined,
        adopted: fresh,
        pauseUntil: -Infinity,
        pauseWall: 0,
        step: 0,
        refusedAt: undefined,
        refusedWall: 0,
      };
      this.targets.set(key, target);
      this.adopt(target, this.monotonic(), this.wallNow());
    }
    return target;
  }

  /** A space configured during this run: never inherits a mark of /data. */
  markFresh(key) {
    this.target(key, { fresh: true });
  }

  /** First use after a restart: takes the marks of its fingerprint back. */
  adopt(target, now, wall) {
    if (!this.salt) {
      return;
    }
    target.fp ??= this.fingerprint(target.key);
    if (target.adopted) {
      return;
    }
    target.adopted = true;
    const mine = this.marks.filter((m) => m.fp === target.fp);
    this.marks = this.marks.filter((m) => m.fp !== target.fp);
    for (const mark of mine) {
      const age = mark.refused === undefined ? -1 : wall - mark.refused;
      if (age >= 0 && age < REFUSAL_MS) {
        target.refusedAt = now - age;
        target.refusedWall = mark.refused;
      }
      if (mark.pause) {
        const left = Math.min(mark.pause.until - wall, PAUSE.max);
        if (left > 0 && now + left > target.pauseUntil) {
          target.pauseUntil = now + left;
          target.pauseWall = wall + left;
        }
        target.step = Math.max(target.step, mark.pause.step);
      }
    }
  }

  isRefused(target, now) {
    return target.refusedAt !== undefined && now - target.refusedAt < REFUSAL_MS;
  }

  markRefused(target, now) {
    target.refusedAt = now;
    target.refusedWall = this.wallNow();
    this.save();
  }

  clearRefusal(target) {
    if (target.refusedAt !== undefined) {
      target.refusedAt = undefined;
      this.save();
    }
  }

  /** A click on the test button: every refused target may be tried again, once. */
  liftRefusals() {
    let lifted = 0;
    for (const target of this.targets.values()) {
      if (target.refusedAt !== undefined) {
        target.refusedAt = undefined;
        lifted += 1;
      }
    }
    const before = this.marks.filter((m) => m.refused !== undefined).length;
    this.marks = this.marks.filter((m) => m.pause).map((m) => ({ fp: m.fp, pause: m.pause }));
    lifted += before;
    if (lifted > 0) {
      this.save();
    }
    return lifted;
  }

  pausedFor(target, now) {
    return now < target.pauseUntil ? target.pauseUntil - now : 0;
  }

  pause(target, ms, now) {
    const length = clampPause(ms);
    if (now + length > target.pauseUntil) {
      target.pauseUntil = now + length;
      target.pauseWall = this.wallNow() + length;
    }
    this.save();
    return length;
  }

  /** For the status: the state of the given keys, and how many persons are held. */
  summary(spaceKeys = []) {
    const now = this.monotonic();
    const spaces = spaceKeys.map((key) => {
      const target = key ? this.target(key) : undefined;
      return target
        ? { pausedMs: this.pausedFor(target, now), refused: this.isRefused(target, now) }
        : { pausedMs: 0, refused: false };
    });
    const persons = { refused: 0, paused: 0 };
    for (const target of this.targets.values()) {
      if (target.key.startsWith('email:')) {
        persons.refused += this.isRefused(target, now) ? 1 : 0;
        persons.paused += this.pausedFor(target, now) > 0 ? 1 : 0;
      }
    }
    return { spaces, persons, used: this.window(now).length, fallback: !this.store?.loaded };
  }

  // --- Cap ----------------------------------------------------------------------

  /** Messages counted in the last 24 hours at `now`, oldest first. */
  window(now) {
    this.sends = this.sends.filter((s) => now - s.mono < DAY);
    return this.sends;
  }

  sleep(ms) {
    return new Promise((resolve) => {
      if (ms <= 0) {
        resolve();
        return;
      }
      const entry = { resolve };
      entry.handle = this.timers.setTimeout(() => {
        this.sleeps.delete(entry);
        resolve();
      }, ms);
      this.sleeps.add(entry);
    });
  }

  stop() {
    this.stopped = true;
    for (const entry of this.sleeps) {
      this.timers.clearTimeout(entry.handle);
      entry.resolve();
    }
    this.sleeps.clear();
  }

  // --- Reading (buttons) --------------------------------------------------------

  /**
   * A GET for a button (identity, spaces): one request, spaced like the
   * others, never counted in the cap. What a 401 means is decided by the
   * caller (only the identity route may refuse the token).
   */
  async read(path, { budgetMs, maxBytes }) {
    const token = this.token;
    const now = this.monotonic();
    const deadline = now + budgetMs;
    if (this.stopped || token === undefined) {
      return { phase: 'not_sent', code: 'stopped' };
    }
    const start = Math.max(now, this.lastStart + MIN_GAP_MS);
    if (start + MIN_REQUEST_MS > deadline) {
      return { phase: 'not_sent', code: 'busy' };
    }
    this.lastStart = start;
    const at = await this.waitSlot(start, now);
    if (this.stopped) {
      return { phase: 'not_sent', code: 'stopped' };
    }
    const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, deadline - at);
    if (timeoutMs < MIN_REQUEST_MS) {
      return { phase: 'not_sent', code: 'busy' };
    }
    this.lastActual = at;
    return { ...(await this.request('GET', path, { token, timeoutMs, maxBytes })), token };
  }

  /** Waits for the reserved slot; a timer may fire early, a request may start late. */
  async waitSlot(start, now) {
    let at = now;
    for (;;) {
      const due = Math.max(start, this.lastActual + MIN_GAP_MS);
      if (at >= due || this.stopped) {
        return at;
      }
      await this.sleep(due - at);
      at = this.monotonic();
    }
  }

  // --- Sending ------------------------------------------------------------------

  /**
   * Posts `message` (the JSON body of POST /messages, with its roomId or
   * toPersonEmail) to the target `key` within `budgetMs`. Resolves, never rejects:
   *   { result: 'accepted', status }
   *   { result: 'not_sent', reason: token_refused|person_token|refused|paused|cap|storage|busy|stopped|<network code>, waitMs? }
   *   { result: 'rejected', reason: token_refused|refused|bad_request, status }
   *   { result: 'unconfirmed', reason: throttled|server_error|unexpected|<network code, no answer>, status?, pauseMs }
   * `bypassRefusal`: the test button may try a refused target again.
   */
  async send(key, message, { budgetMs, bypassRefusal = false }) {
    const target = this.target(key);
    const token = this.token;
    const begun = this.monotonic();
    const deadline = begun + budgetMs;
    if (this.stopped) {
      return { result: 'not_sent', reason: 'stopped' };
    }
    if (token === undefined || this.isTokenRefused()) {
      return { result: 'not_sent', reason: 'token_refused' };
    }
    if (this.identityOf !== token) {
      // The identity comes first: the token of a person never posts.
      const limit = budgetMs - MIN_REQUEST_MS;
      const read = await Promise.race([
        this.verifyIdentity(Math.min(IDENTITY_BUDGET_MS, Math.floor(budgetMs / 2))),
        this.sleep(limit).then(() => ({ ok: false })),
      ]);
      if (this.stopped) {
        return { result: 'not_sent', reason: 'stopped' };
      }
      if (this.token !== token || this.isTokenRefused()) {
        return { result: 'not_sent', reason: 'token_refused' };
      }
      if (!read.ok && this.identityOf !== token) {
        return { result: 'not_sent', reason: 'busy' };
      }
    }
    if (this.isPersonToken()) {
      return { result: 'not_sent', reason: 'person_token' };
    }
    const now = this.monotonic();
    if (!bypassRefusal && this.isRefused(target, now)) {
      return { result: 'not_sent', reason: 'refused' };
    }
    const paused = this.pausedFor(target, now);
    if (paused > 0) {
      return { result: 'not_sent', reason: 'paused', waitMs: paused };
    }
    const recent = this.window(now);
    if (recent.length >= this.dailyCap) {
      return { result: 'not_sent', reason: 'cap', waitMs: recent[0].mono + DAY - now };
    }
    const start = Math.max(now, this.lastStart + MIN_GAP_MS);
    if (start + MIN_REQUEST_MS > deadline) {
      return { result: 'not_sent', reason: 'busy' };
    }
    // The slot and the cap entry are reserved before any wait, so concurrent
    // messages never pass the cap together.
    this.lastStart = start;
    const entry = { mono: start, wall: this.wallNow() + (start - now), fallback: false };
    this.sends.push(entry);
    const unreserve = () => {
      this.sends = this.sends.filter((s) => s !== entry);
      this.save();
    };
    // The reservation reaches /data before the message leaves; otherwise the
    // message uses the fallback budget (counted in memory).
    const saveBudget = Math.min(SAVE_BUDGET_MS, deadline - now - MIN_REQUEST_MS);
    const kept = this.store ? await this.store.persist(saveBudget) : false;
    if (!kept) {
      const used = this.window(this.monotonic()).filter((s) => s.fallback).length;
      if (used >= FALLBACK_BUDGET) {
        unreserve();
        return { result: 'not_sent', reason: 'storage' };
      }
      entry.fallback = true;
    }
    const at = await this.waitSlot(start, this.monotonic());
    if (this.stopped) {
      unreserve();
      return { result: 'not_sent', reason: 'stopped' };
    }
    // A 401, a 429 or a refusal may have come while waiting.
    if (this.token !== token || this.isTokenRefused()) {
      unreserve();
      return { result: 'not_sent', reason: 'token_refused' };
    }
    if (this.isPersonToken()) {
      unreserve();
      return { result: 'not_sent', reason: 'person_token' };
    }
    if (!bypassRefusal && this.isRefused(target, at)) {
      unreserve();
      return { result: 'not_sent', reason: 'refused' };
    }
    const pausedNow = this.pausedFor(target, at);
    if (pausedNow > 0) {
      unreserve();
      return { result: 'not_sent', reason: 'paused', waitMs: pausedNow };
    }
    const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, deadline - at);
    if (timeoutMs < MIN_REQUEST_MS) {
      unreserve();
      return { result: 'not_sent', reason: 'busy' };
    }
    this.lastActual = at;
    const answer = await this.request('POST', '/messages', { token, body: message, timeoutMs });
    const done = this.monotonic();
    if (answer.phase === 'not_sent') {
      unreserve();
      return { result: 'not_sent', reason: answer.code };
    }
    if (answer.phase !== 'answered') {
      // The body left, no answer came: it may have been posted. Counted,
      // never sent again, and the target rests like after a 5xx.
      const pauseMs = this.pause(target, (target.step = nextStep(target.step)), done);
      return { result: 'unconfirmed', reason: answer.code, pauseMs };
    }
    const { status, trackingId } = answer;
    if (status >= 200 && status < 300) {
      target.step = 0;
      this.clearRefusal(target);
      return { result: 'accepted', status };
    }
    if (status === 401) {
      this.markTokenRefused(token);
      return { result: 'rejected', reason: 'token_refused', status, trackingId };
    }
    if (REFUSED_TARGET.has(status)) {
      this.markRefused(target, done);
      return { result: 'rejected', reason: 'refused', status, trackingId };
    }
    if (REFUSED_MESSAGE.has(status)) {
      return { result: 'rejected', reason: 'bad_request', status, trackingId };
    }
    // 429, 423, 5xx and anything Webex does not document as "not processed":
    // it may have been posted. Counted, paused, never sent again.
    const asked = retryAfterMs(answer.headers);
    if (asked === undefined) {
      target.step = nextStep(target.step);
    }
    const pauseMs = this.pause(target, asked ?? target.step, done);
    const reason = status === 429 ? 'throttled' : status >= 500 ? 'server_error' : 'unexpected';
    return { result: 'unconfirmed', reason, status, pauseMs, trackingId };
  }
}
