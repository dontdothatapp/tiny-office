import {
  W, H, ROOMS, ROOM_TITLES, ENTRANCE, buildSpots, overflowSpot, pathBetween, roomAt, renderBackground, drawLive, buildProps,
} from './office.js';
import {
  makeLook, drawCharacter, drawShadow, drawRing, drawBubble, drawIcon, SESSION_COLORS, SESSION_COLOR_NAMES, hash,
} from './sprites.js';
import { textCanvas } from './font.js';

const SPEED = 62; // logical px per second
const ROOM_DEBOUNCE = 1100; // ms a new room must stay wanted before someone walks there

const canvas = document.getElementById('office');
const ctx = canvas.getContext('2d');
canvas.width = W;
canvas.height = H;
ctx.imageSmoothingEnabled = false;

const els = {
  frame: document.getElementById('frame'),
  stage: document.getElementById('stage'),
  labels: document.getElementById('labels'),
  tooltip: document.getElementById('tooltip'),
  empty: document.getElementById('empty'),
  offline: document.getElementById('offline'),
  sessions: document.getElementById('sessions'),
  inspector: document.getElementById('inspector'),
  chips: document.getElementById('chips'),
  mode: document.getElementById('mode'),
  legend: document.getElementById('legend'),
  btnLabels: document.getElementById('btn-labels'),
  btnSteps: document.getElementById('btn-steps'),
  btnLegend: document.getElementById('btn-legend'),
  favicon: document.getElementById('favicon'),
  feed: document.getElementById('feed'),
  feedWrap: document.getElementById('feed-wrap'),
  stats: document.getElementById('stats'),
  phases: document.getElementById('phases'),
  limits: document.getElementById('limits'),
  total: document.getElementById('total'),
  projects: document.getElementById('projects'),
};

document.getElementById('logo').appendChild(textCanvas('TINY OFFICE', '#ffb84d', 3, '#5a3418'));

const bg = renderBackground();
const props = buildProps();
const spots = buildSpots();
const extraCount = {};

let state = { sessions: [] };
let clockOffset = 0;
let firstState = true;
let scale = 2;
let selectedKey = null;
let hoverKey = null;
let showLabels = localStorage.getItem('tiny-office:labels') === '1';
let showSteps = localStorage.getItem('tiny-office:steps') === '1';
let showAllProjects = false;
let copiedKey = null; // the agent whose resume command was just copied
const actors = new Map();

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const serverNow = () => Date.now() - clockOffset;

