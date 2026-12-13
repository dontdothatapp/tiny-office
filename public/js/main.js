import {
  W, H, ROOMS, ROOM_TITLES, ENTRANCE, buildSpots, overflowSpot, pathBetween, roomAt, signOf, renderBackground, drawLive, buildProps,
} from './office.js';
import {
  makeLook, drawCharacter, drawShadow, drawRing, drawBubble, drawIcon, SESSION_COLORS, hash,
} from './sprites.js';
import { textCanvas } from './font.js';
import { createDismissed, canDismiss } from './dismissed.js';

const SPEED = 62; // logical px per second
const ROOM_DEBOUNCE = 1100; // ms a new room must stay wanted before someone walks there

const canvas = document.getElementById('office');
const ctx = canvas.getContext('2d');
canvas.width = W;
canvas.height = H;
ctx.imageSmoothingEnabled = false;

const $ = (id) => document.getElementById(id);
const els = {
  stage: $('stage'),
  rooms: $('rooms'),
  labels: $('labels'),
  empty: $('empty'),
  status: $('status'),
  sessions: $('sessions'),
  detail: $('detail'),
  steps: $('steps'),
  btnUsage: $('btn-usage'),
  btnLabels: $('btn-labels'),
  btnSteps: $('btn-steps'),
  favicon: $('favicon'),
};
const pops = { usage: $('pop-usage'), menu: $('pop-menu'), legend: $('pop-legend') };

$('logo').appendChild(textCanvas('TINY OFFICE', '#ffb84d', 3, '#5a3418'));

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
let showMore = false; // the extra facts in the detail card
let showAllProjects = false;
let openPop = null; // which of the pops is open
let offline = false;
const dismissed = createDismissed(localStorage);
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

// Replace an element's content only when it changed, keeping keyboard focus.
function setHTML(el, html) {
  if (el._html === html) return;
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
  el.innerHTML = html;
  el._html = html;
  const again = focused && el.querySelector(`[data-focus="${focused}"]`);
  if (again) again.focus({ preventScroll: true });
}

