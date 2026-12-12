'use strict';
// Demo mode: writes made-up Claude Code transcripts into a temporary folder,
// so the real watcher + parser pipeline has something to show. No real data.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let stopped = false;
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, stopped ? 0 : ms); if (t.unref) t.unref(); });
const rid = (n = 12) => crypto.randomBytes(n).toString('hex').slice(0, n);

class DemoAgent {
  constructor(file, common) {
    this.file = file;
    this.common = common; // sessionId, cwd, gitBranch, agentId?
    this.context = 20000; // tokens in the conversation so far
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  write(rec) {
    if (stopped) return;
    const line = { ...rec, ...this.common, timestamp: new Date().toISOString() };
    if (!this.common.agentId) delete line.agentId;
    line.isSidechain = !!this.common.agentId;
    fs.appendFileSync(this.file, JSON.stringify(line) + '\n');
  }

  request() {
    this.write({ type: 'api-request', params: { model: this.model, output_config: { effort: this.effort } } });
  }

  // A made-up reply, with the token counts a real one has.
  reply(content, stop_reason) {
    const added = 1500 + Math.floor(Math.random() * 6000);
    this.write({
      type: 'assistant',
      message: {
        id: 'msg_demo_' + rid(), model: this.model, role: 'assistant', content, stop_reason,
        usage: {
          input_tokens: 3, output_tokens: 300 + Math.floor(Math.random() * 1800),
          cache_creation_input_tokens: added, cache_read_input_tokens: this.context,
        },
      },
    });
    this.context = Math.min(this.context + added, 180000);
  }

  prompt(text) {
    this.write({ type: 'user', message: { role: 'user', content: text } });
  }

  startTool(name, input) {
    const id = 'toolu_demo_' + rid();
    this.request();
    this.reply([{ type: 'tool_use', id, name, input }], 'tool_use');
    return id;
  }

  finishTool(id, error = false) {
    this.write({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: error ? 'failed' : 'ok', is_error: error }] },
    });
  }

  async tool(name, input, ms, error = false) {
    const id = this.startTool(name, input);
    await sleep(ms);
    this.finishTool(id, error);
    await sleep(500);
  }

  async think(ms) {
    this.request();
    await sleep(ms);
  }

  say(text) {
    this.request();
    this.reply([{ type: 'text', text }], 'end_turn');
  }
}

class DemoSession {
  constructor(root, { project, branch, title, model, effort }, idx) {
    this.root = root;
    this.id = crypto.randomUUID();
    this.projectKey = '-home-demo-projects-' + project;
    this.projectDir = path.join(root, 'projects', this.projectKey);
    const cwd = '/home/demo/projects/' + project;
    this.main = new DemoAgent(path.join(this.projectDir, this.id + '.jsonl'), { sessionId: this.id, cwd, gitBranch: branch });
    this.main.model = model;
    this.main.effort = effort;
    this.cwd = cwd;
    this.branch = branch;
    fs.mkdirSync(this.projectDir, { recursive: true });
    this.main.write({ type: 'ai-title', aiTitle: title });
    this.writeHistory(idx);
    fs.writeFileSync(
      path.join(root, 'sessions', `demo-${idx}.json`),
      JSON.stringify({ pid: process.pid, sessionId: this.id, cwd, name: title, status: 'busy' })
    );
  }

  // Last week's sessions: too old to show up in the office, but they count in the totals.
  writeHistory(idx) {
    const when = new Date(Date.now() - (3 + idx) * 24 * 60 * 60 * 1000);
    const size = [31, 18, 4, 9, 22, 6][idx % 6];
    const usage = { input_tokens: 900 * size, output_tokens: 14000 * size, cache_creation_input_tokens: 90000 * size, cache_read_input_tokens: 2600000 * size };
    const file = path.join(this.projectDir, crypto.randomUUID() + '.jsonl');
    const message = { id: 'msg_demo_' + rid(), model: this.main.model, role: 'assistant', content: [], stop_reason: 'end_turn', usage };
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', timestamp: when.toISOString(), cwd: this.cwd, message }) + '\n');
    fs.utimesSync(file, when, when);
  }

