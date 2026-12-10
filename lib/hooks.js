'use strict';
// Optional Claude Code hooks that tell Tiny Office exactly when a session shows
// a permission prompt. `--install-hooks` adds them to ~/.claude/settings.json,
// `--uninstall-hooks` removes them again. Nothing else in the file is touched.

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK_SCRIPT = path.join(__dirname, '..', 'hooks', 'tiny-office-hook.js');
const MARK = 'tiny-office-hook.js'; // how we recognise our own entries

// Tiny Office's own folder: the hook leaves its notes in <home>/signals.
function officeHome() {
  return process.env.TINY_OFFICE_HOME || path.join(os.homedir(), '.tiny-office');
}
function signalsDir(home = officeHome()) {
  return path.join(home, 'signals');
}

// The hooks we add. PermissionRequest fires the moment a permission prompt is
// shown. The Notification ones are a fallback (they fire about 6 s later) and
// also cover MCP servers asking you a question. SessionEnd tidies up.
// Background (async) hooks never slow Claude Code down and can't change what it does.
const HOOKS = [
  { event: 'PermissionRequest', matcher: '*', async: true },
  { event: 'Notification', matcher: 'permission_prompt|elicitation_dialog', async: true },
  { event: 'SessionEnd', timeout: 2 },
];
const EVENTS = HOOKS.map((h) => h.event);

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Prefer the `node` on PATH (a stable symlink such as /opt/homebrew/bin/node)
// over process.execPath, which can point into a versioned folder.
function nodePath() {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch (_) {
      /* keep looking */
    }
  }
  return process.execPath;
}

function hookCommand() {
  if (process.platform === 'win32') return `"${nodePath()}" "${HOOK_SCRIPT}"`;
  return `${shellQuote(nodePath())} ${shellQuote(HOOK_SCRIPT)}`;
}

function isOurs(h) {
  return h && typeof h.command === 'string' && h.command.includes(MARK);
}

// Remove our entries from a settings object (in place). Returns how many were removed.
function stripOurs(settings) {
  let removed = 0;
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return 0;
  for (const event of Object.keys(hooks)) {
    const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
    const kept = [];
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const before = g.hooks.length;
      const rest = g.hooks.filter((h) => !isOurs(h));
      removed += before - rest.length;
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!Object.keys(hooks).length) delete settings.hooks;
  return removed;
}

function addOurs(settings) {
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) settings.hooks = {};
  const command = hookCommand();
  for (const h of HOOKS) {
    const hook = { type: 'command', command, timeout: h.timeout || 5 };
    if (h.async) hook.async = true;
    const group = { hooks: [hook] };
    if (h.matcher) group.matcher = h.matcher;
    const list = Array.isArray(settings.hooks[h.event]) ? settings.hooks[h.event] : [];
    list.push(group);
    settings.hooks[h.event] = list;
  }
}

// <home>/hooks.json remembers when the hooks were installed: only sessions
// started after that run them.
function markerPath(home) {
  return path.join(home, 'hooks.json');
}

function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { settings: {}, existed: false };
    throw e;
  }
  if (!text.trim()) return { settings: {}, existed: true };
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}). Fix it first; nothing was changed.`);
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error(`${file} does not hold a JSON object; nothing was changed.`);
  }
  return { settings, existed: true };
}

function writeSettings(file, settings, existed) {
  if (existed) fs.copyFileSync(file, `${file}.tiny-office-backup`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tiny-office-tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function install(claudeDir, home = officeHome()) {
  const file = path.join(claudeDir, 'settings.json');
  const { settings, existed } = readSettings(file);
  const already = stripOurs(settings) > 0; // re-installing replaces our old entries
  addOurs(settings);
  writeSettings(file, settings, existed);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  let since = Date.now();
  try {
    if (already) since = JSON.parse(fs.readFileSync(markerPath(home), 'utf8')).installedAt || since;
  } catch (_) {
    /* no marker yet */
  }
  fs.writeFileSync(markerPath(home), `${JSON.stringify({ installedAt: since })}\n`);
  return { file, backup: existed ? `${file}.tiny-office-backup` : null, events: EVENTS.slice() };
}

function uninstall(claudeDir, home = officeHome()) {
  const file = path.join(claudeDir, 'settings.json');
  fs.rmSync(markerPath(home), { force: true });
  const { settings, existed } = readSettings(file);
  if (!existed) return { file, removed: 0 };
  const removed = stripOurs(settings);
  if (removed) writeSettings(file, settings, existed);
  return { file, removed, backup: removed ? `${file}.tiny-office-backup` : null };
}

function installed(claudeDir) {
  try {
    const { settings } = readSettings(path.join(claudeDir, 'settings.json'));
    return Object.values(settings.hooks || {}).some((groups) =>
      (Array.isArray(groups) ? groups : []).some((g) => g && Array.isArray(g.hooks) && g.hooks.some(isOurs)));
  } catch (_) {
    return false;
  }
}

/** When the hooks were installed (ms), or 0 if they are not installed. */
function installedSince(claudeDir, home = officeHome()) {
  if (!installed(claudeDir)) return 0;
  try {
    return Number(JSON.parse(fs.readFileSync(markerPath(home), 'utf8')).installedAt) || 0;
  } catch (_) {
    // Added by hand: count from when the settings file last changed.
    const st = fs.statSync(path.join(claudeDir, 'settings.json'), { throwIfNoEntry: false });
    return st ? st.mtimeMs : 0;
  }
}

module.exports = { HOOKS, EVENTS, HOOK_SCRIPT, officeHome, signalsDir, install, uninstall, installed, installedSince, stripOurs, hookCommand };
