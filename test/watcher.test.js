'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Watcher } = require('../lib/watcher');

const MIN = 60 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const line = (o) => `${JSON.stringify(o)}\n`;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-test-'));
  const proj = path.join(dir, 'projects', '-home-demo-app');
  fs.mkdirSync(proj, { recursive: true });
  const w = new Watcher({ claudeDir: dir, windowMs: 30 * MIN });
  return { dir, proj, w, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
// Run a poll with discovery forced (normally it runs every 3 s).
function tick(w) {
  w.lastDiscover = 0;
  w.tick();
}

test('a file with old activity but a fresh mtime is read once, not every few seconds', (t) => {
  const { proj, w, cleanup } = setup();
  t.after(cleanup);
  const file = path.join(proj, 's1.jsonl');
  // last real activity 2 hours ago, then an untimed record appended just now
  fs.writeFileSync(file, line({ type: 'user', timestamp: iso(120 * MIN), message: { content: 'old' } }) + line({ type: 'custom-title', customTitle: 'x' }));
  tick(w);
  const v = w.version;
  let reads = 0;
  const orig = w.readFile.bind(w);
  w.readFile = (f) => {
    if (fs.statSync(f.path).size !== f.offset) reads++;
    return orig(f);
  };
  for (let i = 0; i < 5; i++) tick(w);
  assert.equal(reads, 0, 'no re-reads');
  assert.equal(w.version, v, 'no change events');
  assert.equal(w.snapshot().sessions.length, 0, 'too old to show');
});

test('a truncated transcript is read again from the top', (t) => {
  const { proj, w, cleanup } = setup();
  t.after(cleanup);
  const file = path.join(proj, 's1.jsonl');
  fs.writeFileSync(file, line({ type: 'user', timestamp: iso(1000), message: { content: 'first prompt, quite a long one' } }).repeat(3));
  tick(w);
  assert.equal(w.snapshot().sessions[0].lastPrompt, 'first prompt, quite a long one');
  fs.writeFileSync(file, line({ type: 'user', timestamp: iso(500), message: { content: 'second' } }));
  tick(w);
  tick(w);
  assert.equal(w.snapshot().sessions[0].lastPrompt, 'second');
});

test('long-finished helpers are dropped from memory until their file grows', (t) => {
  const { proj, w, cleanup } = setup();
  t.after(cleanup);
  fs.writeFileSync(path.join(proj, 's1.jsonl'), line({ type: 'user', timestamp: iso(10 * MIN), message: { content: 'go' } }) + line({ type: 'assistant', timestamp: iso(MIN), message: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' } }));
  const sub = path.join(proj, 's1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const log = path.join(sub, 'agent-h1.jsonl');
  fs.writeFileSync(log, line({ type: 'assistant', timestamp: iso(8 * MIN), message: { content: [{ type: 'text', text: 'Report.' }], stop_reason: 'end_turn' } }));
  const metaPath = path.join(sub, 'agent-h1.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify({ agentType: 'Explore', finished: true }));
  const when = new Date(Date.now() - 8 * MIN); // written when the helper first finished
  fs.utimesSync(metaPath, when, when);
  tick(w);
  const s = w.sessions.get('s1');
  assert.ok(s, 'session tracked');
  assert.equal(s.agents.has('h1'), false, 'helper forgotten');
  assert.equal(w.files.has(log), false);
  tick(w);
  assert.equal(w.files.has(log), false, 'not re-added while unchanged');
  // the helper is woken up again
  fs.appendFileSync(log, line({ type: 'api-request', timestamp: iso(0), params: { model: 'claude-haiku-5-5' } }) + line({ type: 'assistant', timestamp: iso(0), message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a' } }], stop_reason: 'tool_use' } }));
  tick(w);
  const h = w.snapshot().sessions[0].agents.find((a) => !a.isMain);
  assert.ok(h, 'helper back');
  assert.equal(h.status, 'working');
  assert.equal(h.type, 'Explore', 'meta read again');
});

// A running session, as Claude Code lists it in ~/.claude/sessions (our own pid, so it counts as alive).
function goLive(dir, info) {
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: 's1', ...info }));
}
const hello = (cwd) => line({ type: 'user', timestamp: iso(1000), cwd, message: { content: 'hi' } });

test('a desktop app session links to the app, also after its process has exited', (t) => {
  const { dir, proj, w, cleanup } = setup();
  t.after(cleanup);
  fs.writeFileSync(path.join(proj, 's1.jsonl'), hello('/home/demo/app'));
  goLive(dir, { entrypoint: 'claude-desktop', hostSessionId: 'local_00000000-0000-4000-8000-000000000001' });
  tick(w);
  const href = 'claude://claude.ai/epitaxy/local_00000000-0000-4000-8000-000000000001';
  assert.deepEqual(w.snapshot().sessions[0].link, { href });
  fs.rmSync(path.join(dir, 'sessions', '1.json'));
  tick(w);
  assert.equal(w.snapshot().sessions[0].live, false);
  assert.deepEqual(w.snapshot().sessions[0].link, { href });
});

test('a terminal session gets a resume command, with its folder quoted', { skip: process.platform === 'win32' }, (t) => {
  const { dir, proj, w, cleanup } = setup();
  t.after(cleanup);
  fs.writeFileSync(path.join(proj, 's1.jsonl'), hello("/home/demo/it's $(here)"));
  goLive(dir, { entrypoint: 'cli' });
  tick(w);
  assert.deepEqual(w.snapshot().sessions[0].link, { command: `cd '/home/demo/it'\\''s $(here)' && claude --resume s1` });
});

test('an odd app session id never becomes a link', (t) => {
  const { dir, proj, w, cleanup } = setup();
  t.after(cleanup);
  fs.writeFileSync(path.join(proj, 's1.jsonl'), hello(undefined));
  goLive(dir, { hostSessionId: 'local_1/../../evil?x="onclick' });
  tick(w);
  assert.equal(w.snapshot().sessions[0].link, null);
});

test('sessions at work keep their place, and the ones that need you come first', (t) => {
  const { proj, w, cleanup } = setup();
  t.after(cleanup);
  const use = (name, input, ago) => line({ type: 'assistant', timestamp: iso(ago), message: { content: [{ type: 'tool_use', id: name + ago, name, input }], stop_reason: 'tool_use' } });
  const log = (id, text) => fs.appendFileSync(path.join(proj, `${id}.jsonl`), text);
  const order = () => { tick(w); return w.snapshot().sessions.map((s) => s.id); };
  log('old', use('Bash', { command: 'git push' }, 9000));
  log('mid', use('Agent', { description: 'x' }, 8000));
  log('new', use('Bash', { command: 'npm test' }, 7000));
  assert.deepEqual(order(), ['new', 'mid', 'old']);
  log('old', use('Bash', { command: 'git status' }, 1000));
  assert.deepEqual(order(), ['new', 'mid', 'old'], 'fresh activity moves nobody');
  log('mid', use('AskUserQuestion', {}, 500));
  assert.deepEqual(order(), ['mid', 'new', 'old']);
});

test('an open session goes home an hour after it finished, and comes back when it wakes up', (t) => {
  const { dir, proj, w, cleanup } = setup();
  t.after(cleanup);
  const log = path.join(proj, 's1.jsonl');
  fs.writeFileSync(log, line({ type: 'assistant', timestamp: iso(0), message: { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } }));
  goLive(dir, {});
  tick(w);
  const there = (min) => w.snapshot(Date.now() + min * MIN).sessions.length === 1;
  assert.equal(there(59), true, 'asleep, but still in');
  assert.equal(there(61), false);
  w.windowMs = 120 * MIN;
  assert.equal(there(61), true, 'a longer --window keeps it longer');
  w.windowMs = 30 * MIN;
  fs.appendFileSync(log, line({ type: 'user', timestamp: iso(-90 * MIN), message: { content: 'one more thing' } }));
  tick(w);
  assert.equal(there(91), true, 'a new prompt brings it back');
  assert.equal(there(152), false, 'an hour without a reply is not work');
});

test('an open session that is at work or waiting for your answer never goes home', (t) => {
  for (const [name, input] of [['AskUserQuestion', {}], ['ExitPlanMode', {}], ['Bash', { command: 'npm test' }]]) {
    const { dir, proj, w, cleanup } = setup();
    t.after(cleanup);
    goLive(dir, {});
    fs.writeFileSync(path.join(proj, 's1.jsonl'), line({ type: 'assistant', timestamp: iso(0), message: { content: [{ type: 'tool_use', id: name, name, input }], stop_reason: 'tool_use' } }));
    tick(w);
    assert.equal(w.snapshot(Date.now() + 180 * MIN).sessions.length, 1, name);
  }
});
