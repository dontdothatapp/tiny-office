// Characters and speech-bubble icons, drawn pixel by pixel (no image assets).
//
// What a character's look means:
//   top colour  -> which session they belong to
//   outfit      -> model: Fable = suit & tie, Opus = hoodie, Sonnet = polo, Haiku = tee + cap
//   beard       -> reasoning effort: none (low) -> stubble -> short -> full -> white wizard beard (max)
//   headset     -> the session's main agent (the one talking to you); helpers have none

export const SESSION_COLORS = ['#4a7bd1', '#d64b4b', '#3fae5a', '#e3b23c', '#8e5bd1', '#e8792b', '#2aa198', '#e0609a', '#ecebe4', '#4b4f5c'];
export const SESSION_COLOR_NAMES = ['Blue', 'Red', 'Green', 'Mustard', 'Purple', 'Orange', 'Teal', 'Pink', 'White', 'Charcoal'];

const OUTFITS = { fable: 'suit', opus: 'hoodie', sonnet: 'polo', haiku: 'tee' };
export const EFFORT_LEVEL = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const SKINS = ['#f6d3b9', '#e9b892', '#c98f66', '#9b6643', '#6c432b'];
const HAIRS = ['#2b2118', '#5a3a22', '#c8963e', '#a0432a', '#8d8d94', '#17161f', '#6e4a2f'];
const BOOKS = ['#b8433a', '#3f6fb0', '#3e8b52', '#c58b2c', '#7a4fa8'];
const INK = '#241c22';

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function shade(hex, f) {
  return (
    '#' +
    hexToRgb(hex)
      .map((v) => (f < 0 ? v * (1 + f) : v + (255 - v) * f))
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function makeLook({ key, colorIndex, modelFamily, effort, isMain }) {
  const h = hash(key);
  const top = SESSION_COLORS[(colorIndex || 0) % SESSION_COLORS.length];
  const hair = HAIRS[(h >>> 3) % HAIRS.length];
  const skin = SKINS[(h >>> 7) % SKINS.length];
  return {
    top,
    topDark: shade(top, -0.28),
    topLight: shade(top, 0.3),
    outfit: OUTFITS[modelFamily] || 'sweater',
    beard: EFFORT_LEVEL[effort] != null ? EFFORT_LEVEL[effort] : -1,
    headset: !!isMain,
    skin,
    skinDark: shade(skin, -0.14),
    hair,
    hairDark: shade(hair, -0.25),
    hairStyle: (h >>> 11) % 6,
    book: BOOKS[(h >>> 15) % BOOKS.length],
    seed: h % 5000,
  };
}

/**
 * Draw a 16x24 character with its feet at (fx, fy).
 * pose: stand | walk | sit | type | read | point | coffee | work | sleep
 */
export function drawCharacter(ctx, fx, fy, look, pose = 'stand', frame = 0, t = 0) {
  const ox = Math.round(fx - 8);
  const oy = Math.round(fy - 24);
  const seated = pose === 'sit' || pose === 'type' || pose === 'sleep';
  const u = seated ? 3 : 0;
  const px = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(ox + x, oy + y, w, h);
  };
  const pu = (x, y, w, h, c) => px(x, y + u, w, h, c);
  const L = look;
  const shirt = L.top === '#ecebe4' ? '#bcd4f0' : '#f4f1ea';

  // --- behind the body
  if (L.hairStyle === 2 && L.outfit !== 'tee') pu(3, 3, 10, 9, L.hairDark);
  if (L.outfit === 'hoodie') pu(3, 7, 10, 4, L.topDark);

  // --- legs and shoes
  let pants = '#2b2d3a';
  let shoe = '#17171c';
  let sole = null;
  if (L.outfit === 'hoodie') { pants = '#3d5d91'; shoe = '#efefef'; sole = '#9a9a9a'; }
  if (L.outfit === 'polo') { pants = '#c4a676'; shoe = '#6b4226'; }
  if (L.outfit === 'sweater') { pants = '#3a3a46'; shoe = '#5a3b26'; }
  if (L.outfit === 'tee') { pants = '#5a6f8f'; shoe = '#f0f0f0'; sole = L.top; }
  const legTop = 17;
  const drawLeg = (x, lift) => {
    if (L.outfit === 'tee') {
      px(x, legTop, 2, 2, pants);
      px(x, legTop + 2, 2, 3 - lift, L.skin);
    } else {
      px(x, legTop, 2, 5 - lift, pants);
    }
    px(x - 1, 22 - lift, 3, 2, shoe);
    if (sole) px(x - 1, 23 - lift, 3, 1, sole);
  };
  if (seated) {
    px(4, 20, 8, 2, pants);
    px(4, 22, 3, 2, shoe);
    px(9, 22, 3, 2, shoe);
  } else {
    const walk = pose === 'walk';
    drawLeg(5, walk && frame === 1 ? 1 : 0);
    drawLeg(9, walk && frame === 3 ? 1 : 0);
    if (L.outfit === 'tee') px(4, legTop, 8, 2, pants);
  }

  // --- torso
  pu(4, 10, 8, 7, L.top);
  pu(11, 11, 1, 6, L.topDark);
  pu(4, 11, 1, 4, L.topLight);
  const sleeve = L.top;
  let longSleeves = true;
  if (L.outfit === 'suit') {
    pu(6, 10, 4, 2, shirt);
    pu(7, 11, 2, 1, '#7a1f2b');
    pu(7, 12, 2, 3, '#5d1520');
    pu(6, 12, 1, 2, L.topDark);
    pu(9, 12, 1, 2, L.topDark);
    pu(7, 16, 2, 1, L.topDark);
  } else if (L.outfit === 'hoodie') {
    pu(4, 10, 8, 1, L.topDark);
    pu(6, 11, 1, 2, '#f2f2f2');
    pu(9, 11, 1, 2, '#f2f2f2');
    pu(5, 14, 6, 2, L.topDark);
  } else if (L.outfit === 'polo') {
    longSleeves = false;
    pu(5, 10, 6, 1, L.topLight);
    pu(7, 10, 2, 1, L.skin);
    pu(7, 11, 2, 2, L.topLight);
    pu(7, 12, 1, 1, INK);
  } else if (L.outfit === 'tee') {
    longSleeves = false;
    pu(6, 10, 4, 1, L.topDark);
    pu(4, 13, 8, 1, L.topLight);
  } else {
    pu(6, 10, 4, 1, shirt);
    pu(4, 16, 8, 1, L.topDark);
  }

  // --- arms (depend on pose)
  const armL = (x) => {
    if (longSleeves) {
      pu(x, 11, 2, 5, sleeve);
      if (L.outfit === 'suit') pu(x, 15, 2, 1, shirt);
      if (L.outfit === 'hoodie') pu(x, 15, 2, 1, L.topDark);
    } else {
      pu(x, 11, 2, L.outfit === 'tee' ? 2 : 3, sleeve);
      pu(x, L.outfit === 'tee' ? 13 : 14, 2, L.outfit === 'tee' ? 3 : 2, L.skin);
    }
    pu(x, 16, 2, 2, L.skin);
  };
  const upperArm = (x) => pu(x, 11, 2, longSleeves ? 3 : 2, sleeve);
  const fidget = frame % 2;
  if (pose === 'type' || pose === 'work') {
    upperArm(2);
    upperArm(12);
    pu(3, 14, 2, 1, longSleeves ? sleeve : L.skin);
    pu(11, 14, 2, 1, longSleeves ? sleeve : L.skin);
    pu(4, 14 - fidget, 2, 2, L.skin);
    pu(10, 13 + fidget, 2, 2, L.skin);
  } else if (pose === 'read') {
    upperArm(2);
    upperArm(12);
    pu(4, 12, 8, 5, L.book);
    pu(5, 12, 3, 4, '#f3eee1');
    pu(8, 12, 3, 4, '#f3eee1');
    pu(7, 12, 1, 4, '#d6cdb8');
    pu(3, 14, 2, 2, L.skin);
    pu(11, 14, 2, 2, L.skin);
  } else if (pose === 'point') {
    armL(2);
    pu(12, 6, 2, 5, sleeve);
    pu(12, 4, 2, 2, L.skin);
    pu(13, 2, 1, 2, '#d64b4b');
  } else if (pose === 'coffee') {
    armL(2);
    upperArm(12);
    pu(10, 12, 3, 4, '#f2f2f2');
    pu(10, 12, 3, 1, '#5b3a29');
    pu(13, 13, 1, 2, '#f2f2f2');
    pu(12, 14, 2, 2, L.skin);
    const s = Math.floor((t + L.seed) / 350) % 3;
    ctx.globalAlpha = 0.55;
    pu(10 + s, 9, 1, 2, '#ffffff');
    pu(12 - s, 7, 1, 2, '#ffffff');
    ctx.globalAlpha = 1;
  } else {
    armL(2);
    armL(12);
  }

  // --- head
  pu(5, 2, 6, 1, L.skin);
  pu(4, 3, 8, 6, L.skin);
  pu(5, 9, 6, 1, L.skin);
  pu(11, 3, 1, 6, L.skinDark);
  pu(3, 5, 1, 2, L.skin);
  pu(12, 5, 1, 2, L.skinDark);
  const blink = pose === 'sleep' || (t + L.seed * 7) % 4200 < 130;
  if (blink) {
    pu(6, 6, 1, 1, INK);
    pu(9, 6, 1, 1, INK);
  } else {
    pu(6, 5, 1, 2, INK);
    pu(9, 5, 1, 2, INK);
  }
  pu(7, 8, 2, 1, shade(L.skin, -0.35));

  // --- beard = reasoning effort
  const bc = L.beard >= 4 ? '#ebe7df' : L.hairDark;
  if (L.beard === 1) {
    ctx.globalAlpha = 0.6;
    pu(5, 8, 1, 1, bc);
    pu(6, 9, 1, 1, bc);
    pu(9, 9, 1, 1, bc);
    pu(10, 8, 1, 1, bc);
    pu(8, 9, 1, 1, bc);
    ctx.globalAlpha = 1;
  } else if (L.beard === 2) {
    pu(4, 7, 1, 2, bc);
    pu(11, 7, 1, 2, bc);
    pu(5, 8, 1, 2, bc);
    pu(10, 8, 1, 2, bc);
    pu(6, 9, 4, 1, bc);
    pu(6, 7, 4, 1, bc);
  } else if (L.beard >= 3) {
    pu(4, 6, 1, 4, bc);
    pu(11, 6, 1, 4, bc);
    pu(5, 7, 6, 4, bc);
    pu(7, 8, 2, 1, shade(L.skin, -0.45));
    if (L.beard >= 4) {
      pu(5, 11, 6, 2, bc);
      pu(6, 13, 4, 2, bc);
      pu(7, 15, 2, 1, bc);
      pu(10, 11, 1, 3, '#cfcac0');
    }
  }

  // --- hair (or cap)
  const H = L.hair;
  const HD = L.hairDark;
  if (L.outfit === 'tee') {
    pu(4, 4, 1, 2, H);
    pu(11, 4, 1, 2, H);
    pu(5, -1, 6, 1, L.top);
    pu(4, 0, 8, 3, L.top);
    pu(3, 3, 10, 1, L.topDark);
    pu(7, 1, 2, 1, '#ffffff');
  } else {
    switch (L.hairStyle) {
      case 0: // short
        pu(5, 0, 6, 1, H); pu(4, 1, 8, 2, H); pu(4, 3, 1, 2, H); pu(11, 3, 1, 2, H); pu(5, 3, 3, 1, H);
        pu(9, 1, 2, 1, HD);
        break;
      case 1: // spiky
        pu(4, 1, 8, 2, H); pu(4, 0, 1, 1, H); pu(6, -1, 1, 2, H); pu(8, 0, 1, 1, H); pu(10, -1, 1, 2, H);
        pu(4, 3, 2, 1, H); pu(9, 3, 3, 1, H); pu(11, 4, 1, 1, H);
        break;
      case 2: // long
        pu(5, 0, 6, 1, H); pu(4, 1, 8, 2, H); pu(4, 3, 2, 1, H); pu(10, 3, 2, 1, H);
        pu(4, 4, 1, 5, H); pu(11, 4, 1, 5, H); pu(6, 1, 3, 1, HD);
        break;
      case 3: // bun
        pu(6, -2, 4, 2, H); pu(5, 0, 6, 1, H); pu(4, 1, 8, 2, H); pu(4, 3, 1, 2, H); pu(11, 3, 1, 2, H);
        pu(6, 0, 4, 1, HD);
        break;
      case 4: // buzz
        pu(5, 1, 6, 1, HD); pu(4, 2, 8, 1, HD); pu(4, 3, 1, 1, HD); pu(11, 3, 1, 1, HD);
        break;
      default: // curly
        pu(4, -1, 8, 1, H); pu(3, 0, 10, 3, H); pu(2, 2, 2, 4, H); pu(12, 2, 2, 4, H);
        pu(4, 3, 2, 1, H); pu(10, 3, 2, 1, H);
        pu(4, 0, 1, 1, HD); pu(7, 1, 1, 1, HD); pu(10, 0, 1, 1, HD); pu(2, 4, 1, 1, HD); pu(13, 3, 1, 1, HD);
    }
  }

  // --- headset = main agent
  if (L.headset) {
    const hs = '#2c2c34';
    pu(4, -1, 8, 1, hs);
    pu(3, 0, 1, 4, hs);
    pu(12, 0, 1, 4, hs);
    pu(2, 4, 2, 3, hs);
    pu(12, 4, 2, 3, hs);
    pu(2, 5, 1, 1, '#5ad1ff');
    pu(3, 7, 1, 1, hs);
    pu(4, 8, 2, 1, hs);
    pu(6, 8, 1, 1, '#5ad1ff');
  }
}

export function drawShadow(ctx, fx, fy, w = 12) {
  ctx.fillStyle = 'rgba(20,12,20,0.28)';
  ctx.fillRect(Math.round(fx - w / 2) + 1, Math.round(fy) - 1, w - 2, 2);
  ctx.fillRect(Math.round(fx - w / 2), Math.round(fy) - 1 + 1, w, 1);
}

export function drawRing(ctx, fx, fy, color, t) {
  const x = Math.round(fx);
  const y = Math.round(fy);
  ctx.fillStyle = color;
  const pulse = Math.floor(t / 250) % 2;
  const w = 9 + pulse;
  ctx.fillRect(x - w, y - 1, 2, 2);
  ctx.fillRect(x + w - 2, y - 1, 2, 2);
  ctx.fillRect(x - w + 2, y - 3, w * 2 - 4, 1);
  ctx.fillRect(x - w + 2, y + 1, w * 2 - 4, 1);
}

// 7x7 icons. k = ink, w = white, y = yellow, r = red, g = green, b = blue, n = brown, c = cyan, o = orange
const ICONS = {
  pencil: ['.....kk', '....kyk', '...kyk.', '..kyk..', '.kyk...', 'knk....', 'kk.....'],
  book: ['.......', 'kkk.kkk', 'kwwkwwk', 'kwwkwwk', 'kwwkwwk', 'kkkkkkk', '.......'],
  magnifier: ['.kkk...', 'kcccK..', 'kcccK..', 'kcccK..', '.kkkk..', '....kk.', '.....kk'],
  terminal: ['kkkkkkk', 'k.....k', 'kg....k', 'k.g...k', 'kg.gg.k', 'k.....k', 'kkkkkkk'],
  flask: ['..kkk..', '..k.k..', '..k.k..', '.k...k.', 'kgggggk', 'kgggggk', '.kkkkk.'],
  clipboard: ['..kkk..', 'kkwwwkk', 'kwwwwwk', 'kwkkkwk', 'kwwwwwk', 'kwkkwwk', 'kkkkkkk'],
  globe: ['.kkkkk.', 'kbgbbbk', 'kggbgbk', 'kbgggbk', 'kbbgbbk', 'kbbbgbk', '.kkkkk.'],
  question: ['.kkkk..', 'k....k.', '.....k.', '...kk..', '..k....', '.......', '..k....'],
  exclaim: ['...kk..', '...kk..', '...kk..', '...kk..', '.......', '...kk..', '...kk..'],
  hourglass: ['kkkkkkk', '.kyyyk.', '..kyk..', '...k...', '..k.k..', '.kyyyk.', 'kkkkkkk'],
  gear: ['..k.k..', '.kkkkk.', 'kkk.kkk', '.k...k.', 'kkk.kkk', '.kkkkk.', '..k.k..'],
  bulb: ['..kkk..', '.kyyyk.', '.kyyyk.', '.kyyyk.', '..kyk..', '..kkk..', '..kkk..'],
  check: ['.......', '......g', '.....gg', 'g...gg.', 'gg.gg..', '.ggg...', '..g....'],
  box: ['.kkkkk.', 'knnynnk', 'kkkykkk', 'knnynnk', 'knnnnnk', 'knnnnnk', 'kkkkkkk'],
  zzz: ['.......', '.kkkk..', '...k...', '..k....', '.kkkk..', '.......', '.......'],
};
const ICON_COLORS = { k: INK, K: INK, w: '#ffffff', y: '#f2c94c', r: '#d64b4b', g: '#3fae5a', b: '#4a7bd1', n: '#c8935a', c: '#cfefff', o: '#e8792b' };

export function drawIcon(ctx, name, x, y) {
  const icon = ICONS[name];
  if (!icon) return;
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const ch = icon[r][c];
      if (ch === '.') continue;
      ctx.fillStyle = ICON_COLORS[ch] || INK;
      ctx.fillRect(x + c, y + r, 1, 1);
    }
  }
}

