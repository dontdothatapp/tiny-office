'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Limits } = require('../lib/limits');

const MIN = 60 * 1000;
const T0 = Date.parse('2026-01-01T10:00:00Z');
const win = (kind, percent, resets_at, model) => ({ kind, percent, resets_at, scope: model ? { model: { id: null, display_name: model }, surface: null } : null });
const LIMITS = [
  win('session', 5, '2026-01-01T14:00:00.655788+00:00'),
  win('weekly_all', 8, '2026-01-05T13:00:00+00:00'),
  win('weekly_scoped', 3, '2026-01-05T13:00:00+00:00', 'Fable'),
];

// A stand-in for the `claude` command: it refreshes .claude.json like the real one.
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, '.claude.json');
  const cli = { calls: 0, limits: LIMITS, error: null, now: T0, text: 'Current session: 5% used' };
  const cache = (limits, at) => fs.writeFileSync(configFile, JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: at, utilization: { limits } } }));
  const run = async () => {
    cli.calls++;
    if (cli.error) throw cli.error;
    if (cli.limits) cache(cli.limits, cli.now);
    return cli.text;
  };
  const l = new Limits({ configFile, run });
  const refresh = async (now) => {
    cli.now = now;
    return l.maybeRefresh(now);
  };
  return { l, cli, cache, refresh, configFile };
}

test('shows the 5-hour, weekly and per-model weekly limits', async (t) => {
  const { l, refresh } = setup(t);
  assert.equal(l.snapshot(T0).status, 'loading');
  await refresh(T0);
  assert.deepEqual(l.snapshot(T0), {
    status: 'ok',
    fetchedAt: T0,
    windows: [
      { id: 'session', label: '5-hour', percent: 5, resetsAt: Date.parse('2026-01-01T14:00:00.655Z') },
      { id: 'weekly_all', label: 'Weekly', percent: 8, resetsAt: Date.parse('2026-01-05T13:00:00Z') },
      { id: 'weekly_scoped:Fable', label: 'Fable weekly', percent: 3, resetsAt: Date.parse('2026-01-05T13:00:00Z') },
    ],
  });
});

test('asks at most every 5 minutes, and never twice at once', async (t) => {
  const { cli, refresh } = setup(t);
  await Promise.all([refresh(T0), refresh(T0)]);
  await refresh(T0 + 4 * MIN);
  assert.equal(cli.calls, 1);
  await refresh(T0 + 5 * MIN);
  assert.equal(cli.calls, 2);
});

test('asks again soon after a limit has reset, and does not show the old number meanwhile', async (t) => {
  const { l, cli, refresh } = setup(t);
  cli.limits = [win('session', 90, new Date(T0 + 2 * MIN).toISOString()), LIMITS[1]];
  await refresh(T0);
  await refresh(T0 + MIN);
  assert.equal(cli.calls, 1);
  assert.equal(l.snapshot(T0 + 3 * MIN).windows[0].percent, null);
  assert.equal(l.snapshot(T0 + 3 * MIN).windows[1].percent, 8);
  await refresh(T0 + 3 * MIN);
  assert.equal(cli.calls, 2);
  await refresh(T0 + 3 * MIN + 1000); // still the old reset time: don't hammer
  assert.equal(cli.calls, 2);
});

test('an old cached copy is never passed off as current', async (t) => {
  const { l, cli, cache, refresh } = setup(t);
  cache(LIMITS, T0 - 28 * 24 * 60 * MIN);
  cli.limits = null; // signed out: the command runs, but only prints this session's cost
  cli.text = 'Total cost:            $0.0000';
  await refresh(T0);
  assert.deepEqual(l.snapshot(T0), { status: 'signed_out', fetchedAt: 0, windows: [] });
});

test('says so when the claude command is missing or fails', async (t) => {
  const { l, cli, refresh } = setup(t);
  cli.error = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  await refresh(T0);
  assert.equal(l.snapshot(T0).status, 'missing');
  cli.error = new Error('timed out');
  await refresh(T0 + 5 * MIN);
  assert.equal(l.snapshot(T0 + 5 * MIN).status, 'error');
  cli.error = null;
  await refresh(T0 + 10 * MIN);
  assert.equal(l.snapshot(T0 + 10 * MIN).status, 'ok');
});

test('a copy another Claude Code process refreshed a moment ago is good enough', async (t) => {
  const { l, cli, cache, refresh } = setup(t);
  cache(LIMITS, T0 - MIN);
  cli.limits = null;
  await refresh(T0);
  assert.equal(l.snapshot(T0).status, 'ok');
  assert.equal(l.snapshot(T0).fetchedAt, T0 - MIN);
});

test('turned off, it asks for nothing', () => {
  assert.deepEqual(new Limits({ off: true }).snapshot(T0), { status: 'off', fetchedAt: 0, windows: [] });
});

test('a failed refresh keeps the last numbers for a while, with their time', async (t) => {
  const { l, cli, refresh } = setup(t);
  await refresh(T0);
  cli.error = new Error('offline');
  await refresh(T0 + 5 * MIN);
  const v = l.snapshot(T0 + 5 * MIN);
  assert.equal(v.status, 'ok');
  assert.equal(v.fetchedAt, T0);
  assert.equal(v.windows.length, 3);
  assert.equal(l.snapshot(T0 + 61 * MIN).status, 'error', 'an hour-old number says little about a 5-hour limit');
  assert.deepEqual(l.snapshot(T0 + 61 * MIN).windows, []);
});

test('odd data does not break it', async (t) => {
  const { l, cli, refresh, configFile } = setup(t);
  cli.limits = [null, { kind: 'weekly_scoped', percent: 4, resets_at: null, scope: null }, { kind: 'session', percent: 'lots' }, { kind: 'monthly_new', percent: 12, resets_at: 'soon' }];
  await refresh(T0);
  assert.deepEqual(l.snapshot(T0).windows, [
    { id: 'weekly_scoped', label: 'Weekly (model)', percent: 4, resetsAt: null },
    { id: 'monthly_new', label: 'Monthly new', percent: 12, resetsAt: null },
  ]);
  cli.limits = null;
  fs.writeFileSync(configFile, '{"cachedUsage');
  await refresh(T0 + 5 * MIN);
  assert.equal(l.snapshot(T0 + 5 * MIN).fetchedAt, T0);
});
