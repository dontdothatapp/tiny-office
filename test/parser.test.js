'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSession, applyRecord, applyMeta, deriveSession, constants } = require('../lib/parser');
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
