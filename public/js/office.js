// The office map: rooms, furniture, spots where people stand or sit, and paths
// between rooms. Everything is drawn with rectangles at 512x320 logical pixels.

import { drawText, measure } from './font.js';

export const W = 512;
export const H = 320;
export const CORRIDOR_Y = 166;
export const ENTRANCE = { x: -14, y: CORRIDOR_Y };
const OUT = '#2e2226';

export const ROOMS = {
  planning: { label: 'PLANNING', x: 0, y: 0, w: 160, h: 144, top: true, door: 136, wall: '#ead9bb', floor: 'carpet', fc: ['#b5654f', '#a85b47'] },
  library: { label: 'LIBRARY', x: 160, y: 0, w: 160, h: 144, top: true, door: 184, wall: '#cdb892', floor: 'carpet', fc: ['#4e7a5a', '#476f52'] },
  dev: { label: 'DEV FLOOR', x: 320, y: 0, w: 192, h: 144, top: true, door: 432, wall: '#d9dfe6', floor: 'wood', fc: ['#c49a6c', '#b38a5d'] },
  lobby: { label: 'WAITING FOR YOU', x: 0, y: 180, w: 128, h: 140, top: false, door: 40, wall: '#e8d4c4', floor: 'carpet', fc: ['#4f6d9a', '#486390'] },
  break: { label: 'BREAK ROOM', x: 128, y: 180, w: 128, h: 140, top: false, door: 160, wall: '#f0e2c4', floor: 'checker', fc: ['#efe3c8', '#d8c7a2'] },
  qa: { label: 'QA LAB', x: 256, y: 180, w: 128, h: 140, top: false, door: 280, wall: '#e9eef0', floor: 'tile', fc: ['#e3e9ec', '#d0d9de'] },
  ops: { label: 'SERVER ROOM', x: 384, y: 180, w: 128, h: 140, top: false, door: 410, wall: '#5b6472', floor: 'metal', fc: ['#3a4250', '#323946'] },
};

export const ROOM_TITLES = {
  planning: 'Planning room', library: 'Library', dev: 'Dev floor', lobby: 'Waiting room',
  break: 'Break room', qa: 'QA lab', ops: 'Server room',
};

const aisleY = (r) => (ROOMS[r].top ? 128 : 234);

// Spots: where people go. pose is what they do there.
const SPOTS = {
  planning: [
    [62, 56, 'point'], [86, 56, 'point'], [110, 56, 'point'],
    [50, 86, 'sit'], [72, 86, 'sit'], [94, 86, 'sit'], [116, 86, 'sit'],
    [22, 116, 'stand'], [46, 118, 'stand'], [70, 118, 'stand'], [94, 118, 'stand'],
  ],
  library: [
    [214, 66, 'read'], [238, 66, 'read'], [262, 66, 'read'], [286, 66, 'read'], [306, 66, 'read'], [184, 66, 'read'],
    [216, 104, 'sit'], [244, 104, 'sit'], [272, 104, 'sit'],
    [178, 112, 'read'], [302, 112, 'read'],
  ],
  dev: [
    [352, 66, 'type'], [408, 66, 'type'], [464, 66, 'type'],
    [352, 112, 'type'], [408, 112, 'type'], [464, 112, 'type'],
    [496, 120, 'stand'], [336, 124, 'stand'],
  ],
  lobby: [
    [16, 254, 'sit'], [36, 254, 'sit'], [56, 254, 'sit'], [76, 254, 'sit'],
    [28, 300, 'sit'], [46, 300, 'sit'], [64, 300, 'sit'],
    [100, 262, 'stand'], [100, 296, 'stand'], [86, 282, 'stand'],
  ],
  break: [
    [198, 244, 'coffee'], [220, 244, 'coffee'],
    [160, 270, 'sit'], [178, 270, 'sit'],
    [212, 302, 'sit'], [230, 302, 'sit'],
    [146, 300, 'coffee'], [244, 262, 'coffee'], [140, 248, 'stand'],
  ],
  qa: [
    [276, 252, 'work'], [300, 252, 'work'], [324, 252, 'work'],
    [276, 294, 'work'], [300, 294, 'work'], [324, 294, 'work'],
    [358, 306, 'stand'], [264, 310, 'stand'],
  ],
  ops: [
    [452, 254, 'work'], [474, 254, 'work'], [496, 254, 'work'],
    [414, 286, 'type'], [454, 304, 'stand'], [496, 300, 'stand'], [400, 306, 'stand'],
  ],
};

export function buildSpots() {
  const out = {};
  for (const [room, list] of Object.entries(SPOTS)) {
    out[room] = list.map(([x, y, pose], i) => ({ id: `${room}:${i}`, room, x, y, pose, occupant: null }));
  }
  return out;
}

