// The integration on the SDK fake Gladys: the scene action, the messages to
// users, the two buttons, the configuration read in `connected`, the status,
// and no secret anywhere.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, BUTTON_GAP_MS, SCENE_ACTIONS } from '../src/constants.js';
import { settle } from './kit/index.mjs';
import {
  BOT_ME,
  CONFIG,
  EMAIL,
  ROOM_1,
  ROOM_2,
  TOKEN,
  TOKEN_2,
  drive,
  reply,
  setup,
  webexId,
} from './helpers.js';

const run = (ctx, promise) => drive(ctx.clock, promise);
const scene = (ctx, fields) => run(ctx, ctx.gladys.fake.sceneAction(SCENE_ACTIONS.SEND, fields));
const message = (ctx, contact, text = 'Bonjour') =>
  run(ctx, ctx.gladys.fake.sendMessage(contact, { text, file: null }));

test('the scene action posts in the chosen space of the configuration, as Markdown', async (t) => {
  const ctx = await setup(t, { config: { ...CONFIG, space_2_id: ROOM_2 } });
  const ack = await scene(ctx, { space: 'space_2', text: 'Porte **ouverte**', title: 'Alerte' });
  assert.deepEqual(ack, { success: true, data: { outputs: { status: 'accepted' } } });
  const [call] = ctx.webex.posts();
  assert.equal(call.path, '/messages');
  assert.deepEqual(call.body, { roomId: ROOM_2, markdown: '**Alerte**\n\nPorte **ouverte**' });
  assert.equal(call.token, TOKEN);
});

test('the scene action: unknown or unset space, empty text, refused message', async (t) => {
  const ctx = await setup(t);
  const unknown = await scene(ctx, { space: 'elsewhere', text: 'x' });
  assert.match(unknown.error, /Unknown space/);
  const unset = await scene(ctx, { space: 'space_3', text: 'x' });
  assert.match(unset.error, /space 3 is not usable: no space id/);
  const empty = await scene(ctx, { space: 'space_1', text: ' \u0007 ' });
  assert.match(empty.error, /Empty text/);
  assert.equal(ctx.webex.calls.length, 0, 'nothing sent anywhere else');
  ctx.webex.routes['POST /messages'] = { phase: 'no_answer', code: 'timeout' };
  const unsure = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.deepEqual(unsure.data.outputs, { status: 'unconfirmed' });
  await ctx.clock.advance(61_000); // the target rests after a message without an answer
  ctx.webex.routes['POST /messages'] = reply(403, { message: 'not a member' });
  const refused = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.equal(refused.success, false);
  assert.match(refused.error, /HTTP 403/);
  assert.match(ctx.gladys.fake.connectionStatus.message.en, /space 1 \(Alerts\) was refused/);
});

test('a space id that is the id of a person is refused with an explanation', async (t) => {
  const ctx = await setup(t, { config: { ...CONFIG, space_1_id: webexId('PEOPLE') } });
  const ack = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.match(ack.error, /not the one of a space/);
  assert.match(ctx.gladys.fake.connectionStatus.message.en, /not the one of a space/);
});

test('a Gladys message goes to the Webex address of the user, within the 5 s of Gladys', async (t) => {
  const ctx = await setup(t);
  const ack = await message(ctx, { email: ' Louis@Example.org ' }, 'Bonjour **Louis**');
  assert.deepEqual(ack, { success: true });
  const [call] = ctx.webex.posts();
  assert.deepEqual(call.body, { toPersonEmail: EMAIL, markdown: 'Bonjour **Louis**' });
  assert.ok(call.timeoutMs <= 3_500);
  const bad = await message(ctx, { email: 'not an address' });
  assert.match(bad.error, /not a valid address/);
  const withImage = await run(
    ctx,
    ctx.gladys.fake.sendMessage(
      { email: EMAIL },
      { text: 'Camera', file: 'image/jpg;base64,AAAA' },
    ),
  );
  assert.equal(withImage.success, true);
  assert.equal(JSON.stringify(ctx.webex.posts().at(-1).body).includes('base64'), false);
});

test('the cap counts the spaces, the persons and the tests together', async (t) => {
  const ctx = await setup(t, { config: { ...CONFIG, max_messages_per_day: 2 } });
  await message(ctx, { email: EMAIL });
  await scene(ctx, { space: 'space_1', text: '2' });
  const third = await scene(ctx, { space: 'space_1', text: '3' });
  assert.match(third.error, /cap of 2 messages per 24 hours reached/);
  assert.equal(ctx.webex.posts().length, 2);
});

