'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// The page's code is made of ES modules, which the oldest Node we support can't load by file name here.
const source = fs.readFileSync(path.join(__dirname, '../public/js/dismissed.js'), 'utf8');
const load = () => import(`data:text/javascript,${encodeURIComponent(source)}`);

function fakeStorage(start = {}) {
  const kept = { ...start };
  return { kept, getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = String(v); } };
}
const session = (id, lastActivity, ...statuses) => ({ id, lastActivity, agents: statuses.map((status) => ({ status })) });

test('someone sent home stays away until something happens in their session', async () => {
  const { createDismissed } = await load();
  const storage = fakeStorage();
  const d = createDismissed(storage);
  assert.equal(d.has(session('a', 100, 'idle')), false);
  d.add(session('a', 100, 'idle'));
  assert.equal(d.has(session('a', 100, 'idle')), true);
  assert.equal(d.has(session('b', 100, 'idle')), false, 'only that session');
  assert.equal(d.has(session('a', 101, 'working')), false, 'back at work');
  assert.equal(createDismissed(storage).has(session('a', 100, 'idle')), true, 'a reload remembers');
});

test('only people with nothing to do can be sent home', async () => {
  const { canDismiss } = await load();
  assert.equal(canDismiss(session('a', 1, 'idle')), true);
  assert.equal(canDismiss(session('a', 1, 'needs_you', 'done')), true);
  for (const busy of ['working', 'thinking', 'waiting_helpers']) assert.equal(canDismiss(session('a', 1, 'needs_you', busy)), false, busy);
});

test('what is remembered stays small, and a broken note is ignored', async () => {
  const { createDismissed } = await load();
  const storage = fakeStorage({ 'tiny-office:dismissed': '{oops' });
  const d = createDismissed(storage);
  for (let i = 1; i <= 120; i++) d.add(session(`s${i}`, i, 'idle'));
  assert.ok(Object.keys(JSON.parse(storage.kept['tiny-office:dismissed'])).length <= 50);
  assert.equal(d.has(session('s120', 120, 'idle')), true);
  for (const odd of ['null', '[]', '7']) assert.equal(createDismissed(fakeStorage({ 'tiny-office:dismissed': odd })).has(session('a', 1, 'idle')), false);
});
