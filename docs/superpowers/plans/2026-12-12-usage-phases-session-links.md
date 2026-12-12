# Usage, phases and session links: design and plan

**Goal:** Tiny Office answers "who is doing what, how close am I to my limits, and what would this cost?" at a glance, and gets you from a character to its Claude session in one click.

**Architecture:** Three new server modules with one job each (`pricing`, `ledger`, `limits`), fed into the existing snapshot the page already streams. The watcher and parser only gain session links and phases. No dependencies, Node 18+.

## Approaches

| Question | Picked | Why not the others |
| --- | --- | --- |
| Where usage limits come from | Ask the signed-in terminal `claude` (`claude -p "/usage"`), then read the structured copy it refreshes in `.claude.json` | A Claude Code mod has no Fable limit and only updates while a session runs. Calling Anthropic ourselves would mean handling the login token. |
| Where token totals come from | Count `usage` in every transcript, remember offsets, keep totals in `~/.tiny-office` | Claude Code's own `cost-state` records are written only now and then, so live sessions would lag. |
| How to open a session | The desktop app's own link, `claude://claude.ai/epitaxy/<hostSessionId>` from `~/.claude/sessions/<pid>.json` | `claude://resume` imports a session, which could duplicate one the app already has. |

## Decisions

- **Jump:** the clicked agent's panel keeps its log and gets "Open in Claude". A helper opens its parent session (there is no link to a single helper). Sessions with no app link get a "Copy resume command" button.
- **Latest steps:** the feed under the office is hidden behind a "Steps" button in the top bar, off by default, remembered.
- **Phases:** `planning, research, dev, qa, shell, waiting, needs_you, idle`. Thinking mid-task counts as the phase the agent is in. Thinking at the start of a turn counts as `research` ("Researching / thinking").
- **Tokens:** total = input + output + cache writes + cache reads, with the breakdown shown on the agent's panel. Helpers count towards their session, worktrees towards their project.
- **Cost:** tokens x current API list price. Labelled as an API-price equivalent, never as money spent.
- **Limits:** refreshed every 5 minutes, only while the office is open in a browser. `--no-limits` turns it off. Never show an old number as if it were current.

## Global constraints

- Node >= 18, no dependencies, plain CommonJS on the server and ES modules in `public/`.
- Tiny Office itself never writes to the Claude folder.
- The server never blocks: big files are read in chunks with a yield between them.
- A missing, half-written or odd-shaped file must never crash the server.

## Review focus

1. The same message is logged several times (one record per content block) and copied into forked sessions: it must count once.
2. Tiny Office restarts: totals must not double, and must survive Claude Code deleting old logs.
3. A model we have no price for: tokens count, cost says it is incomplete instead of silently being too low.
4. The terminal `claude` is signed out, missing or slow: the page explains it and everything else keeps working.
5. Clicking "Open in Claude" while the page refreshes (every few seconds) must still work.

## Tasks

### 1. `lib/pricing.js` + `test/pricing.test.js`

- `bucketKey(model, usage) -> string`: model id without date suffix or `[1m]`, plus `:fast`, `:long` (Haiku 5.5 above 100,000 prompt tokens) and `:us` where they change the price.
- `countsOf(usage) -> [input, output, write5m, write1h, read, webSearches]`.
- `costOf(buckets, overrides) -> { usd, unpriced: string[] }`.
- `readOverrides(file)`: prices Claude Code caches under `additionalModelCostsCache`, so new models are priced without an update.
- Tests: Opus 5.5 at $4 / $20 / $5 / $8 / $0.20; fast mode doubles; Haiku long prompt is 5x; a dated id prices like the plain one; an unknown model lands in `unpriced`.

### 2. `lib/ledger.js` + `test/ledger.test.js`

- `new Ledger({ claudeDir, stateFile })`, `await scan()`, `snapshot() -> { ready, since, sessions: { [id]: Usage }, projects: Usage[], total: Usage }`, `save()`.
- `Usage = { tokens, input, output, cacheWrite, cacheRead, usd, unpriced }`.
- Tests: duplicate records count once and keep the largest output; a fork's copied messages count once; helper logs add to the session; worktrees add to the project; a second scan reads only new lines; a half-written last line is picked up later; reload from disk does not double; totals survive log deletion; a corrupt state file starts fresh.

### 3. `lib/limits.js` + `test/limits.test.js`

- `new Limits({ claudeDir, isDefaultDir, cwd, run })`, `maybeRefresh(now)`, `snapshot() -> { status: 'off'|'loading'|'ok'|'signed_out'|'missing'|'error', fetchedAt, windows: [{ id, label, percent, resetsAt }] }`.
- Tests with a fake `run`: three windows from the real shape; signed out; CLI missing; a failed refresh keeps the last numbers with their time; no second call within 5 minutes; a window whose reset time has passed triggers a refresh.

### 4. Links and phases in `lib/watcher.js`, `lib/parser.js`

- Session view gains `link: { href } | { command } | null`; agent view gains `phase`; snapshot gains `phases: { [phase]: count }`.
- Tests: desktop session gets the app link and keeps it after its process ends; a malformed host id gives no link; a terminal session gets a resume command with a safely quoted folder; phases for editing, testing, thinking at turn start, thinking mid-edit, waiting, needs you.

### 5. `server.js`, demo mode

- Merge ledger and limits into the payload; `--no-limits`; demo gets made-up usage and limits.

### 6. Page

- Stats strip above the office (phases, limits, total), usage on session cards and the agent panel, a Projects list, the Steps toggle, the open/copy button.
- Check in the browser with demo and real data, at desktop and phone widths.

### 7. README

- New features, the privacy change (Claude Code contacts Anthropic for your limits), `--no-limits`, screenshot.
