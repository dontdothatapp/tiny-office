#!/usr/bin/env node
'use strict';
// Tiny Office: a pixel-art office that shows your Claude Code sessions at work.
// Runs locally, reads ~/.claude read-only, listens on 127.0.0.1 only.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Watcher } = require('./lib/watcher');
const { Ledger } = require('./lib/ledger');
const { limitsFromClaude, configFileOf } = require('./lib/limits');
const hooks = require('./lib/hooks');

const DEFAULT_CLAUDE_DIR = path.join(os.homedir(), '.claude');
const COUNT_EVERY_MS = 5000;
const SAVE_EVERY_MS = 60 * 1000;
const LIMITS_CHECK_MS = 30 * 1000; // how often we check whether it is time to ask again

function parseArgs(argv) {
  const opts = { port: 4317, host: '127.0.0.1', claudeDir: DEFAULT_CLAUDE_DIR, windowMin: 30, demo: false, open: false, limits: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--port' || a === '-p') opts.port = Number(next());
    else if (a === '--claude-dir') opts.claudeDir = path.resolve(next());
    else if (a === '--window') opts.windowMin = Number(next());
    else if (a === '--demo') opts.demo = true;
    else if (a === '--open') opts.open = true;
    else if (a === '--no-limits') opts.limits = false;
    else if (a === '--install-hooks') opts.installHooks = true;
    else if (a === '--uninstall-hooks') opts.uninstallHooks = true;
    else if (a === '--help' || a === '-h') opts.help = true;
  }
  return opts;
}

const HELP = `
Tiny Office: watch your Claude Code sessions as a pixel-art office.

Usage: node server.js [options]

  --port <n>          Port to listen on (default 4317)
  --window <minutes>  Show sessions active in the last N minutes (default 30;
                      open ones stay for at least an hour)
  --claude-dir <dir>  Claude Code data folder (default ~/.claude)
  --demo              Show made-up sessions instead of your real ones
  --open              Open the office in your browser
  --no-limits         Don't ask Claude Code for your usage limits

Optional, for exact "waiting for your OK" (see the README):
  --install-hooks     Add Tiny Office's hooks to ~/.claude/settings.json
  --uninstall-hooks   Remove them again
`;

function runHookSetup(opts) {
  const settingsFile = path.join(opts.claudeDir, 'settings.json');
  try {
    if (opts.installHooks) {
      const r = hooks.install(opts.claudeDir);
      console.log(`\n  Added Tiny Office hooks (${r.events.join(', ')}) to ${r.file}`);
      if (r.backup) console.log(`  Your previous settings are saved in ${r.backup}`);
      console.log('  They record only when a prompt is waiting, never what a tool does.');
      console.log('  Sessions you start from now on use them. To remove: node server.js --uninstall-hooks\n');
    } else {
      const r = hooks.uninstall(opts.claudeDir);
      if (r.removed) console.log(`\n  Removed Tiny Office hooks from ${r.file} (backup: ${r.backup})\n`);
      else console.log(`\n  No Tiny Office hooks found in ${settingsFile}. Nothing changed.\n`);
    }
  } catch (e) {
    console.error(`\n  ${e.message}\n`);
    process.exitCode = 1;
  }
}

// Where the token totals are kept. Each Claude folder has its own file.
function usageFile(claudeDir) {
  const dir = path.resolve(claudeDir);
  const tag = dir === DEFAULT_CLAUDE_DIR ? '' : `-${crypto.createHash('sha256').update(dir).digest('hex').slice(0, 12)}`;
  return path.join(hooks.officeHome(), `usage${tag}.json`);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }
  if (opts.installHooks || opts.uninstallHooks) {
    runHookSetup(opts);
    return;
  }

  let demo = null;
  let claudeDir = opts.claudeDir;
  if (opts.demo) {
    demo = require('./lib/demo').startDemo();
    claudeDir = demo.claudeDir;
  }

  const watcher = new Watcher({ claudeDir, windowMs: opts.windowMin * 60 * 1000, officeHome: demo ? null : hooks.officeHome() });
  watcher.on('error', (e) => console.error('[tiny-office] watcher error:', e.message));
  const ledger = demo
    ? new Ledger({ claudeDir })
    : new Ledger({ claudeDir, stateFile: usageFile(claudeDir), pricesFile: configFileOf(claudeDir) });
  const limits = demo ? demo.limits : limitsFromClaude({ claudeDir, cwd: hooks.officeHome(), off: !opts.limits });
  const clients = new Set();
  let pending = null;

  function payload() {
    const { sessions: perSession, ...usage } = ledger.snapshot();
    const office = watcher.snapshot();
    for (const s of office.sessions) s.usage = perSession[s.id] || null;
    return JSON.stringify({ ...office, usage, limits: limits.snapshot(), demo: !!demo });
  }

  function broadcast() {
    pending = null;
    if (!clients.size) return;
    const data = `event: state\ndata: ${payload()}\n\n`;
    for (const res of clients) res.write(data);
  }

  function broadcastSoon() {
    if (!pending) pending = setTimeout(broadcast, 200);
  }
  watcher.on('change', broadcastSoon);
  setInterval(broadcast, 4000).unref(); // time-based changes (idle, "for 3m", ...)
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000).unref();
  watcher.start();

  async function countTokens() {
    const before = ledger.snapshot();
    try {
      await ledger.scan();
    } catch (e) {
      console.error('[tiny-office] could not count tokens:', e.message);
    }
    if (ledger.snapshot() !== before) broadcastSoon();
    setTimeout(countTokens, COUNT_EVERY_MS).unref();
  }
  countTokens();
  setInterval(() => ledger.save(), SAVE_EVERY_MS).unref();

  // Limits are only fetched while someone has the office open.
  async function checkLimits() {
    if (clients.size && (await limits.maybeRefresh())) broadcastSoon();
  }
  setInterval(checkLimits, LIMITS_CHECK_MS).unref();

  const publicDir = path.join(__dirname, 'public');
  const allowedHosts = new Set([`localhost:${opts.port}`, `127.0.0.1:${opts.port}`, `[::1]:${opts.port}`]);

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (_) {
      // A malformed URL must never take the server down.
      if (!res.headersSent) res.writeHead(400);
      res.end('Bad request');
    }
  });

  function handle(req, res) {
    // Only answer requests addressed to this machine (blocks DNS-rebinding pages).
    if (!allowedHosts.has(String(req.headers.host || ''))) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(payload());
      return;
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: state\ndata: ${payload()}\n\n`);
      clients.add(res);
      checkLimits();
      req.on('close', () => clients.delete(res));
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(publicDir, rel));
    if (rel.includes('\0') || !file.startsWith(publicDir + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404).end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  }

  server.listen(opts.port, opts.host, () => {
    const url = `http://localhost:${opts.port}`;
    console.log(`\n  Tiny Office is open at ${url}${demo ? '  (demo mode)' : ''}`);
    console.log(`  Reading sessions from ${demo ? 'a made-up demo folder' : claudeDir} (read-only)\n`);
    if (opts.open) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
      execFile(cmd, [url], () => {});
    }
  });

  const shutdown = () => {
    ledger.save();
    if (demo) demo.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