  async helper({ type, description, model, effort, steps, summary }) {
    const toolId = this.main.startTool('Agent', { subagent_type: type, description, prompt: description });
    const agentId = 'a' + rid(16);
    const dir = path.join(this.projectDir, this.id, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const metaPath = path.join(dir, `agent-${agentId}.meta.json`);
    const meta = { agentType: type, description, toolUseId: toolId, finished: false };
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const sub = new DemoAgent(path.join(dir, `agent-${agentId}.jsonl`), {
      sessionId: this.id, cwd: this.cwd, gitBranch: this.branch, agentId,
    });
    sub.model = model;
    sub.effort = effort;
    sub.prompt(description);
    await sub.think(900);
    for (const [name, input, ms] of steps) await sub.tool(name, input, ms);
    sub.say(summary);
    if (!stopped) fs.writeFileSync(metaPath, JSON.stringify({ ...meta, finished: true }));
    await sleep(300);
    this.main.finishTool(toolId);
  }
}

const todos = (items, doneCount) =>
  items.map((content, i) => ({
    content,
    activeForm: content,
    status: i < doneCount ? 'completed' : i === doneCount ? 'in_progress' : 'pending',
  }));

const CHECKOUT_TODOS = [
  'Map every call to the old payments client',
  'Add a Payments v2 client behind a feature flag',
  'Move checkout to the new client',
  'Update the checkout tests',
  'Remove dead code paths',
];

const SCENARIOS = [
  {
    project: 'shop-app', branch: 'refactor/checkout', title: 'Refactor checkout to Payments v2',
    model: 'claude-fable-5-2', effort: 'max',
    async run(s) {
      const m = s.main;
      m.prompt('Refactor the checkout flow to use the Payments v2 API, keep the old client behind a flag');
      await m.think(900);
      await m.tool('TodoWrite', { todos: todos(CHECKOUT_TODOS, 0) }, 600);
      await Promise.all([
        s.helper({
          type: 'Explore', description: 'Map payment call sites', model: 'claude-haiku-5-5', effort: 'low',
          summary: 'Found 14 call sites across 6 files.',
          steps: [
            ['Grep', { pattern: 'payments.charge(' }, 3000],
            ['Read', { file_path: 'src/checkout/submit.ts' }, 3500],
            ['Glob', { pattern: 'src/**/*payment*.ts' }, 2000],
            ['Read', { file_path: 'src/payments/client.ts' }, 4000],
            ['Grep', { pattern: 'refund(' }, 3000],
          ],
        }),
        s.helper({
          type: 'general-purpose', description: 'Audit payment error handling', model: 'claude-sonnet-5-5', effort: 'medium',
          summary: 'Three places swallow declined-card errors.',
          steps: [
            ['Read', { file_path: 'src/payments/errors.ts' }, 4500],
            ['WebFetch', { url: 'https://docs.example.com/payments/v2/errors' }, 5000],
            ['Read', { file_path: 'src/checkout/retry.ts' }, 4000],
            ['Grep', { pattern: 'catch (e)' }, 3000],
          ],
        }),
      ]);
      await m.tool('TodoWrite', { todos: todos(CHECKOUT_TODOS, 1) }, 400);
      await m.tool('Write', { file_path: 'src/payments/v2/client.ts' }, 4000);
      await m.tool('Edit', { file_path: 'src/checkout/submit.ts' }, 4000);
      await m.tool('TodoWrite', { todos: todos(CHECKOUT_TODOS, 3) }, 400);
      await m.tool('Bash', { command: 'npm test -- checkout', description: 'Run checkout tests' }, 6000, true);
      await m.tool('Edit', { file_path: 'src/checkout/retry.ts' }, 3500);
      await m.tool('Bash', { command: 'npm test -- checkout', description: 'Run checkout tests' }, 6000);
      await m.tool('TodoWrite', { todos: todos(CHECKOUT_TODOS, 5) }, 400);
      m.say('Checkout now runs on Payments v2. The old client stays behind `payments.legacy`.');
      await sleep(16000);
    },
  },
  {
    project: 'auth-service', branch: 'fix/flaky-login', title: 'Fix the flaky login test',
    model: 'claude-opus-5-5', effort: 'high',
    async run(s) {
      const m = s.main;
      m.prompt('The login e2e test fails about 1 in 5 runs on CI. Find out why and fix it.');
      await m.think(700);
      await m.tool('Bash', { command: 'npx playwright test login.spec.ts --repeat-each=5' }, 9000, true);
      await m.tool('Read', { file_path: 'tests/login.spec.ts' }, 3000);
      await m.tool('Grep', { pattern: 'waitForTimeout' }, 2500);
      await m.tool('Read', { file_path: 'src/session/refresh.ts' }, 3000);
      await m.think(2500);
      await m.tool('Edit', { file_path: 'tests/login.spec.ts' }, 5000);
      await m.tool('Bash', { command: 'npx playwright test login.spec.ts --repeat-each=5' }, 8000);
      await m.tool('Bash', { command: 'git commit -am "Wait for session refresh in login test"' }, 3000);
      m.say('Fixed: the test clicked before the session refresh finished. 25/25 runs pass now.');
      await sleep(12000);
    },
  },
  {
    project: 'docs-site', branch: 'main', title: 'Draft release notes for 2.3',
    model: 'claude-sonnet-5-5', effort: 'medium',
    async run(s, first) {
      const m = s.main;
      if (first) {
        m.prompt('Draft the release notes for 2.3 from the changelog');
        await m.tool('Read', { file_path: 'CHANGELOG.md' }, 200);
        await m.tool('Write', { file_path: 'release-notes/2.3.md' }, 200);
        m.say('Draft is in release-notes/2.3.md. Want me to add screenshots of the new export menu?');
        await sleep(24000);
      }
      m.prompt('Yes, add a short section about the export menu');
      await m.think(1500);
      await m.tool('Read', { file_path: 'src/export/menu.tsx' }, 3000);
      await m.tool('Edit', { file_path: 'release-notes/2.3.md' }, 4000);
      m.say('Added an "Export anywhere" section. Ready for review.');
      await sleep(20000);
    },
  },
  {
    project: 'roadmap', branch: 'main', title: 'Plan the Q1 roadmap',
    model: 'claude-opus-5-5', effort: 'xhigh',
    async run(s) {
      const m = s.main;
      m.prompt('Help me plan Q1: we have 3 engineers and want to grow paid conversions');
      await m.tool('EnterPlanMode', {}, 600);
      await m.tool('TodoWrite', { todos: todos(['Review last quarter', 'Benchmark pricing pages', 'Draft three bets', 'Estimate effort'], 0) }, 500);
      await m.think(7000);
      await m.tool('WebSearch', { query: 'pricing page conversion benchmarks 2026' }, 5000);
      await m.tool('WebFetch', { url: 'https://example.com/blog/pricing-experiments' }, 4000);
      await m.tool('Write', { file_path: 'plans/q1.md' }, 4000);
      const id = m.startTool('ExitPlanMode', { plan: 'Three bets for Q1' });
      await sleep(12000);
      m.finishTool(id);
      await m.tool('TodoWrite', { todos: todos(['Review last quarter', 'Benchmark pricing pages', 'Draft three bets', 'Estimate effort'], 4) }, 500);
      m.say('Plan saved to plans/q1.md.');
      await sleep(10000);
    },
  },
  {
    project: 'pocket-app', branch: 'feature/dark-settings', title: 'Dark mode for Settings',
    model: 'claude-fable-5-2', effort: 'medium',
    async run(s) {
      const m = s.main;
      m.prompt('Add dark mode support to the Settings screen');
      await m.think(600);
      await m.tool('Edit', { file_path: 'App/Settings/SettingsView.swift' }, 7000);
      await m.tool('Edit', { file_path: 'App/Theme/Colors.swift' }, 5000);
      await m.tool('Bash', { command: 'xcodebuild test -scheme Pocket -destination "platform=iOS Simulator,name=iPhone 17"' }, 9000);
      await m.tool('mcp__ios_simulator__screenshot', {}, 3000);
      await m.tool('Bash', { command: 'git push -u origin feature/dark-settings' }, 4000);
      m.say('Settings now follows the system appearance. Screenshots attached.');
      await sleep(14000);
    },
  },
  {
    project: 'api-gateway', branch: 'chore/deps', title: 'Bump dependencies',
    model: 'claude-haiku-5-5', effort: 'low',
    async run(s) {
      const m = s.main;
      m.prompt('Update our dependencies to the latest minor versions');
      await m.tool('Bash', { command: 'npm outdated' }, 6000);
      await m.tool('Bash', { command: 'npm install express@^5.2 zod@^4.1' }, 7000);
      await m.tool('Bash', { command: 'npm test' }, 6000);
      await m.tool('Bash', { command: 'git commit -am "Bump express and zod"' }, 3000);
      m.say('Updated 2 packages, tests pass.');
      await sleep(9000);
    },
  },
];

// Made-up plan limits, with the same two methods as the real ones (lib/limits.js).
function demoLimits() {
  const startedAt = Date.now();
  const HOUR = 60 * 60 * 1000;
  return {
    maybeRefresh: async () => false,
    snapshot(now = Date.now()) {
      const used = Math.min(20, (now - startedAt) / 60000);
      const window = (id, label, percent, resetsAt) => ({ id, label, percent: Math.round(percent), resetsAt });
      return {
        status: 'ok',
        fetchedAt: now,
        windows: [
          window('session', '5-hour', 62 + used, startedAt + 2.4 * HOUR),
          window('weekly_all', 'Weekly', 38 + used / 5, startedAt + 76 * HOUR),
          window('weekly_scoped:Fable', 'Fable weekly', 81 + used / 5, startedAt + 76 * HOUR),
        ],
      };
    },
  };
}

function startDemo() {
  stopped = false;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-demo-'));
  fs.mkdirSync(path.join(root, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  SCENARIOS.forEach((sc, i) => {
    const s = new DemoSession(root, sc, i);
    (async () => {
      let first = true;
      while (!stopped) {
        await sc.run(s, first);
        first = false;
      }
    })().catch(() => {});
  });
  return {
    claudeDir: root,
    limits: demoLimits(),
    stop() {
      stopped = true;
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch (_) {
        /* ignore */
      }
    },
  };
}

module.exports = { startDemo };
