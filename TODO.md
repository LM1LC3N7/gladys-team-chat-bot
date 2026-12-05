# TODO

## Decisions

- **Version 0.1.0** set by hand (package.json, lock, manifest, `docker_image`), before the first release.
- **SDK `^0.16.1`**, the latest on npm on 2026-12-05 (registry `dist-tags.latest`).
- **Name and logo**: Webex developer terms (developer.webex.com/terms-of-service, read 2026-12-05) § 4.3:
  no Cisco trademark or part of it in the name or logo of an app. Hence the descriptive name "Team chat
  bot" (repository `gladys-team-chat-bot`, Louis's default for lot 29), "Webex" only as a reference in
  descriptions with the non-affiliation notice, and **no logo** on the cover (Louis's logo rule has this
  exception). § 8.3: distribution allowed integrated in the app. § 8.11: a privacy policy is presented to
  the users: section "Privacy" of the guides. § 8.1: no crawling nor unusual spike (see receiving below).
- **Access**: each user creates their own bot on developer.webex.com (self-service, free); the bot token
  goes in the configuration. API alive on 2026-12-05 (`GET webexapis.com/v1/people/me` without token:
  401 "requires a valid access token").
- **Send only** (`type: "communication"`, `messaging.receive: false`). **Receiving commands is out of
  v1**: Webex delivers incoming messages to a bot through a public webhook (Gladys is not reachable from
  the Internet) or by polling `GET /messages` per space (bots only see messages that mention them in
  group spaces; one request per space every few seconds, which § 8.1 and the rate limits make risky, and
  untestable without a real account). The Webex JS SDK websocket (device registration) is not part of
  the documented REST API. To revisit if users ask (polling of 1:1 rooms with `GET /rooms?type=direct&sortBy=lastactivity`, linking by code).
- **Targets fixed in the configuration**: three space slots (`space_N_id`, `space_N_name`); the scene
  action picks a slot, never a free id. Personal messages go to the user's own address in "My account"
  (`toPersonEmail`). Space ids checked: id characters only; when the id decodes to a Webex resource
  type, it must be `ROOM` (a person or message id is refused with an explanation).
- **Cap over 24 hours** (sliding): 50 by default, 1 to 500, on all messages (spaces, persons, tests),
  reserved before any wait (concurrent messages cannot pass it together) and **written to `/data`
  before the request** (`Store.persist`, 1 s budget). Not kept in time (unreadable, slow, write failing):
  fallback budget of **2 per 24 h** in memory, then "nothing sent"; **it starts again at 2 at each
  restart** (memory only; 3 restarts in a day with `/data` unreadable = 6 messages), said in the docs and
  the status. A damaged file (truncated JSON, not
  an object, `sends` of the wrong type, over 1 MB, EISDIR, EIO, EACCES) is unreadable, never an empty
  counter. A date in the future counts as "now" (the count never goes down).
- **Outcomes of `POST /messages`** (Webex "API errors" page): 2xx accepted; 401 token refused; 403/404
  target refused 24 h; 400/405/415 message refused (certain). Everything else (429, 423, 409, 410, 428,
  3xx, 5xx, other) and **no answer at all** (timeout, connection cut after the body left) "may have been
  posted": counted, never sent again, target paused (Retry-After kept, read against the `Date` header for
  a date; else 60 s doubling to 1 h; 60 s to 6 h, persisted).
- **No retry at all**; `not_sent` (failed before the body left) gives the slot back.
- **Token refusal**: 401 on `GET /people/me` (test button) or on `POST /messages`. In memory the refused
  value is kept exactly (any other value is tried); in `/data` two 8-bit salted fingerprints under
  different labels (`token-a`, `token-b`), both must match at restart (a new token matches by chance 1 in
  65536; a test with a fixed salt and a colliding first fingerprint checks it is tried). Lifted by a new
  token or a successful test. A 401/403 on `GET /rooms`, a 403 on the identity, an answer cut or
  unreadable: "not read", never a refusal.
- **Token of a person** (`type` ≠ `bot` on `/people/me`): read before the first message and at each
  new token (not counted, in the 3.5 s budget of the message, bounded by it: "busy" when it cannot be
  read in time); a person's token sends nothing (`person_token`, status not connected), kept in memory
  only (a restart reads it again), never persisted; a new token is always tried, going back to a token
  reads it again. 403, a 5xx or an unreadable identity does not block (the message goes); a 401 on it
  refuses the token. The test button feeds the same verdict and posts no test message.
- **Spacing**: one request at a time, 500 ms between two starts. Buttons that read Webex: once every 5 s.
- **Budgets**: Gladys messages 3.5 s (the core waits 5 s), scene action and buttons 20 s (declared 30 s),
  one request 15 s at most, none started with less than 1 s left.
- **Bodies**: read up to 16 KB (identity, errors) or 256 KB (spaces) whatever the Content-Type, JSON only
  when it parses; a cut body is never parsed. Redirects not followed. Webex `trackingId` logged on errors.
- **Markdown**: sent as `markdown` (title as a bold first line), text cut at 4096 characters then the
  whole at 7000 bytes (Webex limit 7439 bytes). Images (`message.file`) not posted in v1. `<@` is
  neutralized (zero-width space) in text and title, the stars of a title are escaped; links and images
  written in the text go as they are (documented).
- **429 is per target** (as the brief says: a target in trouble pauses only itself). Not verified whether
  Webex applies a 429 to the whole token: no request to Webex was made to read its rate-limit page. If it
  does, a common pause for a 429 (its `Retry-After`) is the change to make; the cost today is at most one
  message per target in the same 429, counted and paused one by one.
- **User-Agent** `gladys-team-chat-bot/<version from package.json> (+https://github.com/LM1LC3N7/gladys-team-chat-bot)`.
- **Category** `notifications`; no `countries` (world wide); no `keywords`.
- **Tests** on a fake Webex built from the documentation (synthetic fixtures), never the real service.

## Not verified

- Not installed in the Gladys sandbox (`gi install`) for milestone 1: the VM had no memory to spare.
- Never tested with a real Webex account: the answers (status codes, `Retry-After`, `trackingid`
  header, `/rooms` fields) follow the documentation.
- Rendering of the Markdown in Webex clients (the zero-width space after `<` of a neutralized mention, the escaped stars of a title).
- The behaviour of `toPersonEmail` for an address outside the bot's organisation (documented as allowed).

## Later

- Receiving commands (see above), images (multipart upload), more than three spaces.
- `keywords` for the store: webex, bot, chat, team, notification, message.

## Next patch

- Review r2 minors (`_lots/lot29/reviews/team-chat-bot-r2.md`): a 429 on `POST /messages` is per bot (Webex REST API Basics): one shared pause would be better than one pause per target; an identity check answering 403 is remembered as "bot" for the whole life of the token (a person token without `spark:people_read` can post): re-check later; a slow identity (> 1.75 s) is read again for each message.