/** Extra standing places when a room is full. */
export function overflowSpot(room, n) {
  const r = ROOMS[room];
  const cols = Math.max(2, Math.floor((r.w - 24) / 18));
  const i = n % (cols * 2);
  const x = r.x + 14 + (i % cols) * 18 + (n >= cols * 2 ? 6 : 0);
  const y = r.top ? 112 + Math.floor(i / cols) * 10 : 300 + Math.floor(i / cols) * 8;
  return { id: `${room}:x${n}`, room, x, y, pose: 'stand', occupant: null, extra: true };
}

// Walkways inside each room: people walk along x = lane before turning to
// their spot, so they go around tables instead of through them.
const LANES = { planning: 136, library: 184, dev: 436, qa: 342 };

function inside(room, spot) {
  const r = ROOMS[room];
  const ay = aisleY(room);
  const lx = LANES[room] != null ? LANES[room] : spot.x;
  return [{ x: r.door, y: ay }, { x: lx, y: ay }, { x: lx, y: spot.y }, { x: spot.x, y: spot.y }];
}

/** Waypoints from one place to another, going through doors and the corridor. */
export function pathBetween(from, fromRoom, to, toRoom, lane = 0) {
  if (fromRoom && fromRoom === toRoom) return [{ x: to.x, y: to.y }];
  const cy = CORRIDOR_Y + lane;
  const pts = [];
  if (fromRoom) {
    const out = inside(fromRoom, from).reverse().slice(1); // skip the spot we are on
    pts.push(...out, { x: ROOMS[fromRoom].door, y: cy });
  } else {
    pts.push({ x: from.x, y: cy });
  }
  if (toRoom) {
    pts.push({ x: ROOMS[toRoom].door, y: cy }, ...inside(toRoom, to));
  } else {
    pts.push({ x: to.x, y: cy }, { x: to.x, y: to.y });
  }
  return pts;
}

export function roomAt(x, y) {
  for (const [id, r] of Object.entries(ROOMS)) {
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return id;
  }
  return null;
}

// ---------- tiny drawing helpers ----------
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function box(ctx, x, y, w, h, fill, outline = OUT) {
  ctx.fillStyle = outline;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = fill;
  ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
}

function rect(ctx, x, y, w, h, c) {
  ctx.fillStyle = c;
  ctx.fillRect(x, y, w, h);
}

/** Where a room's name sign hangs. */
export function signOf(id) {
  const r = ROOMS[id];
  const w = measure(r.label) + 6;
  return r.top ? { x: r.x + 8, y: 8, w } : { x: Math.round(r.door - w / 2), y: 181, w };
}

function plaque(ctx, text, x, y, w, fg = '#2e2226', bg = '#f6ecd6', edge = '#7a5a44') {
  box(ctx, x, y, w, 9, bg, edge);
  drawText(ctx, text, x + 3, y + 2, fg);
}

// ---------- floors and walls ----------
function drawFloor(ctx, r, x, y, w, h) {
  const [a, b] = r.fc;
  rect(ctx, x, y, w, h, a);
  if (r.floor === 'wood') {
    for (let yy = y; yy < y + h; yy += 6) {
      rect(ctx, x, yy, w, 1, b);
      const off = ((yy / 6) % 3) * 16;
      for (let xx = x + off; xx < x + w; xx += 48) rect(ctx, xx, yy, 1, 6, b);
    }
  } else if (r.floor === 'checker') {
    for (let yy = y; yy < y + h; yy += 8) for (let xx = x; xx < x + w; xx += 8) if (((xx + yy) / 8) % 2 === 0) rect(ctx, xx, yy, 8, 8, b);
  } else if (r.floor === 'tile') {
    for (let yy = y; yy < y + h; yy += 10) rect(ctx, x, yy, w, 1, b);
    for (let xx = x; xx < x + w; xx += 10) rect(ctx, xx, y, 1, h, b);
  } else if (r.floor === 'metal') {
    for (let yy = y; yy < y + h; yy += 16) rect(ctx, x, yy, w, 1, b);
    for (let xx = x; xx < x + w; xx += 16) rect(ctx, xx, y, 1, h, b);
    for (let yy = y + 3; yy < y + h; yy += 16) for (let xx = x + 3; xx < x + w; xx += 16) rect(ctx, xx, yy, 1, 1, '#566072');
  } else {
    for (let yy = y + 2; yy < y + h; yy += 6) for (let xx = x + ((yy / 6) % 2) * 3; xx < x + w; xx += 6) rect(ctx, xx, yy, 1, 1, b);
  }
}

