// -----------------------------------------------------------------------------
// Mutants of the guards of gladys-team-chat-bot. Each one breaks one guard;
// the whole suite must fail, never hang. Run one at a time in a private copy
// of the repository (never the working tree), under a RAM cap and a deadline
// that kills the whole process group:
//
//   node scripts/mutants.mjs [names...]
//   MUTANTS_REPO=<another clone> node scripts/mutants.mjs   (default: this repository)
//
// The unmodified suite runs first in the copy: red, the run stops ("baseline
// FAILED", exit 1) and no mutant is judged.
//
// Needs `memcap`, `setsid` and `timeout` (the dev VM). Not in the image. Two test files at a
// time: the RAM cap covers the whole process tree.
// -----------------------------------------------------------------------------

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(
  process.env.MUTANTS_REPO ?? join(dirname(fileURLToPath(import.meta.url)), '..'),
);
const only = process.argv.slice(2);

const S = 'src/sender.js';
const D = 'src/store.js';
const A = 'src/app.js';
const C = 'src/config.js';
const H = 'src/http.js';
const M = 'src/message.js';

/** [name, [file, from, to], ...]: each `from` must occur exactly once. */
const MUTANTS = [
  // Cap over 24 hours.
  [
    'cap-off-by-one',
    [S, 'if (recent.length >= this.dailyCap) {', 'if (recent.length > this.dailyCap) {'],
  ],
  ['cap-ignored', [S, 'if (recent.length >= this.dailyCap) {', 'if (false) {']],
  ['cap-one-hour', [S, 'now - s.mono < DAY)', 'now - s.mono < DAY / 24)']],
  [
    'cap-counts-not-sent',
    [
      S,
      "      unreserve();\n      return { result: 'not_sent', reason: answer.code };",
      "      return { result: 'not_sent', reason: answer.code };",
    ],
  ],
  ['load-future-dropped', [S, 'if (age < DAY) {', 'if (age >= 0 && age < DAY) {']],
  // Reservation written before sending, fallback budget.
  [
    'no-persist-before-send',
    [
      S,
      'const kept = this.store ? await this.store.persist(saveBudget) : false;',
      'const kept = true;',
    ],
  ],
  ['fallback-unbounded', [S, 'if (used >= FALLBACK_BUDGET) {', 'if (false) {']],
  ['fallback-off-by-one', [S, 'if (used >= FALLBACK_BUDGET) {', 'if (used > FALLBACK_BUDGET) {']],
  ['fallback-not-marked', [S, '      entry.fallback = true;\n', '']],
  ['persist-ignores-write', [D, 'return this.written >= wanted;', 'return true;']],
  [
    'persist-no-deadline',
    [D, 'return await Promise.race([attempt, late.promise]);', 'return await attempt;'],
  ],
  [
    'damaged-sends-empty',
    [
      D,
      '  if (raw.sends !== undefined && (!Array.isArray(raw.sends) || !raw.sends.every(finite))) {',
      '  if (false) {',
    ],
  ],
  ['big-file-read', [D, 'if (text.length > STORE.maxBytes) {', 'if (false) {']],
  [
    'overwrite-before-read',
    [
      D,
      '    if (!this.loaded) {\n      return;\n    }\n    while (this.writing) {',
      '    while (this.writing) {',
    ],
  ],
  [
    'no-reread-timer',
    [D, 'this.readTimer = this.timers.setTimeout(() => this.read(), STORE.retryMs);', ''],
  ],
  ['stop-unbounded', [D, 'await Promise.race([last, late.promise]);', 'await last;']],
  // Spacing and budget.
  [
    'no-spacing',
    [
      S,
      'const start = Math.max(now, this.lastStart + MIN_GAP_MS);\n    if (start + MIN_REQUEST_MS > deadline) {\n      return { result',
      'const start = now;\n    if (start + MIN_REQUEST_MS > deadline) {\n      return { result',
    ],
    [S, 'const due = Math.max(start, this.lastActual + MIN_GAP_MS);', 'const due = start;'],
  ],
  [
    'no-budget-check',
    [
      S,
      "    if (start + MIN_REQUEST_MS > deadline) {\n      return { result: 'not_sent', reason: 'busy' };",
      "    if (false) {\n      return { result: 'not_sent', reason: 'busy' };",
    ],
  ],
  // Outcomes.
  [
    '429-not-paused',
    [S, 'const pauseMs = this.pause(target, asked ?? target.step, done);', 'const pauseMs = 0;'],
  ],
  [
    '403-not-refused',
    [S, 'const REFUSED_TARGET = new Set([403, 404]);', 'const REFUSED_TARGET = new Set([404]);'],
  ],
  [
    '409-certain',
    [
      S,
      'const REFUSED_MESSAGE = new Set([400, 405, 415]);',
      'const REFUSED_MESSAGE = new Set([400, 405, 409, 415]);',
    ],
  ],
  [
    'no-answer-retried',
    [
      S,
      "      const pauseMs = this.pause(target, (target.step = nextStep(target.step)), done);\n      return { result: 'unconfirmed', reason: answer.code, pauseMs };",
      '      return this.send(key, message, { budgetMs: 20_000 });',
    ],
  ],
  [
    'no-answer-not-paused',
    [
      S,
      'const pauseMs = this.pause(target, (target.step = nextStep(target.step)), done);',
      'const pauseMs = 0;',
    ],
  ],
  ['pause-not-rechecked', [S, 'if (pausedNow > 0) {', 'if (false) {']],
  ['pause-no-min', [S, 'Math.min(PAUSE.max, Math.max(PAUSE.min, ms))', 'Math.min(PAUSE.max, ms)']],
  ['pause-no-max', [S, 'Math.min(PAUSE.max, Math.max(PAUSE.min, ms))', 'Math.max(PAUSE.min, ms)']],
  [
    'retry-after-local-clock',
    [
      S,
      'if (value && Number.isFinite(at) && Number.isFinite(date)) {',
      'if (value && Number.isFinite(at)) {',
    ],
  ],
  [
    'refusal-never-expires',
    [
      S,
      'target.refusedAt !== undefined && now - target.refusedAt < REFUSAL_MS',
      'target.refusedAt !== undefined',
    ],
  ],
  [
    'marks-never-taken-back',
    [
      S,
      '    target.adopted = true;\n    const mine',
      '    target.adopted = true;\n    return;\n    const mine',
    ],
  ],
  // Token.
  [
    '401-ignored',
    [
      S,
      "      this.markTokenRefused(token);\n      return { result: 'rejected'",
      "      return { result: 'rejected'",
    ],
  ],
  [
    'token-refusal-not-checked',
    [S, 'if (token === undefined || this.isTokenRefused()) {', 'if (token === undefined) {'],
  ],
  [
    'new-token-not-tried',
    [S, 'if (this.refusedToken !== undefined && token !== this.refusedToken) {', 'if (false) {'],
  ],
  [
    'one-fingerprint-enough',
    [
      S,
      'return fp.a === this.tokenMarks.a && fp.b === this.tokenMarks.b;',
      'return fp.a === this.tokenMarks.a;',
    ],
  ],
  [
    'rooms-401-refuses',
    [
      A,
      '    if (!Array.isArray(items)) {\n',
      '    if (answer.status === 401) {\n      this.sender.markTokenRefused(answer.token);\n    }\n    if (!Array.isArray(items)) {\n',
    ],
  ],
  [
    'identity-403-refuses',
    [
      A,
      "if (answer.phase === 'answered' && answer.status === 401) {",
      "if (answer.phase === 'answered' && answer.status >= 401 && answer.status <= 403) {",
    ],
  ],
  [
    'person-token-sends',
    [
      S,
      "    if (this.isPersonToken()) {\n      return { result: 'not_sent', reason: 'person_token' };\n    }\n    const now",
      '    const now',
    ],
  ],
  [
    'person-recheck-after-wait',
    [
      S,
      "    if (this.isPersonToken()) {\n      unreserve();\n      return { result: 'not_sent', reason: 'person_token' };",
      "    if (false) {\n      unreserve();\n      return { result: 'not_sent', reason: 'person_token' };",
    ],
  ],
  [
    'identity-not-read',
    [
      S,
      'if (this.identityOf !== token) {\n      // The identity comes first',
      'if (false) {\n      // The identity comes first',
    ],
  ],
  [
    'identity-verdict-ignored',
    [S, "this.personToken = type === 'bot' ? undefined : token;", 'this.personToken = undefined;'],
  ],
  [
    'person-verdict-kept-for-new-token',
    [
      S,
      '      this.identityOf = undefined;\n      this.personToken = undefined;\n    }\n    this.token = token;',
      '    }\n    this.token = token;',
    ],
  ],
  ['old-token-marks-kept', [S, '!this.matchesMarks(this.token)\n    ) {', 'false\n    ) {']],
  ['person-token-accepted', [A, "if (me.type !== 'bot') {", 'if (false) {']],
  ['button-no-spacing', [A, 'if (now - this.lastButton < BUTTON_GAP_MS) {', 'if (false) {']],
  // App and configuration.
  ['message-budget-too-long', [A, '{ budgetMs: MESSAGE_BUDGET_MS },', '{ budgetMs: 20_000 },']],
  [
    'unconfirmed-as-failure',
    [
      A,
      "return { status: 'unconfirmed' };",
      "throw failure(describe(outcome, this.sender.dailyCap, 'space'));",
    ],
  ],
  [
    'any-slot',
    [
      A,
      'const slot = SPACE_SLOTS.includes(fields.space) ? fields.space : undefined;',
      "const slot = fields.space ?? 'space_1';",
    ],
  ],
  [
    'token-crlf',
    [C, 'if (!/^[A-Za-z0-9_-]{20,512}$/.test(token)) {', 'if (/[\\0]/.test(token)) {'],
  ],
  ['person-id-as-room', [C, "if (type !== undefined && type !== 'ROOM') {", 'if (false) {']],
  ['oversized-parsed', [H, 'json: truncated ? undefined : parse(buffer),', 'json: parse(buffer),']],
  [
    'mention-not-neutralized',
    [M, 'const body = neutralize(cleanText(text));', 'const body = cleanText(text);'],
  ],
  [
    'title-mention-not-neutralized',
    [
      M,
      "neutralize(cleanText(title).replace(/\\s+/g, ' ')).replaceAll",
      "cleanText(title).replace(/\\s+/g, ' ').replaceAll",
    ],
  ],
  [
    'no-byte-cut',
    [M, 'const markdown = cutBytes(full, MAX_MESSAGE_BYTES);', 'const markdown = full;'],
  ],
];