test('test button: checks the token, posts one test per space, lifts refusals', async (t) => {
  const ctx = await setup(t, { config: { ...CONFIG, space_2_id: ROOM_2 } });
  ctx.webex.routes['POST /messages'] = reply(404, {});
  await scene(ctx, { space: 'space_1', text: 'x' });
  ctx.webex.routes['POST /messages'] = reply(200, {});
  const ack = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.equal(ack.success, true);
  assert.match(ack.data.message.en, /Token accepted by Webex: bot "Gladys bot"/);
  assert.match(ack.data.message.en, /space 1 \(Alerts\): Message posted/);
  assert.match(ack.data.message.en, /space 2: Message posted/);
  assert.match(ack.data.message.fr, /Jeton accepté/);
  assert.deepEqual(
    ctx.webex.posts().map((c) => c.body.roomId),
    [ROOM_1, ROOM_1, ROOM_2],
  );
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
  // Not faster than every 5 s.
  const again = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(again.data.message.en, /try again in/);
  // One read before the first message, one for the button; the second click read nothing.
  assert.equal(ctx.webex.calls.filter((c) => c.path === '/people/me').length, 2);
  await ctx.clock.advance(BUTTON_GAP_MS);
  await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.equal(ctx.webex.calls.filter((c) => c.path === '/people/me').length, 3);
});

test('test button with the token of a person: said, and no test message', async (t) => {
  const ctx = await setup(t);
  ctx.webex.routes['GET /people/me'] = reply(200, { displayName: 'Louis', type: 'person' });
  const ack = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(
    ack.data.message.en,
    /token of a person \("Louis"\), not of a bot: messages would be posted/,
  );
  assert.doesNotMatch(ack.data.message.en, /bot "Louis"|Nothing sent/);
  assert.equal(ctx.webex.posts().length, 0);
});

test('S1: the token of a person is refused for good, button or not; a new token is tried', async (t) => {
  const ctx = await setup(t);
  ctx.webex.routes['GET /people/me'] = reply(200, { displayName: 'Louis', type: 'person' });
  // Without any click: the identity is read before the first message.
  const first = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.equal(first.success, false);
  assert.match(first.error, /Nothing sent: this is the token of a person, not of a bot/);
  assert.equal(ctx.webex.posts().length, 0, 'nothing posted in the name of a person');
  const asked = ctx.webex.calls.filter((c) => c.path === '/people/me').length;
  assert.equal(asked, 1);
  const second = await message(ctx, { email: EMAIL });
  assert.equal(second.success, false);
  assert.equal(ctx.webex.calls.filter((c) => c.path === '/people/me').length, 1, 'read once');
  assert.equal(ctx.gladys.fake.connectionStatus.connected, false);
  assert.match(ctx.gladys.fake.connectionStatus.message.en, /token is the one of a person/);
  // The test button says it too, and the token stays refused.
  const button = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(button.data.message.en, /token of a person/);
  assert.equal((await scene(ctx, { space: 'space_1', text: 'x' })).success, false);
  assert.equal(ctx.webex.posts().length, 0);
  // A new token is always tried (here, a bot).
  ctx.webex.routes['GET /people/me'] = reply(200, { displayName: 'Bot', type: 'bot' });
  await ctx.gladys.fake.configUpdated({ ...CONFIG, bot_token: TOKEN_2 });
  const ok = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.equal(ok.success, true);
  assert.equal(ctx.webex.posts().length, 1);
  assert.equal(ctx.webex.posts()[0].token, TOKEN_2);
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
});

test('401 on the identity refuses the token; a new token saved is tried', async (t) => {
  const ctx = await setup(t);
  ctx.webex.routes['GET /people/me'] = reply(401, { message: 'invalid' });
  const ack = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(ack.data.message.en, /refused the bot token \(HTTP 401\)/);
  assert.equal(ctx.gladys.fake.connectionStatus.connected, false);
  assert.match(ctx.gladys.fake.connectionStatus.message.en, /refused the bot token/);
  const blocked = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.match(blocked.error, /Nothing sent: the bot token was refused/);
  assert.equal(ctx.webex.posts().length, 0);
  ctx.webex.routes['GET /people/me'] = BOT_ME;
  await ctx.gladys.fake.configUpdated({ ...CONFIG, bot_token: TOKEN_2 });
  await settle();
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
  const ok = await scene(ctx, { space: 'space_1', text: 'x' });
  assert.equal(ok.success, true);
  assert.equal(ctx.webex.posts()[0].token, TOKEN_2);
});

test('a 401 or 403 on a secondary route never refuses the token; unreadable is not accepted', async (t) => {
  const ctx = await setup(t);
  ctx.webex.routes['GET /rooms'] = reply(401, {});
  const list = await run(ctx, ctx.gladys.fake.action(ACTIONS.LIST));
  assert.match(list.data.message.en, /Webex not read \(HTTP 401\)/);
  assert.equal(ctx.app.sender.isTokenRefused(), false);
  await ctx.clock.advance(BUTTON_GAP_MS);
  ctx.webex.routes['GET /people/me'] = reply(403, {});
  const test403 = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(test403.data.message.en, /not read \(HTTP 403\)/);
  assert.equal(ctx.app.sender.isTokenRefused(), false);
  await ctx.clock.advance(BUTTON_GAP_MS);
  ctx.webex.routes['GET /people/me'] = { ...reply(200, undefined), truncated: true };
  const cut = await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(cut.data.message.en, /unreadable answer/);
  assert.equal(ctx.webex.posts().length, 0);
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
});

