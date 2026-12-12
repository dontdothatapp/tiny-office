'use strict';
// Adds up the tokens in every Claude Code transcript, per session and per project.
// Reads each log once and then only what is new. The totals are kept in Tiny Office's
// own folder, so they survive a restart and Claude Code deleting old logs.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { bucketKey, countsOf, costOf, readOverrides } = require('./pricing');

const VERSION = 1;
const CHUNK = 4 * 1024 * 1024;
const MAX_LINE = 512 * 1024 * 1024;
const GONE_KEEP_MS = 7 * 24 * 60 * 60 * 1000; // a deleted log may be a move: remember its replies for a while
const PRICES_EVERY_MS = 10 * 60 * 1000;
const NEWLINE = 10;
const ASSISTANT = Buffer.from('"type":"assistant"');
const USAGE = Buffer.from('"usage"');

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isCount = (x) => Number.isFinite(x) && x >= 0;

// Claude Code names a project's log folder after its path, with everything but
// letters and digits turned into dashes.
const folderNameOf = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');
// A worktree of a project counts towards the project itself.
const projectKeyOf = (folder) => folder.replace(/--claude-worktrees-.*$/, '');

/** The project's real folder: the working directory, or the parent of it that the log folder is named after. */
function projectDirOf(projectKey, cwd) {
  for (let dir = String(cwd || ''); dir; ) {
    if (folderNameOf(dir) === projectKey) return dir;
    const up = dir.replace(/[\\/][^\\/]*$/, '');
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

async function list(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
}

class Ledger {
  // stateFile: where the totals are kept (null: in memory only, as in demo mode).
  // pricesFile: Claude Code's .claude.json, for its cached price list.
  constructor({ claudeDir, stateFile = null, pricesFile = null }) {
    this.projectsDir = path.join(claudeDir, 'projects');
    this.stateFile = stateFile;
    this.pricesFile = pricesFile;
    this.prices = {};
    this.pricesAt = 0;
    this.chunkBytes = CHUNK;
    this.reset();
    this.load();
  }

  reset() {
    this.ready = false;
    this.since = 0;
    this.files = new Map(); // log path -> { project, session, offset, ino, gone }
    this.replies = new Map(); // reply id -> { file, bucket, output }: what has been counted
    this.entries = new Map(); // '<project>/<session>' -> { project, session, buckets }
    this.dirs = new Map(); // project -> its folder on disk
    this.dirty = false;
    this.view = null;
  }

  // ------------------------------------------------------------ reading logs

  async scan() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const now = Date.now();
      if (this.pricesFile && now - this.pricesAt > PRICES_EVERY_MS) {
        this.pricesAt = now;
        this.prices = readOverrides(this.pricesFile);
        this.view = null;
      }
      const found = await this.findLogs();
      for (const log of found.values()) await this.readLog(log);
      this.forgetGone(found, now);
      if (!this.ready) this.view = null;
      this.ready = true;
    } finally {
      this.scanning = false;
    }
  }

  // <project>/<session>.jsonl, and <project>/<session>/subagents/**.jsonl for its helpers.
  async findLogs() {
    const found = new Map();
    const add = (file, folder, session) => found.set(file, { file, project: projectKeyOf(folder), session });
    const walk = async (dir, folder, session) => {
      for (const ent of await list(dir)) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) await walk(p, folder, session);
        else if (ent.isFile() && ent.name.endsWith('.jsonl')) add(p, folder, session);
      }
    };
    for (const proj of await list(this.projectsDir)) {
      if (!proj.isDirectory()) continue;
      const dir = path.join(this.projectsDir, proj.name);
      for (const ent of await list(dir)) {
        if (ent.isFile() && ent.name.endsWith('.jsonl')) add(path.join(dir, ent.name), proj.name, ent.name.slice(0, -6));
        else if (ent.isDirectory()) await walk(path.join(dir, ent.name, 'subagents'), proj.name, ent.name);
      }
    }
    return found;
  }

  async readLog({ file, project, session }) {
    let fh;
    try {
      const st = await fsp.stat(file);
      let f = this.files.get(file);
      if (!f) {
        f = { project, session, offset: 0, ino: st.ino, gone: 0 };
        this.files.set(file, f);
      }
      f.gone = 0;
      if (st.size < f.offset || st.ino !== f.ino) f.offset = 0; // rewritten: read it again (known replies don't count twice)
      f.ino = st.ino;
      if (st.size <= f.offset) return;
      fh = await fsp.open(file, 'r');
      let buf = Buffer.allocUnsafe(Math.min(this.chunkBytes, st.size - f.offset));
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, f.offset);
        if (!bytesRead) return;
        const end = buf.subarray(0, bytesRead).lastIndexOf(NEWLINE);
        if (end < 0) {
          if (bytesRead < buf.length || f.offset + bytesRead >= st.size) return; // still being written
          if (buf.length >= MAX_LINE) return;
          buf = Buffer.allocUnsafe(buf.length * 2); // one very long line
          continue;
        }
        // No awaits from here to the new offset, so a save never sees half a chunk.
        this.readLines(buf.subarray(0, end), file, f);
        f.offset += end + 1;
        this.dirty = true;
      }
    } catch (_) {
      /* deleted or unreadable: try again next time */
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  readLines(buf, file, f) {
    for (let from = 0; from < buf.length; ) {
      let to = buf.indexOf(NEWLINE, from);
      if (to < 0) to = buf.length;
      const line = buf.subarray(from, to);
      from = to + 1;
      // Most of a log is tool output. Only parse the lines that can hold usage.
      if (line.indexOf(ASSISTANT) < 0 || line.indexOf(USAGE) < 0) continue;
      let rec;
      try {
        rec = JSON.parse(line.toString('utf8'));
      } catch (_) {
        continue;
      }
      if (rec && rec.type === 'assistant') this.count(rec, file, f);
    }
  }

  count(rec, file, f) {
    const msg = rec.message;
    if (!msg || !isObject(msg.usage) || !msg.model || msg.model === '<synthetic>') return;
    const id = String(msg.id || rec.requestId || rec.uuid || '');
    if (!id) return;
    const counts = countsOf(msg.usage);
    const known = this.replies.get(id);
    if (known) {
      // Logged again: another block of the same reply, or history copied into a fork.
      // Early blocks can carry a lower output count than the last one.
      const more = counts[1] - known.output;
      const owner = this.files.get(known.file);
      const sum = owner && this.entry(owner).buckets[known.bucket];
      if (more <= 0 || !sum) return;
      known.output = counts[1];
      sum[1] += more;
    } else {
      const bucket = bucketKey(msg.model, msg.usage);
      const { buckets } = this.entry(f);
      const sum = buckets[bucket] || (buckets[bucket] = [0, 0, 0, 0, 0, 0]);
      counts.forEach((n, i) => { sum[i] += n; });
      this.replies.set(id, { file, bucket, output: counts[1] });
      const t = Date.parse(rec.timestamp);
      if (t && (!this.since || t < this.since)) this.since = t;
    }
    if (!this.dirs.has(f.project)) {
      const dir = projectDirOf(f.project, rec.cwd);
      if (dir) this.dirs.set(f.project, dir);
    }
    this.view = null;
  }

  entry({ project, session }) {
    const key = `${project}/${session}`;
    let e = this.entries.get(key);
    if (!e) {
      e = { project, session, buckets: {} };
      this.entries.set(key, e);
    }
    return e;
  }

  // Claude Code deletes old logs. Keep their totals, but not the list of their replies.
  forgetGone(found, now) {
    const drop = new Set();
    for (const [file, f] of this.files) {
      if (found.has(file)) continue;
      if (!f.gone) {
        f.gone = now;
        this.dirty = true;
      } else if (now - f.gone > GONE_KEEP_MS) {
        drop.add(file);
      }
    }
    if (!drop.size) return;
    for (const file of drop) this.files.delete(file);
    for (const [id, r] of this.replies) if (drop.has(r.file)) this.replies.delete(id);
    this.dirty = true;
  }

  // ------------------------------------------------------------ saved totals

  save() {
    if (!this.stateFile || !this.dirty) return;
    const files = [...this.files];
    const index = new Map(files.map(([file], i) => [file, i]));
    const replies = [];
    for (const [id, r] of this.replies) if (index.has(r.file)) replies.push([id, index.get(r.file), r.bucket, r.output]);
    const data = {
      version: VERSION, since: this.since, files, entries: [...this.entries.values()], dirs: [...this.dirs], replies,
    };
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
      this.dirty = false;
    } catch (_) {
      fs.rmSync(tmp, { force: true }); // disk full or read-only: the totals still work until a restart
    }
  }

  load() {
    if (!this.stateFile) return;
    try {
      const d = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (d.version !== VERSION) return;
      for (const [file, f] of d.files) {
        if (typeof f.project !== 'string' || typeof f.session !== 'string' || !isCount(f.offset)) throw new Error('bad file');
        this.files.set(file, { project: f.project, session: f.session, offset: f.offset, ino: f.ino, gone: f.gone || 0 });
      }
      for (const e of d.entries) {
        for (const counts of Object.values(e.buckets)) {
          if (counts.length !== 6 || !counts.every(isCount)) throw new Error('bad counts');
        }
        this.entry(e).buckets = e.buckets;
      }
      for (const [id, i, bucket, output] of d.replies) this.replies.set(id, { file: d.files[i][0], bucket, output });
      for (const [project, dir] of d.dirs) this.dirs.set(project, String(dir));
      this.since = isCount(d.since) ? d.since : 0;
      this.ready = true;
    } catch (_) {
      this.reset(); // missing or damaged: count the logs again
    }
  }

  // ------------------------------------------------------------ results

  usage(buckets) {
    const sum = [0, 0, 0, 0, 0, 0];
    for (const counts of Object.values(buckets)) counts.forEach((n, i) => { sum[i] += n; });
    const [input, output, write5m, write1h, cacheRead] = sum;
    return {
      tokens: input + output + write5m + write1h + cacheRead,
      input, output, cacheWrite: write5m + write1h, cacheRead,
      ...costOf(buckets, this.prices),
    };
  }

  snapshot() {
    if (this.view) return this.view;
    const merge = (into, buckets) => {
      for (const [key, counts] of Object.entries(buckets)) {
        const sum = into[key] || (into[key] = [0, 0, 0, 0, 0, 0]);
        counts.forEach((n, i) => { sum[i] += n; });
      }
    };
    const total = {};
    const bySession = new Map();
    const byProject = new Map();
    for (const e of this.entries.values()) {
      if (!Object.keys(e.buckets).length) continue;
      if (!bySession.has(e.session)) bySession.set(e.session, {});
      if (!byProject.has(e.project)) byProject.set(e.project, { buckets: {}, sessions: 0 });
      const p = byProject.get(e.project);
      p.sessions += 1;
      for (const into of [total, bySession.get(e.session), p.buckets]) merge(into, e.buckets);
    }
    const projects = [...byProject].map(([key, p]) => {
      const dir = this.dirs.get(key) || null;
      const name = (dir && dir.split(/[\\/]/).filter(Boolean).pop()) || key.split('-').filter(Boolean).pop() || 'project';
      return { name, dir, sessions: p.sessions, ...this.usage(p.buckets) };
    });
    projects.sort((a, b) => b.usd - a.usd || b.tokens - a.tokens);
    const sessions = {};
    for (const [id, buckets] of bySession) sessions[id] = this.usage(buckets);
    this.view = { ready: this.ready, since: this.since, sessions, projects, total: this.usage(total) };
    return this.view;
  }
}

module.exports = { Ledger };
