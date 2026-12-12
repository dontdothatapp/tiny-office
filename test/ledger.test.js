'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Ledger } = require('../lib/ledger');

const APP = '-home-demo-app';
let clock = Date.parse('2026-01-01T10:00:00Z');
const line = (o) => `${JSON.stringify(o)}\n`;
// One reply as Claude Code logs it. 1 input + `out` output tokens.
const reply = (id, out, extra = {}) =>
  line({
    type: 'assistant', timestamp: new Date((clock += 1000)).toISOString(), cwd: '/home/demo/app',
    message: { id, model: 'claude-opus-5-5', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: out } },
    ...extra,
  });

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'office', 'usage.json');
  const write = (rel, text, append) => {
    const p = path.join(dir, 'projects', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    (append ? fs.appendFileSync : fs.writeFileSync)(p, text);
    return p;
  };
  return { dir, stateFile, write, open: () => new Ledger({ claudeDir: dir, stateFile }) };
}

test('adds up tokens and API cost per session, per project and in total', async (t) => {
  const { write, open } = setup(t);
  write(`${APP}/s1.jsonl`, line({ type: 'user', message: { content: 'hi' } }) + reply('m1', 100) + reply('m2', 50));
  write(`${APP}/s2.jsonl`, reply('m3', 10));
  write('-home-demo-other/s3.jsonl', reply('m4', 1000, { cwd: '/home/demo/other' }));
  const l = open();
  assert.equal(l.snapshot().ready, false, 'nothing is claimed before the first scan');
  await l.scan();
  const v = l.snapshot();
  assert.equal(v.ready, true);
  assert.equal(v.sessions.s1.tokens, 152);
  assert.equal(v.sessions.s1.output, 150);
  assert.ok(Math.abs(v.sessions.s1.usd - (2 * 4 + 150 * 20) / 1e6) < 1e-12);
  assert.deepEqual(v.projects.map((p) => [p.name, p.tokens, p.sessions]), [['other', 1001, 1], ['app', 163, 2]], 'most expensive first');
  assert.equal(v.total.tokens, 1164);
  assert.equal(v.since, Date.parse('2026-01-01T10:00:01Z'));
});

test('a reply logged once per content block counts once, at its final size', async (t) => {
  const { write, open } = setup(t);
  const file = `${APP}/s1.jsonl`;
  write(file, reply('m1', 3) + reply('m1', 3));
  const l = open();
  await l.scan();
  assert.equal(l.snapshot().sessions.s1.output, 3);
  write(file, reply('m1', 90), true); // the last block is written later, with the real count
  await l.scan();
  assert.equal(l.snapshot().sessions.s1.output, 90);
  assert.equal(l.snapshot().sessions.s1.input, 1);
});

test('history copied into a forked session counts once', async (t) => {
  const { write, open } = setup(t);
  write(`${APP}/s1.jsonl`, reply('m1', 100));
  const l = open();
  await l.scan();
  write(`${APP}/s2.jsonl`, reply('m1', 100) + reply('m2', 5));
  await l.scan();
  const v = l.snapshot();
  assert.equal(v.sessions.s2.output, 5, 'only what the fork added');
  assert.equal(v.total.output, 105);
});

test('helpers count towards their session, worktrees towards their project', async (t) => {
  const { write, open } = setup(t);
  write(`${APP}/s1.jsonl`, reply('m1', 1));
  write(`${APP}/s1/subagents/agent-h1.jsonl`, reply('h1', 20));
  write(`${APP}--claude-worktrees-fix-1/s2.jsonl`, reply('w1', 300, { cwd: '/home/demo/app/.claude/worktrees/fix-1' }));
  const l = open();
  await l.scan();
  const v = l.snapshot();
  assert.equal(v.sessions.s1.output, 21);
  assert.deepEqual(v.projects.map((p) => [p.name, p.output, p.sessions]), [['app', 321, 2]]);
});

test('the project is named after its folder, even when the agent worked in a subfolder', async (t) => {
  const { write, open } = setup(t);
  write('-home-demo-my-big-app/s1.jsonl', reply('m1', 1, { cwd: '/home/demo/my_big.app/web/src' }) + reply('m2', 1, { cwd: '/home/demo/my_big.app' }));
  const l = open();
  await l.scan();
  assert.equal(l.snapshot().projects[0].name, 'my_big.app');
});