function agentName(ag) {
  if (ag.isMain) return 'Main agent';
  const t = ag.type === 'general-purpose' ? 'Helper' : ag.type || 'Helper';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const lookOf = (ag, sess) => makeLook({ key: `${sess.id}:${ag.id}`, colorIndex: sess.color, modelFamily: ag.modelFamily, effort: ag.effort, isMain: ag.isMain });

// What someone is here to do: a session's title, or the job a helper was given.
const jobOf = (ag, sess) => (ag.isMain ? sess.title : ag.description || agentName(ag));

// The agent that speaks for a session: whoever needs you, or else the main one.
const leadOf = (sess) => sess.agents.find((a) => a.status === 'needs_you') || sess.agents[0];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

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

// Icons are drawn in dark ink for the white bubbles; this one is light, for the dark cards.
function iconURL(name) {
  const c = document.createElement('canvas');
  c.width = 7;
  c.height = 7;
  const x = c.getContext('2d');
  drawIcon(x, name, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = '#f3e9d2';
  x.fillRect(0, 0, 7, 7);
  return c.toDataURL();
}

const selectedActor = () => (selectedKey && actors.get(selectedKey)) || null;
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
  offline = false;
  syncActors();
}

function syncActors() {
  state.sessions = state.sessions.filter((s) => !dismissed.has(s));
  const seen = new Set();
  for (const sess of state.sessions) {
    for (const ag of sess.agents) {
      const key = `${sess.id}:${ag.id}`;
      seen.add(key);
      const look = lookOf(ag, sess);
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
    if (a.pendingRoom && now - a.pendingSince > ROOM_DEBOUNCE) {
      moveToRoom(a, a.pendingRoom);
      renderRooms();
    }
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
    const full = a.key === hoverKey;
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
    const html = `${full ? `<b>${esc(jobOf(ag, a.session))}</b>` : ''}<span>${esc(ag.label)}</span>`;
    if (el._html !== html) {
      el.innerHTML = html;
      el._html = html;
    }
    const seated = ['sit', 'type', 'sleep'].includes(poseOf(a));
    // keep labels inside the office and stack the ones that would overlap
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = Math.min(Math.max(a.x * scale - w / 2, 2), frameW - w - 2);
    let bottom = (a.y - (seated ? 22 : 25) - 15) * scale;
    for (let i = 0; i < 4; i++) {
      const hit = placed.find((r) => left < r.right && left + w > r.left && bottom > r.top && bottom - h < r.bottom);
      if (!hit) break;
      bottom = hit.top - 3;
    }
    bottom = Math.max(bottom, h + 2);
    placed.push({ left, right: left + w, top: bottom - h, bottom });
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(bottom - h)}px)`;
    el.style.zIndex = full ? 2 : 1;
  }
}

// ---------------------------------------------------------------- what floats around the office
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
  const waiting = state.sessions.filter((s) => s.status === 'needs_you').length;
  document.title = waiting ? `(${waiting}) Tiny Office` : 'Tiny Office';
  updateFavicon(waiting);
  document.body.classList.toggle('offline', offline);
  document.body.classList.toggle('alone', !state.sessions.length);
  els.empty.hidden = offline || state.sessions.length > 0;
  renderStatus(waiting);
  renderRooms();
  renderSessions();
  renderDetail();
  renderSteps();
  renderUsagePill();
  if (openPop === 'usage') renderUsage();
}

function renderStatus(waiting) {
  els.status.className = `status ${offline ? 'offline' : state.demo ? 'demo' : ''}`;
  els.status.title = offline || state.demo
    ? ''
    : state.hooks
      ? 'Hooks are installed: permission prompts show the moment they appear (in sessions started after the install)'
      : 'Permission prompts are guessed. Run node server.js --install-hooks to make them exact';
  setHTML(els.status, offline
    ? '<i></i>Offline, reconnecting…'
    : `<i></i>${state.demo ? 'Demo' : 'Live'} · ${plural(state.sessions.length, 'session')}${waiting
      ? ` · <button class="needs" data-focus="needs">${waiting} need${waiting === 1 ? 's' : ''} you</button>` : ''}`);
}

// Each sign counts who is in its room or walking there. In the waiting room only those who need you count.
function renderRooms() {
  const all = [...actors.values()];
  setHTML(els.rooms, Object.keys(ROOMS).map((id) => {
    const n = all.filter((a) => a.room === id && (id !== 'lobby' || a.agent.status === 'needs_you')).length;
    if (!n) return '';
    const sign = signOf(id);
    const what = id === 'lobby' ? `${n} waiting for you` : `${n} in the ${ROOM_TITLES[id].replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`;
    return `<span class="count ${id === 'lobby' ? 'needs' : ''}" role="img" aria-label="${what}" title="${what}" style="left:${((sign.x + sign.w) / W) * 100}%;top:${(sign.y / H) * 100}%">${n}</span>`;
  }).join(''));
}

// One row per session: who, what it cost so far, and what they are doing right now. The rest is a click away.
function renderSessions() {
  els.sessions.hidden = !state.sessions.length;
  const chosen = selectedActor();
  setHTML(els.sessions, state.sessions.map((s) => {
    const ag = leadOf(s);
    const helpers = s.agents.filter((a) => !a.isMain && a.status !== 'done').length;
    const pressed = !!chosen && chosen.session.id === s.id;
    return `<button class="row ${s.status}" data-key="${esc(`${s.id}:${ag.id}`)}" data-focus="row-${esc(s.id)}" aria-pressed="${pressed}" title="${esc(s.title)}">
      <img alt="" src="${portrait(lookOf(ag, s), true)}">
      <span><span class="line"><b>${esc(s.title)}</b>${s.usage ? `<span class="more" title="${esc(usageTitle(s.usage))}">${money(s.usage)}</span>` : ''}</span>
        <span class="line"><span class="doing ${ag.status}">${esc(ag.label)}</span>${helpers ? `<span class="more" title="${plural(helpers, 'helper')}">+${helpers}</span>` : ''}</span></span></button>`;
  }).join(''));
}

function renderDetail() {
  const a = selectedActor();
  els.detail.hidden = !a;
  document.body.classList.toggle('has-detail', !!a);
  if (!a) return;
  const { agent: ag, session: s } = a;
  const meta = [s.project, ag.modelLabel, s.usage && money(s.usage)].filter(Boolean).map(esc).join(' · ');
  const team = s.agents.length < 2 ? '' : `<div class="team">${s.agents.map((x) => {
    const name = esc(x.isMain ? 'Main agent' : `${agentName(x)}: ${x.description || x.label}`);
    return `<button data-key="${esc(`${s.id}:${x.id}`)}" data-focus="team-${esc(x.id)}" aria-pressed="${x === ag}" aria-label="${name}" title="${name}"><img alt="" src="${portrait(lookOf(x, s), true)}"></button>`;
  }).join('')}</div>`;
  setHTML(els.detail, `
    <div class="head">
      <img alt="" src="${portrait(a.look)}">
      <div><b>${esc(jobOf(ag, s))}</b>
        <p class="doing ${ag.status}">${esc(ag.label)} · ${ago(ag.since)}</p></div>
      <button class="close" data-close data-focus="close" aria-label="Close" title="Close (Esc)">×</button>
    </div>
    ${ag.lastText ? `<p class="said">${esc(ag.lastText)}</p>` : ''}
    ${team}
    <p class="meta">${meta}</p>
    <div class="actions">${openAction(a)}
      ${canDismiss(s) ? '<button class="text-btn" data-home data-focus="home" title="Leaves the office until something happens in this session">Send home</button>' : ''}
      <button class="text-btn" data-more data-focus="more" aria-expanded="${showMore}">${showMore ? 'Less' : 'More'}</button></div>
    ${showMore ? moreInfo(ag, s) : ''}`);
}

function moreInfo(ag, s) {
  const facts = [
    ['Branch', s.branch],
    ['Effort', ag.effort || 'unknown'],
    ['Tokens', s.usage && tokenCount(s.usage.tokens), s.usage && usageTitle(s.usage)],
    ['For', !ag.isMain && s.title],
    ['You asked', s.lastPrompt],
  ].filter(([, v]) => v);
  const todos = ag.isMain ? (s.todos || []).filter((t) => t.status !== 'deleted') : [];
  const steps = [...(ag.history || [])].reverse().slice(0, 8);
  return `<div class="more-info">
    <dl class="facts">${facts.map(([k, v, title]) => `<dt>${k}</dt><dd title="${esc(title)}">${esc(v)}</dd>`).join('')}</dl>
    ${todos.length ? `<section><h3>To-dos</h3><ul>${todos.map((t) => `<li class="todo ${esc(t.status)}">${esc(t.content)}</li>`).join('')}</ul></section>` : ''}
    ${steps.length ? `<section><h3>Recent steps</h3><ul>${steps.map((h) => `<li class="step ${h.result || ''}" title="${esc(stepTitle(h))}"><span>${esc(h.label)}</span><time>${ago(h.ts)}</time></li>`).join('')}</ul></section>` : ''}
  </div>`;
}

const stepTitle = (h) => `${h.label}${h.result === 'error' ? ' (failed)' : ''}`;

// The way to the agent's session: a link into the Claude app, or a command for the terminal.
function openAction(a) {
  const { link } = a.session;
  if (!link) return '<span></span>';
  const whose = a.agent.isMain ? 'this session' : 'the session this helper works for';
  if (link.href) return `<a class="go" data-focus="open" href="${esc(link.href)}" title="Opens ${whose}">Open in Claude</a>`;
  return `<button class="go" data-copy data-focus="open" title="Paste it into a terminal to reopen ${whose}:\n${esc(link.command)}">${copiedKey === a.key ? 'Copied' : 'Copy command'}</button>`;
}

// Every step across all sessions. It shares its place with the selected agent.
function renderSteps() {
  els.steps.hidden = !showSteps || !!selectedActor();
  if (els.steps.hidden) return;
  const items = state.sessions.flatMap((s) => s.agents.flatMap((ag) => (ag.history || []).map((h) => ({ h, s, ag }))));
  items.sort((a, b) => b.h.ts - a.h.ts);
  setHTML(els.steps, `<h2>Latest steps</h2>${items.slice(0, 8).map(({ h, s, ag }) => `<button class="step ${h.result || ''}" data-key="${esc(`${s.id}:${ag.id}`)}" style="--c:${sessionColor(s)}" title="${esc(`${stepTitle(h)}\n${s.title}`)}"><span>${esc(h.label)}</span><time>${ago(h.ts)}</time></button>`).join('')
    || '<p class="note">Nothing yet.</p>'}`);
}

// ---------------------------------------------------------------- usage
const LIMITS_TEXT = {
  loading: 'Checking your usage limits…',
  signed_out: 'To show your usage limits, sign in to Claude Code in a terminal: <code>claude auth login</code>',
  missing: 'To show your usage limits, Tiny Office needs the <code>claude</code> command. It isn’t installed, or not on your PATH.',
  error: 'Couldn’t get your usage limits. Trying again in a few minutes.',
};

const percentOf = (w) => (w.percent == null ? 0 : Math.max(0, Math.min(100, Math.round(w.percent))));
const levelOf = (w) => (percentOf(w) >= 90 ? 'high' : percentOf(w) >= 75 ? 'mid' : '');
const barOf = (w) => `<span class="bar"><i style="width:${percentOf(w)}%"></i></span>`;

// The pill shows the one limit you would hit first.
function renderUsagePill() {
  const lim = state.limits;
  const w = lim && lim.status === 'ok' ? [...lim.windows].sort((a, b) => percentOf(b) - percentOf(a))[0] : null;
  els.btnUsage.classList.toggle('level', !!w);
  for (const level of ['mid', 'high']) els.btnUsage.classList.toggle(level, !!w && levelOf(w) === level);
  setHTML(els.btnUsage, w ? `${barOf(w)}<span>${esc(w.label)} <b>${percentOf(w)}%</b></span>` : 'Usage');
}

function limitMeter(w) {
  const known = w.percent != null;
  const reset = !known ? 'just reset' : w.resetsAt ? `resets in ${until(w.resetsAt)}` : '';
  const when = known && w.resetsAt ? new Date(w.resetsAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return `<li class="limit level ${levelOf(w)}" title="${esc(when && `Resets ${when}`)}"><span>${esc(w.label)}</span><b>${known ? `${percentOf(w)}%` : '–'}</b>${barOf(w)}<span class="note">${reset}</span></li>`;
}

function renderUsage() {
  const lim = state.limits || { status: 'off', windows: [] };
  const old = lim.status === 'ok' && serverNow() - lim.fetchedAt > 10 * 60 * 1000;
  const limits = lim.status === 'ok'
    ? `${lim.windows.length ? `<ul class="limits">${lim.windows.map(limitMeter).join('')}</ul>` : ''}${old ? `<p class="note">Limits as of ${ago(lim.fetchedAt)} ago</p>` : ''}`
    : LIMITS_TEXT[lim.status] ? `<p class="note">${LIMITS_TEXT[lim.status]}</p>` : '';

  const u = state.usage;
  if (!u || !u.ready) {
    setHTML(pops.usage, `${limits}<p class="note">Counting the tokens in your session logs…</p>`);
    return;
  }
  const line = (name, x, cls = '') => `<li title="${esc(`${x.dir ? `${x.dir}\n` : ''}${usageTitle(x)}`)}"><span class="${cls}">${esc(name)}</span><span class="tokens">${tokenCount(x.tokens)}</span><span class="${cls}">${money(x)}</span></li>`;
  const list = u.projects || [];
  const since = u.since ? ` since ${new Date(u.since).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}` : '';
  setHTML(pops.usage, `${limits}
    <ul class="costs">${line('All projects', u.total, 'sum')}${(showAllProjects ? list : list.slice(0, 5)).map((p) => line(p.name, p)).join('')}</ul>
    ${list.length > 5 ? `<button class="text-btn" data-all-projects data-focus="all-projects" aria-expanded="${showAllProjects}">${showAllProjects ? 'Show fewer' : `Show all ${list.length}`}</button>` : ''}
    <p class="note">Tokens${esc(since)}, at Anthropic’s API prices. A subscription isn’t billed this way.</p>`);
}

// ---------------------------------------------------------------- who's who
function renderLegend() {
  const fig = (opts, caption) => `<figure><img alt="" src="${portrait(makeLook({ key: 'legend-a', colorIndex: 0, modelFamily: 'opus', effort: 'medium', isMain: false, ...opts }), true)}"><figcaption>${caption}</figcaption></figure>`;
  const models = ['fable', 'opus', 'sonnet', 'haiku'].map((m) => fig({ modelFamily: m, key: 'legend-' + m }, m[0].toUpperCase() + m.slice(1)));
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'].map((e) => fig({ effort: e, key: 'legend-b' }, e));
  const roles = [fig({ isMain: true, key: 'legend-c' }, 'Main'), fig({ key: 'legend-c' }, 'Helper')];
  const rooms = [
    ['Planning', 'plans, to-dos, first thoughts'],
    ['Library', 'reading and searching'],
    ['Dev floor', 'writing code'],
    ['QA lab', 'tests, builds, checks'],
    ['Server room', 'shell, git, deploys'],
    ['Break room', 'waiting for a helper or command'],
    ['Waiting', 'done, asking, or needs your OK'],
  ];
  setHTML(pops.legend, `
    <section><h3>Outfit: model</h3><div class="looks">${models.join('')}</div></section>
    <section><h3>Beard: reasoning effort</h3><div class="looks">${efforts.join('')}</div></section>
    <section><h3>Headset: talks to you</h3><div class="looks">${roles.join('')}</div></section>
    <section><h3>Rooms</h3><dl class="facts">${rooms.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></section>
    <p class="note">Same colour top, same session. A yellow bubble means someone needs you.</p>`);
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
});
canvas.addEventListener('mouseleave', () => { hoverKey = null; });
canvas.addEventListener('click', (ev) => {
  const p = toLogical(ev);
  const a = actorAt(p.x, p.y);
  select(a ? a.key : null);
});

function select(key) {
  selectedKey = key && actors.has(key) ? key : null;
  renderSessions();
  renderDetail();
  renderSteps();
}

els.status.addEventListener('click', (ev) => {
  if (!ev.target.closest('.needs')) return;
  // each click goes to the next session that needs you
  const waiting = state.sessions.filter((s) => s.status === 'needs_you');
  const chosen = selectedActor();
  const s = waiting[(waiting.findIndex((x) => chosen && x.id === chosen.session.id) + 1) % waiting.length];
  if (s) select(`${s.id}:${leadOf(s).id}`);
});

els.sessions.addEventListener('click', (ev) => {
  const row = ev.target.closest('[data-key]');
  if (row) select(row.getAttribute('aria-pressed') === 'true' ? null : row.dataset.key);
});
// pointing at a row shows where its agent is in the office
els.sessions.addEventListener('mouseover', (ev) => {
  const row = ev.target.closest('[data-key]');
  hoverKey = row ? row.dataset.key : null;
});
els.sessions.addEventListener('mouseleave', () => { hoverKey = null; });

els.steps.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-key]');
  if (el) select(el.dataset.key);
});

els.detail.addEventListener('click', async (ev) => {
  if (ev.target.closest('[data-close]')) return select(null);
  const mate = ev.target.closest('[data-key]');
  if (mate) return select(mate.dataset.key);
  if (ev.target.closest('[data-more]')) {
    showMore = !showMore;
    return renderDetail();
  }
  const a = selectedActor();
  if (a && ev.target.closest('[data-home]')) {
    dismissed.add(a.session);
    selectedKey = null;
    return syncActors();
  }
  if (!a || !ev.target.closest('[data-copy]')) return;
  try {
    await navigator.clipboard.writeText(a.session.link.command);
  } catch (_) {
    window.prompt('Copy this command:', a.session.link.command); // the browser refused clipboard access
    return;
  }
  copiedKey = a.key;
  renderDetail();
  setTimeout(() => {
    if (copiedKey !== a.key) return;
    copiedKey = null;
    renderDetail();
  }, 2500);
});

pops.usage.addEventListener('click', (ev) => {
  if (!ev.target.closest('[data-all-projects]')) return;
  showAllProjects = !showAllProjects;
  renderUsage();
});

// ---------------------------------------------------------------- view options
$('btn-menu').innerHTML = `<img alt="" src="${iconURL('gear')}">`;

function setPop(name) {
  openPop = name;
  for (const [key, el] of Object.entries(pops)) el.hidden = key !== name;
  for (const btn of document.querySelectorAll('[data-pop]')) btn.setAttribute('aria-expanded', String(btn.dataset.pop === name));
  if (name === 'usage') renderUsage();
  if (name === 'legend') renderLegend();
}
for (const btn of document.querySelectorAll('[data-pop]')) {
  btn.addEventListener('click', () => setPop(openPop === btn.dataset.pop ? null : btn.dataset.pop));
}
document.addEventListener('pointerdown', (ev) => {
  if (openPop && !ev.target.closest('.pop, [data-pop]')) setPop(null);
});

function setSteps(on) {
  showSteps = on;
  localStorage.setItem('tiny-office:steps', on ? '1' : '0');
  els.btnSteps.setAttribute('aria-pressed', String(on));
  renderSteps();
}
function setLabels(on) {
  showLabels = on;
  localStorage.setItem('tiny-office:labels', on ? '1' : '0');
  els.btnLabels.setAttribute('aria-pressed', String(on));
}
setSteps(showSteps);
setLabels(showLabels);
els.btnSteps.addEventListener('click', () => { setSteps(!showSteps); setPop(null); });
els.btnLabels.addEventListener('click', () => { setLabels(!showLabels); setPop(null); });
$('btn-legend').addEventListener('click', () => setPop('legend'));

window.addEventListener('keydown', (ev) => {
  if (ev.target.closest && ev.target.closest('input, textarea')) return;
  if (ev.key === 'Escape') {
    if (openPop) setPop(null);
    else select(null);
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === 'l' || ev.key === 'L') setLabels(!showLabels);
  if (ev.key === 's' || ev.key === 'S') setSteps(!showSteps);
  if (ev.key === '?') setPop(openPop === 'legend' ? null : 'legend');
});

// ---------------------------------------------------------------- layout
function resize() {
  const narrow = window.innerWidth <= 980;
  const availH = narrow ? Infinity : els.stage.clientHeight;
  let s = Math.min(els.stage.clientWidth / W, availH / H);
  s = s >= 1 ? Math.floor(s * 4) / 4 : Math.max(0.4, s);
  scale = s;
  canvas.style.width = `${W * s}px`;
  canvas.style.height = `${H * s}px`;
  // Centred in the window if there is room, or else right under the logo. The cards start level with it.
  document.body.style.setProperty('--office-top', `${Math.max(els.stage.offsetTop, Math.round((window.innerHeight - H * s) / 2))}px`);
}
new ResizeObserver(resize).observe(els.stage);
resize();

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

// refresh the relative times
setInterval(() => {
  if (state.sessions.length) renderChrome();
}, 5000);

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => {
    try {
      onState(JSON.parse(e.data));
    } catch (err) {
      console.error(err);
    }
  });
  es.onerror = () => {
    offline = true;
    renderChrome();
  };
}
connect();

// handy for debugging and screenshots
window.tinyOffice = { actors, select, get state() { return state; }, setPop, setLabels, setSteps };