function drawWallFace(ctx, r, x, y, w) {
  rect(ctx, x, y, w, 4, '#4a3b35');
  rect(ctx, x, y + 4, w, 20, r.wall);
  rect(ctx, x, y + 22, w, 2, shadeHex(r.wall, -0.22));
  rect(ctx, x, y + 4, w, 1, shadeHex(r.wall, 0.25));
}

function shadeHex(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (f < 0 ? v * (1 + f) : v + (255 - v) * f));
  return '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

// ---------- background (static) ----------
export function renderBackground() {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  rect(ctx, 0, 0, W, H, '#1b1621');

  // corridor
  rect(ctx, 0, 144, W, 36, '#a39887');
  for (let x = 0; x < W; x += 16) rect(ctx, x, 144, 1, 36, '#958a79');
  for (let y = 144; y < 180; y += 12) rect(ctx, 0, y, W, 1, '#958a79');
  rect(ctx, 0, 144, W, 2, '#7f7465');

  for (const r of Object.values(ROOMS)) {
    if (r.top) {
      drawFloor(ctx, r, r.x, 28, r.w, 112);
      drawWallFace(ctx, r, r.x, 0, r.w);
      // bottom wall with door gap
      rect(ctx, r.x, 140, r.w, 4, '#4a3b35');
      rect(ctx, r.door - 11, 140, 22, 4, r.fc[0]);
      rect(ctx, r.door - 12, 139, 1, 6, '#2e2226');
      rect(ctx, r.door + 11, 139, 1, 6, '#2e2226');
    } else {
      drawFloor(ctx, r, r.x, 204, r.w, 112);
      drawWallFace(ctx, r, r.x, 180, r.w);
      rect(ctx, r.x, 316, r.w, 4, '#4a3b35');
      // doorway
      rect(ctx, r.door - 10, 190, 20, 14, '#6d5f52');
      rect(ctx, r.door - 9, 191, 18, 13, r.fc[0]);
      rect(ctx, r.door - 9, 191, 18, 2, shadeHex(r.fc[0], -0.25));
      rect(ctx, r.door - 11, 189, 1, 15, '#2e2226');
      rect(ctx, r.door + 10, 189, 1, 15, '#2e2226');
      rect(ctx, r.door - 11, 189, 22, 1, '#2e2226');
    }
  }
  // walls between rooms
  for (const x of [160, 320]) rect(ctx, x - 2, 0, 4, 144, '#4a3b35');
  for (const x of [128, 256, 384]) rect(ctx, x - 2, 180, 4, 140, '#4a3b35');
  rect(ctx, 0, 0, 3, 144, '#4a3b35');
  rect(ctx, 0, 180, 3, 140, '#4a3b35');
  rect(ctx, W - 3, 0, 3, H, '#4a3b35');

  // entrance on the left of the corridor
  rect(ctx, 0, 150, 4, 26, '#1b1621');
  rect(ctx, 4, 152, 10, 22, '#8d6e57');
  for (let y = 154; y < 172; y += 3) rect(ctx, 6, y, 6, 1, '#7a5d48');
  box(ctx, 16, 147, 19, 9, '#2f8f4e', '#1c5a30');
  drawText(ctx, 'EXIT', 18, 149, '#e9ffe9');

  // signs
  for (const [id, r] of Object.entries(ROOMS)) {
    const { x, y, w } = signOf(id);
    if (r === ROOMS.lobby) plaque(ctx, r.label, x, y, w, '#ffd23f', '#3a2c33', '#1f171c');
    else if (r === ROOMS.ops) plaque(ctx, r.label, x, y, w, '#bfe8ff', '#2b313b', '#1a1e25');
    else plaque(ctx, r.label, x, y, w);
  }

  drawPlanningWall(ctx);
  drawLibraryWall(ctx);
  drawDevWall(ctx);
  drawLobbyWall(ctx);
  drawBreakWall(ctx);
  drawQaWall(ctx);
  drawOpsWall(ctx);

  // rugs
  rect(ctx, 192, 96, 104, 32, '#8c3f3a');
  rect(ctx, 194, 98, 100, 28, '#a64c45');
  for (let x = 196; x < 292; x += 6) rect(ctx, x, 99, 2, 1, '#d9a441');
  rect(ctx, 12, 280, 70, 30, '#6b4a7a');
  rect(ctx, 14, 282, 66, 26, '#7c5a8c');
  return c;
}