/** A speech bubble whose tail points at (x, y). */
export function drawBubble(ctx, x, y, icon, t, alert = false) {
  const bob = alert ? Math.round(Math.sin(t / 160) * 1.2) : 0;
  const bx = Math.round(x) - 2;
  const by = Math.round(y) - 12 + bob;
  const fill = alert ? '#ffd23f' : '#fbf7ee';
  ctx.fillStyle = INK;
  ctx.fillRect(bx + 1, by, 9, 1);
  ctx.fillRect(bx + 1, by + 10, 9, 1);
  ctx.fillRect(bx, by + 1, 1, 9);
  ctx.fillRect(bx + 10, by + 1, 1, 9);
  ctx.fillStyle = fill;
  ctx.fillRect(bx + 1, by + 1, 9, 9);
  // tail
  ctx.fillStyle = INK;
  ctx.fillRect(bx + 2, by + 11, 1, 2);
  ctx.fillRect(bx + 3, by + 11, 1, 1);
  ctx.fillStyle = fill;
  ctx.fillRect(bx + 2, by + 10, 2, 1);
  if (icon === 'dots') {
    const n = 1 + (Math.floor(t / 300) % 3);
    ctx.fillStyle = INK;
    for (let i = 0; i < n; i++) ctx.fillRect(bx + 2 + i * 3, by + 5, 1, 1);
  } else {
    drawIcon(ctx, icon, bx + 2, by + 2);
  }
}
