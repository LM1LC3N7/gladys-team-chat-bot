// Shared pieces of the tests: a test token and space ids built at run time
// (never a real-looking secret in the sources), an in-memory /data, a fake
// Webex API, a logger keeping its lines, and an app wired to the SDK fake
// Gladys on a test clock.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ChatBotApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { testClock, settle } from './kit/index.mjs';

/** A token of the right characters, assembled here: no secret format in the sources. */
export const TOKEN = ['test', 'bot', 'token', 'value', 'a1b2c3d4e5'].join('-');
export const TOKEN_2 = ['other', 'bot', 'token', 'value', 'f6g7h8i9j0'].join('-');

/** A Webex-like id: base64url of "ciscospark://us/<TYPE>/<uuid>". */
export const webexId = (type, n = 1) =>
  Buffer.from(`ciscospark://us/${type}/0000000${n}-aaaa-bbbb-cccc-0123456789ab`, 'latin1').toString(
    'base64url',
  );
export const ROOM_1 = webexId('ROOM', 1);
export const ROOM_2 = webexId('ROOM', 2);
export const EMAIL = 'louis@example.org';

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(`${level} ${args.map((a) => a?.message ?? String(a)).join(' ')}`);
  return {
    lines,
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
  };
}

/**
 * An in-memory /data: `files` (path -> text), `failRead`/`failWrite` (an
 * error code), `hangWrite` (writes wait until `release()`).
 */
export function memFs() {
  const fs = {
    files: new Map(),
    failRead: undefined,
    failWrite: undefined,
    hangWrite: false,
    writes: 0,
    waiting: [],
    release() {
      for (const resolve of fs.waiting.splice(0)) {
        resolve();
      }
    },
    readFile: async (path) => {
      if (fs.failRead) {
        throw Object.assign(new Error(fs.failRead), { code: fs.failRead });
      }
      if (!fs.files.has(path)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return fs.files.get(path);
    },
    mkdir: async () => {},
    writeFile: async (path, text) => {
      if (fs.hangWrite) {
        await new Promise((resolve) => fs.waiting.push(resolve));
      }
      if (fs.failWrite) {
        throw Object.assign(new Error(fs.failWrite), { code: fs.failWrite });
      }
      fs.writes += 1;
      fs.files.set(path, text);
    },
    rename: async (from, to) => {
      fs.files.set(to, fs.files.get(from));
      fs.files.delete(from);
    },
    state() {
      const text = fs.files.get('/data/state.json');
      return text === undefined ? undefined : JSON.parse(text);
    },
  };
  return fs;
}

const answered = (status, json, headers = {}) => ({
  phase: 'answered',
  status,
  headers,
  json,
  truncated: false,
});
export const OK = answered(200, { id: 'msg' });
export const reply = answered;
export const BOT_ME = answered(200, { id: 'me', displayName: 'Gladys bot', type: 'bot' });

/**
 * A fake webexRequest: records { method, path, token, body, timeoutMs, at }
 * and answers with `routes[method + ' ' + path]` (an answer or a function of
 * the call), POST /messages -> 200 by default. `delayMs` on the clock.
 */
export function fakeWebex(clock, routes = {}) {
  const fake = {
    calls: [],
    routes: { 'POST /messages': OK, 'GET /people/me': BOT_ME, ...routes },
    delayMs: 0,
    /** Called when a request starts (before its answer): the test can look at /data. */
    onStart: undefined,
    request: async (method, path, { token, body, timeoutMs }) => {
      const call = { method, path, token, body, timeoutMs, at: clock.monotonic() };
      fake.calls.push(call);
      fake.onStart?.(call);
      if (fake.delayMs > 0) {
        await new Promise((resolve) => clock.timers.setTimeout(resolve, fake.delayMs));
      }
      const route = fake.routes[`${method} ${path.split('?')[0]}`];
      if (route === undefined) {
        return answered(404, { message: 'no route' });
      }
      return typeof route === 'function' ? route(call) : route;
    },
    posts: () => fake.calls.filter((c) => c.method === 'POST'),
  };
  return fake;
}

export async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gladys-team-chat-bot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export const CONFIG = Object.freeze({
  bot_token: TOKEN,
  space_1_id: ROOM_1,
  space_1_name: 'Alerts',
});

/** An app on the fake Gladys, a test clock and an in-memory /data. */
export async function setup(
  t,
  { config = CONFIG, fs = memFs(), clock = testClock(), connect = true } = {},
) {
  const logger = memoryLogger();
  const webex = fakeWebex(clock);
  const gladys = createFakeGladys({ config });
  const app = new ChatBotApp({
    gladys,
    logger,
    timers: clock.timers,
    monotonic: clock.monotonic,
    wallNow: clock.now,
    request: webex.request,
    dataDir: '/data',
    fs,
  });
  registerHandlers(gladys, app, logger);
  app.init();
  t.after(async () => {
    fs.release();
    fs.hangWrite = false;
    await drive(clock, app.stop(), { max: 10_000 });
  });
  await settle();
  if (connect) {
    await gladys.connect();
    await settle();
  }
  return { clock, logger, webex, gladys, app, fs };
}

/** Advances the clock while `promise` is pending, by `step` ms, at most `max`. */
export async function drive(clock, promise, { step = 50, max = 60_000 } = {}) {
  let done = false;
  const result = promise.finally(() => {
    done = true;
  });
  for (let spent = 0; !done && spent < max; spent += step) {
    await clock.advance(step);
  }
  if (!done) {
    // Never wait without end: a promise still pending is a failure.
    result.catch(() => {});
    throw new Error(`still pending after ${max} ms of test clock`);
  }
  return result;
}

/** Waits (real time, bounded) until `predicate()` is true; throws otherwise. */
export async function until(predicate, { timeoutMs = 5_000, what = 'condition' } = {}) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