function drawPlanningWall(ctx) {
  // whiteboard
  box(ctx, 48, 5, 72, 22, '#f4f4ef', '#8b8f98');
  rect(ctx, 49, 25, 70, 2, '#b5b9c2');
  const rnd = rng(7);
  const ink = ['#d64b4b', '#4a7bd1', '#3fae5a', '#2e2226'];
  // a little flow chart
  box(ctx, 53, 9, 12, 7, '#f4f4ef', '#4a7bd1');
  box(ctx, 73, 9, 12, 7, '#f4f4ef', '#3fae5a');
  box(ctx, 93, 9, 12, 7, '#f4f4ef', '#d64b4b');
  rect(ctx, 65, 12, 8, 1, '#2e2226');
  rect(ctx, 85, 12, 8, 1, '#2e2226');
  for (let i = 0; i < 4; i++) rect(ctx, 54 + i * 15, 19, 6 + Math.floor(rnd() * 6), 1, ink[i % 4]);
  for (let i = 0; i < 3; i++) rect(ctx, 56 + i * 18, 22, 8 + Math.floor(rnd() * 5), 1, ink[(i + 1) % 4]);
  rect(ctx, 108, 9, 1, 12, '#2e2226');
  rect(ctx, 108, 20, 8, 1, '#2e2226');
  rect(ctx, 110, 16, 2, 4, '#3fae5a');
  rect(ctx, 113, 13, 2, 7, '#4a7bd1');
  // sticky notes
  const notes = ['#ffe066', '#ff9ec7', '#8fe3ff', '#a8f0a0', '#ffe066', '#ffb36b'];
  for (let i = 0; i < 6; i++) {
    const x = 126 + (i % 3) * 10;
    const y = 7 + Math.floor(i / 3) * 10;
    rect(ctx, x, y, 8, 8, notes[i]);
    rect(ctx, x + 1, y + 2, 5, 1, 'rgba(0,0,0,0.25)');
    rect(ctx, x + 1, y + 4, 4, 1, 'rgba(0,0,0,0.25)');
  }
}

function drawShelf(ctx, x, y, w, h, seed) {
  box(ctx, x, y, w, h, '#7a5236');
  const rnd = rng(seed);
  const colors = ['#b8433a', '#3f6fb0', '#3e8b52', '#c58b2c', '#7a4fa8', '#d9d2c0', '#2f6b6b', '#a35d2b'];
  for (let sy = y + 3; sy < y + h - 4; sy += 9) {
    rect(ctx, x + 1, sy + 7, w - 2, 2, '#5a3b26');
    let bx = x + 2;
    while (bx < x + w - 3) {
      const bw = 2 + Math.floor(rnd() * 2);
      const bh = 5 + Math.floor(rnd() * 3);
      if (rnd() < 0.08) { bx += 3; continue; }
      rect(ctx, bx, sy + 7 - bh, bw, bh, colors[Math.floor(rnd() * colors.length)]);
      rect(ctx, bx, sy + 7 - bh + 1, bw, 1, 'rgba(255,255,255,0.25)');
      bx += bw;
    }
  }
}

function drawLibraryWall(ctx) {
  drawShelf(ctx, 202, 4, 56, 42, 11);
  drawShelf(ctx, 260, 4, 56, 42, 23);
  drawShelf(ctx, 168, 20, 30, 26, 5);
}

function drawDevWall(ctx) {
  // windows are drawn live (sky follows the clock); frames here
  for (const x of [374, 442]) {
    box(ctx, x, 5, 62, 20, '#6f7784', '#4c535e');
    rect(ctx, x + 30, 6, 2, 18, '#6f7784');
    rect(ctx, x - 1, 24, 64, 2, '#a3abb7');
  }
}

function drawLobbyWall(ctx) {
  // clock frame (hands drawn live)
  box(ctx, 84, 184, 13, 13, '#fbf7ee', '#2e2226');
  // framed picture
  box(ctx, 104, 186, 16, 11, '#9fd3f5', '#7a5236');
  rect(ctx, 105, 193, 14, 3, '#3fae5a');
  rect(ctx, 112, 188, 3, 3, '#ffd23f');
}

function drawBreakWall(ctx) {
  // upper cabinets
  box(ctx, 186, 184, 44, 9, '#d7b98a', '#8a6a4a');
  rect(ctx, 207, 185, 1, 7, '#8a6a4a');
  // counter
  box(ctx, 184, 206, 48, 20, '#e8e1d4', '#7d756a');
  rect(ctx, 184, 206, 48, 4, '#b9b0a2');
  // coffee machine
  box(ctx, 189, 196, 12, 14, '#3a3f4b');
  rect(ctx, 192, 204, 6, 3, '#1e2127');
  // microwave
  box(ctx, 208, 199, 18, 10, '#cfd4da', '#6f7784');
  rect(ctx, 210, 201, 10, 6, '#2b313b');
  // fridge
  box(ctx, 233, 186, 18, 40, '#e9eef0', '#8f99a3');
  rect(ctx, 234, 200, 16, 1, '#8f99a3');
  rect(ctx, 248, 190, 1, 6, '#8f99a3');
  rect(ctx, 248, 204, 1, 8, '#8f99a3');
  rect(ctx, 237, 189, 4, 4, '#ffe066');
}

