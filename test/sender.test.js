// The sender: the 24-hour cap counted and written to /data before a message
// leaves, the fallback budget of 2 when /data cannot keep it, the outcomes of
// Webex (never a second attempt), pauses and refusals per target, the token.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sender, retryAfterMs } from '../src/sender.js';
import { Store } from '../src/store.js';
import { DAY, FALLBACK_BUDGET, MIN_GAP_MS, PAUSE, REFUSAL_MS } from '../src/constants.js';
import { settle, testClock } from './kit/index.mjs';
import {
  ROOM_1,
  ROOM_2,
  TOKEN,
  TOKEN_2,
  drive,
  fakeWebex,
  memFs,
  memoryLogger,
  reply,
} from './helpers.js';

const A = `room:${ROOM_1}`;
const B = `room:${ROOM_2}`;
const body = (room = ROOM_1) => ({ roomId: room, markdown: 'x' });

/** A sender on an in-memory /data, read, with a token. */
async function make(t, { fs = memFs(), clock = testClock(), load = true, cap } = {}) {
  const store = new Store({ dir: '/data', timers: clock.timers, logger: memoryLogger(), fs });
  const webex = fakeWebex(clock);
  const sender = new Sender({
    store,
    request: webex.request,
    monotonic: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
  });
  sender.setToken(TOKEN);
  if (cap) {
    sender.setCap(cap);
  }
  t.after(async () => {
    fs.release();
    fs.hangWrite = false;
    sender.stop();
    await drive(clock, store.stop(), { max: 10_000 });
  });
  if (load) {
    store.start();
    await settle();
    assert.equal(store.loaded, load);
  }
  return { clock, store, sender, webex, fs };
}

const send = (ctx, key = A, room = ROOM_1, opts = {}) =>
  drive(ctx.clock, ctx.sender.send(key, body(room), { budgetMs: 20_000, ...opts }));

test('the reservation is in /data before the message leaves', async (t) => {
  const ctx = await make(t);
  let seen;
  ctx.webex.onStart = () => {
    seen = ctx.fs.state()?.sends.length;
  };
  const outcome = await send(ctx);
  assert.equal(outcome.result, 'accepted');
  assert.equal(seen, 1, 'written before the request started');
  assert.equal(ctx.webex.calls[0].token, TOKEN);
  assert.deepEqual(ctx.webex.calls[0].body, body());
});

test('the cap of 24 hours: counted before sending, sliding, concurrent messages never pass it', async (t) => {
  const ctx = await make(t, { cap: 3 });
  const outcomes = await drive(
    ctx.clock,
    Promise.all(Array.from({ length: 5 }, () => ctx.sender.send(A, body(), { budgetMs: 20_000 }))),
  );
  assert.deepEqual(
    outcomes.map((o) => o.result),
    ['accepted', 'accepted', 'accepted', 'not_sent', 'not_sent'],
  );
  assert.equal(outcomes[3].reason, 'cap');
  assert.equal(ctx.webex.posts().length, 3);
  await ctx.clock.advance(DAY - 10_000);
  assert.equal((await send(ctx)).reason, 'cap', 'still within 24 h');
  await ctx.clock.advance(15_000);
  assert.equal((await send(ctx)).result, 'accepted', 'the oldest left the window');
});

test('requests start 500 ms apart at least', async (t) => {
  const ctx = await make(t);
  await drive(
    ctx.clock,
    Promise.all([1, 2, 3].map(() => ctx.sender.send(A, body(), { budgetMs: 20_000 }))),
  );
  const at = ctx.webex.calls.map((c) => c.at);
  for (let i = 1; i < at.length; i += 1) {
    assert.ok(at[i] - at[i - 1] >= MIN_GAP_MS, `gap ${at[i] - at[i - 1]}`);
  }
});

test('/data unreadable: at most 2 messages per 24 h, counted in memory', async (t) => {
  const fs = memFs();
  fs.failRead = 'EIO';
  const ctx = await make(t, { fs, load: false });
  ctx.store.start();
  await settle();
  assert.equal(ctx.store.loaded, false);
  const outcomes = [];
  for (let i = 0; i < FALLBACK_BUDGET + 2; i += 1) {
    outcomes.push(await send(ctx));
  }
  assert.deepEqual(
    outcomes.map((o) => o.reason ?? o.result),
    ['accepted', 'accepted', 'storage', 'storage'],
  );
  assert.equal(ctx.webex.posts().length, FALLBACK_BUDGET);
  assert.equal(fs.writes, 0, 'never overwritten before a read');
});

