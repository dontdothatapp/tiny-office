'use strict';
// Watches ~/.claude for session transcripts and keeps the parsed model up to
// date. Read-only: it never writes to the Claude directory.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const parser = require('./parser');

const MAX_INITIAL_BYTES = 6 * 1024 * 1024; // only read the tail of huge transcripts
const MAX_CHUNK = 4 * 1024 * 1024;
const HELPER_RECENT_MS = 15 * 60 * 1000;
const COLORS = 10;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
}

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch (_) {
    return null;
  }
}

class Watcher extends EventEmitter {
  constructor({ claudeDir, windowMs = 30 * 60 * 1000, pollMs = 1000 }) {
    super();
    this.claudeDir = claudeDir;
    this.projectsDir = path.join(claudeDir, 'projects');
    this.windowMs = windowMs;
    this.pollMs = pollMs;
    this.sessions = new Map();
    this.files = new Map();
    this.metas = new Map();
    this.live = new Map();
    this.colors = new Map();
    this.lastDiscover = 0;
    this.version = 0;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.pollMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  tick() {
    const now = Date.now();
    let changed = false;
    try {
      changed = this.scanLive() || changed;
      if (now - this.lastDiscover > 3000 || this.version === 0) {
        this.discover(now);
        this.lastDiscover = now;
      }
      const known = this.sessions.size;
      for (const f of this.files.values()) changed = this.readFile(f) || changed;
      if (this.sessions.size !== known) {
        // New sessions appeared: look for their helpers right away.
        this.discover(now);
        for (const f of this.files.values()) changed = this.readFile(f) || changed;
      }
      for (const m of this.metas.values()) changed = this.readMeta(m) || changed;
    } catch (e) {
      this.emit('error', e);
    }
    if (changed || this.version === 0) {
      this.version++;
      this.emit('change');
    }
  }

  // ~/.claude/sessions/<pid>.json lists sessions whose process is running.
  scanLive() {
    const dir = path.join(this.claudeDir, 'sessions');
    const next = new Map();
    for (const ent of safeReaddir(dir)) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, ent.name), 'utf8'));
        if (d && d.sessionId && pidAlive(Number(d.pid))) {
          next.set(String(d.sessionId), { name: d.name ? String(d.name) : null });
        }
      } catch (_) {
        /* partially written file; try again next tick */
      }
    }
    let changed = next.size !== this.live.size;
    for (const [id, info] of next) {
      const prev = this.live.get(id);
      if (!prev || prev.name !== info.name) changed = true;
    }
    this.live = next;
    for (const s of this.sessions.values()) {
      const info = next.get(s.id);
      s.live = !!info;
      s.liveName = info ? info.name : null;
    }
    return changed;
  }

  discover(now) {
    for (const proj of safeReaddir(this.projectsDir)) {
      if (!proj.isDirectory()) continue;
      const projDir = path.join(this.projectsDir, proj.name);
      for (const ent of safeReaddir(projDir)) {
        if (!ent.isFile() || !ent.name.endsWith('.jsonl')) continue;
        const p = path.join(projDir, ent.name);
        if (this.files.has(p)) continue;
        const sid = ent.name.slice(0, -6);
        const st = safeStat(p);
        if (!st) continue;
        if (now - st.mtimeMs > this.windowMs && !this.live.has(sid)) continue;
        this.files.set(p, { path: p, sessionId: sid, projectKey: proj.name, agentId: null, offset: 0, partial: '' });
      }
    }
    // Helpers of the sessions we track live in <project>/<session>/subagents/.
    for (const s of this.sessions.values()) {
      const dir = path.join(this.projectsDir, s.projectKey, s.id, 'subagents');
      for (const ent of safeReaddir(dir)) {
        const m = ent.name.match(/^agent-(.+)\.(jsonl|meta\.json)$/);
        if (!m || !ent.isFile()) continue;
        const p = path.join(dir, ent.name);
        if (this.files.has(p) || this.metas.has(p)) continue;
        const st = safeStat(p);
        if (!st || now - st.mtimeMs > HELPER_RECENT_MS) continue;
        const rec = { path: p, sessionId: s.id, projectKey: s.projectKey, agentId: m[1], offset: 0, partial: '', mtimeMs: 0 };
        if (m[2] === 'jsonl') this.files.set(p, rec);
        else this.metas.set(p, rec);
      }
    }
    this.prune(now);
  }

  prune(now) {
    for (const [id, s] of this.sessions) {
      if (s.live || now - s.lastActivity < this.windowMs * 1.5) continue;
      this.sessions.delete(id);
      for (const [p, f] of this.files) if (f.sessionId === id) this.files.delete(p);
      for (const [p, f] of this.metas) if (f.sessionId === id) this.metas.delete(p);
    }
  }

  session(f) {
    let s = this.sessions.get(f.sessionId);
    if (!s) {
      s = parser.createSession(f.sessionId, f.projectKey);
      const info = this.live.get(f.sessionId);
      s.live = !!info;
      s.liveName = info ? info.name : null;
      this.sessions.set(f.sessionId, s);
    }
    return s;
  }

  readFile(f) {
    const st = safeStat(f.path);
    if (!st) {
      this.files.delete(f.path);
      return false;
    }
    if (st.size < f.offset) {
      f.offset = 0;
      f.partial = '';
    }
    if (st.size === f.offset) return false;
    let skipFirst = false;
    if (f.offset === 0 && st.size > MAX_INITIAL_BYTES) {
      f.offset = st.size - MAX_INITIAL_BYTES;
      skipFirst = true;
    }
    const len = Math.min(st.size - f.offset, MAX_CHUNK);
    const buf = Buffer.alloc(len);
    let fd;
    try {
      fd = fs.openSync(f.path, 'r');
      fs.readSync(fd, buf, 0, len, f.offset);
    } catch (_) {
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    f.offset += len;
    const lines = (f.partial + buf.toString('utf8')).split('\n');
    f.partial = lines.pop();
    if (skipFirst) lines.shift();
    const s = this.session(f);
    let changed = false;
    for (const line of lines) {
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch (_) {
        continue;
      }
      changed = parser.applyRecord(s, rec, f.agentId) || changed;
    }
    return changed;
  }

  readMeta(m) {
    const st = safeStat(m.path);
    if (!st || st.mtimeMs === m.mtimeMs) return false;
    m.mtimeMs = st.mtimeMs;
    try {
      const meta = JSON.parse(fs.readFileSync(m.path, 'utf8'));
      return parser.applyMeta(this.session(m), m.agentId, meta, st.mtimeMs);
    } catch (_) {
      m.mtimeMs = 0;
      return false;
    }
  }

  snapshot(now = Date.now()) {
    const list = [];
    for (const s of this.sessions.values()) {
      if (!s.live && now - s.lastActivity > this.windowMs) continue;
      const view = parser.deriveSession(s, now);
      if (view) list.push(view);
    }
    // Stable colours: a session keeps its colour for as long as it is visible.
    const visible = new Set(list.map((v) => v.id));
    for (const id of [...this.colors.keys()]) if (!visible.has(id)) this.colors.delete(id);
    const firstSeen = [...list].sort((a, b) => (a.agents[0].startedAt || 0) - (b.agents[0].startedAt || 0));
    for (const v of firstSeen) {
      if (this.colors.has(v.id)) continue;
      const used = new Set(this.colors.values());
      let c = 0;
      while (used.has(c) && c < COLORS - 1) c++;
      this.colors.set(v.id, c);
    }
    for (const v of list) v.color = this.colors.get(v.id);
    list.sort((a, b) => a.rank - b.rank || b.lastActivity - a.lastActivity);
    return { now, sessions: list };
  }
}

module.exports = { Watcher };
