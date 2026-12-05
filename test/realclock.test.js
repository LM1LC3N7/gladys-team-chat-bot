// The periods on the real clock (sped up): the re-read of an unreadable /data
// every 10 s, and two requests 500 ms apart at least. Everything is stopped
// in t.after, so a failure never leaves a timer behind.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Sender } from '../src/sender.js';
import { MIN_GAP_MS, STORE } from '../src/constants.js';
import { measurePeriod, realClock, spyOn } from './kit/index.mjs';
import { OK, ROOM_1, TOKEN, memFs, memoryLogger, until } from './helpers.js';

test('unreadable /data is read again every 10 s, never faster', async (t) => {
  const clock = realClock({ speed: 20 });
  const fs = memFs();
  fs.failRead = 'EIO';
  const store = new Store({ dir: '/data', timers: clock.timers, logger: memoryLogger(), fs });
  const spy = spyOn(store, 'read', clock);
  t.after(async () => {
    await store.stop();
    clock.close();
  });
  store.start();
  const gaps = await measurePeriod(spy, {
    count: 4,
    period: STORE.retryMs,
    max: STORE.retryMs * 3,
    timeoutMs: 20_000,
  });
  assert.equal(gaps.length, 3);
  assert.equal(store.loaded, false);
});

test('messages start 500 ms apart at least on the real clock, all persisted first', async (t) => {
  const clock = realClock({ speed: 10 });
  const fs = memFs();
  const store = new Store({ dir: '/data', timers: clock.timers, logger: memoryLogger(), fs });
  const starts = [];
  const sender = new Sender({
    store,
    request: async () => {
      starts.push({ at: clock.monotonic(), kept: fs.state()?.sends.length ?? 0 });
      return OK;
    },
    monotonic: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
  });
  sender.setToken(TOKEN);
  sender.noteIdentity(TOKEN, 'bot');
  t.after(async () => {
    sender.stop();
    await store.stop();
    clock.close();
  });
  store.start();
  await until(() => store.loaded, { what: '/data read' });
  assert.equal(store.loaded, true);
  const outcomes = await Promise.all(
    Array.from({ length: 5 }, () =>
      sender.send(`room:${ROOM_1}`, { roomId: ROOM_1, markdown: 'x' }, { budgetMs: 20_000 }),
    ),
  );
  assert.ok(outcomes.every((o) => o.result === 'accepted'));
  assert.equal(starts.length, 5, 'every request started before reading its gap');
  for (let i = 1; i < starts.length; i += 1) {
    const gap = starts[i].at - starts[i - 1].at;
    assert.ok(gap >= MIN_GAP_MS * 0.95 && gap <= MIN_GAP_MS * 10, `gap ${gap}`);
    assert.ok(starts[i].kept >= i + 1, 'its reservation was written first');
  }
});
