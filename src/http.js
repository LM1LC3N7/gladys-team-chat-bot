// -----------------------------------------------------------------------------
// One request to the Webex REST API, told apart in three outcomes, because a
// message is never sent twice:
//   - not_sent: the request failed before its body was handed to the network
//     (name not resolved, connection refused, certificate refused): nothing
//     reached Webex;
//   - no_answer: the body left, no status came back in time: it may have been
//     posted;
//   - answered: a status came back, with the body read up to `maxBytes`
//     whatever its Content-Type (JSON parsed when it can be; a body cut at
//     the bound is never parsed).
// Redirects are not followed. The token never appears in a result.
// -----------------------------------------------------------------------------

import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';
import { API_BASE, MAX_RESPONSE_BYTES } from './constants.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const USER_AGENT = `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`;

/** A short code safe to log: the Node error code, or a generic word. */
export function codeOf(err) {
  const code = typeof err?.code === 'string' ? err.code : '';
  return /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'network_error';
}

/** The Webex tracking id of an answer (for support), when it is a plain word. */
export function trackingIdOf(headers = {}) {
  const value = headers.trackingid;
  return typeof value === 'string' && /^[A-Za-z0-9_:.-]{1,128}$/.test(value) ? value : undefined;
}

function parse(buffer) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * `method` `path` (e.g. "/messages") with the bot token. Resolves, never rejects:
 * { phase: 'not_sent' | 'no_answer', code } or
 * { phase: 'answered', status, headers, json, truncated, trackingId }.
 */
export function webexRequest(
  method,
  path,
  {
    token,
    body,
    timeoutMs,
    maxBytes = MAX_RESPONSE_BYTES,
    apiBase = API_BASE,
    request = httpsRequest,
  },
) {
  return new Promise((resolve) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    let written = false;
    let response;
    let done = false;
    let timer;
    let req;
    const finish = (result) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const failed = (code) =>
      finish(written ? { phase: 'no_answer', code } : { phase: 'not_sent', code });
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'user-agent': USER_AGENT,
    };
    if (payload) {
      headers['content-type'] = 'application/json; charset=utf-8';
      headers['content-length'] = payload.length;
    }
    try {
      req = request(new URL(`${apiBase}${path}`), { method, headers }, (res) => {
        response = {
          status: res.statusCode,
          headers: res.headers,
          trackingId: trackingIdOf(res.headers),
        };
        const chunks = [];
        let size = 0;
        let truncated = false;
        const end = () => {
          const buffer = Buffer.concat(chunks);
          finish({
            phase: 'answered',
            ...response,
            truncated,
            json: truncated ? undefined : parse(buffer),
          });
        };
        res.on('data', (chunk) => {
          if (truncated) {
            return;
          }
          const room = maxBytes - size;
          if (chunk.length <= room) {
            chunks.push(chunk);
            size += chunk.length;
          } else {
            // An oversized answer is cut at the bound, never read to its end.
            chunks.push(chunk.subarray(0, room));
            truncated = true;
            res.destroy();
            end();
          }
        });
        res.on('end', end);
        res.on('close', end);
        res.on('error', end);
      });
    } catch (err) {
      finish({ phase: 'not_sent', code: codeOf(err) });
      return;
    }
    timer = setTimeout(() => {
      if (response) {
        finish({ phase: 'answered', ...response, truncated: true, json: undefined });
      } else {
        failed('timeout');
      }
      req.destroy();
    }, timeoutMs);
    req.on('error', (err) => {
      if (response) {
        finish({ phase: 'answered', ...response, truncated: true, json: undefined });
      } else {
        failed(codeOf(err));
      }
    });
    // A GET has no body: it counts as handed to the network once ended.
    req.end(payload, () => {
      written = true;
    });
  });
}
