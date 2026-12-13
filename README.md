# Tiny Office

A pixel-art office that shows your [Claude Code](https://claude.com/claude-code) sessions at work.

Every session gets a little team: the main agent plus one character per helper (subagent). They walk between rooms as they read, write, test and wait, so a glance tells you which sessions are busy, which are waiting on helpers, and which need you.

![Tiny Office in demo mode](docs/screenshot.png)

*Demo mode, with made-up sessions.*

## Quick start

You need Node.js 18 or newer. There is nothing to install and no dependencies.

```bash
git clone https://github.com/dontdothatapp/tiny-office.git
cd tiny-office
node server.js --open
```

The office opens at <http://localhost:4317>. Start (or keep using) Claude Code in any project and its characters walk in.

Just want to look around? Run the demo, which uses made-up sessions:

```bash
node server.js --demo --open
```

## Who's who

| What you see | What it means |
| --- | --- |
| **Top colour** | The session. Everyone in the same colour works on the same session. |
| **Outfit** | The model. Fable wears a suit and tie, Opus a hoodie, Sonnet a polo, Haiku a tee and cap. |
| **Beard** | Reasoning effort. None for low, then stubble, a short beard, a full beard, and a long white wizard beard for max. |
| **Headset** | The main agent, the one talking to you. Helpers (subagents) have no headset. |
| **Speech bubble** | The current tool: pencil for edits, book for reading, flask for tests, and so on. **A yellow bubble means the session needs you.** |

Press <kbd>?</kbd>, or pick **Who's who** from the gear menu, for the same legend with pictures.

## Rooms

| Room | Who goes there |
| --- | --- |
| Planning | Agents writing to-do lists or plans, and thinking at the start of a turn |
| Library | Reading files, searching code, browsing the web |
| Dev floor | Editing and writing files |
| QA lab | Running tests, builds, linters and browser checks. The board on the wall shows the latest results. |
| Server room | Shell commands, git, deploys, MCP integrations |
| Break room | Main agents waiting for their helpers to report back, or for a background command to finish |
| Waiting for you | Sessions that finished, asked you a question, or probably need your permission |

## Following along

- **The list** shows each session, what it has cost so far (see [Usage and cost](#usage-and-cost)) and what it is doing right now. Sessions that need you are on top, and `+2` means two helpers are on it. Point at a session to see where its agent is in the office.
- **The number on a room's sign** is how many agents are in there or on their way. In the waiting room only the ones that need you count, not the ones asleep.
- **Click** anyone (or a session in the list) to read the last thing they said. **More** shows the branch, effort, tokens, your last prompt, the to-do list and recent steps.
- **Open in Claude** on that card jumps to the session in the Claude desktop app. For a session running in a terminal you get **Copy command** instead, to paste into a terminal. Helpers open the session they belong to, because Claude has no link to a single helper.
- **Send home** on that card clears someone who has nothing left to do, such as a finished session or one waiting for you. The session itself is not touched, and they walk back in as soon as something happens in it. Your browser remembers who you sent home.
- **`2 need you`** at the top goes to the next session that needs you each time you click it. The browser tab shows the same number, for example `(2) Tiny Office`.
- **The gear** has two extras that are off until you want them: **Labels** (<kbd>L</kbd>) puts what everyone is doing above their heads, and **Latest steps** (<kbd>S</kbd>) lists every step across all sessions as it happens.

## Usage and cost

The button at the top right shows the limit you are closest to reaching. Click it for the rest.

**Limits.** You see how much of your 5-hour, weekly and per-model weekly limits (such as Fable's) you have used, and when each one resets. Tiny Office gets them by running Claude Code's own `/usage` command every 5 minutes while the page is open, which uses no tokens. It needs the `claude` command, signed in to your plan:

```bash
claude auth login
```

Being signed in to the desktop app isn't enough, as it keeps its own login. To turn limits off, start Tiny Office with `--no-limits`.

**Tokens and cost.** Below the limits are the tokens each project used and what they would have cost at today's API prices. The list shows the cost of each session. If you are on a subscription you don't pay this: it is only a comparison.

- Helpers count towards their session, and worktrees towards their project.
- Most tokens are usually cache reads: the conversation so far, read again with every step at a small part of the normal price. Hover a total for the breakdown.
- It counts what is in your logs. Claude Code deletes old ones, so the total starts at the oldest log you have. Once counted, usage is kept even after its log is deleted.
- Treat the cost as an estimate. It can come out a few percent below Claude Code's own figure.
- Prices are in `lib/pricing.js`, last checked on 12 December 2026. A model without a known price is left out of the cost and named when you hover.

## How it works

Claude Code keeps a log of every session in `~/.claude/projects`. Tiny Office reads those logs about once a second, works out what each agent is doing from its latest tool calls, and streams that to the page. It also reads `~/.claude/sessions` to tell which sessions are still running.

Out of the box there are no hooks to set up, and nothing in your Claude Code settings changes. For exact permission prompts, see [below](#exact-permission-prompts-optional).

Some states are educated guesses:

- If a quick tool (an edit or a file read) hasn't finished after 15 seconds, the agent is shown as *probably* waiting for your permission. The optional hooks below replace this guess.
- A session that finished its turn shows as "your turn" for 20 minutes, then dozes off (idle). After a quiet hour it goes home, even if it is still open in Claude. Sessions that are at work, or waiting for you to answer a question or approve something, stay.
- A session that ended its turn while a background command runs (say, a timer before it checks on something) waits in the break room until the command finishes, since Claude Code wakes it then. Servers and watchers are told apart by their command and description and don't count, nor does anything still running after an hour.
- A helper is shown until it reports back, is stopped, or writes nothing for 5 minutes (an hour if it is inside one long command, such as a build).
- Reasoning effort appears only with recent Claude Code versions, which record it in the log. For older logs it shows as unknown.

The log format isn't a public API and can change between Claude Code versions. If something looks off, please open an issue.

## Exact permission prompts (optional)

Claude Code doesn't log when it shows you a permission prompt, so by default Tiny Office guesses. To make it exact, add three small hooks to your Claude Code settings:

```bash
node server.js --install-hooks
```

This adds `PermissionRequest`, `Notification` and `SessionEnd` hooks to `~/.claude/settings.json` (your old file is kept as `settings.json.tiny-office-backup`). Sessions you start afterwards show "Waiting for your OK" the moment a prompt appears, including prompts from helpers, and MCP servers asking you a question show as "Waiting for your answer". Point at `Live` at the top of the page to check that the hooks are on.

- The hooks run in the background, never block Claude Code and never answer a prompt for you.
- They write one short line per prompt to `~/.tiny-office/signals/<session>.jsonl`: the event, the tool's name and the time. Never the tool's input. The file is deleted when the session ends.
- One gap: Claude Code doesn't report the moment you click Allow. A command you approve shows as waiting until it finishes, which only shows for long ones such as builds.

To remove them:

```bash
node server.js --uninstall-hooks
```

## Privacy

- Everything runs on your machine. The server only listens on `127.0.0.1` and refuses requests addressed to any other host name.
- It only **reads** files in `~/.claude`. It never writes there. The one exception is `--install-hooks`, which you run yourself and can undo.
- No analytics, no third-party code, and Tiny Office makes no network requests itself. To show your limits it runs `claude`, which asks Anthropic for them and updates its own `~/.claude.json`. Tiny Office never touches your login. `--no-limits` turns this off.
- Token totals are saved in `~/.tiny-office/usage.json`: counts, session ids and project folders, never prompts or code. To count again from your logs, stop Tiny Office and delete that file.
- The page shows your prompts and file names, so be careful when sharing your screen.

## Options

```text
node server.js [options]

  --port <n>          Port to listen on (default 4317)
  --window <minutes>  Show sessions active in the last N minutes (default 30;
                      open ones stay for at least an hour)
  --claude-dir <dir>  Claude Code data folder (default ~/.claude)
  --demo              Show made-up sessions instead of your real ones
  --open              Open the office in your browser
  --no-limits         Don't ask Claude Code for your usage limits
  --install-hooks     Add the optional hooks for exact permission prompts
  --uninstall-hooks   Remove them again
```

## Development

```bash
npm test        # all tests (node:test, no dependencies)
npm run demo    # demo mode
```

The code:

- `lib/parser.js` turns log records into agents and decides what each one is doing.
- `lib/classify.js` maps tool calls to rooms, icons and labels.
- `lib/watcher.js` tails the log files.
- `lib/ledger.js` adds up tokens per session and project, and `lib/pricing.js` turns them into dollars.
- `lib/limits.js` gets your usage limits from Claude Code.
- `lib/demo.js` writes made-up logs for demo mode.
- `public/js/` contains the office map (`office.js`), the characters (`sprites.js`) and the app (`main.js`). Everything is drawn with rectangles, so there are no image assets.

## License

MIT. Tiny Office is an unofficial fan project and is not affiliated with or endorsed by Anthropic.