test('a write failing or slower than 1 s: fallback budget, then refused', async (t) => {
  for (const mode of ['fail', 'hang']) {
    await t.test(mode, async (t) => {
      const ctx = await make(t);
      if (mode === 'fail') {
        ctx.fs.failWrite = 'ENOSPC';
      } else {
        ctx.fs.hangWrite = true;
      }
      assert.equal((await send(ctx)).result, 'accepted');
      assert.equal((await send(ctx)).result, 'accepted');
      const third = await send(ctx);
      assert.equal(third.reason, 'storage');
      assert.equal(ctx.webex.posts().length, 2);
      // /data works again: the persisted messages go on (the 2 stay counted).
      ctx.fs.failWrite = undefined;
      ctx.fs.hangWrite = false;
      ctx.fs.release();
      assert.equal((await send(ctx)).result, 'accepted');
      assert.equal(ctx.sender.window(ctx.clock.monotonic()).length, 3);
    });
  }
});

test('/data damaged is never an empty counter: fallback until it is read', async (t) => {
  for (const text of ['{"sends": [1, 2', '{"sends": "many"}', '[]', '{"sends": [null]}']) {
    const fs = memFs();
    fs.files.set('/data/state.json', text);
    const ctx = await make(t, { fs, load: false });
    ctx.store.start();
    await settle();
    assert.equal(ctx.store.loaded, false, text);
    await send(ctx);
    await send(ctx);
    assert.equal((await send(ctx)).reason, 'storage', text);
  }
});

test('a restart keeps the count; a date in the future counts as now', async (t) => {
  const clock = testClock();
  const fs = memFs();
  const now = clock.now();
  fs.files.set(
    '/data/state.json',
    JSON.stringify({ sends: [now - DAY - 1, now - 1000, now + 3_600_000], cap: 2 }),
  );
  const ctx = await make(t, { fs, clock });
  assert.equal(ctx.sender.dailyCap, 2, 'cap of /data before the configuration');
  assert.equal(ctx.sender.window(clock.monotonic()).length, 2);
  assert.equal((await send(ctx)).reason, 'cap');
  await clock.advance(2_000);
  assert.ok(
    ctx.fs.state().sends.every((at) => at <= clock.now()),
    'future dates rewritten as now',
  );
});

test('a request that never left gives its slot back; one that may have left is never sent again', async (t) => {
  const ctx = await make(t, { cap: 2 });
  ctx.webex.routes['POST /messages'] = { phase: 'not_sent', code: 'ECONNREFUSED' };
  assert.deepEqual(await send(ctx), { result: 'not_sent', reason: 'ECONNREFUSED' });
  assert.equal(ctx.sender.window(ctx.clock.monotonic()).length, 0);
  ctx.webex.routes['POST /messages'] = { phase: 'no_answer', code: 'timeout' };
  assert.deepEqual(await send(ctx), { result: 'unconfirmed', reason: 'timeout' });
  assert.equal(ctx.sender.window(ctx.clock.monotonic()).length, 1, 'counted');
  assert.equal(ctx.webex.posts().length, 2, 'no retry');
});

test('429, 423, 5xx and undocumented codes: unconfirmed, counted, paused (Retry-After kept)', async (t) => {
  const cases = [
    [429, { 'retry-after': '120' }, 'throttled', 120_000],
    [423, { 'retry-after': '90' }, 'unexpected', 90_000],
    [503, {}, 'server_error', PAUSE.min],
    [409, {}, 'unexpected', PAUSE.min],
    [302, {}, 'unexpected', PAUSE.min],
    [429, { 'retry-after': '1' }, 'throttled', PAUSE.min],
    [429, { 'retry-after': String(24 * 3600) }, 'throttled', PAUSE.max],
  ];
  for (const [status, headers, reason, pauseMs] of cases) {
    const ctx = await make(t);
    ctx.webex.routes['POST /messages'] = reply(status, undefined, headers);
    const outcome = await send(ctx);
    assert.equal(outcome.result, 'unconfirmed', `${status}`);
    assert.equal(outcome.reason, reason, `${status}`);
    assert.equal(outcome.pauseMs, pauseMs, `${status}`);
    assert.equal(ctx.sender.window(ctx.clock.monotonic()).length, 1);
    ctx.webex.routes['POST /messages'] = reply(200, {});
    const next = await send(ctx);
    assert.equal(next.reason, 'paused');
    assert.equal((await send(ctx, B, ROOM_2)).result, 'accepted', 'the other space is not held');
    await ctx.clock.advance(pauseMs + 100);
    assert.equal((await send(ctx)).result, 'accepted', `${status}: used again after the pause`);
    assert.equal(ctx.webex.posts().length, 3, 'the paused message never left');
  }
});