function drawQaWall(ctx) {
  box(ctx, 300, 183, 58, 20, '#1f2a2e', '#0f1517');
  drawText(ctx, 'TESTS', 304, 186, '#9fe8b0');
  // bug poster
  box(ctx, 362, 185, 16, 16, '#fbf7ee', '#7a5236');
  rect(ctx, 368, 189, 4, 7, '#2e2226');
  rect(ctx, 366, 190, 8, 1, '#2e2226');
  rect(ctx, 366, 193, 8, 1, '#2e2226');
  rect(ctx, 369, 188, 2, 1, '#d64b4b');
  rect(ctx, 364, 187, 12, 1, '#d64b4b');
  rect(ctx, 364, 198, 12, 1, '#d64b4b');
}

function drawOpsWall(ctx) {
  for (let i = 0; i < 3; i++) {
    const x = 440 + i * 22;
    box(ctx, x, 184, 20, 50, '#262b34', '#121519');
    for (let y = 188; y < 230; y += 6) {
      rect(ctx, x + 2, y, 16, 4, '#353c48');
      rect(ctx, x + 3, y + 1, 6, 1, '#1a1e25');
    }
  }
  // cable tray
  rect(ctx, 440, 182, 66, 2, '#1a1e25');
}

// ---------- live wall details ----------
export function drawLive(ctx, t, env) {
  // windows: sky follows your local time
  const h = new Date().getHours();
  const night = h < 6 || h >= 20;
  const dusk = !night && (h < 8 || h >= 18);
  const sky = night ? '#1d2a4a' : dusk ? '#f0a46b' : '#9fd3f5';
  const city = night ? '#2f3d5c' : dusk ? '#9b5f6b' : '#7fa3c2';
  for (const x of [374, 442]) {
    for (const half of [0, 31]) {
      const wx = x + 1 + half;
      rect(ctx, wx, 6, 29, 18, sky);
      const rnd = rng(x + half);
      for (let bx = wx; bx < wx + 29; ) {
        const bw = 4 + Math.floor(rnd() * 5);
        const bh = 5 + Math.floor(rnd() * 10);
        const w = Math.min(bw, wx + 29 - bx);
        rect(ctx, bx, 24 - bh, w, bh, city);
        if (night) for (let ly = 24 - bh + 2; ly < 23; ly += 3) if (rnd() < 0.5) rect(ctx, bx + 1, ly, 1, 1, '#ffd98a');
        bx += bw + 1;
      }
      if (night && half === 0) rect(ctx, wx + 5, 9, 1, 1, '#ffffff');
      if (!night && !dusk && half === 31) { rect(ctx, wx + 6, 9, 8, 2, '#ffffff'); rect(ctx, wx + 8, 8, 4, 1, '#ffffff'); }
    }
  }

  // lobby clock
  const now = new Date();
  const cx = 90;
  const cy = 190;
  rect(ctx, cx - 5, cy - 5, 11, 11, '#fbf7ee');
  const hand = (ang, len, col) => {
    for (let i = 1; i <= len; i++) rect(ctx, Math.round(cx + Math.sin(ang) * i), Math.round(cy - Math.cos(ang) * i), 1, 1, col);
  };
  hand(((now.getHours() % 12) + now.getMinutes() / 60) * (Math.PI / 6), 3, '#2e2226');
  hand(now.getMinutes() * (Math.PI / 30), 4, '#2e2226');
  rect(ctx, cx, cy, 1, 1, '#d64b4b');

  // server LEDs
  for (let i = 0; i < 3; i++) {
    const x = 440 + i * 22;
    for (let row = 0; row < 7; row++) {
      const y = 188 + row * 6;
      for (let k = 0; k < 3; k++) {
        const phase = Math.floor(t / (180 + ((i * 7 + row * 13 + k * 5) % 9) * 40));
        const on = (phase + i + row * 3 + k) % 3 !== 0;
        rect(ctx, x + 11 + k * 2, y + 1, 1, 1, on ? (k === 2 && row % 3 === 0 ? '#ffb84d' : '#5ef08a') : '#1a3324');
      }
    }
  }

  // QA board: last test runs across all sessions (green pass, red fail)
  const results = (env.qa || []).slice(-6);
  for (let i = 0; i < 6; i++) {
    const r = results[i];
    const x = 304 + i * 8;
    const latest = i === results.length - 1;
    const blinkOff = latest && Math.floor(t / 400) % 2 === 0;
    rect(ctx, x, 194, 6, 6, '#0f1517');
    if (r && !blinkOff) rect(ctx, x + 1, 195, 4, 4, r.ok ? '#5ef08a' : '#ff5a5a');
    else if (!r) rect(ctx, x + 1, 195, 4, 4, '#263236');
  }

  // coffee machine light + drip when someone is getting coffee
  const busy = env.coffee;
  rect(ctx, 199, 198, 1, 1, busy && Math.floor(t / 300) % 2 ? '#ff5a5a' : '#6b2424');
  if (busy) {
    rect(ctx, 194, 205, 2, 3, '#f2f2f2');
    if (Math.floor(t / 200) % 2) rect(ctx, 194, 204, 1, 1, '#5b3a29');
  }
}

