'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSession, applyRecord, applyMeta, applySignal, deriveSession, helperForgettable, constants } = require('../lib/parser');
const { classifyTool, modelInfo } = require('../lib/classify');

const T0 = Date.parse('2026-01-01T10:00:00Z');
const at = (sec) => new Date(T0 + sec * 1000).toISOString();

function session() {
  return createSession('s1', '-home-demo-projects-app');
}
const prompt = (text, sec) => ({ type: 'user', timestamp: at(sec), cwd: '/home/demo/projects/app', gitBranch: 'main', message: { role: 'user', content: text } });
const request = (sec, model = 'claude-opus-5-5', effort = 'high') => ({ type: 'api-request', timestamp: at(sec), params: { model, output_config: { effort } } });
const toolUse = (id, name, input, sec, model) => ({ type: 'assistant', timestamp: at(sec), message: { model, content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } });
const toolResult = (id, sec, isError = false) => ({ type: 'user', timestamp: at(sec), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' }] } });
const reply = (text, sec) => ({ type: 'assistant', timestamp: at(sec), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn' } });

function main(s, sec) {
  return deriveSession(s, T0 + sec * 1000).agents.find((a) => a.isMain);
}

test('a new prompt starts in the planning room and records the prompt, model and effort', () => {
  const s = session();
  applyRecord(s, prompt('Fix the login bug', 0));
  applyRecord(s, request(1));
  const m = main(s, 2);
  assert.equal(m.status, 'thinking');
  assert.equal(m.room, 'planning');
  assert.equal(m.modelLabel, 'Opus 5.5');
  assert.equal(m.effort, 'high');
  const view = deriveSession(s, T0 + 2000);
  assert.equal(view.lastPrompt, 'Fix the login bug');
  assert.equal(view.project, 'app');
  assert.equal(view.branch, 'main');
});

test('tool calls move the agent to the matching room', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('t1', 'Edit', { file_path: '/x/src/app.ts' }, 1));
  let m = main(s, 2);
  assert.equal(m.status, 'working');
  assert.equal(m.room, 'dev');
  assert.equal(m.label, 'Editing app.ts');
  applyRecord(s, toolResult('t1', 2));
  applyRecord(s, toolUse('t2', 'Bash', { command: 'cd web && npm test' }, 3));
  m = main(s, 4);
  assert.equal(m.room, 'qa');
  applyRecord(s, toolResult('t2', 5, true));
  m = main(s, 6);
  assert.equal(m.status, 'thinking');
  assert.equal(m.room, 'qa', 'stays in the last room while thinking');
  assert.equal(m.history.at(-1).result, 'error');
  assert.deepEqual(deriveSession(s, T0 + 6000).qa.map((q) => q.ok), [false]);
});

test('end of turn means it is your turn, and later idle', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, reply('All done.', 3));
  let m = main(s, 10);
  assert.equal(m.status, 'needs_you');
  assert.equal(m.room, 'lobby');
  assert.equal(m.lastText, 'All done.');
  m = main(s, 3 + constants.NEEDS_YOU_MS / 1000 + 5);
  assert.equal(m.status, 'idle');
});

test('questions and plan approvals wait for you', () => {
  const s = session();
  applyRecord(s, prompt('plan it', 0));
  applyRecord(s, toolUse('q1', 'AskUserQuestion', { questions: [] }, 1));
  const m = main(s, 2);
  assert.equal(m.status, 'needs_you');
  assert.equal(m.label, 'Asking you a question');
});

test('a quick tool stuck for a while is probably waiting for permission', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('w1', 'Write', { file_path: 'a.txt' }, 1));
  assert.equal(main(s, 3).status, 'working');
  const later = main(s, 1 + constants.PERMISSION_GUESS_MS / 1000 + 2);
  assert.equal(later.status, 'needs_you');
  assert.match(later.label, /Probably waiting for your OK/);
});