test('the pause without Retry-After doubles, up to 1 h, and is reset by a success', async (t) => {
  const ctx = await make(t);
  ctx.webex.routes['POST /messages'] = reply(500, undefined);
  const pauses = [];
  for (let i = 0; i < 8; i += 1) {
    const outcome = await send(ctx);
    pauses.push(outcome.pauseMs);
    await ctx.clock.advance(outcome.pauseMs + 10);
  }
  assert.deepEqual(pauses.slice(0, 4), [60_000, 120_000, 240_000, 480_000]);
  assert.equal(pauses.at(-1), PAUSE.stepMax);
  ctx.webex.routes['POST /messages'] = reply(200, {});
  await send(ctx);
  ctx.webex.routes['POST /messages'] = reply(500, undefined);
  assert.equal((await send(ctx)).pauseMs, 60_000);
});

test('403/404: the target is refused 24 h, the others go on; 400 refuses only the message', async (t) => {
  const ctx = await make(t);
  ctx.webex.routes['POST /messages'] = (call) =>
    call.body.roomId === ROOM_1 ? reply(404, { message: 'not found' }) : reply(200, {});
  assert.equal((await send(ctx)).reason, 'refused');
  assert.equal((await send(ctx)).reason, 'refused', 'not sent again');
  assert.equal((await send(ctx, B, ROOM_2)).result, 'accepted');
  assert.equal(ctx.webex.posts().length, 2);
  await ctx.clock.advance(REFUSAL_MS + 1000);
  ctx.webex.routes['POST /messages'] = reply(400, { message: 'bad' });
  const bad = await send(ctx);
  assert.deepEqual([bad.result, bad.reason], ['rejected', 'bad_request']);
  ctx.webex.routes['POST /messages'] = reply(200, {});
  assert.equal((await send(ctx)).result, 'accepted', 'a 400 does not hold the space');
  // The test button lifts a refusal.
  ctx.webex.routes['POST /messages'] = reply(403, {});
  await send(ctx);
  assert.equal(ctx.sender.liftRefusals(), 1);
  ctx.webex.routes['POST /messages'] = reply(200, {});
  assert.equal((await send(ctx)).result, 'accepted');
});

test('401: the token is refused, nothing more sent with it; a new token is always tried', async (t) => {
  const ctx = await make(t);
  ctx.webex.routes['POST /messages'] = reply(401, { message: 'bad token' });
  const t0 = ctx.clock.monotonic();
  assert.equal((await send(ctx)).reason, 'token_refused');
  assert.deepEqual(await send(ctx, B, ROOM_2), { result: 'not_sent', reason: 'token_refused' });
  assert.equal(ctx.webex.posts().length, 1);
  ctx.webex.routes['POST /messages'] = reply(200, {});
  ctx.sender.setToken(TOKEN_2);
  assert.equal((await send(ctx)).result, 'accepted');
  assert.equal(ctx.webex.calls.at(-1).token, TOKEN_2);
  const gap = ctx.webex.calls.at(-1).at - t0;
  assert.ok(gap < 2 * MIN_GAP_MS, `the refused attempt kept no slot (${gap} ms)`);
  await ctx.clock.advance(2_000);
  assert.equal(ctx.fs.state().token, undefined, 'the marks of the old token are gone from /data');
});

test('a new token is tried even when its fingerprints match the refused one (in memory)', async (t) => {
  const ctx = await make(t);
  ctx.sender.markTokenRefused(TOKEN);
  // Simulate the 1-in-65536 collision: the marks equal those of the new token.
  ctx.sender.tokenMarks = ctx.sender.tokenFingerprints(TOKEN_2);
  ctx.sender.setToken(TOKEN_2);
  assert.equal(ctx.sender.isTokenRefused(), false);
  assert.equal((await send(ctx)).result, 'accepted');
});

