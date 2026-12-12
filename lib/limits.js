'use strict';
// Your plan's usage limits (5-hour, weekly, per model). Claude Code knows them, so we
// ask it: `claude -p "/usage"` fetches the current numbers, uses no tokens and leaves a
// structured copy in .claude.json, which we read. Tiny Office never sees your login.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const EVERY_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 1000; // soonest retry, for when a limit has just reset
const KEEP_MS = 60 * 60 * 1000; // older numbers say little about a 5-hour limit
const TIMEOUT_MS = 30 * 1000;

function labelOf(kind, model) {
  if (kind === 'session') return '5-hour';
  if (kind === 'weekly_all') return 'Weekly';
  if (kind === 'weekly_scoped') return model ? `${model} weekly` : 'Weekly (model)';
  const words = kind.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function toWindow(limit) {
  if (!limit || typeof limit.kind !== 'string' || !Number.isFinite(limit.percent)) return null;
  const model = (limit.scope && limit.scope.model && limit.scope.model.display_name) || null;
  return {
    id: model ? `${limit.kind}:${model}` : limit.kind,
    label: labelOf(limit.kind, model),
    percent: limit.percent,
    resetsAt: Date.parse(limit.resets_at) || null,
  };
}

/** The limits Claude Code last fetched, or null. */
function readCopy(configFile) {
  try {
    const c = JSON.parse(fs.readFileSync(configFile, 'utf8')).cachedUsageUtilization;
    return { fetchedAt: Number(c.fetchedAtMs) || 0, windows: c.utilization.limits.map(toWindow).filter(Boolean) };
  } catch (_) {
    return null; // not there, or caught mid-write
  }
}

class Limits {
  // configFile: Claude Code's .claude.json. run: asks Claude Code to refresh it, and resolves to what it printed.
  constructor({ configFile, run, off = false }) {
    this.configFile = configFile;
    this.run = run;
    this.off = off;
    this.copy = null;
    this.problem = null;
    this.triedAt = 0;
    this.busy = false;
  }

  due(now) {
    if (this.off || this.busy) return false;
    if (now - this.triedAt >= EVERY_MS) return true;
    const reset = !!this.copy && this.copy.windows.some((w) => w.resetsAt && w.resetsAt <= now && this.copy.fetchedAt < w.resetsAt);
    return reset && now - this.triedAt >= RETRY_MS;
  }

  /** Fetch the limits if it is time to. Resolves to true if it asked. */
  async maybeRefresh(now = Date.now()) {
    if (!this.due(now)) return false;
    this.busy = true;
    this.triedAt = now;
    try {
      const text = String((await this.run()) || '');
      this.problem = /Total cost/.test(text) && !/Current (session|week)/.test(text) ? 'signed_out' : 'error';
    } catch (e) {
      this.problem = e && e.code === 'ENOENT' ? 'missing' : 'error';
    } finally {
      this.busy = false;
    }
    const copy = readCopy(this.configFile);
    if (copy && (!this.copy || copy.fetchedAt > this.copy.fetchedAt)) this.copy = copy;
    return true;
  }

  snapshot(now = Date.now()) {
    const none = { fetchedAt: 0, windows: [] };
    if (this.off) return { status: 'off', ...none };
    if (!this.problem) return { status: 'loading', ...none };
    if (!this.copy || now - this.copy.fetchedAt > KEEP_MS) return { status: this.problem, ...none };
    // Past its reset time, a percentage belongs to the window before.
    const windows = this.copy.windows.map((w) => (w.resetsAt && w.resetsAt <= now ? { ...w, percent: null } : w));
    return { status: 'ok', fetchedAt: this.copy.fetchedAt, windows };
  }
}

/** Limits read through the `claude` command. cwd: a folder of ours to run it in. */
function limitsFromClaude({ claudeDir, cwd, off }) {
  const isDefault = path.resolve(claudeDir) === path.join(os.homedir(), '.claude');
  const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }; // or it creates a folder for our cwd
  if (isDefault) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = path.resolve(claudeDir);
  // No settings means no hooks and no plugins; nothing is added to your session list.
  const args = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--setting-sources', ''];
  const exec = (cmd) =>
    new Promise((resolve, reject) => {
      const child = execFile(cmd, args, { cwd, env, timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          resolve(JSON.parse(stdout).result);
        } catch (e) {
          reject(e);
        }
      });
      if (child.stdin) child.stdin.end();
    });
  const run = async () => {
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 }); // a missing cwd also reads as ENOENT
    try {
      return await exec('claude');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return exec(path.join(os.homedir(), '.local', 'bin', 'claude')); // the installer's default, if it isn't on PATH
    }
  };
  return new Limits({ configFile: configFileOf(claudeDir), run, off });
}

/** Where Claude Code keeps .claude.json for a given data folder. */
function configFileOf(claudeDir) {
  const dir = path.resolve(claudeDir);
  return dir === path.join(os.homedir(), '.claude') ? path.join(os.homedir(), '.claude.json') : path.join(dir, '.claude.json');
}

module.exports = { Limits, limitsFromClaude, configFileOf };
