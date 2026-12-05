// The Markdown posted: cleaning, title, cuts in characters and in bytes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessage, cleanText, cutBytes } from '../src/message.js';
import { MAX_MESSAGE_BYTES, MAX_TEXT_CHARS } from '../src/constants.js';

test('text cleaned: CRLF, control characters, lone surrogates', () => {
  assert.equal(cleanText(' a\r\nb\u0000\u0007c\t\ud800 '), 'a\nbc\t�');
  assert.equal(cleanText(undefined), '');
});

test('a title is a bold first line; an empty text throws', () => {
  assert.equal(buildMessage({ text: 'Hello', title: ' Al\nert ' }).markdown, '**Al ert**\n\nHello');
  assert.equal(buildMessage({ text: 'Hello' }).markdown, 'Hello');
  assert.throws(() => buildMessage({ text: ' \u0007 ' }), { code: 'empty' });
});

test('mentions are neutralized in the text and the title; the stars of a title are escaped', () => {
  const out = buildMessage({ text: 'Hi <@all> and <@personEmail:a@b.c>', title: '<@all> **x**' });
  assert.ok(!out.markdown.includes('<@'), out.markdown);
  assert.equal(
    out.markdown.replaceAll('\u200b', ''),
    '**<@all> \\*\\*x\\*\\***\n\nHi <@all> and <@personEmail:a@b.c>',
  );
  assert.equal(buildMessage({ text: 'a <@ b' }).markdown, 'a <\u200b@ b');
  // Links and images are left to Webex as written.
  assert.equal(
    buildMessage({ text: '![](https://x.test/a.png) [a](https://x.test)' }).markdown,
    '![](https://x.test/a.png) [a](https://x.test)',
  );
});

test('long texts: cut at 4096 characters, the message under the Webex byte limit', () => {
  const long = buildMessage({ text: 'a'.repeat(5000) });
  assert.equal(Array.from(long.markdown).length, MAX_TEXT_CHARS);
  assert.equal(long.cut, true);
  // Worst case: 4-byte characters and the longest title.
  const heavy = buildMessage({ text: '😀'.repeat(5000), title: '😀'.repeat(500) });
  assert.ok(Buffer.byteLength(heavy.markdown, 'utf8') <= MAX_MESSAGE_BYTES);
  assert.ok(heavy.markdown.endsWith('…'));
  assert.equal(heavy.markdown.toWellFormed(), heavy.markdown, 'never half a character');
});

test('cutBytes keeps short texts and cuts on a character boundary', () => {
  assert.equal(cutBytes('abc', 10), 'abc');
  assert.equal(cutBytes('ééééé', 7), 'éé…');
});
