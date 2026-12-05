# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human contributors.

## What this is

A Gladys Assistant **external integration** (Node.js 22+, ESM, no build step) in its own sandboxed Docker
container, talking to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js), its only
runtime dependency. A send-only team chat bot on the Webex REST API (the user's own bot token).

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
npm run lint && npm run format:check
node scripts/mutants.mjs [names...]       # mutants of the guards, in a private copy
npx github:GladysAssistant/integration-store .   # store admission checks
```

## Architecture

```
index.js            SDK wiring only (src/handlers.js registers the handlers)
src/app.js          ChatBotApp: configuration, status, scene action, messages, buttons
src/sender.js       every request: 24 h cap written before sending, fallback budget, spacing,
                    pauses, refusals, refused token, no retry
src/http.js         one HTTPS request to webexapis.com: not_sent / no_answer / answered
src/message.js      the Markdown, text cleaning and cuts (characters, bytes)
src/config.js       configuration checks (token, space ids, e-mail)
src/store.js        /data/state.json (no token, id, address or text ever); persist() before a send
src/i18n.js         user texts (en, fr)
test/kit/           parts of gladys-testkit (loopback servers, clocks)
scripts/cover.mjs   cover.png (no logo); scripts/mutants.mjs: mutation run
```

## Rules

- **No Cisco trademark** in the name, the logo, the repository name (Webex terms § 4.3); "Webex" only as
  a reference in texts, with the non-affiliation notice. No logo on the cover.
- **The token is a secret**: never in a log, a status, an error, `/data`. E-mail addresses and space ids
  are not logged either (`Sender.ref()` or "space N").
- **The cap is counted before sending**: the reservation reaches `/data` (`Store.persist`, 1 s) or the
  message uses the fallback budget of 2 per 24 h. Never a second attempt of a request that may have
  left; only `not_sent` gives the slot back.
- Only the identity route (`GET /people/me`) and `POST /messages` may refuse the token on a 401.
- **No send without a scene action, a Gladys message or the test button**; nothing is received.
- Decisions read the monotonic clock once (`monotonic()`); the wall clock only dates `/data`.
- `/data` unreadable is not empty: never overwritten before a read succeeded; nothing waits for it
  longer than its budget; `stop()` waits 2 s at most.
- **Keys are forever**: `bot_token`, `space_1_id`…`space_3_name`, `max_messages_per_day`, `email`
  (contact), `test_bot`, `list_spaces`, `send_to_space` and its fields and output.
- **Versions**: 0.1.0 by hand before the first release, then the Release workflow only. Never a version
  written in `src/` or in a test (read `package.json`).
- **Changelog**: every user-visible change under `## [Unreleased]`.
- **User-facing text** in English and French: manifest, `src/i18n.js`, `docs/en.md` / `docs/fr.md`.
  The token is described as kept by Gladys in its database, never shown again, sent only to Webex.
- Comments explain why, in English. Tests never reach Webex; test tokens are built at run time.