function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((serverNow() - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function until(ts) {
  const m = Math.max(1, Math.round((ts - serverNow()) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

function tokenCount(n) {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (n < size * 0.9995) continue;
    const x = n / size;
    return (x >= 99.95 ? Math.round(x) : x.toFixed(1)) + unit;
  }
  return String(n);
}

// An API price. A plus sign means some tokens came from a model we have no price for.
function money(u) {
  const usd = u.usd >= 100 ? Math.round(u.usd).toLocaleString('en-US') : u.usd.toFixed(2);
  return `$${u.usd > 0 && u.usd < 0.01 ? '0.01' : usd}${u.unpriced.length ? '+' : ''}`;
}

function usageTitle(u) {
  const parts = [['input', u.input], ['output', u.output], ['cache writes', u.cacheWrite], ['cache reads', u.cacheRead]];
  const missing = u.unpriced.length ? `\nNot priced: ${u.unpriced.join(', ')}` : '';
  return `${parts.map(([k, n]) => `${tokenCount(n)} ${k}`).join(', ')}\nCost at API prices${missing}`;
}

// Replace an element's content only when it changed, keeping keyboard focus and scroll position.
function setHTML(el, html) {
  if (el._html === html) return;
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
  const scroll = [...el.querySelectorAll('[data-scroll]')].map((x) => [x.dataset.scroll, x.scrollTop]);
  el.innerHTML = html;
  el._html = html;
  for (const [key, top] of scroll) {
    const x = [...el.querySelectorAll('[data-scroll]')].find((y) => y.dataset.scroll === key);
    if (x) x.scrollTop = top;
  }
  const again = focused && el.querySelector(`[data-focus="${focused}"]`);
  if (again) again.focus({ preventScroll: true });
}

function agentName(ag, sess) {
  if (ag.isMain) return 'Main agent';
  const t = ag.type === 'general-purpose' ? 'Helper' : ag.type || 'Helper';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function effortLabel(e) {
  return e ? e : 'effort ?';
}

const STATUS_TEXT = {
  needs_you: 'Your turn',
  working: 'Working',
  thinking: 'Working',
  waiting_helpers: 'Waiting',
  idle: 'Idle',
  done: 'Done',
};

const imgCache = new Map();
function portrait(look, bust = false) {
  const w = bust ? 18 : 20;
  const h = bust ? 20 : 30;
  const key = JSON.stringify(look) + bust;
  let url = imgCache.get(key);
  if (!url) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    drawCharacter(x, w / 2, bust ? 26 : h - 1, look, 'stand', 0, 0);
    url = c.toDataURL();
    imgCache.set(key, url);
  }
  return url;
}

function iconURL(name) {
  const key = 'icon:' + name;
  let url = imgCache.get(key);
  if (!url) {
    const c = document.createElement('canvas');
    c.width = 7;
    c.height = 7;
    const x = c.getContext('2d');
    if (name === 'dots') {
      x.fillStyle = '#f3e9d2';
      for (let i = 0; i < 3; i++) x.fillRect(i * 3, 3, 1, 1);
    } else {
      drawIcon(x, name, 0, 0);
      // icons are drawn in dark ink for the white bubbles; lighten them for the dark UI
      const d = x.getImageData(0, 0, 7, 7);
      for (let i = 0; i < d.data.length; i += 4) {
        if (d.data[i] < 60 && d.data[i + 1] < 60 && d.data[i + 2] < 60 && d.data[i + 3] > 0) {
          d.data[i] = 243; d.data[i + 1] = 233; d.data[i + 2] = 210;
        }
      }
      x.putImageData(d, 0, 0);
    }
    url = c.toDataURL();
    imgCache.set(key, url);
  }
  return url;
}

const sessionColor = (sess) => SESSION_COLORS[(sess.color || 0) % SESSION_COLORS.length];

// ---------------------------------------------------------------- actors
function allocSpot(room, key) {
  const list = spots[room];
  let spot = list.find((s) => !s.occupant);
  if (!spot) {
    extraCount[room] = (extraCount[room] || 0) + 1;
    spot = overflowSpot(room, extraCount[room] - 1);
  }
  spot.occupant = key;
  return spot;
}

function releaseSpot(a) {
  if (a.spot) {
    if (a.spot.occupant === a.key) a.spot.occupant = null;
    if (a.spot.extra) extraCount[a.spot.room] = Math.max(0, (extraCount[a.spot.room] || 1) - 1);
  }
  a.spot = null;
}

function moveToRoom(a, room, instant = false) {
  releaseSpot(a);
  const spot = allocSpot(room, a.key);
  a.spot = spot;
  a.room = room;
  a.pendingRoom = null;
  if (instant) {
    a.x = spot.x;
    a.y = spot.y;
    a.path = [];
  } else {
    a.path = pathBetween({ x: a.x, y: a.y }, roomAt(a.x, a.y), spot, room, a.lane);
  }
}

function leave(a) {
  releaseSpot(a);
  a.leaving = true;
  a.room = null;
  a.pendingRoom = null;
  a.path = pathBetween({ x: a.x, y: a.y }, roomAt(a.x, a.y), ENTRANCE, null, a.lane);
}

function onState(s) {
  state = s;
  clockOffset = Date.now() - s.now;
  els.mode.textContent = s.demo ? 'demo' : s.hooks ? 'live · hooks on' : 'live';
  els.mode.className = 'mode ' + (s.demo ? 'demo' : 'live');
  els.mode.title = s.demo
    ? 'Made-up sessions'
    : s.hooks
      ? 'Hooks are installed: permission prompts show the moment they appear (in sessions started after the install)'
      : 'Permission prompts are guessed. Run node server.js --install-hooks to make them exact';
  const seen = new Set();
  for (const sess of s.sessions) {
    for (const ag of sess.agents) {
      const key = `${sess.id}:${ag.id}`;
      seen.add(key);
      const look = makeLook({ key, colorIndex: sess.color, modelFamily: ag.modelFamily, effort: ag.effort, isMain: ag.isMain });
      let a = actors.get(key);
      if (!a) {
        const h = hash(key);
        a = {
          key, x: ENTRANCE.x, y: ENTRANCE.y, path: [], room: null, spot: null, pendingRoom: null, pendingSince: 0,
          leaving: false, walkDist: 0, lane: (h % 7) - 3, phase: h % 1000,
        };
        actors.set(key, a);
        if (ag.room && ag.status !== 'done') moveToRoom(a, ag.room, firstState);
      }
      a.look = look;
      a.agent = ag;
      a.session = sess;
      if (ag.status === 'done' || !ag.room) {
        if (!a.leaving) leave(a);
        continue;
      }
      if (a.leaving) {
        a.leaving = false;
        moveToRoom(a, ag.room);
        continue;
      }
      if (ag.room === a.room) {
        a.pendingRoom = null;
      } else if (a.pendingRoom !== ag.room) {
        a.pendingRoom = ag.room;
        a.pendingSince = performance.now();
      }
    }
  }
  for (const a of actors.values()) if (!seen.has(a.key) && !a.leaving) leave(a);
  if (selectedKey && !actors.has(selectedKey)) selectedKey = null;
  firstState = false;
  renderChrome();
}

function update(dt, now) {
  for (const a of [...actors.values()]) {
    if (a.pendingRoom && now - a.pendingSince > ROOM_DEBOUNCE) moveToRoom(a, a.pendingRoom);
    if (a.path.length) {
      const p = a.path[0];
      const dx = p.x - a.x;
      const dy = p.y - a.y;
      const d = Math.hypot(dx, dy);
      const step = SPEED * dt;
      if (d <= step) {
        a.x = p.x;
        a.y = p.y;
        a.path.shift();
      } else {
        a.x += (dx / d) * step;
        a.y += (dy / d) * step;
      }
      a.walkDist += Math.min(step, d);
      a.walking = true;
    } else {
      a.walking = false;
      if (a.leaving) {
        actors.delete(a.key);
        if (selectedKey === a.key) selectedKey = null;
      }
    }
  }
}

function poseOf(a) {
  if (a.walking) return 'walk';
  const st = a.agent && a.agent.status;
  const pose = a.spot ? a.spot.pose : 'stand';
  if (st === 'idle') return pose === 'sit' || pose === 'type' ? 'sleep' : 'stand';
  if ((pose === 'type' || pose === 'work') && st !== 'working') return pose === 'type' ? 'sit' : 'stand';
  return pose;
}

function bubbleOf(a) {
  if (a.leaving) return a.agent && a.agent.status === 'done' ? { icon: 'check' } : null;
  const ag = a.agent;
  if (!ag) return null;
  if (ag.status === 'needs_you') return { icon: ag.icon === 'question' ? 'question' : 'exclaim', alert: true };
  if (a.walking) return null;
  if (ag.status === 'idle') return { icon: 'zzz' };
  if (ag.status === 'thinking') return { icon: 'dots' };
  if (ag.status === 'waiting_helpers') return { icon: 'hourglass' };
  return { icon: ag.icon || 'gear' };
}

// ---------------------------------------------------------------- drawing
function render(t) {
  const typing = new Set();
  let coffee = false;
  for (const a of actors.values()) {
    if (a.walking || !a.spot || !a.agent) continue;
    if (a.spot.pose === 'type' && a.agent.status === 'working') typing.add(`${a.spot.x},${a.spot.y}`);
    if (a.spot.pose === 'coffee' && a.spot.room === 'break') coffee = true;
  }
  const qa = [];
  for (const s of state.sessions) for (const r of s.qa || []) qa.push(r);
  qa.sort((x, y) => x.ts - y.ts);
  const env = { typing, coffee, qa };

  ctx.drawImage(bg, 0, 0);
  drawLive(ctx, t, env);

  const items = props.map((p) => ({ y: p.sortY, p }));
  for (const a of actors.values()) items.push({ y: a.y, a });
  items.sort((x, y) => x.y - y.y);
  for (const it of items) {
    if (it.p) it.p.draw(ctx, t, env);
    else drawActor(it.a, t);
  }
  for (const a of actors.values()) {
    const b = bubbleOf(a);
    if (!b) continue;
    const seated = ['sit', 'type', 'sleep'].includes(poseOf(a));
    drawBubble(ctx, a.x + 3, a.y - (seated ? 22 : 25) - 2, b.icon, t + a.phase, b.alert);
  }
}

function drawActor(a, t) {
  const pose = poseOf(a);
  const seated = pose === 'sit' || pose === 'type' || pose === 'sleep';
  if (!seated) drawShadow(ctx, a.x, a.y);
  if (a.key === selectedKey || a.key === hoverKey) drawRing(ctx, a.x, a.y, a.key === selectedKey ? '#ffd23f' : '#f3e9d2', t);
  const frame = pose === 'walk' ? Math.floor(a.walkDist / 4) % 4 : Math.floor((t + a.phase) / 170) % 2;
  if (a.look) drawCharacter(ctx, a.x, a.y, a.look, pose, frame, t);
}

// ---------------------------------------------------------------- labels over the canvas
const labelEls = new Map();
function updateLabels() {
  const want = new Map();
  for (const a of actors.values()) {
    if (!a.agent || !a.session) continue;
    const full = a.key === selectedKey || a.key === hoverKey;
    if (!full && !showLabels) continue;
    want.set(a.key, full);
  }
  for (const [key, el] of labelEls) {
    if (!want.has(key)) {
      el.remove();
      labelEls.delete(key);
    }
  }
  const placed = [];
  const frameW = W * scale;
  const order = [...want.keys()].sort((k1, k2) => actors.get(k2).y - actors.get(k1).y);
  for (const key of order) {
    const full = want.get(key);
    const a = actors.get(key);
    let el = labelEls.get(key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'label';
      els.labels.appendChild(el);
      labelEls.set(key, el);
    }
    const ag = a.agent;
    const html = full
      ? `<b>${esc(ag.isMain ? a.session.title : agentName(ag))}</b>${esc(ag.label)}`
      : esc(ag.label);
    if (el._html !== html) {
      el.innerHTML = html;
      el._html = html;
    }
    el.className = full ? 'label' : 'label small';
    el.style.setProperty('--c', sessionColor(a.session));
    const seated = ['sit', 'type', 'sleep'].includes(poseOf(a));
    // keep labels inside the office and stack the ones that would overlap
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = Math.min(Math.max(a.x * scale - w / 2, 2), frameW - w - 2);
    let bottom = (a.y - (seated ? 22 : 25) - 15) * scale;
    for (let i = 0; i < 4; i++) {
      const hit = placed.find((r) => left < r.right && left + w > r.left && bottom > r.top && bottom - h < r.bottom);
      if (!hit) break;
      bottom = hit.top - 2;
    }
    bottom = Math.max(bottom, h + 2);
    placed.push({ left, right: left + w, top: bottom - h, bottom });
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(bottom - h)}px)`;
    el.style.zIndex = full ? 2 : 1;
  }
}

// ---------------------------------------------------------------- sidebar + top bar
function selectedActor() {
  return selectedKey ? actors.get(selectedKey) : null;
}

// The page is redrawn every few seconds. Hold that while a button is pressed, or the
// click would land on an element that has just been replaced.
let pressedAt = 0;
window.addEventListener('pointerdown', () => { pressedAt = performance.now(); }, true);
for (const type of ['pointerup', 'pointercancel', 'blur']) {
  window.addEventListener(type, (ev) => {
    // An element losing focus is part of pressing a button, not the end of it.
    if (!pressedAt || (type === 'blur' && ev.target !== window)) return;
    setTimeout(() => {
      pressedAt = 0;
      renderChrome();
    }, 0);
  }, true);
}

function renderChrome() {
  if (pressedAt && performance.now() - pressedAt < 3000) return;
  const sessions = state.sessions;
  const needs = sessions.filter((s) => s.status === 'needs_you').length;
  const helpers = sessions.reduce((n, s) => n + s.agents.filter((a) => !a.isMain && a.status !== 'done').length, 0);
  const chips = [];
  if (needs) chips.push(`<span class="chip needs"><b>${needs}</b> need${needs === 1 ? 's' : ''} you</span>`);
  chips.push(`<span class="chip"><b>${sessions.length}</b> session${sessions.length === 1 ? '' : 's'} · <b>${helpers}</b> helper${helpers === 1 ? '' : 's'}</span>`);
  els.chips.innerHTML = chips.join('');
  els.empty.hidden = sessions.length > 0;
  document.title = needs ? `(${needs}) Tiny Office` : 'Tiny Office';
  updateFavicon(needs);
  renderStats();
  renderInspector();
  renderSessions();
  renderProjects();
  if (showSteps) renderFeed();
  if (!els.legend.hidden) renderLegend();
}

// ---------------------------------------------------------------- overview
const PHASES = [
  ['planning', 'Planning', 'clipboard', 'Writing plans and to-do lists, loading skills'],
  ['research', 'Researching', 'book', 'Reading, searching, and thinking before any work'],
  ['dev', 'Developing', 'pencil', 'Editing and writing files'],
  ['qa', 'Testing', 'flask', 'Tests, builds, linters and browser checks'],
  ['shell', 'Shell & git', 'terminal', 'Other commands, git, deploys and integrations'],
  ['waiting', 'Waiting', 'hourglass', 'Waiting for helpers or a background command'],
  ['needs_you', 'Needs you', 'exclaim', 'Finished, asking a question, or waiting for your OK'],
  ['idle', 'Idle', 'zzz', 'Finished a while ago'],
];

const LIMITS_TEXT = {
  loading: 'Checking your usage limits…',
  signed_out: 'To show your usage limits, sign in to Claude Code in a terminal: <code>claude auth login</code>',
  missing: 'To show your usage limits, Tiny Office needs the <code>claude</code> command. It isn’t installed, or not on your PATH.',
  error: 'Couldn’t get your usage limits. Trying again in a few minutes.',
};

function limitMeter(w) {
  const known = w.percent != null;
  const pct = known ? Math.max(0, Math.min(100, w.percent)) : 0;
  const level = pct >= 90 ? 'high' : pct >= 75 ? 'mid' : '';
  const reset = !known ? 'just reset' : w.resetsAt ? `resets in ${until(w.resetsAt)}` : '';
  const when = w.resetsAt ? new Date(w.resetsAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return `<div class="limit ${level}" title="${esc(known && when ? `Resets ${when}` : '')}">
    <div class="limit-top"><span>${esc(w.label)}</span><b>${known ? `${Math.round(w.percent)}%` : '–'}</b></div>
    <div class="bar" role="meter" aria-label="${esc(w.label)} limit used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><i style="width:${pct}%"></i></div>
    <div class="limit-reset">${reset}</div>
  </div>`;
}

function renderStats() {
  const counts = state.phases || {};
  setHTML(els.phases, PHASES.map(([key, label, icon, title]) => {
    const n = counts[key] || 0;
    return `<li class="phase ${key} ${n ? '' : 'none'}" title="${esc(title)}"><img class="ico" alt="" src="${iconURL(icon)}"><b>${n}</b><span>${esc(label)}</span></li>`;
  }).join(''));

  const lim = state.limits || { status: 'off', windows: [] };
  els.limits.hidden = lim.status === 'off' || (lim.status === 'ok' && !lim.windows.length);
  const old = lim.status === 'ok' && serverNow() - lim.fetchedAt > 10 * 60 * 1000;
  els.limits.classList.toggle('message', lim.status !== 'ok');
  setHTML(els.limits, lim.status === 'ok'
    ? lim.windows.map(limitMeter).join('') + (old ? `<p class="limits-old">Limits as of ${ago(lim.fetchedAt)} ago</p>` : '')
    : `<p>${LIMITS_TEXT[lim.status] || ''}</p>`);

  const u = state.usage;
  if (!u || !u.ready) {
    setHTML(els.total, 'Counting the tokens in your session logs…');
    return;
  }
  const since = u.since ? ` since ${new Date(u.since).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}` : '';
  els.total.title = usageTitle(u.total);
  setHTML(els.total, `All projects${esc(since)}: <b>${tokenCount(u.total.tokens)}</b> tokens, <b>${money(u.total)}</b> at API prices`);
}

function renderProjects() {
  const list = (state.usage && state.usage.projects) || [];
  if (!list.length) {
    setHTML(els.projects, '');
    return;
  }
  const shown = showAllProjects ? list : list.slice(0, 5);
  const most = list[0].usd || 1;
  const rows = shown.map((p) => `<li title="${esc((p.dir ? p.dir + '\n' : '') + usageTitle(p))}">
      <span class="p-name">${esc(p.name)}</span><span class="p-cost">${money(p)}</span>
      <div class="bar"><i style="width:${Math.max(1, (p.usd / most) * 100)}%"></i></div>
      <span class="p-meta">${tokenCount(p.tokens)} tokens · ${p.sessions} session${p.sessions === 1 ? '' : 's'}</span></li>`).join('');
  const more = list.length > 5
    ? `<button class="btn" data-all-projects data-focus="all-projects" aria-expanded="${showAllProjects}">${showAllProjects ? 'Show fewer' : `Show all ${list.length}`}</button>`
    : '';
  setHTML(els.projects, `<h2 class="section-title">Projects</h2><ol>${rows}</ol>${more}
    <p class="p-note">What the tokens would cost at Anthropic’s API prices. A subscription isn’t billed this way.</p>`);
}

// ---------------------------------------------------------------- latest steps
let feedNewest = 0;
function renderFeed() {
  const items = [];
  for (const s of state.sessions) {
    for (const ag of s.agents) {
      for (const h of ag.history || []) items.push({ ...h, s, ag });
    }
  }
  items.sort((a, b) => b.ts - a.ts);
  const top = items.slice(0, 16);
  if (!top.length) {
    els.feed.innerHTML = '<li class="empty-feed">Nothing yet. Steps will show up here as your sessions work.</li>';
    return;
  }
  const newest = feedNewest;
  els.feed.innerHTML = top
    .map((it) => {
      const when = new Date(it.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const src = `${it.s.title} · ${agentName(it.ag)}`;
      const res = it.result ? `<span class="res ${it.result}">${it.result === 'ok' ? '✓' : '✗'}</span>` : '<span></span>';
      return `<li class="${newest && it.ts > newest ? 'fresh' : ''}" data-key="${esc(it.s.id + ':' + it.ag.id)}" style="--c:${sessionColor(it.s)}">
        <span class="when">${when}</span><span class="sw"></span><span class="src">${esc(src)}</span>
        <img class="ico" alt="" src="${iconURL(it.icon)}"><span class="what">${esc(it.label)}</span>${res}</li>`;
    })
    .join('');
  feedNewest = Math.max(feedNewest, top[0].ts);
}

function renderSessions() {
  const list = state.sessions;
  if (!list.length) {
    els.sessions.innerHTML = '<h2 class="section-title">Sessions</h2><p class="empty-list">No active sessions in the last 30 minutes.</p>';
    return;
  }
  const html = ['<h2 class="section-title">Sessions</h2>'];
  for (const s of list) {
    const c = sessionColor(s);
    const meta = [s.project, s.branch, ago(s.lastActivity) + ' ago'].filter(Boolean).map(esc).join(' · ');
    const todos = (s.todos || []).filter((t) => t.status !== 'deleted');
    let todoHtml = '';
    if (todos.length) {
      const done = todos.filter((t) => t.status === 'completed').length;
      const now = todos.find((t) => t.status === 'in_progress');
      todoHtml = `<div class="todos"><div class="todo-bar"><div class="bar"><i style="width:${Math.round((done / todos.length) * 100)}%"></i></div>${done}/${todos.length} to-dos</div>${now ? `<div class="todo-now">▶ ${esc(now.active || now.content)}</div>` : ''}</div>`;
    }
    const agents = s.agents
      .map((ag) => {
        const key = `${s.id}:${ag.id}`;
        const a = actors.get(key);
        const look = a ? a.look : makeLook({ key, colorIndex: s.color, modelFamily: ag.modelFamily, effort: ag.effort, isMain: ag.isMain });
        const where = ag.room ? ROOM_TITLES[ag.room] : 'leaving';
        return `<li class="agent ${ag.isMain ? 'main' : 'helper'} ${key === selectedKey ? 'selected' : ''}" data-key="${esc(key)}" title="${esc(where)}">
          <img alt="" src="${portrait(look, true)}">
          <div><div class="who"><b>${esc(agentName(ag))}</b> · ${esc(ag.modelLabel)} · ${esc(effortLabel(ag.effort))}${!ag.isMain && ag.description ? ' · ' + esc(ag.description) : ''}</div>
          <div class="doing ${ag.status}"><img class="ico" alt="" src="${iconURL(ag.status === 'thinking' ? 'dots' : ag.icon)}"> ${esc(ag.label)}<time>${ago(ag.since)}</time></div></div>
        </li>`;
      })
      .join('');
    html.push(`<article class="card ${s.status}" style="--c:${c}" data-session="${esc(s.id)}">
      <div class="card-head" data-key="${esc(s.id)}:main"><div class="card-title">${esc(s.title)}</div><span class="pill ${s.status}">${STATUS_TEXT[s.status] || s.status}</span></div>
      <div class="card-meta">${meta}</div>
      ${s.usage ? `<div class="card-meta" title="${esc(usageTitle(s.usage))}">${tokenCount(s.usage.tokens)} tokens · ${money(s.usage)} at API prices</div>` : ''}
      ${s.lastPrompt ? `<p class="prompt">“${esc(s.lastPrompt)}”</p>` : ''}
      ${todoHtml}
      <ul class="agents">${agents}</ul>
    </article>`);
  }
  const scroll = els.sessions.parentElement.scrollTop;
  els.sessions.innerHTML = html.join('');
  els.sessions.parentElement.scrollTop = scroll;
  // don't replay the entry animation on every refresh
  for (const card of els.sessions.querySelectorAll('.card')) {
    if (seenCards.has(card.dataset.session)) card.style.animation = 'none';
    seenCards.add(card.dataset.session);
  }
}
const seenCards = new Set();

function renderInspector() {
  const a = selectedActor();
  if (!a || !a.agent) {
    setHTML(els.inspector, state.sessions.length
      ? '<p class="hint">Click anyone in the office (or in the list) to see what they are doing and open their session.</p>'
      : '');
    return;
  }
  const ag = a.agent;
  const s = a.session;
  const todos = ag.isMain ? (s.todos || []).filter((t) => t.status !== 'deleted') : [];
  const hist = [...(ag.history || [])].reverse().slice(0, 14);
  const u = s.usage;
  setHTML(els.inspector, `
    <h2 class="section-title">Selected</h2>
    <div class="insp" style="--c:${sessionColor(s)}">
      <div class="insp-head">
        <img alt="" src="${portrait(a.look)}">
        <div>
          <div class="insp-name">${esc(agentName(ag))} <span class="muted">· ${esc(ag.modelLabel)} · ${esc(effortLabel(ag.effort))} effort</span></div>
          <div class="insp-sub"><span style="color:${sessionColor(s)}">■</span> ${esc(s.title)}</div>
          <div class="insp-sub">${esc(s.project)}${s.branch ? ' · ' + esc(s.branch) : ''}</div>
          ${ag.description && !ag.isMain ? `<div class="insp-sub">Task: ${esc(ag.description)}</div>` : ''}
          <div class="insp-doing doing ${ag.status}"><img class="ico" alt="" src="${iconURL(ag.status === 'thinking' ? 'dots' : ag.icon)}"> ${esc(ag.label)} <time>for ${ago(ag.since)}</time></div>
          <div class="insp-sub">${ag.room ? 'In the ' + esc(ROOM_TITLES[ag.room].toLowerCase()) : 'Heading out'}</div>
        </div>
        <button class="insp-close" data-close data-focus="close" aria-label="Close" title="Close (Esc)">×</button>
      </div>
      ${openAction(a)}
      ${ag.lastText ? `<h5>Last said</h5><p class="said">${esc(ag.lastText)}</p>` : ''}
      ${todos.length ? `<h5>To-dos</h5><ul class="todo-list">${todos.map((t) => `<li class="${esc(t.status)}">${esc(t.content)}</li>`).join('')}</ul>` : ''}
      ${hist.length ? `<h5>Recent steps</h5><ul class="timeline" data-scroll="${esc(a.key)}">${hist
        .map((h) => `<li class="${h.result === 'error' ? 'err' : ''}"><img class="ico" alt="" src="${iconURL(h.icon)}"><span class="what">${esc(h.label)}${h.result ? `<span class="res ${h.result}">${h.result === 'ok' ? '✓' : '✗'}</span>` : ''}</span><span class="ago">${ago(h.ts)}</span></li>`)
        .join('')}</ul>` : ''}
      ${u ? `<h5>Session usage${s.agents.length > 1 ? ', helpers included' : ''}</h5>
        <dl class="usage">${[['Input', u.input], ['Output', u.output], ['Cache writes', u.cacheWrite], ['Cache reads', u.cacheRead]].map(([k, n]) => `<dt>${k}</dt><dd>${tokenCount(n)}</dd>`).join('')}
        <dt class="sum">Total tokens</dt><dd class="sum">${tokenCount(u.tokens)}</dd><dt class="sum">At API prices</dt><dd class="sum">${money(u)}</dd></dl>` : ''}
    </div>`);
}

// The way to the agent's session: a link into the Claude app, or a command for the terminal.
function openAction(a) {
  const { link } = a.session;
  if (!link) return '';
  const helper = !a.agent.isMain;
  if (link.href) {
    return `<div class="insp-open"><a class="btn go" data-focus="open" href="${esc(link.href)}">Open in Claude</a>${helper ? '<span>Opens the session this helper works for</span>' : ''}</div>`;
  }
  const copied = copiedKey === a.key;
  return `<div class="insp-open"><button class="btn go" data-copy data-focus="open" title="${esc(link.command)}">${copied ? 'Copied' : 'Copy resume command'}</button>
    <span>${copied ? 'Paste it into a terminal' : helper ? 'Reopens the session this helper works for' : 'Reopens this session in a terminal'}</span></div>`;
}

function renderLegend() {
  const base = { key: 'legend-a', colorIndex: 0, modelFamily: 'opus', effort: 'medium', isMain: false };
  const fig = (opts, caption) => `<figure><img alt="" src="${portrait(makeLook({ ...base, ...opts }), true)}"><figcaption>${caption}</figcaption></figure>`;
  const models = [['fable', 'Fable<br>suit & tie'], ['opus', 'Opus<br>hoodie'], ['sonnet', 'Sonnet<br>polo'], ['haiku', 'Haiku<br>tee & cap']];
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  const sessions = state.sessions
    .map((s) => `<dt><span style="color:${sessionColor(s)}">■</span> ${SESSION_COLOR_NAMES[(s.color || 0) % SESSION_COLOR_NAMES.length]}</dt><dd>${esc(s.title)}</dd>`)
    .join('');
  els.legend.innerHTML = `
    <h4>Outfit = model</h4>
    <div class="row">${models.map(([m, c]) => fig({ modelFamily: m, key: 'legend-' + m }, c)).join('')}</div>
    <h4>Beard = reasoning effort</h4>
    <div class="row">${efforts.map((e) => fig({ effort: e, key: 'legend-b' }, e)).join('')}</div>
    <h4>Headset = main agent</h4>
    <div class="row">${fig({ isMain: true, key: 'legend-c' }, 'Main agent<br>(talks to you)')}${fig({ isMain: false, key: 'legend-c' }, 'Helper<br>(subagent)')}</div>
    <h4>Top colour = session</h4>
    ${sessions ? `<dl>${sessions}</dl>` : '<p>Each session gets its own colour.</p>'}
    <h4>Rooms</h4>
    <dl>
      <dt>Planning</dt><dd>to-do lists, plans, thinking at the start of a turn</dd>
      <dt>Library</dt><dd>reading files, searching code, the web</dd>
      <dt>Dev floor</dt><dd>editing and writing files</dd>
      <dt>QA lab</dt><dd>tests, builds, linters, browser checks</dd>
      <dt>Server room</dt><dd>shell commands, git, deploys, integrations</dd>
      <dt>Break room</dt><dd>waiting for helpers or background commands</dd>
      <dt>Waiting for you</dt><dd>finished, asking a question, or needs your OK</dd>
    </dl>
    <p>Speech bubbles show the current tool. A yellow bubble means the session needs you.</p>`;
}

function updateFavicon(needs) {
  if (updateFavicon.last === needs) return;
  updateFavicon.last = needs;
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  const x = c.getContext('2d');
  x.fillStyle = '#ffb84d';
  x.fillRect(1, 3, 14, 12);
  x.fillStyle = '#5a3418';
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) x.fillRect(3 + i * 4, 6 + j * 4, 2, 2);
  x.fillRect(6, 1, 4, 2);
  if (needs) {
    x.fillStyle = '#d64b4b';
    x.fillRect(9, 0, 7, 8);
    x.fillStyle = '#fff';
    x.fillRect(12, 1, 1, 4);
    x.fillRect(12, 6, 1, 1);
  }
  els.favicon.href = c.toDataURL();
}

// ---------------------------------------------------------------- input
function toLogical(ev) {
  const r = canvas.getBoundingClientRect();
  return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H };
}

function actorAt(x, y) {
  const list = [...actors.values()].sort((a, b) => b.y - a.y);
  for (const a of list) {
    const seated = ['sit', 'type', 'sleep'].includes(poseOf(a));
    if (x >= a.x - 8 && x <= a.x + 8 && y >= a.y - (seated ? 22 : 26) && y <= a.y + 1) return a;
  }
  return null;
}

canvas.addEventListener('mousemove', (ev) => {
  const p = toLogical(ev);
  const a = actorAt(p.x, p.y);
  hoverKey = a ? a.key : null;
  canvas.classList.toggle('pointing', !!a);
  if (a && a.agent) {
    const ag = a.agent;
    els.tooltip.hidden = false;
    els.tooltip.style.setProperty('--c', sessionColor(a.session));
    els.tooltip.innerHTML = `<div class="t-name">${esc(agentName(ag))} · ${esc(a.session.title)}</div>
      <div class="t-sub">${esc(ag.modelLabel)} · ${esc(effortLabel(ag.effort))} effort${ag.description && !ag.isMain ? ' · ' + esc(ag.description) : ''}</div>
      <div class="t-doing doing ${ag.status}">${esc(ag.label)} <time>${ago(ag.since)}</time></div>`;
    const fr = els.frame.getBoundingClientRect();
    let left = ev.clientX - fr.left + 14;
    let top = ev.clientY - fr.top + 14;
    if (left + 300 > fr.width) left = ev.clientX - fr.left - 300;
    if (top + 90 > fr.height) top = ev.clientY - fr.top - 90;
    els.tooltip.style.left = left + 'px';
    els.tooltip.style.top = top + 'px';
  } else {
    els.tooltip.hidden = true;
  }
});
canvas.addEventListener('mouseleave', () => {
  hoverKey = null;
  els.tooltip.hidden = true;
});
canvas.addEventListener('click', (ev) => {
  const p = toLogical(ev);
  const a = actorAt(p.x, p.y);
  select(a ? a.key : null);
});

function select(key) {
  selectedKey = key && actors.has(key) ? key : null;
  renderInspector();
  for (const el of els.sessions.querySelectorAll('.agent')) el.classList.toggle('selected', el.dataset.key === selectedKey);
}

els.sessions.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-key]');
  if (el) select(el.dataset.key);
});
els.feed.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-key]');
  if (el && actors.has(el.dataset.key)) select(el.dataset.key);
});
els.inspector.addEventListener('click', async (ev) => {
  if (ev.target.closest('[data-close]')) select(null);
  const a = selectedActor();
  if (!a || !ev.target.closest('[data-copy]')) return;
  try {
    await navigator.clipboard.writeText(a.session.link.command);
  } catch (_) {
    window.prompt('Copy this command:', a.session.link.command); // the browser refused clipboard access
    return;
  }
  copiedKey = a.key;
  renderInspector();
  setTimeout(() => {
    if (copiedKey !== a.key) return;
    copiedKey = null;
    renderInspector();
  }, 2500);
});
els.projects.addEventListener('click', (ev) => {
  if (!ev.target.closest('[data-all-projects]')) return;
  showAllProjects = !showAllProjects;
  renderProjects();
});

function setSteps(on) {
  showSteps = on;
  localStorage.setItem('tiny-office:steps', on ? '1' : '0');
  els.btnSteps.setAttribute('aria-pressed', String(on));
  els.feedWrap.hidden = !on;
  if (on) renderFeed();
  resize();
}
els.btnSteps.addEventListener('click', () => setSteps(!showSteps));

function setLabels(on) {
  showLabels = on;
  localStorage.setItem('tiny-office:labels', on ? '1' : '0');
  els.btnLabels.setAttribute('aria-pressed', String(on));
}
function setLegend(on) {
  els.legend.hidden = !on;
  els.btnLegend.setAttribute('aria-expanded', String(on));
  if (on) renderLegend();
}
els.btnLabels.addEventListener('click', () => setLabels(!showLabels));
els.btnLegend.addEventListener('click', () => setLegend(els.legend.hidden));
setLabels(showLabels);
window.addEventListener('keydown', (ev) => {
  if (ev.target.closest && ev.target.closest('input, textarea')) return;
  if (ev.key === 'Escape') {
    if (!els.legend.hidden) setLegend(false);
    else select(null);
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === 'l' || ev.key === 'L') setLabels(!showLabels);
  if (ev.key === 's' || ev.key === 'S') setSteps(!showSteps);
  if (ev.key === '?') setLegend(els.legend.hidden);
});

// ---------------------------------------------------------------- layout
function resize() {
  const narrow = window.innerWidth <= 980;
  const availW = els.stage.clientWidth - (narrow ? 24 : 40) - 8;
  const gap = 18;
  const feed = showSteps ? 150 + gap : 0;
  const availH = narrow ? Infinity : els.stage.clientHeight - 40 - 8 - els.stats.offsetHeight - gap - feed;
  let s = Math.min(availW / W, availH / H);
  s = s >= 1 ? Math.floor(s * 4) / 4 : Math.max(0.4, s);
  scale = s;
  canvas.style.width = `${W * s}px`;
  canvas.style.height = `${H * s}px`;
  els.stage.style.setProperty('--office-w', `${W * s + 8}px`);
}
window.addEventListener('resize', resize);
const sizes = new ResizeObserver(resize);
sizes.observe(els.stage);
sizes.observe(els.stats);
setSteps(showSteps);

// ---------------------------------------------------------------- loop + data
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  update(dt, now);
  render(now);
  updateLabels();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// refresh relative times in the sidebar
setInterval(() => {
  if (state.sessions.length) renderChrome();
}, 5000);

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => {
    els.offline.hidden = true;
    try {
      onState(JSON.parse(e.data));
    } catch (err) {
      console.error(err);
    }
  });
  es.onerror = () => {
    els.offline.hidden = false;
    els.mode.textContent = 'offline';
    els.mode.className = 'mode';
  };
}
connect();

// handy for debugging and screenshots
window.tinyOffice = { actors, select: (k) => select(k), get state() { return state; }, setLegend, setLabels, setSteps };
