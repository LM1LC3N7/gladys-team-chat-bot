// One request on a loopback server (the kit): headers, outcomes told apart,
// bodies read whatever their type, oversized answers cut, no redirect followed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { readFileSync } from 'node:fs';
import { USER_AGENT, webexRequest } from '../src/http.js';
import { blackhole, httpServer, refusePort, reply } from './kit/index.mjs';
import { TOKEN } from './helpers.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

async function server(t, routes) {
  const srv = await httpServer({ routes });
  t.after(() => srv.close());
  return srv;
}

const call = (srv, method, path, opts = {}) =>
  webexRequest(method, path, {
    token: TOKEN,
    timeoutMs: 2_000,
    apiBase: `${srv.url}/v1`,
    request: httpRequest,
    ...opts,
  });

test('a POST: bearer token, JSON body, own User-Agent read from package.json', async (t) => {
  const srv = await server(t, {
    'POST /v1/messages': reply(200, { id: 'm1' }, { trackingid: 'ROUTER_ABC.123' }),
  });
  const answer = await call(srv, 'POST', '/messages', { body: { roomId: 'r', markdown: 'é' } });
  assert.equal(answer.phase, 'answered');
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json, { id: 'm1' });
  assert.equal(answer.trackingId, 'ROUTER_ABC.123');
  const [req] = srv.requests;
  assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(req.headers.accept, 'application/json');
  assert.deepEqual(req.json, { roomId: 'r', markdown: 'é' });
  assert.equal(
    USER_AGENT,
    `gladys-team-chat-bot/${pkg.version} (+https://github.com/LM1LC3N7/gladys-team-chat-bot)`,
  );
  assert.equal(req.headers['user-agent'], USER_AGENT);
});

test('an error body in HTML is read without failing; JSON only when it parses', async (t) => {
  const srv = await server(t, {
    'POST /v1/messages': reply(502, '<html>Bad gateway</html>', { 'content-type': 'text/html' }),
  });
  const answer = await call(srv, 'POST', '/messages', { body: {} });
  assert.equal(answer.status, 502);
  assert.equal(answer.json, undefined);
  assert.equal(answer.truncated, false);
});

test('an oversized answer is cut and never parsed', async (t) => {
  const srv = await server(t, { 'GET /v1/rooms': { items: [], pad: 'x'.repeat(100_000) } });
  const answer = await call(srv, 'GET', '/rooms', { maxBytes: 1_000 });
  assert.equal(answer.status, 200);
  assert.equal(answer.truncated, true);
  assert.equal(answer.json, undefined);
  // Even when the beginning alone happens to be valid JSON.
  srv.routes['GET /v1/rooms'] = reply(200, `{"items":[]}${' '.repeat(100_000)}`);
  const padded = await call(srv, 'GET', '/rooms', { maxBytes: 1_000 });
  assert.equal(padded.truncated, true);
  assert.equal(padded.json, undefined);
});

test('a redirect is not followed', async (t) => {
  const srv = await server(t, {
    'POST /v1/messages': reply(302, '', { location: 'https://elsewhere.example/' }),
  });
  const answer = await call(srv, 'POST', '/messages', { body: {} });
  assert.equal(answer.status, 302);
  assert.equal(srv.requests.length, 1);
});

test('refused connection: not_sent; silent server: no_answer (may have been posted)', async (t) => {
  const port = await refusePort();
  const refused = await webexRequest('POST', '/messages', {
    token: TOKEN,
    body: {},
    timeoutMs: 2_000,
    apiBase: `http://127.0.0.1:${port}/v1`,
    request: httpRequest,
  });
  assert.deepEqual(refused, { phase: 'not_sent', code: 'ECONNREFUSED' });
  const hole = await blackhole();
  t.after(() => hole.close());
  const silent = await webexRequest('POST', '/messages', {
    token: TOKEN,
    body: { markdown: 'x' },
    timeoutMs: 300,
    apiBase: `http://127.0.0.1:${hole.port}/v1`,
    request: httpRequest,
  });
  assert.deepEqual(silent, { phase: 'no_answer', code: 'timeout' });
});

test('the token never appears in a result', async (t) => {
  const srv = await server(t, {
    'GET /v1/people/me': reply(401, {
      message: 'The request requires a valid access token set in the Authorization request header.',
    }),
  });
  const answer = await call(srv, 'GET', '/people/me');
  assert.equal(JSON.stringify(answer).includes(TOKEN), false);
});
