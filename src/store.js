// -----------------------------------------------------------------------------
// /data/state.json: what must survive a restart so that the 24-hour cap, a
// pause asked by Webex, a refused space and a refused token are not
// forgotten by a crash loop. No token, no id, no address, no text: dates,
// the last cap, a random salt and 8-bit salted fingerprints.
//
// An unreadable file (I/O error, not JSON, a directory, over 1 MB, a field
// of the wrong type) is not an empty one: it is read again every 10 s, one
// read at a time, and never overwritten before a read succeeded. Meanwhile
// the sender works on its fallback budget.
//
// persist(budgetMs) writes now and says whether the current state reached
// the disk in time: the sender calls it before a message leaves.
// -----------------------------------------------------------------------------

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DAILY_CAP, MAX_MARKS, PAUSE, STORE } from './constants.js';

const defaultTimers = { setTimeout, clearTimeout };

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const FP = /^[0-9a-f]{2}$/;

/**
 * Keeps the well-formed fields of a parsed file. A file that is not an
 * object, or whose `sends` is not a list of numbers, throws (unreadable): the
 * counter of the cap is never reset by a damaged file.
 */
export function sanitizeState(raw) {
  if (!isObject(raw)) {
    throw Object.assign(new Error('not an object'), { code: 'EBADSTATE' });
  }
  if (raw.sends !== undefined && (!Array.isArray(raw.sends) || !raw.sends.every(finite))) {
    throw Object.assign(new Error('bad sends'), { code: 'EBADSTATE' });
  }
  const salt =
    typeof raw.salt === 'string' && /^[0-9a-f]{32}$/.test(raw.salt) ? raw.salt : undefined;
  const sends = (raw.sends ?? []).slice(-2 * DAILY_CAP.max);
  const cap =
    Number.isInteger(raw.cap) && raw.cap >= DAILY_CAP.min && raw.cap <= DAILY_CAP.max
      ? raw.cap
      : undefined;
  const marks = [];
  for (const m of Array.isArray(raw.marks) ? raw.marks.slice(-MAX_MARKS) : []) {
    if (!isObject(m) || typeof m.fp !== 'string' || !FP.test(m.fp)) {
      continue;
    }
    const mark = { fp: m.fp };
    if (finite(m.refused)) {
      mark.refused = m.refused;
    }
    if (isObject(m.pause) && finite(m.pause.until) && finite(m.pause.step)) {
      mark.pause = { until: m.pause.until, step: Math.min(Math.max(m.pause.step, 0), PAUSE.max) };
    }
    if (mark.refused !== undefined || mark.pause) {
      marks.push(mark);
    }
  }
  const token =
    isObject(raw.token) && FP.test(raw.token.a ?? '') && FP.test(raw.token.b ?? '')
      ? { a: raw.token.a, b: raw.token.b }
      : undefined;
  return { salt, cap, sends, marks, token };
}

export class Store {
  constructor({ dir = '/data', timers = defaultTimers, logger, fs } = {}) {
    this.file = join(dir, STORE.file);
    this.dir = dir;
    this.timers = timers;
    this.logger = logger;
    this.fs = { mkdir, readFile, rename, writeFile, ...fs };
    this.loaded = false;
    this.reading = false;
    this.readTimer = undefined;
    this.saveTimer = undefined;
    this.writing = undefined;
    this.dirty = false;
    /** Bumped at each change; `written`: the last version that reached the disk. */
    this.version = 0;
    this.written = 0;
    this.stopped = false;
    this.warnedRead = false;
    this.warnedWrite = false;
    /** Set by the owner: called once with the state read. */
    this.onLoad = () => {};
    /** Set by the owner: the state to write. */
    this.snapshot = () => ({});
  }

  start() {
    this.stopped = false;
    this.read();
  }