test('a long shell command is not mistaken for a permission prompt', () => {
  const s = session();
  s.live = true;
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('b1', 'Bash', { command: 'npm run build' }, 1));
  assert.equal(main(s, 120).status, 'working');
});

test('helpers: the main agent waits in the break room while they work, then they leave', () => {
  const s = session();
  applyRecord(s, prompt('research', 0));
  applyRecord(s, toolUse('ag1', 'Agent', { subagent_type: 'Explore', description: 'Map the code' }, 1));
  applyMeta(s, 'abc', { agentType: 'Explore', description: 'Map the code', toolUseId: 'ag1', finished: false });
  applyRecord(s, { type: 'user', timestamp: at(1), agentId: 'abc', message: { role: 'user', content: 'Map the code' } }, 'abc');
  applyRecord(s, request(2, 'claude-haiku-5-5', 'low'), 'abc');
  applyRecord(s, toolUse('g1', 'Grep', { pattern: 'charge(' }, 3), 'abc');

  let view = deriveSession(s, T0 + 4000);
  const m = view.agents.find((a) => a.isMain);
  const h = view.agents.find((a) => !a.isMain);
  assert.equal(m.status, 'waiting_helpers');
  assert.equal(m.room, 'break');
  assert.equal(h.type, 'Explore');
  assert.equal(h.modelLabel, 'Haiku 5.5');
  assert.equal(h.effort, 'low');
  assert.equal(h.room, 'library');

  applyRecord(s, toolResult('g1', 5), 'abc');
  applyRecord(s, reply('Found it.', 6), 'abc');
  view = deriveSession(s, T0 + 7000);
  assert.equal(view.agents.find((a) => !a.isMain).status, 'done');
  // after a short while finished helpers disappear
  view = deriveSession(s, T0 + 7000 + constants.DONE_LINGER_MS + 1000);
  assert.equal(view.agents.length, 1);
});

test('background helpers keep the main agent in the break room after its turn ends', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('ag1', 'Agent', { subagent_type: 'general-purpose', description: 'x', run_in_background: true }, 1));
  applyRecord(s, toolResult('ag1', 1));
  applyRecord(s, reply('Started a helper.', 2));
  applyMeta(s, 'h1', { agentType: 'general-purpose', toolUseId: 'ag1', finished: false });
  applyRecord(s, toolUse('r1', 'Read', { file_path: 'a.md' }, 3), 'h1');
  assert.equal(main(s, 4).status, 'waiting_helpers');
  applyMeta(s, 'h1', { agentType: 'general-purpose', toolUseId: 'ag1', finished: true }, T0 + 5000);
  assert.equal(main(s, 6).status, 'needs_you');
});

test('an interrupted turn waits for you', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('t1', 'Bash', { command: 'sleep 100' }, 1));
  applyRecord(s, prompt('[Request interrupted by user]', 2));
  const m = main(s, 3);
  assert.equal(m.status, 'needs_you');
  assert.match(m.label, /Stopped/);
});

test('to-do lists come from TodoWrite', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('td', 'TodoWrite', { todos: [
    { content: 'A', activeForm: 'Doing A', status: 'completed' },
    { content: 'B', activeForm: 'Doing B', status: 'in_progress' },
  ] }, 1));
  const view = deriveSession(s, T0 + 2000);
  assert.equal(view.todos.length, 2);
  assert.equal(view.todos[1].active, 'Doing B');
});

test('system reminders and sidechain records are ignored', () => {
  const s = session();
  applyRecord(s, prompt('<system-reminder>secret context</system-reminder>Real question', 0));
  applyRecord(s, { ...toolUse('x', 'Edit', {}, 1), isSidechain: true });
  const view = deriveSession(s, T0 + 2000);
  assert.equal(view.lastPrompt, 'Real question');
  assert.equal(view.agents[0].status, 'thinking');
});

