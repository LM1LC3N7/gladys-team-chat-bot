// -----------------------------------------------------------------------------
// The integration: a Webex bot that posts for Gladys, send only.
//   - the scene action "Send to a Webex space" posts in one of the three
//     spaces of the configuration (never anywhere else);
//   - the messages Gladys addresses to a user (scene "Send a message",
//     system messages) go to that user's Webex address, the "My account"
//     block (contact_schema), as a 1:1 message from the bot;
//   - "Test the bot" checks the token (GET /people/me) and posts a test
//     message in each space set; "List the bot's spaces" shows the spaces
//     the bot is in, to copy their id.
// Nothing is sent otherwise: no timer sends, no retry. Nothing is received
// (receiving needs a public webhook or polling: out of v1, see TODO.md).
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { cleanName, normalizeConfig, parseEmail } from './config.js';
import {
  ACTION_BUDGET_MS,
  BUTTON_GAP_MS,
  CONFIG_RETRY,
  MAX_LIST_BYTES,
  MAX_SPACES_LISTED,
  MAX_SPACES_SHOWN,
  MESSAGE_BUDGET_MS,
  SPACE_SLOTS,
} from './constants.js';
import { T, TOKEN_REASONS, describe } from './i18n.js';
import { buildMessage } from './message.js';
import { Sender } from './sender.js';
import { Store } from './store.js';

const defaultTimers = { setTimeout, clearTimeout };

/** A failure for Gladys: the English text (the scene log and the core log are in English). */
const failure = (text) => new Error(text.en);

const roomKey = (id) => `room:${id}`;
const emailKey = (email) => `email:${email}`;
const join = (...parts) => ({
  en: parts.map((p) => p.en).join(''),
  fr: parts.map((p) => p.fr).join(''),
});

