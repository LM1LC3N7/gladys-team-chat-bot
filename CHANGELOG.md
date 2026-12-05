# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-05

### Added

- A Webex bot of yours posts in up to three spaces of the configuration (scene action "Send to a Webex
  space", outputs `accepted` / `unconfirmed`) and sends the Gladys messages addressed to a user to their
  Webex address ("My account").
- Buttons "Test the bot" (token checked, one test message per space) and "List the bot's spaces" (ids to
  copy).
- Cap of messages over 24 hours (50 by default), counted and written to `/data` before each message
  leaves; 2 messages per 24 h at most while `/data` cannot keep the count. No second attempt of a message
  that may have left; pauses (429, 423, 5xx) and refusals (403, 404) per target; a token refused by
  Webex (401) is not used until a new one is saved or a test succeeds.
- The token of a person (not a bot) is refused: its identity is read before the first message and at
  each new token; nothing is sent with it, and the status says so.

### Changed

- A message that got no answer from Webex now pauses its target (60 s doubling to 1 h), like a 5xx.
- Mentions (`<@all>`, `<@personEmail:...>`) in a scene text or title are neutralized; the stars of a
  title are escaped. Links and images in the text are left to Webex.
- A token refused before a restart is tried again when it comes back after another one.
- The fallback budget (2 messages per 24 h while `/data` is unreadable) starts again at each restart:
  said in the docs and the status.

[Unreleased]: https://github.com/LM1LC3N7/gladys-team-chat-bot/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-team-chat-bot/releases/tag/v0.1.1