function apply(file, from, to) {
  const text = readFileSync(file, 'utf8');
  const count = text.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`${count} occurrences of ${JSON.stringify(from.slice(0, 60))}`);
  }
  writeFileSync(
    file,
    text.replace(from, () => to),
  );
}

/** The whole suite in `cwd`, its process group killed at the deadline. */
function suite(cwd) {
  const started = Date.now();
  const run = spawnSync(
    'setsid',
    [
      'memcap',
      'timeout',
      '-k',
      '5',
      '300',
      'node',
      '--test',
      '--test-concurrency=2',
      '--test-timeout=60000',
    ],
    { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const out = `${run.stdout}${run.stderr}`;
  return {
    status: run.status,
    failed: /ℹ fail (\d+)/.exec(out)?.[1],
    hung: run.status === 124 || run.status === 137,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

// A private copy (node_modules copied, never linked), removed at the end.
// Only `.git` itself is left out (`.github` holds the release script a test imports).
const git = join(repo, '.git');
const work = mkdtempSync(join(tmpdir(), 'team-chat-bot-mutants-'));
let survivors = 0;
try {
  const copy = join(work, 'repo');
  cpSync(repo, copy, {
    recursive: true,
    filter: (src) => src !== git && !src.startsWith(`${git}${sep}`),
  });
  const base = suite(copy);
  console.log(`baseline: exit ${base.status}, fail ${base.failed}, ${base.seconds} s`);
  if (base.status !== 0 || base.failed !== '0') {
    console.log('baseline FAILED: the unmodified suite is red, no mutant judged');
    survivors = Infinity;
  }
  for (const [name, ...edits] of survivors === 0 ? MUTANTS : []) {
    if (only.length > 0 && !only.includes(name)) {
      continue;
    }
    const originals = new Map();
    let line;
    try {
      for (const [file, from, to] of edits) {
        const path = join(copy, file);
        if (!originals.has(path)) {
          originals.set(path, readFileSync(path, 'utf8'));
        }
        apply(path, from, to);
      }
      const run = suite(copy);
      const killed = !run.hung && run.failed !== undefined && run.failed !== '0';
      if (!killed) {
        survivors += 1;
      }
      const verdict = run.hung ? `HUNG(${run.status})` : killed ? 'KILLED' : 'SURVIVED';
      line = `${name}: ${verdict} (fail ${run.failed}, ${run.seconds} s)`;
    } catch (err) {
      survivors += 1;
      line = `${name}: ERROR ${err.message}`;
    } finally {
      for (const [path, original] of originals) {
        writeFileSync(path, original);
      }
    }
    console.log(line);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exitCode = survivors > 0 ? 1 : 0;
