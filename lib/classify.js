'use strict';
// Maps a Claude Code tool call to a room in the office, an icon and a short,
// human-readable label ("Editing server.js", "$ npm test", ...).

const path = require('path');

const ROOMS = ['planning', 'library', 'dev', 'qa', 'break', 'lobby'];

// Shell commands that only look at things -> library.
const READ_CMD = /^(cat|ls|head|tail|grep|rg|ag|find|fd|sed\s+-n|wc|tree|less|more|jq|file|stat|du|pwd|which|echo|awk|sort|uniq|diff|strings|xxd|bat|man)\b/;
// ...unless they write what they read to a file: "cat > app.js", "echo {} | tee config.json".
const WRITE_CMD = /(^|[^&>=\d-])>>?\s*(?!\/dev\/null|[&>])\S|\|\s*tee\b/;
// Shell commands that check things -> QA lab. Every other command -> dev floor.
const QA_CMD = new RegExp([
  '\\b(jest|vitest|pytest|mocha|ava|playwright|cypress|lighthouse|rspec|phpunit|tox|nox)\\b',
  '\\bxcodebuild\\b',
  '\\b(swift|go|cargo|deno|bun|dotnet|mix|gradle|gradlew|mvn)\\s+(test|vet|check|clippy|build)\\b',
  '\\b(npm|pnpm|yarn)\\s+(run\\s+)?(test|tests|lint|check|typecheck|type-check|build|e2e|ci)\\b',
  '\\b(eslint|tsc|ruff|mypy|flake8|pylint|swiftlint|prettier\\s+--check|stylelint)\\b',
  '\\bmake\\s+(test|check|lint|build)\\b',
  '\\bnode\\s+--test\\b',
  '\\bpython3?\\s+-m\\s+(pytest|unittest)\\b',
].join('|'));
const SHIP_CMD = /^(git|gh)\b|\bgit\s+(commit|push|pull|merge|rebase|checkout|switch|tag|stash)\b/;

// Shell commands that run until stopped (servers, watchers). An agent that leaves
// one running in the background is not waiting for it to finish.
const SERVER_DESC = /\b(serve|serves|serving|server)\b/i;
const SERVER_CMD = new RegExp([
  '\\bhttp[.-]server\\b',
  '\\bphp\\s+-S\\b',
  '\\b(npm|pnpm|yarn|bun)\\s+(run\\s+)?(dev|start|serve|preview|watch)\\b',
  '\\b(vite|nodemon|live-server)\\b(?!\\s+build)',
  '\\bnext\\s+(dev|start)\\b',
  '\\b(npx\\s+serve|webpack\\s+serve|ng\\s+serve)\\b',
  '\\b(uvicorn|gunicorn|flask\\s+run|rails\\s+s(erver)?|runserver)\\b',
  '\\bcompose\\s+up\\b',
  '\\bsimctl\\s+launch\\b.*\\s--console',
  '\\btail\\s+-[a-zA-Z]*[fF]\\b',
  '\\s--watch\\b',
].join('|'));

const NEEDS_USER_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);

function short(s, n = 46) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function base(p) {
  return p ? path.basename(String(p)) : '';
}

function stripCd(cmd) {
  let c = String(cmd || '').trim();
  // "cd foo && npm test" -> "npm test"
  for (let i = 0; i < 3; i++) {
    const m = c.match(/^cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)\s*(&&|;)\s*/);
    if (!m) break;
    c = c.slice(m[0].length);
  }
  return c.replace(/^(sudo|time|env(\s+\w+=\S+)*)\s+/, '');
}

/** Does this line send its output to a file? A ">" inside quotes is only text. */
function writesFile(line) {
  return WRITE_CMD.test(line.replace(/'[^']*'|"[^"]*"/g, "''"));
}

function classifyBash(input) {
  const raw = String(input.command || '');
  const cmd = stripCd(raw);
  const first = cmd.split('\n')[0];
  const label = input.description ? short(input.description) : '$ ' + short(first, 42);
  if (SHIP_CMD.test(cmd)) return { room: 'dev', icon: 'box', label };
  if (QA_CMD.test(cmd)) return { room: 'qa', icon: 'flask', label };
  if (READ_CMD.test(cmd) && !writesFile(first)) return { room: 'library', icon: 'book', label };
  return { room: 'dev', icon: 'terminal', label };
}

function prettyServer(server) {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(server)) return 'Connector';
  return server.replace(/^claude[-_]/i, '').replace(/[_-]+/g, ' ').trim() || 'Connector';
}

