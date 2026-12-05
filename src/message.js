// -----------------------------------------------------------------------------
// The text posted in Webex: Markdown (Webex renders bold, italic, lists,
// links, headings). The title, when given, is a bold first line. The text is
// cut at 4096 characters, then the whole message at MAX_MESSAGE_BYTES of
// UTF-8 (Webex refuses more than 7439 bytes), never in the middle of a
// character.
// -----------------------------------------------------------------------------

import { MAX_MESSAGE_BYTES, MAX_TEXT_CHARS, MAX_TITLE_CHARS } from './constants.js';

const ELLIPSIS = '…';

/** Drops the control characters (tabs and line feeds kept), CRLF -> LF. */
export function cleanText(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return (
    value
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
      // A lone surrogate is not UTF-8: U+FFFD instead.
      .toWellFormed()
      .trim()
  );
}

/**
 * Webex notifies on `<@all>`, `<@personEmail:...>`: a zero-width space after
 * the `<` keeps the text and drops the mention. (Links and images are left to
 * Webex.)
 */
export function neutralize(text) {
  return text.replaceAll('<@', '<\u200b@');
}

/** Cuts to `max` characters (code points, never half an emoji), "…" at the end. */
export function cut(text, max) {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}${ELLIPSIS}`;
}

/** Cuts to `max` UTF-8 bytes on a code point boundary, "…" at the end. */
export function cutBytes(text, max) {
  if (Buffer.byteLength(text, 'utf8') <= max) {
    return text;
  }
  const room = max - Buffer.byteLength(ELLIPSIS, 'utf8');
  let size = 0;
  let out = '';
  for (const char of text) {
    const bytes = Buffer.byteLength(char, 'utf8');
    if (size + bytes > room) {
      break;
    }
    size += bytes;
    out += char;
  }
  return `${out}${ELLIPSIS}`;
}

/**
 * The Markdown of a message. Throws { code: 'empty' } on a text left empty
 * after cleaning. Returns { markdown, cut } (cut: the text was shortened).
 */
export function buildMessage({ text, title }) {
  const body = neutralize(cleanText(text));
  if (!body) {
    const err = new Error('empty text');
    err.code = 'empty';
    throw err;
  }
  // Its own stars would break the bold of the title: escaped.
  const head = cut(
    neutralize(cleanText(title).replace(/\s+/g, ' ')).replaceAll('*', '\\*'),
    MAX_TITLE_CHARS,
  );
  const short = cut(body, MAX_TEXT_CHARS);
  const full = head ? `**${head}**\n\n${short}` : short;
  const markdown = cutBytes(full, MAX_MESSAGE_BYTES);
  return { markdown, cut: short !== body || markdown !== full };
}
