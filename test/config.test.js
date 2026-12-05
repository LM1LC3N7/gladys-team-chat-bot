// Configuration checks: token, space ids, e-mail, names, cap.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, normalizeConfig, parseEmail, parseRoomId, parseToken } from '../src/config.js';
import { DAILY_CAP } from '../src/constants.js';
import { ROOM_1, TOKEN, webexId } from './helpers.js';

test('the token: trimmed, "Bearer " dropped, header-safe characters only', () => {
  assert.deepEqual(parseToken(` ${TOKEN} `), { ok: true, token: TOKEN });
  assert.deepEqual(parseToken(`Bearer ${TOKEN}`), { ok: true, token: TOKEN });
  assert.deepEqual(parseToken(''), { ok: false, reason: 'empty' });
  assert.deepEqual(parseToken(undefined), { ok: false, reason: 'empty' });
  for (const bad of [
    `${TOKEN}\r\nX-Evil: 1`,
    `${TOKEN} more`,
    'short',
    `${TOKEN}é`,
    'x'.repeat(513),
  ]) {
    assert.equal(parseToken(bad).ok, false, JSON.stringify(bad.slice(0, 30)));
  }
});

test('space ids: a ROOM id, never a person or a message, nothing else than id characters', () => {
  assert.deepEqual(parseRoomId(` ${ROOM_1} `), { ok: true, id: ROOM_1 });
  assert.deepEqual(parseRoomId(webexId('PEOPLE')), { ok: false, reason: 'not_room' });
  assert.deepEqual(parseRoomId(webexId('MESSAGE')), { ok: false, reason: 'not_room' });
  assert.deepEqual(parseRoomId('https://web.webex.com/spaces/abc'), {
    ok: false,
    reason: 'invalid',
  });
  assert.deepEqual(parseRoomId('../../people/me?x=1'), { ok: false, reason: 'invalid' });
  assert.deepEqual(parseRoomId(''), { ok: false, reason: 'empty' });
  // An id of an unknown shape but of id characters is accepted (Webex may change it).
  assert.equal(parseRoomId('Y2lzY29zcGFyazovL3VzL1JPT00vYWJj').ok, true);
});

test('e-mail: lower-cased, one address, nothing that could be a header or a list', () => {
  assert.equal(parseEmail(' Louis@Example.ORG '), 'louis@example.org');
  for (const bad of [
    'louis',
    'a@b',
    'a b@c.fr',
    'a@b.fr, c@d.fr',
    'a@b.fr\r\nBcc: c@d.fr',
    '<a@b.fr>',
    7,
  ]) {
    assert.equal(parseEmail(bad), undefined, String(bad));
  }
});

test('names: one line, bounded, control characters removed', () => {
  assert.equal(cleanName(' Mai\nson\u0007 '), 'Mai son');
  assert.equal(Array.from(cleanName('é'.repeat(100))).length, 40);
  assert.equal(cleanName(3), '');
});

test('normalizeConfig: three slots, cap bounded, strict integers', () => {
  const config = normalizeConfig({
    bot_token: TOKEN,
    space_2_id: ROOM_1,
    space_2_name: 'Garage',
    max_messages_per_day: '9999',
  });
  assert.equal(config.token.ok, true);
  assert.deepEqual(
    config.spaces.map((s) => [s.number, s.room.ok, s.name]),
    [
      [1, false, ''],
      [2, true, 'Garage'],
      [3, false, ''],
    ],
  );
  assert.equal(config.dailyCap, DAILY_CAP.max);
  assert.equal(normalizeConfig({ max_messages_per_day: 0 }).dailyCap, DAILY_CAP.min);
  assert.equal(normalizeConfig({ max_messages_per_day: 2.5 }).dailyCap, DAILY_CAP.default);
  assert.equal(normalizeConfig({ max_messages_per_day: '' }).dailyCap, DAILY_CAP.default);
  assert.equal(normalizeConfig(null).dailyCap, DAILY_CAP.default);
});