  /** One read at a time; on failure another one 10 s later, until it works. */
  async read() {
    if (this.reading || this.loaded || this.stopped) {
      return;
    }
    this.reading = true;
    let state;
    try {
      const text = await this.fs.readFile(this.file, 'utf8');
      if (text.length > STORE.maxBytes) {
        throw Object.assign(new Error('too large'), { code: 'EFBIG' });
      }
      state = sanitizeState(JSON.parse(text));
    } catch (err) {
      if (err?.code === 'ENOENT') {
        state = sanitizeState({});
      } else if (!this.warnedRead) {
        this.warnedRead = true;
        this.logger?.warn(
          `/data/${STORE.file} unreadable (${err?.code ?? 'invalid JSON'}): kept as is, read again every ${STORE.retryMs / 1000} s; at most 2 messages per 24 h meanwhile`,
        );
      }
    } finally {
      this.reading = false;
    }
    if (this.stopped) {
      return;
    }
    if (!state) {
      this.timers.clearTimeout(this.readTimer);
      this.readTimer = this.timers.setTimeout(() => this.read(), STORE.retryMs);
      return;
    }
    if (!state.salt) {
      state.salt = randomBytes(16).toString('hex');
      this.dirty = true;
    }
    this.loaded = true;
    if (this.warnedRead) {
      this.logger?.info(`/data/${STORE.file} read again`);
    }
    this.onLoad(state);
    if (this.dirty) {
      this.scheduleSave();
    }
  }

  /** Groups the writes of the next second in one. */
  scheduleSave() {
    this.dirty = true;
    this.version += 1;
    if (!this.loaded || this.saveTimer || this.stopped) {
      return;
    }
    this.saveTimer = this.timers.setTimeout(() => {
      this.saveTimer = undefined;
      this.flush().catch(() => {});
    }, STORE.saveDelayMs);
  }

  /** Writes now (one write at a time, atomic rename); never before a read. */
  async flush() {
    if (!this.loaded) {
      return;
    }
    while (this.writing) {
      await this.writing;
    }
    if (!this.dirty) {
      return;
    }
    this.dirty = false;
    const version = this.version;
    const text = `${JSON.stringify(this.snapshot())}\n`;
    const tmp = `${this.file}.tmp`;
    this.writing = (async () => {
      try {
        await this.fs.mkdir(this.dir, { recursive: true });
        await this.fs.writeFile(tmp, text, { mode: 0o600 });
        await this.fs.rename(tmp, this.file);
        this.written = Math.max(this.written, version);
        if (this.warnedWrite) {
          this.warnedWrite = false;
          this.logger?.info(`/data/${STORE.file} written again`);
        }
      } catch (err) {
        this.dirty = true;
        if (!this.warnedWrite) {
          this.warnedWrite = true;
          this.logger?.warn(`/data/${STORE.file} not written (${err?.code ?? 'error'})`);
        }
      }
    })();
    try {
      await this.writing;
    } finally {
      this.writing = undefined;
    }
  }

  /** A promise that resolves `value` after `ms` on the store timers, and its cancel. */
  deadline(ms, value) {
    let handle;
    const promise = new Promise((resolve) => {
      handle = this.timers.setTimeout(() => resolve(value), ms);
    });
    return { promise, cancel: () => this.timers.clearTimeout(handle) };
  }

  /**
   * Writes the current state now. True only when a write that includes it
   * succeeded within `budgetMs`; false when /data is not read, slow or
   * failing (the caller then uses its fallback budget).
   */
  async persist(budgetMs) {
    if (!this.loaded || this.stopped || budgetMs <= 0) {
      return false;
    }
    this.dirty = true;
    this.version += 1;
    const wanted = this.version;
    const attempt = (async () => {
      try {
        await this.flush();
      } catch {
        return false;
      }
      return this.written >= wanted;
    })();
    const late = this.deadline(budgetMs, false);
    try {
      return await Promise.race([attempt, late.promise]);
    } finally {
      late.cancel();
    }
  }

  /** Clean stop: timers cleared, last state written, never waited for long. */
  async stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.readTimer);
    this.timers.clearTimeout(this.saveTimer);
    this.readTimer = undefined;
    this.saveTimer = undefined;
    const last = (async () => {
      // A write in flight may fail and leave the state dirty: wait for it first.
      while (this.writing) {
        await this.writing;
      }
      if (this.dirty) {
        await this.flush();
      }
    })().catch(() => {});
    const late = this.deadline(STORE.stopBudgetMs);
    try {
      await Promise.race([last, late.promise]);
    } finally {
      late.cancel();
    }
  }
}