test('after a restart: the refused token stays refused, another one is tried even with one fingerprint equal', async (t) => {
  const salt = '0123456789abcdef0123456789abcdef';
  const fs = memFs();
  fs.files.set('/data/state.json', JSON.stringify({ salt, sends: [] }));
  const first = await make(t, { fs });
  first.webex.routes['POST /messages'] = reply(401, {});
  await send(first);
  await drive(first.clock, first.store.stop());
  const marks = fs.state().token;
  assert.match(marks.a, /^[0-9a-f]{2}$/);
  assert.equal(JSON.stringify(fs.state()).includes(TOKEN), false, 'no token in /data');

  const again = await make(t, { fs });
  assert.equal(again.sender.isTokenRefused(), true, 'same token: refused at start');
  assert.equal((await send(again)).reason, 'token_refused');
  // A token whose first fingerprint coincides (fixed salt, bounded search).
  let other;
  for (let i = 0; i < 5_000 && !other; i += 1) {
    const candidate = `${TOKEN_2}-${i}`;
    const fp = again.sender.tokenFingerprints(candidate);
    if (fp.a === marks.a && fp.b !== marks.b) {
      other = candidate;
    }
  }
  assert.ok(other, 'a colliding token was found');
  again.sender.setToken(other);
  assert.equal(again.sender.isTokenRefused(), false);
  assert.equal((await send(again)).result, 'accepted');
});

test('the marks of a space survive a restart, under an 8-bit fingerprint only', async (t) => {
  const fs = memFs();
  const first = await make(t, { fs });
  first.webex.routes['POST /messages'] = reply(429, undefined, { 'retry-after': '600' });
  await send(first);
  await drive(first.clock, first.store.stop());
  const state = fs.state();
  assert.equal(state.marks.length, 1);
  assert.match(state.marks[0].fp, /^[0-9a-f]{2}$/);
  assert.equal(JSON.stringify(state).includes(ROOM_1), false, 'no id in /data');
  const again = await make(t, { fs });
  assert.equal((await send(again)).reason, 'paused');
  // A space configured during the run takes no mark.
  again.sender.markFresh(B);
  assert.equal((await send(again, B, ROOM_2)).result, 'accepted');
});

test('stop: a message waiting for its slot is not sent, nothing after', async (t) => {
  const ctx = await make(t);
  const first = ctx.sender.send(A, body(), { budgetMs: 20_000 });
  const second = ctx.sender.send(A, body(), { budgetMs: 20_000 });
  await settle();
  ctx.sender.stop();
  const outcomes = await drive(ctx.clock, Promise.all([first, second]));
  assert.equal(outcomes[1].reason, 'stopped');
  assert.equal(ctx.webex.posts().length, 1);
  assert.equal((await send(ctx)).reason, 'stopped');
});

test('a budget too short starts nothing', async (t) => {
  const ctx = await make(t);
  assert.equal((await send(ctx, A, ROOM_1, { budgetMs: 500 })).reason, 'busy');
  assert.equal(ctx.webex.calls.length, 0);
});

test('a message refused for its budget keeps no slot: the next one is not delayed', async (t) => {
  const ctx = await make(t);
  const t0 = ctx.clock.monotonic();
  const first = ctx.sender.send(A, body(), { budgetMs: 20_000 });
  // Its slot would be 500 ms after the first: 1.2 s is too short for it.
  const short = ctx.sender.send(B, body(ROOM_2), { budgetMs: 1_200 });
  const next = ctx.sender.send(B, body(ROOM_2), { budgetMs: 20_000 });
  const outcomes = await drive(ctx.clock, Promise.all([first, short, next]));
  assert.deepEqual(
    outcomes.map((o) => o.reason ?? o.result),
    ['accepted', 'busy', 'accepted'],
  );
  const c = ctx.webex.calls[1].at - t0;
  assert.ok(c < 2 * MIN_GAP_MS, `the next one started ${c} ms after the first slot`);
});

test('a pause that arrives while a message waits for its slot holds it', async (t) => {
  const ctx = await make(t);
  ctx.webex.delayMs = 300;
  ctx.webex.routes['POST /messages'] = reply(429, undefined, { 'retry-after': '120' });
  const outcomes = await drive(
    ctx.clock,
    Promise.all([1, 2].map(() => ctx.sender.send(A, body(), { budgetMs: 20_000 }))),
  );
  assert.deepEqual(
    outcomes.map((o) => o.reason),
    ['throttled', 'paused'],
  );
  assert.equal(ctx.webex.posts().length, 1);
});

test('Retry-After: seconds, or a date read against the Date header only', () => {
  assert.equal(retryAfterMs({ 'retry-after': '30' }), 30_000);
  assert.equal(
    retryAfterMs({
      'retry-after': 'Wed, 21 Oct 2026 07:30:00 GMT',
      date: 'Wed, 21 Oct 2026 07:28:00 GMT',
    }),
    120_000,
  );
  assert.equal(retryAfterMs({ 'retry-after': 'Wed, 21 Oct 2026 07:30:00 GMT' }), undefined);
  assert.equal(retryAfterMs({ 'retry-after': 'soon' }), undefined);
  assert.equal(retryAfterMs({}), undefined);
});
