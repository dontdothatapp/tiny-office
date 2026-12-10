'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const hooks = require('../lib/hooks');
const { Watcher } = require('../lib/watcher');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-hooks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const claudeDir = path.join(dir, 'claude');
  const home = path.join(dir, 'office');
  fs.mkdirSync(claudeDir);
  return { dir, claudeDir, home, settings: path.join(claudeDir, 'settings.json') };
}

// Someone's existing settings, with a hook of their own on one of our events.
const EXISTING = {
  model: 'opus',
  permissions: { allow: ['Bash(npm test)'] },
  hooks: {
    Notification: [{ matcher: 'idle_prompt', hooks: [{ type: 'command', command: 'say done' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/guard' }] }],
  },
};

test('install adds our hooks next to existing ones, and uninstall restores the file', (t) => {
  const { claudeDir, home, settings } = tmp(t);
  fs.writeFileSync(settings, JSON.stringify(EXISTING, null, 2));
  hooks.install(claudeDir, home);
  const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(after.model, 'opus');
  assert.deepEqual(after.permissions, EXISTING.permissions);
  assert.deepEqual(after.hooks.PreToolUse, EXISTING.hooks.PreToolUse, 'untouched');
  assert.equal(after.hooks.Notification.length, 2, 'theirs and ours');
  const pr = after.hooks.PermissionRequest[0];
  assert.equal(pr.matcher, '*');
  assert.equal(pr.hooks[0].async, true);
  assert.match(pr.hooks[0].command, /tiny-office-hook\.js/);
  assert.ok(fs.existsSync(`${settings}.tiny-office-backup`));
  assert.ok(hooks.installedSince(claudeDir, home) > 0);

  hooks.install(claudeDir, home); // again: no duplicates
  const twice = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(twice.hooks.PermissionRequest.length, 1);
  assert.equal(twice.hooks.Notification.length, 2);

  const r = hooks.uninstall(claudeDir, home);
  assert.equal(r.removed, hooks.EVENTS.length);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), EXISTING);
  assert.equal(hooks.installedSince(claudeDir, home), 0);
});

test('install works without a settings file, and refuses to touch a broken one', (t) => {
  const { claudeDir, home, settings } = tmp(t);
  hooks.install(claudeDir, home);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(settings, 'utf8')).hooks).length, hooks.EVENTS.length);
  hooks.uninstall(claudeDir, home);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), {});

  fs.writeFileSync(settings, '{ "model": "opus", ');
  assert.throws(() => hooks.install(claudeDir, home), /not valid JSON/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ "model": "opus", ', 'unchanged');
});

function runHook(home, input) {
  return execFileSync(process.execPath, [hooks.HOOK_SCRIPT], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { ...process.env, TINY_OFFICE_HOME: home },
    encoding: 'utf8',
  });
}

test('the hook records only the event, tool name and time, and stays silent', (t) => {
  const { home } = tmp(t);
  const file = path.join(home, 'signals', 's-1.jsonl');
  const base = { session_id: 's-1', transcript_path: '/x', cwd: '/x' };
  let out = runHook(home, { ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf build && echo SECRET' } });
  out += runHook(home, { ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'x' });
  out += runHook(home, { ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', agent_id: 'h1' });
  out += runHook(home, 'not json at all');
  out += runHook(home, { session_id: '../../etc', hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
  assert.equal(out, '', 'prints nothing');
  const text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /SECRET|rm -rf/);
  const lines = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.e, l.tool || l.kind, l.agent]), [['ask', 'Bash', undefined], ['notify', 'permission_prompt', 'h1']]);
  assert.ok(lines.every((l) => Number.isFinite(l.t)));
  assert.deepEqual(fs.readdirSync(path.join(home, 'signals')), ['s-1.jsonl'], 'no stray files');
  runHook(home, { ...base, hook_event_name: 'SessionEnd', reason: 'other' });
  assert.equal(fs.existsSync(file), false, 'tidied up at the end');
});

test('end to end: a prompt shown by Claude Code appears at once, and clears when answered', (t) => {
  const { claudeDir, home } = tmp(t);
  const proj = path.join(claudeDir, 'projects', '-home-demo-app');
  fs.mkdirSync(proj, { recursive: true });
  const log = path.join(proj, 's-1.jsonl');
  const now = Date.now();
  const rec = (o, msAgo) => `${JSON.stringify({ ...o, timestamp: new Date(now - msAgo).toISOString() })}\n`;
  fs.writeFileSync(log, rec({ type: 'user', message: { content: 'build it' } }, 5000)
    + rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm run build' } }], stop_reason: 'tool_use' } }, 2000));
  hooks.install(claudeDir, home);
  runHook(home, { session_id: 's-1', hook_event_name: 'PermissionRequest', tool_name: 'Bash' });

  const w = new Watcher({ claudeDir, officeHome: home });
  w.tick();
  let main = w.snapshot().sessions[0].agents[0];
  assert.equal(main.status, 'needs_you');
  assert.equal(main.label, 'Waiting for your OK: $ npm run build');
  assert.equal(w.snapshot().hooks, true);

  fs.appendFileSync(log, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ok' }] } })}\n`);
  w.tick();
  main = w.snapshot().sessions[0].agents[0];
  assert.equal(main.status, 'thinking');
});