// ---------- furniture that people sit behind / in front of (y-sorted) ----------
function desk(cx, fy) {
  return {
    sortY: fy + 10,
    spot: null,
    draw(ctx, t, env) {
      const x = cx - 22;
      const top = fy - 4;
      // chair back sits behind the person, drawn separately (see chairBack)
      box(ctx, x, top, 44, 7, '#a8744c', '#5a3b26');
      rect(ctx, x + 1, top + 1, 42, 1, '#c08a5c');
      box(ctx, x + 1, top + 6, 42, 8, '#7c5236', '#5a3b26');
      rect(ctx, x + 3, top + 8, 10, 4, '#6a4630');
      rect(ctx, x + 31, top + 8, 10, 4, '#6a4630');
      // laptop on the right
      const active = env.typing && env.typing.has(`${cx},${fy}`);
      box(ctx, cx + 7, top - 7, 12, 8, '#c9ccd3', '#6f7784');
      rect(ctx, cx + 12, top - 4, 2, 2, active ? '#8fe3ff' : '#9aa0aa');
      rect(ctx, cx + 6, top, 14, 2, '#9aa0aa');
      if (active) {
        ctx.fillStyle = 'rgba(143,227,255,0.35)';
        ctx.fillRect(cx + 4, top + 1, 18, 3);
      }
      // mug + papers on the left
      rect(ctx, cx - 18, top + 1, 8, 4, '#f4f1ea');
      rect(ctx, cx - 17, top + 2, 5, 1, '#c9c2b2');
      box(ctx, cx - 9, top - 3, 4, 5, '#d64b4b');
    },
  };
}

function chairBack(cx, fy, color = '#3a3f4b') {
  return {
    sortY: fy - 2,
    draw(ctx) {
      box(ctx, cx - 6, fy - 19, 12, 12, color, '#1e2127');
      rect(ctx, cx - 4, fy - 17, 8, 2, shadeHex(color, 0.2));
    },
  };
}

function table(x, y, w, kind) {
  return {
    sortY: y + 16,
    draw(ctx, t) {
      const wood = kind === 'library' ? '#6f4a30' : '#a8744c';
      box(ctx, x, y, w, 11, wood, '#4a3022');
      rect(ctx, x + 1, y + 1, w - 2, 1, shadeHex(wood, 0.2));
      box(ctx, x + 2, y + 10, w - 4, 6, shadeHex(wood, -0.25), '#4a3022');
      if (kind === 'planning') {
        for (let i = 0; i < 4; i++) {
          rect(ctx, x + 10 + i * 22, y + 3, 7, 5, '#f4f1ea');
          rect(ctx, x + 11 + i * 22, y + 4, 4, 1, '#9aa0aa');
        }
        box(ctx, x + w / 2 - 3, y + 2, 6, 4, '#2e2226');
      } else if (kind === 'library') {
        for (let i = 0; i < 3; i++) {
          rect(ctx, x + 18 + i * 28, y + 3, 10, 5, '#f3eee1');
          rect(ctx, x + 23 + i * 28, y + 3, 1, 5, '#d6cdb8');
        }
        // banker's lamp
        rect(ctx, x + w - 12, y - 4, 1, 6, '#c58b2c');
        box(ctx, x + w - 16, y - 7, 9, 4, '#2f8f4e', '#1c5a30');
        ctx.fillStyle = 'rgba(255,230,150,0.25)';
        ctx.fillRect(x + w - 22, y + 1, 20, 8);
      }
    },
  };
}

function couch(x, y, w, color) {
  // Two props: the backrest is drawn behind whoever sits, the seat and arms in front.
  return [
    {
      sortY: y - 12,
      draw(ctx) {
        box(ctx, x, y - 12, w, 12, color, '#2e2226');
        rect(ctx, x + 1, y - 11, w - 2, 1, shadeHex(color, 0.25));
        for (let cx = x + 18; cx < x + w - 4; cx += 18) rect(ctx, cx, y - 10, 1, 9, shadeHex(color, -0.2));
      },
    },
    {
      sortY: y + 10,
      draw(ctx) {
        box(ctx, x, y - 1, w, 8, shadeHex(color, -0.12), '#2e2226');
        rect(ctx, x + 1, y, w - 2, 1, shadeHex(color, 0.1));
        box(ctx, x - 3, y - 8, 5, 15, shadeHex(color, -0.25), '#2e2226');
        box(ctx, x + w - 2, y - 8, 5, 15, shadeHex(color, -0.25), '#2e2226');
      },
    },
  ];
}