export class ChatBotApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'team-chat-bot' }),
    timers = defaultTimers,
    monotonic = () => performance.now(),
    wallNow = Date.now,
    request,
    dataDir = '/data',
    fs,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.timers = timers;
    this.monotonic = monotonic;
    this.store = new Store({ dir: dataDir, timers, logger, fs });
    this.sender = new Sender({
      store: this.store,
      monotonic,
      wallNow,
      timers,
      ...(request ? { request } : {}),
    });
    this.sender.onLoad = () => this.refreshStatus().catch(() => {});
    this.config = undefined;
    this.lastStatus = undefined;
    this.statusTimer = undefined;
    this.retry = undefined;
    this.lastButton = -Infinity;
    this.connectGeneration = 0;
    this.stopped = false;
  }

  /** Reads /data in the background; nothing waits for it. */
  init() {
    this.store.start();
  }

  // --- Configuration --------------------------------------------------------------

  async start(raw) {
    this.connectGeneration += 1;
    this.cancelRetry();
    const before = this.config;
    this.config = normalizeConfig(raw);
    this.sender.setCap(this.config.dailyCap);
    this.sender.setToken(this.config.token.ok ? this.config.token.token : undefined);
    for (const space of this.config.spaces) {
      const old = before?.spaces.find((s) => s.slot === space.slot)?.room;
      if (space.room.ok && before && (!old?.ok || old.id !== space.room.id)) {
        // A space id changed during this run is always tried: no mark of /data.
        this.sender.markFresh(roomKey(space.room.id));
      }
      if (!space.room.ok && space.room.reason !== 'empty') {
        this.logger.warn(`Space ${space.number} not usable: ${space.room.reason}`);
      }
    }
    if (!this.config.token.ok) {
      this.logger.warn(`Bot token not usable: ${TOKEN_REASONS[this.config.token.reason].en}`);
    }
    this.lastStatus = undefined;
    await this.refreshStatus();
  }

  /**
   * `connected`: reads the configuration, retried without end (5 s doubling
   * to 60 s) while Gladys does not give it. Never awaited by the listener.
   */
  async connected() {
    this.connectGeneration += 1;
    const generation = this.connectGeneration;
    this.cancelRetry();
    let delay = CONFIG_RETRY.min;
    for (;;) {
      let config;
      try {
        config = await this.gladys.getConfig();
      } catch (err) {
        if (generation !== this.connectGeneration || this.stopped) {
          return;
        }
        this.logger.warn(
          `Configuration not read from Gladys (${err?.status ?? err?.code ?? 'error'}), retried in ${delay / 1000} s`,
        );
        await this.setStatus(false, T.configUnread);
        const go = await this.wait(delay);
        if (!go || generation !== this.connectGeneration || this.stopped) {
          return;
        }
        delay = Math.min(delay * 2, CONFIG_RETRY.max);
        continue;
      }
      if (generation !== this.connectGeneration || this.stopped) {
        return;
      }
      await this.start(config);
      return;
    }
  }

  wait(ms) {
    return new Promise((resolve) => {
      const handle = this.timers.setTimeout(() => {
        this.retry = undefined;
        resolve(true);
      }, ms);
      this.retry = { handle, resolve };
    });
  }

  cancelRetry() {
    if (this.retry) {
      this.timers.clearTimeout(this.retry.handle);
      this.retry.resolve(false);
      this.retry = undefined;
    }
  }

  async stop() {
    this.stopped = true;
    this.connectGeneration += 1;
    this.cancelRetry();
    this.timers.clearTimeout(this.statusTimer);
    this.statusTimer = undefined;
    this.sender.stop();
    await this.store.stop();
  }

  // --- Status ---------------------------------------------------------------------

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus || this.stopped) {
      return;
    }
    this.lastStatus = key;
    try {
      await this.gladys.setConnectionStatus(connected, message);
    } catch (err) {
      this.lastStatus = undefined;
      this.logger.debug(`Status not sent to Gladys (${err?.status ?? 'error'})`);
    }
  }

  async refreshStatus() {
    if (!this.config || this.stopped) {
      return;
    }
    this.timers.clearTimeout(this.statusTimer);
    this.statusTimer = undefined;
    const { token, spaces, dailyCap } = this.config;
    if (!token.ok) {
      await this.setStatus(false, T.statusToken(token.reason));
      return;
    }
    if (this.sender.isTokenRefused()) {
      await this.setStatus(false, T.statusTokenRefused);
      return;
    }
    if (this.sender.isPersonToken()) {
      await this.setStatus(false, T.statusPersonToken);
      return;
    }
    const summary = this.sender.summary(spaces.map((s) => (s.room.ok ? roomKey(s.room.id) : '')));
    const pauses = summary.spaces.map((s) => s.pausedMs).filter((ms) => ms > 0);
    if (pauses.length > 0) {
      // The status says when a pause ends: refreshed then.
      this.statusTimer = this.timers.setTimeout(
        () => {
          this.statusTimer = undefined;
          this.refreshStatus().catch(() => {});
        },
        Math.min(...pauses) + 1000,
      );
    }
    await this.setStatus(true, T.ready(dailyCap, spaces, summary));
  }

  // --- Sending --------------------------------------------------------------------

  log(target, outcome, kind) {
    const text = describe(outcome, this.sender.dailyCap, kind).en;
    if (outcome.result === 'accepted') {
      this.logger.debug(`${target}: ${text}`);
    } else {
      const tracking = outcome.trackingId ? ` [trackingId ${outcome.trackingId}]` : '';
      this.logger.warn(`${target}: ${text}${tracking}`);
    }
  }

  /** Gladys message to one user (onSendMessage): a 1:1 message to their Webex address. */
  async sendMessage(contact, message) {
    if (!this.config) {
      throw failure(T.noConfig);
    }
    if (!this.config.token.ok) {
      throw failure(T.tokenUnusable(this.config.token.reason));
    }
    const email = parseEmail(contact?.email);
    if (!email) {
      throw failure({
        en: 'The Webex e-mail address of "My account" is not a valid address. Nothing sent.',
      });
    }
    let built;
    try {
      built = buildMessage({ text: message?.text });
    } catch {
      throw failure({ en: 'Empty message: nothing sent.' });
    }
    const key = emailKey(email);
    const target = `Person ${this.sender.ref(key)}`;
    if (message?.file) {
      this.logger.debug(`${target}: the image of the message is not posted (text only in v1)`);
    }
    const outcome = await this.sender.send(
      key,
      { toPersonEmail: email, markdown: built.markdown },
      { budgetMs: MESSAGE_BUDGET_MS },
    );
    this.log(target, outcome, 'person');
    this.refreshStatus().catch(() => {});
    if (outcome.result !== 'accepted') {
      throw failure(describe(outcome, this.sender.dailyCap, 'person'));
    }
  }

  /** Scene action: posts in one space of the configuration; outputs { status }. */
  async sendToSpace(fields = {}) {
    if (!this.config) {
      throw failure(T.noConfig);
    }
    if (!this.config.token.ok) {
      throw failure(T.tokenUnusable(this.config.token.reason));
    }
    const slot = SPACE_SLOTS.includes(fields.space) ? fields.space : undefined;
    if (!slot) {
      throw failure({ en: 'Unknown space: choose space 1, 2 or 3. Nothing sent.' });
    }
    const space = this.config.spaces.find((s) => s.slot === slot);
    if (!space.room.ok) {
      throw failure(T.spaceUnusable(space));
    }
    let built;
    try {
      built = buildMessage({ text: fields.text, title: fields.title });
    } catch {
      throw failure({ en: 'Empty text: nothing sent.' });
    }
    const outcome = await this.sender.send(
      roomKey(space.room.id),
      { roomId: space.room.id, markdown: built.markdown },
      { budgetMs: ACTION_BUDGET_MS },
    );
    this.log(`Space ${space.number}`, outcome, 'space');
    await this.refreshStatus();
    if (outcome.result === 'accepted') {
      return { status: 'accepted' };
    }
    if (outcome.result === 'unconfirmed') {
      // Neither a success nor a failure: the scene may gate on the output.
      return { status: 'unconfirmed' };
    }
    throw failure(describe(outcome, this.sender.dailyCap, 'space'));
  }

  // --- Buttons --------------------------------------------------------------------

  /** Common checks of the two buttons; a text when the button cannot run. */
  buttonBlocked() {
    if (!this.config) {
      return T.noConfig;
    }
    if (!this.config.token.ok) {
      return T.tokenUnusable(this.config.token.reason);
    }
    const now = this.monotonic();
    if (now - this.lastButton < BUTTON_GAP_MS) {
      return T.tooSoon(this.lastButton + BUTTON_GAP_MS - now);
    }
    this.lastButton = now;
    return undefined;
  }

  notRead(answer) {
    if (answer.phase !== 'answered') {
      return T.notRead(answer.code);
    }
    if (answer.status >= 200 && answer.status < 300) {
      return T.notRead('unreadable answer');
    }
    return T.notRead(`HTTP ${answer.status}`);
  }

  /**
   * Test button: checks the token, lifts the refusals of the spaces and
   * persons (each one is tried again by its next message), then posts one
   * test message in each space set (counted in the cap).
   */
  async testBot() {
    const blocked = this.buttonBlocked();
    if (blocked) {
      return blocked;
    }
    const deadline = this.monotonic() + ACTION_BUDGET_MS;
    const answer = await this.sender.read('/people/me', { budgetMs: 8_000 });
    const ok = answer.phase === 'answered' && answer.status >= 200 && answer.status < 300;
    const me =
      ok && !answer.truncated && answer.json && typeof answer.json === 'object'
        ? answer.json
        : undefined;
    if (answer.phase === 'answered' && answer.status === 401) {
      // The identity route: the only one whose 401 refuses the token.
      this.sender.markTokenRefused(answer.token);
      this.logger.warn('Bot token refused by Webex (HTTP 401 on the identity)');
      await this.refreshStatus();
      return T.identityRefused(401);
    }
    if (!me) {
      return this.notRead(answer);
    }
    this.sender.clearTokenRefusal();
    const name = cleanName(me.displayName) || '?';
    // The identity is kept: the token of a person posts nothing, button or not.
    this.sender.noteIdentity(answer.token, me.type);
    if (me.type !== 'bot') {
      await this.refreshStatus();
      return T.identityNotBot(name);
    }
    const lifted = this.sender.liftRefusals();
    if (lifted > 0) {
      this.logger.info(`Test button: ${lifted} refused target(s) may be tried again`);
    }
    const parts = [T.identityOk(name)];
    const spaces = this.config.spaces.filter((s) => s.room.ok);
    const markdown = `${T.testText.en}\n\n${T.testText.fr}`;
    for (const space of spaces) {
      const outcome = await this.sender.send(
        roomKey(space.room.id),
        { roomId: space.room.id, markdown },
        { budgetMs: deadline - this.monotonic(), bypassRefusal: true },
      );
      this.log(`Space ${space.number} (test)`, outcome, 'space');
      const label = T.spaceLabel(space);
      const told = describe(outcome, this.sender.dailyCap, 'space');
      parts.push({ en: ` ${label.en}: ${told.en}`, fr: ` ${label.fr} : ${told.fr}` });
    }
    if (spaces.length === 0) {
      parts.push(T.noSpaceSet);
    }
    if (lifted > 0) {
      parts.push(T.lifted(lifted));
    }
    await this.refreshStatus();
    return join(...parts);
  }

  /** "List the bot's spaces": titles and ids, most recent activity first. */
  async listSpaces() {
    const blocked = this.buttonBlocked();
    if (blocked) {
      return blocked;
    }
    if (this.sender.isTokenRefused()) {
      return T.statusTokenRefused;
    }
    const answer = await this.sender.read(`/rooms?max=${MAX_SPACES_LISTED}&sortBy=lastactivity`, {
      budgetMs: ACTION_BUDGET_MS,
      maxBytes: MAX_LIST_BYTES,
    });
    const items =
      answer.phase === 'answered' &&
      answer.status >= 200 &&
      answer.status < 300 &&
      !answer.truncated
        ? answer.json?.items
        : undefined;
    if (!Array.isArray(items)) {
      // A 401 here is not a refusal of the token (secondary route).
      return this.notRead(answer);
    }
    const rows = [];
    for (const item of items) {
      const id =
        typeof item?.id === 'string' && /^[A-Za-z0-9_=-]{16,256}$/.test(item.id)
          ? item.id
          : undefined;
      if (id) {
        rows.push({ id, title: cleanName(item.title) || '?', direct: item.type === 'direct' });
      }
    }
    if (rows.length === 0) {
      return T.noSpaces;
    }
    const shown = rows.slice(0, MAX_SPACES_SHOWN);
    const lines = (lang) =>
      shown.map((r) => `\n- ${r.title}${r.direct ? ` (${T.direct[lang]})` : ''}: ${r.id}`).join('');
    const head = T.spacesHeader(shown.length, rows.length);
    return { en: `${head.en}${lines('en')}`, fr: `${head.fr}${lines('fr')}` };
  }
}
