// /data on the real file system: read once, unreadable is not empty (errors
// injected, a directory, truncated JSON, over 1 MB), never overwritten before
// a read, persist() true only once written, stop() never waits for long.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Store, sanitizeState } from '../src/store.js';
import { STORE } from '../src/constants.js';
import { settle, testClock } from './kit/index.mjs';
import { drive, memFs, memoryLogger, tempDir, until } from './helpers.js';

/** A store on real timers (persist and stop are raced against them). */
function make(t, dir, { fs, timers } = {}) {
  const logger = memoryLogger();
  const store = new Store({ dir, logger, fs, ...(timers ? { timers } : {}) });
  const loaded = [];
  store.onLoad = (state) => loaded.push(state);
  store.snapshot = () => ({ salt: loaded[0]?.salt, sends: [1, 2, 3], marks: [] });
  t.after(() => {
    // A write held by a test must not keep stop() waiting on a test clock.
    if (fs?.release) {
      fs.hangWrite = false;
      fs.release();
    }
    return store.stop();
  });
  return { store, logger, loaded };
}

const fileOf = (dir) => join(dir, STORE.file);

test('no file: read as empty, a salt is made and written', async (t) => {
  const dir = await tempDir(t);
  const { store, loaded } = make(t, dir);
  store.start();
  await until(() => store.loaded);
  assert.match(loaded[0].salt, /^[0-9a-f]{32}$/);
  assert.equal(await store.persist(5_000), true);
  const state = JSON.parse(await readFile(fileOf(dir), 'utf8'));
  assert.deepEqual(state.sends, [1, 2, 3]);
});

test('unreadable files are not empty: kept, never overwritten, read again', async (t) => {
  const cases = [
    [
      'EACCES',
      {
        fs: {
          readFile: async () => Promise.reject(Object.assign(new Error('x'), { code: 'EACCES' })),
        },
      },
    ],
    [
      'EIO',
      {
        fs: {
          readFile: async () => Promise.reject(Object.assign(new Error('x'), { code: 'EIO' })),
        },
      },
    ],
    ['truncated JSON', { text: '{"salt":"0123456789abcdef0123456789abcdef","sends":[1,' }],
    ['over 1 MB', { text: `{"sends":[],"pad":"${'x'.repeat(STORE.maxBytes)}"}` }],
    ['sends of the wrong type', { text: '{"sends":{"0":1}}' }],
  ];
  for (const [name, { fs, text }] of cases) {
    const dir = await tempDir(t);
    if (text) {
      await writeFile(fileOf(dir), text);
    }
    const { store, logger, loaded } = make(t, dir, { fs });
    store.start();
    await until(() => !store.reading && store.readTimer !== undefined, { what: name });
    assert.equal(store.loaded, false, name);
    assert.equal(loaded.length, 0, name);
    assert.equal(await store.persist(1_000), false, `${name}: no write before a read`);
    store.scheduleSave();
    await store.flush();
    if (text) {
      assert.equal(await readFile(fileOf(dir), 'utf8'), text, `${name}: file kept as is`);
    }
    assert.ok(
      logger.lines.some((l) => /unreadable/.test(l)),
      name,
    );
    await store.stop();
  }
});

test('a directory in place of the file (EISDIR) is unreadable, not empty', async (t) => {
  const dir = await tempDir(t);
  await mkdir(fileOf(dir));
  const { store } = make(t, dir);
  store.start();
  await until(() => store.readTimer !== undefined);
  assert.equal(store.loaded, false);
});

test('a file without read permission (skipped as root)', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root reads everything');
    return;
  }
  const dir = await tempDir(t);
  await writeFile(fileOf(dir), '{"sends":[]}');
  await chmod(fileOf(dir), 0o000);
  const { store } = make(t, dir);
  store.start();
  await until(() => store.readTimer !== undefined);
  assert.equal(store.loaded, false);
  await chmod(fileOf(dir), 0o600);
});

test('read again on its timer, once at a time, until it works', async (t) => {
  const clock = testClock();
  const fs = memFs();
  fs.failRead = 'EIO';
  const { store, loaded } = make(t, '/data', { fs, timers: clock.timers });
  store.start();
  await settle();
  assert.equal(store.loaded, false);
  await clock.advance(STORE.retryMs - 100);
  assert.equal(store.loaded, false);
  fs.failRead = undefined;
  await clock.advance(200);
  await settle();
  assert.equal(store.loaded, true);
  assert.equal(loaded.length, 1);
});

test('persist: false when the write fails or is too slow, true once written', async (t) => {
  const clock = testClock();
  const fs = memFs();
  const { store } = make(t, '/data', { fs, timers: clock.timers });
  store.start();
  await settle();
  fs.failWrite = 'ENOSPC';
  assert.equal(await drive(clock, store.persist(1_000), { max: 5_000 }), false);
  fs.failWrite = undefined;
  fs.hangWrite = true;
  assert.equal(await drive(clock, store.persist(1_000), { max: 5_000 }), false);
  fs.hangWrite = false;
  fs.release();
  await settle();
  assert.equal(await drive(clock, store.persist(1_000), { max: 5_000 }), true);
});

test('stop() waits for a stuck write 2 s at most', async (t) => {
  const clock = testClock();
  const fs = memFs();
  const { store } = make(t, '/data', { fs, timers: clock.timers });
  store.start();
  await settle();
  fs.hangWrite = true;
  store.scheduleSave();
  await clock.advance(STORE.saveDelayMs + 10);
  let stopped = false;
  const stopping = store.stop().then(() => {
    stopped = true;
  });
  await clock.advance(STORE.stopBudgetMs - 100);
  assert.equal(stopped, false);
  await clock.advance(200);
  await settle();
  // Never awaited first: under a regression stop() would hang the test instead of failing it.
  try {
    assert.equal(stopped, true);
  } finally {
    fs.release();
  }
  await stopping;
});

test('sanitizeState keeps the well-formed fields and drops the rest', () => {
  const state = sanitizeState({
    salt: 'nope',
    cap: 9999,
    sends: [1, 2],
    marks: [{ fp: 'zz' }, { fp: 'ab', refused: 5 }, { fp: 'cd', pause: { until: 9, step: -1 } }, 7],
    token: { a: '0f', b: 'x' },
  });
  assert.deepEqual(state, {
    salt: undefined,
    cap: undefined,
    sends: [1, 2],
    marks: [
      { fp: 'ab', refused: 5 },
      { fp: 'cd', pause: { until: 9, step: 0 } },
    ],
    token: undefined,
  });
  assert.throws(() => sanitizeState(null));
  assert.throws(() => sanitizeState({ sends: [1, 'x'] }));
});
