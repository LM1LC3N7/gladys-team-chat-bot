# gladys-team-chat-bot

A team chat bot for [Gladys Assistant](https://gladysassistant.com): a **Webex bot of yours** posts the
messages of your scenes in up to three spaces you choose, and the messages Gladys addresses to you in a
1:1 chat. Send only. External integration (Docker), Node.js 22+, Apache-2.0.

Unofficial integration, not affiliated with nor endorsed by Cisco. Webex and Cisco are trademarks of
Cisco Systems, Inc.; the Webex developer terms (section 4.3) forbid them in the name and logo of an app,
so this integration has a descriptive name and no logo. **Never tested with a real Webex account**: the
tests run against a fake server written from the Webex REST API documentation.

- Guide: [English](docs/en.md) · [Français](docs/fr.md) (setup, limits, privacy).
- Scene action **Send to a Webex space** (outputs `accepted` / `unconfirmed`), messages to users through
  **My account** (Webex e-mail address), buttons **Test the bot** and **List the bot's spaces**.
- A cap of messages over 24 hours, counted and written to `/data` before each message leaves (2 per
  24 h at most when `/data` cannot keep it); a message that may have left is never sent again.

## Development

```bash
npm install
npm test                         # node --test --test-timeout=60000
npm run lint && npm run format:check
node scripts/mutants.mjs         # mutants of the guards, in a private copy
```

See [CLAUDE.md](CLAUDE.md) for the architecture and the rules, [TODO.md](TODO.md) for the decisions.