test('list of spaces: titles and ids, bounded, ids checked, 1:1 marked', async (t) => {
  const ctx = await setup(t);
  const items = [
    { id: ROOM_1, title: 'Maison\u0007 alerts', type: 'group' },
    { id: ROOM_2, title: 'Louis', type: 'direct' },
    { id: 'bad id with spaces', title: 'x' },
    ...Array.from({ length: 40 }, (_, i) => ({
      id: webexId('ROOM', i + 3),
      title: `S${i}`,
      type: 'group',
    })),
  ];
  ctx.webex.routes['GET /rooms'] = reply(200, { items });
  const ack = await run(ctx, ctx.gladys.fake.action(ACTIONS.LIST));
  assert.match(ack.data.message.en, /Spaces of the bot \(25 of 42/);
  assert.ok(ack.data.message.en.includes(`- Maison alerts: ${ROOM_1}`));
  assert.ok(ack.data.message.en.includes(`- Louis (1:1): ${ROOM_2}`));
  assert.equal(ack.data.message.en.includes('bad id'), false);
  assert.equal(ctx.webex.posts().length, 0, 'sends nothing');
  assert.match(ctx.webex.calls[0].path, /^\/rooms\?max=100&sortBy=lastactivity$/);
  await ctx.clock.advance(BUTTON_GAP_MS);
  ctx.webex.routes['GET /rooms'] = reply(200, { items: [] });
  const none = await run(ctx, ctx.gladys.fake.action(ACTIONS.LIST));
  assert.match(none.data.message.en, /in no space yet/);
});

test('getConfig() failing in `connected`: retried without end, then started', async (t) => {
  const ctx = await setup(t, { config: {} });
  const { gladys, app, clock } = ctx;
  gladys.fake.config = { ...CONFIG };
  let failures = 2;
  const original = gladys.getConfig.bind(gladys);
  t.mock.method(gladys, 'getConfig', async () => {
    if (failures > 0) {
      failures -= 1;
      throw Object.assign(new Error('boom'), { status: 503 });
    }
    return original();
  });
  const loop = app.connected();
  await settle();
  assert.equal(gladys.getConfig.mock.callCount(), 1);
  assert.match(gladys.fake.connectionStatus.message.en, /Configuration not read/);
  await clock.advance(4_000);
  assert.equal(gladys.getConfig.mock.callCount(), 1, 'spaced, not a storm');
  await clock.advance(1_100);
  assert.equal(gladys.getConfig.mock.callCount(), 2);
  await clock.advance(9_000);
  assert.equal(gladys.getConfig.mock.callCount(), 2, 'the second wait is longer');
  await clock.advance(1_100);
  await loop;
  assert.equal(gladys.getConfig.mock.callCount(), 3);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  await clock.advance(600_000);
  assert.equal(gladys.getConfig.mock.callCount(), 3, 'no more reads once started');
});

test('status: token missing or malformed, ready with the cap, /data unreadable said', async (t) => {
  const empty = await setup(t, { config: {} });
  assert.equal(empty.gladys.fake.connectionStatus.connected, false);
  assert.match(empty.gladys.fake.connectionStatus.message.en, /no bot token/);
  const bad = await setup(t, { config: { bot_token: 'Bearer abc def\r\nX: y' } });
  assert.match(
    bad.gladys.fake.connectionStatus.message.en,
    /characters a Webex token does not have/,
  );
  const ok = await setup(t);
  assert.match(
    ok.gladys.fake.connectionStatus.message.en,
    /Ready \(1 space\(s\) set; at most 50 messages per 24 hours\)/,
  );
  const { memFs } = await import('./helpers.js');
  const fs = memFs();
  fs.failRead = 'EIO';
  const broken = await setup(t, { fs });
  assert.match(broken.gladys.fake.connectionStatus.message.en, /at most 2 messages per 24 h/);
});

test('a pause of the space is shown, then cleared when it ends', async (t) => {
  const ctx = await setup(t);
  ctx.webex.routes['POST /messages'] = reply(429, {}, { 'retry-after': '120' });
  await scene(ctx, { space: 'space_1', text: 'x' });
  assert.match(ctx.gladys.fake.connectionStatus.message.en, /paused at Webex's request for 2 min/);
  await ctx.clock.advance(125_000);
  await settle();
  assert.doesNotMatch(ctx.gladys.fake.connectionStatus.message.en, /paused/);
});

test('the token, the e-mail and the space ids never reach the logs, the status or /data', async (t) => {
  const ctx = await setup(t);
  ctx.webex.routes['POST /messages'] = reply(500, { message: TOKEN });
  await message(ctx, { email: EMAIL });
  await ctx.clock.advance(70_000);
  await scene(ctx, { space: 'space_1', text: 'x' });
  ctx.webex.routes['GET /people/me'] = reply(401, {});
  await run(ctx, ctx.gladys.fake.action(ACTIONS.TEST));
  await drive(ctx.clock, ctx.app.store.flush());
  const seen = [
    ...ctx.logger.lines,
    JSON.stringify(ctx.gladys.fake.connectionStatuses),
    ctx.fs.files.get('/data/state.json'),
  ].join('\n');
  for (const secret of [TOKEN, EMAIL, ROOM_1]) {
    assert.equal(seen.includes(secret), false, secret.slice(0, 6));
  }
});