const meta = (text, sec) => ({ type: 'user', timestamp: at(sec), isMeta: true, message: { role: 'user', content: text } });
const notification = (taskId, toolUseId, status, sec) => ({
  type: 'attachment',
  timestamp: at(sec),
  attachment: {
    type: 'queued_command',
    commandMode: 'task-notification',
    prompt: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n</task-notification>`,
  },
});
function helper(s, sec) {
  return deriveSession(s, T0 + sec * 1000).agents.find((a) => !a.isMain);
}
// Main starts a helper (sync unless background) that is busy reading a file at second 3.
function withHelper(background = false) {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('ag1', 'Agent', { subagent_type: 'general-purpose', description: 'x', run_in_background: background }, 1));
  if (background) {
    applyRecord(s, toolResult('ag1', 1));
    applyRecord(s, reply('Started a helper.', 2));
  }
  applyMeta(s, 'h1', { agentType: 'general-purpose', toolUseId: 'ag1', finished: false }, T0 + 1000);
  applyRecord(s, request(2, 'claude-sonnet-5-5', 'medium'), 'h1');
  applyRecord(s, toolUse('r1', 'Read', { file_path: 'a.md' }, 3), 'h1');
  return s;
}

test('slash commands that never reach the model do not start a turn', () => {
  const s = session();
  applyRecord(s, prompt('Fix it', 0));
  applyRecord(s, reply('Done.', 2));
  applyRecord(s, prompt('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>', 5));
  assert.equal(main(s, 6).status, 'needs_you');
  assert.equal(deriveSession(s, T0 + 6000).lastPrompt, '/model');
  // a skill command does reach the model: its api-request starts the turn
  applyRecord(s, prompt('<command-message>simplify</command-message>\n<command-name>/simplify</command-name>\n<command-args>the parser</command-args>', 8));
  applyRecord(s, request(9));
  assert.equal(main(s, 10).status, 'thinking');
  assert.equal(deriveSession(s, T0 + 10000).lastPrompt, '/simplify the parser');
});

test('compaction summaries are not prompts', () => {
  const s = session();
  applyRecord(s, prompt('Fix the login bug', 0));
  applyRecord(s, reply('Done.', 2));
  applyRecord(s, { ...prompt('This session is being continued from a previous conversation…', 5), isCompactSummary: true, isVisibleInTranscriptOnly: true });
  assert.equal(main(s, 6).status, 'needs_you');
  assert.equal(deriveSession(s, T0 + 6000).lastPrompt, 'Fix the login bug');
});

test('a finished helper that is woken up again works again', () => {
  const s = withHelper(true);
  applyRecord(s, toolResult('r1', 4), 'h1');
  applyRecord(s, reply('Report.', 5), 'h1');
  applyMeta(s, 'h1', { agentType: 'general-purpose', toolUseId: 'ag1', finished: true }, T0 + 5500);
  applyRecord(s, notification('h1', 'ag1', 'completed', 6));
  assert.equal(helper(s, 7).status, 'done');
  // a follow-up message wakes it
  applyRecord(s, meta('Also check b.md', 20), 'h1');
  applyRecord(s, request(21, 'claude-sonnet-5-5', 'medium'), 'h1');
  applyRecord(s, toolUse('r2', 'Read', { file_path: 'b.md' }, 22), 'h1');
  assert.equal(helper(s, 23).status, 'working');
  assert.equal(main(s, 23).status, 'waiting_helpers');
  // an old meta file read late does not mark it done again
  applyMeta(s, 'h1', { agentType: 'general-purpose', toolUseId: 'ag1', finished: true }, T0 + 5500);
  assert.equal(helper(s, 24).status, 'working');
});

test('a helper inside one long tool call does not go stale', () => {
  const s = withHelper(true);
  applyRecord(s, toolResult('r1', 4), 'h1');
  applyRecord(s, toolUse('b1', 'Bash', { command: 'npm run build' }, 5), 'h1');
  const later = 5 + constants.STALE_MS / 1000 + 60;
  assert.equal(helper(s, later).status, 'working');
  assert.equal(main(s, later).status, 'waiting_helpers');
});

test('a background helper is done when its task notification arrives, whatever the read order', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('ag1', 'Agent', { description: 'x', run_in_background: true }, 1));
  applyRecord(s, toolResult('ag1', 1));
  applyRecord(s, reply('Started.', 2));
  applyRecord(s, notification('h1', 'ag1', 'killed', 9)); // main transcript read first
  applyRecord(s, toolUse('r1', 'Read', { file_path: 'a.md' }, 3), 'h1'); // then the helper's
  applyMeta(s, 'h1', { toolUseId: 'ag1', finished: false }, T0 + 3000); // killed helpers never get finished:true
  assert.equal(helper(s, 10).status, 'done');
  assert.equal(main(s, 10).status, 'needs_you');
  assert.equal(helper(s, 10 + constants.DONE_LINGER_MS / 1000 + 1), undefined);
});

test('stopping a helper with TaskStop ends it', () => {
  const s = withHelper(true);
  applyRecord(s, toolUse('ts1', 'TaskStop', { task_id: 'h1' }, 10));
  assert.equal(helper(s, 10).status, 'working');
  applyRecord(s, toolResult('ts1', 11));
  assert.equal(helper(s, 12).status, 'done');
});

test('a helper the main agent waited for ends when main gets its result, or is interrupted', () => {
  let s = withHelper(false);
  assert.equal(main(s, 4).status, 'waiting_helpers');
  applyRecord(s, toolResult('ag1', 8));
  assert.equal(helper(s, 9).status, 'done');

  s = withHelper(false);
  applyRecord(s, prompt('[Request interrupted by user for tool use]', 5));
  assert.equal(helper(s, 6).status, 'done');
  assert.equal(main(s, 6).status, 'needs_you');
});

test('finished helpers can be forgotten after a while', () => {
  const s = withHelper(false);
  applyRecord(s, toolResult('r1', 4), 'h1');
  applyRecord(s, reply('Report.', 5), 'h1');
  const h = s.agents.get('h1');
  assert.equal(helperForgettable(s, h, T0 + 6000), false);
  assert.equal(helperForgettable(s, h, T0 + 5000 + constants.FORGET_MS + 1000), true);
  assert.equal(helperForgettable(s, s.agents.get('main'), T0 + 999999999), false);
});

test('tool inputs are not kept in memory', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('w1', 'Write', { file_path: '/x/big.txt', content: 'x'.repeat(100000) }, 1));
  const a = s.agents.get('main');
  assert.equal(a.lastTool.input, undefined);
  assert.equal(a.pending.get('w1').input, undefined);
  assert.equal(main(s, 2).label, 'Writing big.txt');
});

test('titles: live name, then your custom title, then the generated one', () => {
  const s = session();
  applyRecord(s, prompt('Fix the login bug', 0));
  assert.equal(deriveSession(s, T0 + 1000).title, 'Fix the login bug');
  applyRecord(s, { type: 'ai-title', aiTitle: 'Login bug fix' });
  assert.equal(deriveSession(s, T0 + 1000).title, 'Login bug fix');
  applyRecord(s, { type: 'custom-title', customTitle: 'auth: login' });
  assert.equal(deriveSession(s, T0 + 1000).title, 'auth: login');
  s.liveName = 'my session';
  assert.equal(deriveSession(s, T0 + 1000).title, 'my session');
});

test('TaskCreate ids follow the tool result, so TaskUpdate finds the right item', () => {
  const s = session();
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('c1', 'TaskCreate', { subject: 'Write tests' }, 1));
  applyRecord(s, { type: 'user', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'Task #7 created successfully: Write tests' }] } });
  applyRecord(s, toolUse('u1', 'TaskUpdate', { taskId: '7', status: 'completed' }, 3));
  assert.deepEqual(deriveSession(s, T0 + 4000).todos.map((t) => [t.id, t.status]), [['7', 'completed']]);
});

test('hooks: a permission request shows at once and clears when the tool gets its result', () => {
  const s = session();
  s.live = true;
  s.hooksExact = true;
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('e1', 'Edit', { file_path: '/x/app.ts' }, 1));
  applySignal(s, { e: 'ask', tool: 'Edit', t: T0 + 1200 });
  let m = main(s, 2);
  assert.equal(m.status, 'needs_you');
  assert.equal(m.label, 'Waiting for your OK: Editing app.ts');
  // the notification ~6 s later is the same prompt
  assert.equal(applySignal(s, { e: 'notify', kind: 'permission_prompt', t: T0 + 7200 }), false);
  applyRecord(s, toolResult('e1', 30)); // approved (or denied) after a while
  m = main(s, 31);
  assert.equal(m.status, 'thinking');
});

test('hooks: no 15-second guess for sessions that report prompts exactly', () => {
  const s = session();
  s.live = true;
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('r1', 'Read', { file_path: '/x/huge.log' }, 1));
  assert.equal(main(s, 30).status, 'needs_you', 'guessing without hooks');
  s.hooksExact = true;
  assert.equal(main(s, 30).status, 'working', 'no prompt reported, so it is just slow');
});

test('hooks: a helper asking for permission walks to the waiting room; notifications are a fallback', () => {
  const s = withHelper(false);
  s.live = true;
  applyRecord(s, toolUse('b1', 'Bash', { command: 'git push' }, 4), 'h1');
  applySignal(s, { e: 'ask', tool: 'Bash', agent: 'h1', t: T0 + 4100 });
  const h = helper(s, 5);
  assert.equal(h.status, 'needs_you');
  assert.equal(h.room, 'lobby');
  assert.match(h.label, /^Waiting for your OK: /);
  assert.equal(deriveSession(s, T0 + 5000).status, 'needs_you');

  const s2 = session();
  s2.live = true;
  applyRecord(s2, prompt('go', 0));
  applyRecord(s2, toolUse('m1', 'mcp__db__query', {}, 1));
  applySignal(s2, { e: 'notify', kind: 'elicitation_dialog', t: T0 + 2000 });
  assert.equal(main(s2, 3).label, 'Waiting for your answer');
});

test('hooks: a prompt left open by a session that has exited does not wait forever', () => {
  const s = session();
  s.live = true;
  applyRecord(s, prompt('go', 0));
  applyRecord(s, toolUse('b1', 'Bash', { command: 'make' }, 1));
  applySignal(s, { e: 'ask', tool: 'Bash', t: T0 + 1100 });
  s.live = false;
  assert.equal(main(s, 30).status, 'needs_you');
  assert.notEqual(main(s, 120).label.startsWith('Waiting for your OK'), true);
});

test('classifier covers the common tools', () => {
  assert.equal(classifyTool('Bash', { command: 'git push origin main' }).room, 'ops');
  assert.equal(classifyTool('Bash', { command: 'ls -la' }).room, 'library');
  assert.equal(classifyTool('Bash', { command: 'pytest -q' }).room, 'qa');
  assert.equal(classifyTool('Bash', { command: 'docker compose up' }).room, 'ops');
  assert.equal(classifyTool('WebSearch', { query: 'x' }).room, 'library');
  assert.equal(classifyTool('mcp__Claude_Browser__computer', {}).room, 'qa');
  assert.equal(classifyTool('mcp__github__get_issue', {}).room, 'library');
  assert.equal(classifyTool('ExitPlanMode', {}).needsUser, true);
});

test('model names', () => {
  assert.deepEqual(modelInfo('claude-fable-5-2'), { family: 'fable', label: 'Fable 5.2' });
  assert.deepEqual(modelInfo('claude-sonnet-4-5-20250929'), { family: 'sonnet', label: 'Sonnet 4.5' });
  assert.deepEqual(modelInfo('claude-opus-5-5[1m]'), { family: 'opus', label: 'Opus 5.5' });
  assert.equal(modelInfo(null).family, 'unknown');
});
