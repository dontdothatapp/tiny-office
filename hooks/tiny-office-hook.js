#!/usr/bin/env node
'use strict';
// Claude Code runs this for a few hook events once you install them with
// `node server.js --install-hooks`. It appends one short line per event to
// ~/.tiny-office/signals/<session>.jsonl, so Tiny Office knows the moment a
// session shows a permission prompt.
//
// It only ever records the event, the tool's name and the time: never the
// tool's input. It prints nothing and always exits 0, so it cannot change
// what Claude Code does.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_INPUT = 16 * 1024 * 1024;
const MAX_FILE = 256 * 1024;

const finish = () => process.exit(0);
setTimeout(finish, 3000).unref(); // never hang, whatever happens to stdin

const chunks = [];
let size = 0;
process.stdin.on('data', (c) => {
  size += c.length;
  if (size <= MAX_INPUT) chunks.push(c);
});
process.stdin.on('end', () => {
  try {
    handle(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch (_) {
    /* stay silent */
  }
  finish();
});
process.stdin.on('error', finish);

function str(v) {
  return v == null ? undefined : String(v).slice(0, 200);
}

function handle(input) {
  const id = String((input && input.session_id) || '');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return;
  const dir = path.join(process.env.TINY_OFFICE_HOME || path.join(os.homedir(), '.tiny-office'), 'signals');
  const file = path.join(dir, `${id}.jsonl`);
  const event = input.hook_event_name;

  if (event === 'SessionEnd') {
    fs.rmSync(file, { force: true });
    return;
  }
  let sig;
  if (event === 'PermissionRequest') {
    sig = { e: 'ask', tool: str(input.tool_name) };
  } else if (event === 'Notification') {
    const kind = str(input.notification_type);
    if (kind !== 'permission_prompt' && kind !== 'elicitation_dialog') return;
    sig = { e: 'notify', kind };
  } else {
    return;
  }
  sig.t = Date.now();
  if (input.agent_id) sig.agent = str(input.agent_id);

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    if (fs.statSync(file).size > MAX_FILE) fs.writeFileSync(file, ''); // keep it small
  } catch (_) {
    /* no file yet */
  }
  fs.appendFileSync(file, `${JSON.stringify(sig)}\n`, { mode: 0o600 });
}