test('a half-written last line is counted once it is complete', async (t) => {
  const { write, open } = setup(t);
  const file = `${APP}/s1.jsonl`;
  const full = reply('m2', 7);
  write(file, reply('m1', 1) + full.slice(0, 60));
  const l = open();
  await l.scan();
  assert.equal(l.snapshot().total.output, 1);
  write(file, full.slice(60), true);
  await l.scan();
  assert.equal(l.snapshot().total.output, 8);
});

test('lines longer than one read are not lost', async (t) => {
  const { write, open } = setup(t);
  const big = line({ type: 'user', message: { content: 'x'.repeat(5000) } });
  write(`${APP}/s1.jsonl`, reply('m1', 1) + big + reply('m2', 2, { pad: 'y'.repeat(5000) }) + reply('m3', 4));
  const l = open();
  l.chunkBytes = 512;
  await l.scan();
  assert.equal(l.snapshot().total.output, 7);
});

test('restarting keeps the totals without counting anything twice', async (t) => {
  const { write, open, stateFile } = setup(t);
  const file = `${APP}/s1.jsonl`;
  write(file, reply('m1', 100));
  const a = open();
  await a.scan();
  a.save();
  if (process.platform !== 'win32') assert.equal(fs.statSync(stateFile).mode & 0o777, 0o600, 'only you can read it');
  write(file, reply('m1', 100) + reply('m2', 5), true); // a repeat of a known reply, and a new one
  const b = open();
  assert.equal(b.snapshot().ready, true, 'saved totals show right away');
  await b.scan();
  assert.equal(b.snapshot().total.output, 105);
  assert.equal(b.snapshot().projects[0].name, 'app');
});

test('totals survive Claude Code deleting old logs', async (t) => {
  const { write, open } = setup(t);
  const p = write(`${APP}/s1.jsonl`, reply('m1', 100));
  const a = open();
  await a.scan();
  fs.rmSync(p);
  await a.scan();
  a.save();
  const b = open();
  await b.scan();
  assert.equal(b.snapshot().total.output, 100);
});

test('a log that moves to another project folder is not counted twice', async (t) => {
  const { dir, write, open } = setup(t);
  const from = write(`${APP}/s1.jsonl`, reply('m1', 100));
  const l = open();
  await l.scan();
  const to = path.join(dir, 'projects', `${APP}--claude-worktrees-x`, 's1.jsonl');
  fs.mkdirSync(path.dirname(to));
  fs.renameSync(from, to);
  await l.scan();
  fs.appendFileSync(to, reply('m2', 1));
  await l.scan();
  assert.equal(l.snapshot().sessions.s1.output, 101);
  assert.equal(l.snapshot().projects[0].sessions, 1);
});

test('a rewritten log is read again without counting known replies twice', async (t) => {
  const { write, open } = setup(t);
  const file = `${APP}/s1.jsonl`;
  write(file, reply('m1', 100) + reply('m2', 100));
  const l = open();
  await l.scan();
  write(file, reply('m1', 100) + reply('m3', 1));
  await l.scan();
  assert.equal(l.snapshot().total.output, 201);
});

test('broken lines, replies without usage and a broken saved file are ignored', async (t) => {
  const { write, open, stateFile } = setup(t);
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, '{"version":1,"files":[7],"sess');
  write(`${APP}/s1.jsonl`, '{"type":"assistant","usage" oops\n' + reply('m0', 5, { message: null }) + reply('m1', 2) + reply('x', 0, { message: { id: 'x', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }));
  const l = open();
  await l.scan();
  assert.equal(l.snapshot().total.output, 2);
  assert.deepEqual(l.snapshot().total.unpriced, []);
  fs.writeFileSync(stateFile, '{"version":1,"files":[7],"sessions":"no","ids":3}');
  const again = open();
  await again.scan();
  assert.equal(again.snapshot().total.output, 2);
});

test('works without logs and without a place to save', async (t) => {
  const { dir } = setup(t);
  const l = new Ledger({ claudeDir: path.join(dir, 'nope'), stateFile: null });
  await l.scan();
  l.save();
  assert.equal(l.snapshot().total.tokens, 0);
});