function waitChair(cx, fy) {
  return {
    sortY: fy - 3,
    draw(ctx) {
      box(ctx, cx - 6, fy - 18, 12, 11, '#c0504d', '#5a2422');
      box(ctx, cx - 7, fy - 6, 14, 4, '#a8403d', '#5a2422');
      rect(ctx, cx - 6, fy - 2, 1, 3, '#2e2226');
      rect(ctx, cx + 5, fy - 2, 1, 3, '#2e2226');
    },
  };
}

function plant(x, y, big = false) {
  return {
    sortY: y,
    draw(ctx) {
      box(ctx, x - 4, y - 7, 9, 7, '#b5654f', '#6b3a2c');
      rect(ctx, x - 3, y - 7, 7, 1, '#8a4a3a');
      const g = ['#3fae5a', '#2f8a46', '#56c26e'];
      const leaves = big
        ? [[-6, -16, 5, 6], [1, -19, 5, 7], [-3, -22, 5, 8], [3, -13, 5, 5], [-7, -11, 5, 4], [-1, -14, 4, 6]]
        : [[-4, -13, 4, 5], [0, -15, 4, 6], [-2, -18, 4, 5], [2, -11, 4, 4]];
      leaves.forEach(([lx, ly, lw, lh], i) => rect(ctx, x + lx, y + ly, lw, lh, g[i % 3]));
    },
  };
}

function bench(x, fy, w) {
  return {
    sortY: fy + 6,
    draw(ctx, t) {
      const top = fy - 8;
      box(ctx, x, top, w, 7, '#c9d1d6', '#6f7784');
      rect(ctx, x + 1, top + 1, w - 2, 1, '#e3e9ec');
      box(ctx, x + 1, top + 6, w - 2, 8, '#8e99a3', '#5b6472');
      for (let dx = 6; dx < w - 6; dx += 16) rect(ctx, x + dx, top + 9, 8, 1, '#5b6472');
      // gadgets between the work spots
      rect(ctx, x + 22, top - 4, 4, 6, '#2b313b');
      rect(ctx, x + 23, top - 3, 2, 3, Math.floor(t / 500) % 2 ? '#8fe3ff' : '#5ef08a');
      const tubes = ['#d64b4b', '#3fae5a', '#4a7bd1'];
      for (let i = 0; i < 3; i++) {
        rect(ctx, x + 45 + i * 2, top - 4, 1, 5, '#e9eef0');
        rect(ctx, x + 45 + i * 2, top - 2, 1, 3, tubes[i]);
      }
      rect(ctx, x + w - 8, top - 3, 6, 4, '#3a3f4b');
      rect(ctx, x + w - 7, top - 2, 4, 2, '#ffe066');
    },
  };
}

function roundTable(cx, y) {
  return {
    sortY: y + 12,
    draw(ctx) {
      box(ctx, cx - 16, y, 32, 8, '#e8e1d4', '#7d756a');
      rect(ctx, cx - 15, y + 1, 30, 1, '#ffffff');
      rect(ctx, cx - 2, y + 8, 4, 5, '#7d756a');
      rect(ctx, cx - 6, y + 12, 12, 1, '#7d756a');
      rect(ctx, cx - 9, y + 2, 4, 3, '#f2f2f2');
      rect(ctx, cx + 4, y + 2, 4, 3, '#f2f2f2');
      rect(ctx, cx - 8, y + 2, 2, 1, '#5b3a29');
    },
  };
}

function waterCooler(x, y) {
  return {
    sortY: y,
    draw(ctx) {
      box(ctx, x - 4, y - 14, 9, 14, '#e9eef0', '#8f99a3');
      box(ctx, x - 3, y - 22, 7, 9, '#8fd0ff', '#4a7bd1');
      rect(ctx, x - 2, y - 20, 2, 5, '#c8ecff');
      rect(ctx, x - 1, y - 10, 3, 2, '#4a7bd1');
    },
  };
}

function deployButton(x, y) {
  return {
    sortY: y,
    draw(ctx, t) {
      box(ctx, x - 5, y - 12, 10, 12, '#6f7784', '#2b313b');
      rect(ctx, x - 4, y - 11, 8, 1, '#8e99a3');
      box(ctx, x - 4, y - 16, 8, 5, Math.floor(t / 700) % 2 ? '#ff5a5a' : '#d63c3c', '#5a1a1a');
      rect(ctx, x - 2, y - 15, 3, 1, '#ff9a9a');
    },
  };
}

