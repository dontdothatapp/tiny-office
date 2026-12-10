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