function classifyMcp(server, tool) {
  const s = (server + ' ' + tool).toLowerCase();
  const t = tool.toLowerCase();
  const label = `${prettyServer(server)}: ${short(tool.replace(/_/g, ' '), 28)}`;
  if (/browser|chrome|playwright|puppeteer|preview|screenshot|simulator|\bqa\b|quick_qa|visual/.test(s)) {
    return { room: 'qa', icon: 'flask', label };
  }
  if (/^(read|get|list|search|fetch|find|query|describe|view|lookup)/.test(t)) {
    return { room: 'library', icon: 'book', label };
  }
  return { room: 'dev', icon: 'gear', label };
}

function classifyTool(name, input) {
  input = input || {};
  const n = String(name || '');
  switch (n) {
    case 'Read':
      return { room: 'library', icon: 'book', label: `Reading ${base(input.file_path) || 'a file'}` };
    case 'Grep':
      return { room: 'library', icon: 'magnifier', label: `Searching for “${short(input.pattern, 26)}”` };
    case 'Glob':
    case 'LS':
      return { room: 'library', icon: 'magnifier', label: `Looking for ${short(input.pattern || input.path || 'files', 30)}` };
    case 'WebSearch':
      return { room: 'library', icon: 'globe', label: `Web search: ${short(input.query, 34)}` };
    case 'WebFetch': {
      let host = '';
      try { host = new URL(input.url).hostname.replace(/^www\./, ''); } catch (_) { /* ignore */ }
      return { room: 'library', icon: 'globe', label: `Reading ${host || 'a web page'}` };
    }
    case 'ToolSearch':
    case 'LSP':
      return { room: 'library', icon: 'magnifier', label: n === 'LSP' ? 'Asking the language server' : 'Looking up tools' };
    case 'Edit':
    case 'MultiEdit':
      return { room: 'dev', icon: 'pencil', label: `Editing ${base(input.file_path) || 'a file'}` };
    case 'Write':
      return { room: 'dev', icon: 'pencil', label: `Writing ${base(input.file_path) || 'a file'}` };
    case 'NotebookEdit':
      return { room: 'dev', icon: 'pencil', label: `Editing ${base(input.notebook_path) || 'a notebook'}` };
    case 'Bash':
      return classifyBash(input);
    case 'BashOutput':
    case 'Monitor':
      return { room: 'dev', icon: 'terminal', label: 'Watching a running command' };
    case 'KillShell':
    case 'TaskStop':
      return { room: 'dev', icon: 'terminal', label: 'Stopping a command' };
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'TaskList':
    case 'TaskGet':
      return { room: 'planning', icon: 'clipboard', label: 'Updating the to-do list' };
    case 'EnterPlanMode':
      return { room: 'planning', icon: 'clipboard', label: 'Drafting a plan' };
    case 'Skill':
      return { room: 'planning', icon: 'bulb', label: `Using skill: ${short(input.skill || input.command, 28)}` };
    case 'ExitPlanMode':
      return { room: 'lobby', icon: 'question', label: 'Waiting for you to approve the plan', needsUser: true };
    case 'AskUserQuestion':
      return { room: 'lobby', icon: 'question', label: 'Asking you a question', needsUser: true };
    case 'Agent':
    case 'Task': {
      const who = input.subagent_type || 'helper';
      return { room: 'break', icon: 'hourglass', label: `Waiting on ${who}: ${short(input.description, 30)}` };
    }
    default: {
      const m = n.match(/^mcp__(.+?)__(.+)$/);
      if (m) return classifyMcp(m[1], m[2]);
      return { room: 'dev', icon: 'gear', label: short(n || 'Working', 40) };
    }
  }
}

function isAgentTool(name) {
  return AGENT_TOOLS.has(name);
}

function isServerCommand(input) {
  input = input || {};
  return SERVER_DESC.test(String(input.description || '')) || SERVER_CMD.test(stripCd(input.command));
}

function modelInfo(id) {
  if (!id) return { family: 'unknown', label: 'Unknown model' };
  const clean = String(id).replace(/\[.*?\]$/, '');
  const fm = clean.match(/(fable|opus|sonnet|haiku)/i);
  const family = fm ? fm[1].toLowerCase() : 'other';
  const vm = clean.match(/(\d+)[-.](\d+)(?![\d])/);
  const version = vm && vm[1].length <= 2 && vm[2].length <= 2 ? `${vm[1]}.${vm[2]}` : '';
  const name = family === 'other' || family === 'unknown' ? clean : family[0].toUpperCase() + family.slice(1);
  return { family, label: version ? `${name} ${version}` : name };
}

module.exports = { ROOMS, classifyTool, isAgentTool, isServerCommand, modelInfo, NEEDS_USER_TOOLS, short };
