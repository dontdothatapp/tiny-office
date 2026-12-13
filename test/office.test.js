'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const classify = require('../lib/classify');

// The page's code is made of ES modules, which the oldest Node we support can't load by file name here.
const read = (name) => fs.readFileSync(path.join(__dirname, '../public/js', name), 'utf8');
const asUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const load = () => import(asUrl(read('office.js').replace("'./font.js'", `'${asUrl(read('font.js')).replace(/'/g, '%27')}'`)));

test('the map has exactly the rooms that work is sent to', async () => {
  const { ROOMS, ROOM_TITLES, buildSpots } = await load();
  const rooms = [...classify.ROOMS].sort();
  assert.deepEqual(Object.keys(ROOMS).sort(), rooms);
  assert.deepEqual(Object.keys(ROOM_TITLES).sort(), rooms);
  assert.deepEqual(Object.keys(buildSpots()).sort(), rooms);
});

test('every place to stand or sit is inside its own room, and no two share a spot', async () => {
  const { buildSpots, overflowSpot, roomAt } = await load();
  for (const [room, spots] of Object.entries(buildSpots())) {
    const extra = [...Array(6).keys()].map((n) => overflowSpot(room, n));
    for (const s of [...spots, ...extra]) assert.equal(roomAt(s.x, s.y), room, `${s.id} at ${s.x},${s.y}`);
    for (const list of [spots, extra]) assert.equal(new Set(list.map((s) => `${s.x},${s.y}`)).size, list.length, room);
  }
});

test('the dev floor has a desk for a dozen people', async () => {
  const { buildSpots } = await load();
  assert.equal(buildSpots().dev.filter((s) => s.pose === 'type').length, 12);
});

test('people reach every desk along the corridor and the aisle, without cutting corners', async () => {
  const { buildSpots, pathBetween, ENTRANCE, CORRIDOR_Y } = await load();
  for (const spot of buildSpots().dev) {
    for (const path of [pathBetween(ENTRANCE, null, spot, 'dev'), pathBetween(spot, 'dev', ENTRANCE, null).reverse()]) {
      const turns = path.filter((p, i) => !i || p.x !== path[i - 1].x || p.y !== path[i - 1].y);
      for (let i = 1; i < turns.length; i++) {
        const [a, b] = [turns[i - 1], turns[i]];
        assert.ok(a.x === b.x || a.y === b.y, `${spot.id}: straight lines only`);
        if (a.x === b.x) assert.equal(a.x, 440, `${spot.id}: up and down only in the aisle`);
      }
      // Never past the desk's side of the corridor and back again.
      const ys = turns.map((p) => p.y);
      assert.ok(ys.every((y) => (spot.y > CORRIDOR_Y ? y >= CORRIDOR_Y : y <= CORRIDOR_Y)), `${spot.id}: no detour`);
    }
  }
});