function terminalDesk(cx, fy) {
  return {
    sortY: fy + 10,
    draw(ctx, t, env) {
      const top = fy - 4;
      box(ctx, cx - 20, top, 40, 7, '#3a3f4b', '#1a1e25');
      box(ctx, cx - 19, top + 6, 38, 8, '#2b313b', '#1a1e25');
      box(ctx, cx + 6, top - 12, 16, 12, '#1a1e25', '#0d0f12');
      rect(ctx, cx + 13, top, 3, 2, '#1a1e25');
      const active = env.typing && env.typing.has(`${cx},${fy}`);
      for (let i = 0; i < 4; i++) {
        const w = active ? 3 + ((Math.floor(t / 150) + i * 3) % 9) : 4 + i;
        rect(ctx, cx + 8, top - 10 + i * 2, Math.min(w, 12), 1, '#5ef08a');
      }
    },
  };
}

function shelfQA(x, y) {
  return {
    sortY: y,
    draw(ctx, t) {
      box(ctx, x, y - 40, 26, 40, '#7a5236', '#4a3022');
      for (let sy = y - 30; sy < y; sy += 12) rect(ctx, x + 1, sy, 24, 2, '#5a3b26');
      // the bug jar
      box(ctx, x + 4, y - 41, 9, 11, 'rgba(200,236,255,0.6)', '#6f7784');
      rect(ctx, x + 4, y - 42, 9, 2, '#8e99a3');
      const wig = Math.floor(t / 300) % 2;
      rect(ctx, x + 7, y - 36 + wig, 3, 2, '#2e2226');
      rect(ctx, x + 6, y - 37 + wig, 1, 1, '#2e2226');
      rect(ctx, x + 10, y - 35 + wig, 1, 1, '#2e2226');
      rect(ctx, x + 16, y - 37, 6, 6, '#4a7bd1');
      rect(ctx, x + 3, y - 24, 8, 10, '#3a3f4b');
      rect(ctx, x + 4, y - 23, 6, 8, '#8fe3ff');
      rect(ctx, x + 14, y - 22, 9, 8, '#d9d2c0');
      rect(ctx, x + 4, y - 10, 18, 8, '#c9d1d6');
    },
  };
}

function globe(x, y) {
  return {
    sortY: y,
    draw(ctx) {
      rect(ctx, x - 3, y - 2, 7, 2, '#5a3b26');
      rect(ctx, x, y - 6, 1, 4, '#5a3b26');
      box(ctx, x - 4, y - 14, 9, 9, '#4a7bd1', '#2e2226');
      rect(ctx, x - 2, y - 12, 3, 2, '#3fae5a');
      rect(ctx, x + 1, y - 9, 2, 2, '#3fae5a');
    },
  };
}

function printer(x, y) {
  return {
    sortY: y,
    draw(ctx, t) {
      box(ctx, x - 8, y - 14, 16, 14, '#cfd4da', '#6f7784');
      rect(ctx, x - 6, y - 17, 12, 4, '#f4f1ea');
      rect(ctx, x - 6, y - 10, 12, 2, '#3a3f4b');
      rect(ctx, x + 4, y - 6, 2, 1, Math.floor(t / 900) % 2 ? '#5ef08a' : '#2f8a46');
    },
  };
}

export function buildProps() {
  const props = [];
  // planning
  props.push(table(34, 82, 92, 'planning'));
  props.push(plant(146, 128, true));
  props.push(plant(14, 50));
  // library
  props.push(table(196, 100, 96, 'library'));
  props.push(globe(306, 132));
  props.push(plant(172, 134));
  // dev
  for (const fy of [66, 112]) {
    for (const cx of [352, 408, 464]) {
      props.push(chairBack(cx, fy));
      props.push(desk(cx, fy));
    }
  }
  props.push(printer(497, 92));
  props.push(plant(500, 132, true));
  // lobby
  for (const cx of [16, 36, 56, 76]) props.push(waitChair(cx, 254));
  props.push(...couch(18, 300, 56, '#d9a441'));
  props.push(plant(114, 236, true));
  props.push(waterCooler(116, 312));
  // break room
  props.push(roundTable(169, 262));
  props.push(...couch(202, 302, 40, '#3c8c8a'));
  props.push(plant(140, 232));
  props.push(waterCooler(248, 292));
  // qa
  props.push(bench(264, 252, 72));
  props.push(bench(264, 294, 72));
  props.push(shelfQA(348, 300));
  // ops
  props.push(chairBack(414, 286, '#2b313b'));
  props.push(terminalDesk(414, 286));
  props.push(deployButton(476, 300));
  // corridor
  props.push(plant(250, 156));
  props.push(plant(470, 156, true));
  props.push(waterCooler(88, 156));
  return props;
}
