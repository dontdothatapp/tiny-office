'use strict';
// Runs the real server against a made-up Claude folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', 'server.js');
const line = (o) => `${JSON.stringify(o)}\n`;

async function start(t, args, env = {}) {
  const port = 20000 + Math.floor(Math.random() * 30000);
  const child = spawn(process.execPath, [SERVER, '--port', String(port), ...args], { env: { ...process.env, ...env }, stdio: 'ignore' });
  const exited = new Promise((r) => child.on('exit', r));
  const stop = async () => {
    child.kill('SIGTERM');
    await exited;
  };
  t.after(stop);
  const until = async (ok) => {
    for (let i = 0; i < 100; i++) {
      try {
        const s = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
        if (ok(s)) return s;
      } catch (_) {
        /* still starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the server never got there');
  };
  return { until, stop };
}

test('the state carries usage per session and project, and totals survive a restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, 'projects', '-home-demo-app');
  fs.mkdirSync(proj, { recursive: true });
  const log = path.join(proj, 's1.jsonl');
  fs.writeFileSync(log, line({
    type: 'assistant', timestamp: new Date().toISOString(), cwd: '/home/demo/app',
    message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 1000 } },
  }));
  const args = ['--claude-dir', dir, '--no-limits'];
  const env = { TINY_OFFICE_HOME: path.join(dir, 'office') };
  const a = await start(t, args, env);
  const s = await a.until((x) => x.usage && x.usage.ready);
  assert.equal(s.sessions[0].usage.tokens, 1010);
  assert.ok(Math.abs(s.sessions[0].usage.usd - 0.02004) < 1e-9);
  assert.equal(s.usage.projects[0].name, 'app');
  assert.equal(s.usage.total.tokens, 1010);
  assert.equal('sessions' in s.usage, false, 'only sessions on screen are sent');
  assert.equal(s.limits.status, 'off');
  assert.equal(s.sessions[0].status, 'needs_you');
  if (process.platform === 'win32') return; // no clean shutdown signal there
  await a.stop();
  fs.rmSync(log);
  const b = await start(t, args, env);
  assert.equal((await b.until((x) => x.usage && x.usage.ready)).usage.total.tokens, 1010);
});

test('demo mode shows made-up usage and limits, and saves nothing', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-office-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { until } = await start(t, ['--demo'], { TINY_OFFICE_HOME: home });
  const s = await until((x) => x.usage && x.usage.ready && x.usage.total.usd > 1 && x.sessions.some((v) => v.usage));
  assert.equal(s.limits.status, 'ok');
  assert.equal(s.limits.windows.length, 3);
  assert.ok(s.sessions.every((v) => v.link && v.link.command), 'demo sessions have nothing to open in the app');
  assert.deepEqual(fs.readdirSync(home), []);
});
