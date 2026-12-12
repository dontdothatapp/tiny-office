'use strict';
// Turns Claude Code transcript records (one JSON object per line) into a small
// in-memory model of sessions and their agents, and derives what each agent is
// doing right now. Pure functions: no file system access here.

const { classifyTool, isAgentTool, isServerCommand, modelInfo, short } = require('./classify');

const NEEDS_YOU_MS = 20 * 60 * 1000; // after this long, "your turn" becomes "idle"
const STALE_MS = 5 * 60 * 1000; // a non-live session that went quiet mid-turn
const PERMISSION_GUESS_MS = 15 * 1000; // a quick tool pending this long probably waits for approval
const DONE_LINGER_MS = 25 * 1000; // finished helpers stay visible this long (to walk out)
const LONG_TOOL_MS = 60 * 60 * 1000; // a helper inside one long tool call (a build, a watcher) is not stale
const END_SLACK_MS = 3000; // records written just after a helper was stopped don't count as it resuming
const FORGET_MS = 2 * 60 * 1000; // after this, a gone helper can be dropped from memory
const ASK_SAME_MS = 30 * 1000; // a prompt notification this soon after a permission request is the same prompt
const ASK_GONE_MS = 60 * 1000; // once the session's process has exited, its prompt is gone too
const HISTORY = 30;
const MAX_BG = 50;

// Tools that normally finish in well under a second. If one of these stays
// pending, Claude Code is almost certainly showing a permission prompt.
const QUICK_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'LS', 'TodoWrite']);

function createSession(id, projectKey) {
  return {
    id,
    projectKey,
    cwd: null,
    branch: null,
    title: null,
    customTitle: null,
    liveName: null,
    lastPrompt: null,
    lastActivity: 0,
    live: false,
    todos: [],
    taskSeq: 0,
    qa: [],
    agents: new Map(),
    // Helpers known to have stopped, from the main transcript: 'tool:<Agent call id>' or
    // 'agent:<helper id>' -> time. Kept apart from the agents so the order files are read in
    // doesn't matter.
    ended: new Map(),
    // The main agent's background commands still running: tool call id -> { taskId, label, startedAt }.
    // Their notification wakes the agent, so while one runs it is not your turn yet.
    bg: new Map(),
    fileMtime: 0,
    hostSessionId: null, // the desktop app's own id for this session, if it runs there
    // Set by the watcher when the optional hooks report on this session: then
    // permission prompts are known exactly and the 15-second guess is off.
    hooksExact: false,
    sawSignal: false,
  };
}

function createAgent(id, isMain) {
  return {
    id,
    isMain,
    type: isMain ? 'main' : 'helper',
    description: null,
    model: null,
    effort: null,
    toolUseId: null,
    turn: 0,
    turnEnded: false,
    interrupted: false,
    pending: new Map(),
    lastTool: null,
    lastText: null,
    lastEventTs: 0,
    startedAt: 0,
    finished: false,
    finishedAt: 0,
    ask: null, // { t, tool, kind } from a hook: a prompt waiting for you
    history: [],
    statusKey: null,
    statusSince: 0,
  };
}

function getAgent(session, agentId) {
  const key = agentId || 'main';
  let a = session.agents.get(key);
  if (!a) {
    a = createAgent(key, !agentId);
    session.agents.set(key, a);
  }
  return a;
}

function recordTime(rec) {
  const t = rec && rec.timestamp ? Date.parse(rec.timestamp) : NaN;
  return Number.isFinite(t) ? t : null;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  }
  return '';
}

function cleanPrompt(t) {
  return String(t || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

function touch(session, agent, t) {
  if (!t) return;
  if (t > agent.lastEventTs) agent.lastEventTs = t;
  if (!agent.startedAt) agent.startedAt = t;
  if (t > session.lastActivity) session.lastActivity = t;
}

function pushHistory(agent, item) {
  agent.history.push(item);
  if (agent.history.length > HISTORY) agent.history.splice(0, agent.history.length - HISTORY);
}

function applyTodoTool(session, name, input) {
  if (name === 'TodoWrite' && Array.isArray(input.todos)) {
    session.todos = input.todos.slice(0, 40).map((t, i) => ({
      id: String(t.id || i + 1),
      content: short(t.content || t.activeForm || '', 120),
      active: short(t.activeForm || t.content || '', 120),
      status: t.status || 'pending',
    }));
  } else if (name === 'TaskCreate') {
    session.taskSeq += 1;
    const todo = {
      id: String(session.taskSeq),
      content: short(input.subject || input.description || 'Task', 120),
      active: short(input.activeForm || input.subject || '', 120),
      status: 'pending',
    };
    session.todos.push(todo);
    return todo;
  } else if (name === 'TaskUpdate' && input.taskId != null) {
    const t = session.todos.find((x) => x.id === String(input.taskId));
    if (t) {
      if (input.status) t.status = input.status === 'deleted' ? 'deleted' : input.status;
      if (input.subject) t.content = short(input.subject, 120);
    }
    session.todos = session.todos.filter((x) => x.status !== 'deleted');
  }
  return null;
}

function markEnded(session, key, t) {
  if (!t) return;
  session.ended.set(key, Math.max(session.ended.get(key) || 0, t));
  for (const [id, b] of session.bg) {
    if (key === `tool:${id}` || key === `agent:${b.taskId}`) session.bg.delete(id);
  }
}

// The task id in a tool result that says the command went on in the background:
// "Command running in background with ID: X.", "…was moved to the background (ID: X)",
// "Monitor started (task X, expires in 30m…)".
function backgroundId(name, text) {
  const head = String(text || '').slice(0, 400);
  const m = name === 'Monitor'
    ? head.match(/^Monitor started \(task\s+([\w-]+)/)
    : /^Command\b[^\n]*\bbackground/i.test(head) && head.match(/\bID:\s*([\w-]+)/);
  return m ? m[1] : null;
}

function startBackground(session, p, taskId, t) {
  if (p.server) return; // a server runs until stopped: nobody waits for it to finish
  session.bg.set(p.id, { taskId, label: p.bgLabel, startedAt: t });
  if (session.bg.size > MAX_BG) session.bg.delete(session.bg.keys().next().value);
}

// "<task-notification>…<task-id>X</task-id><tool-use-id>Y</tool-use-id><status>completed</status>…"
// arrives in the main transcript when a background helper or command stops (done, failed or killed).
function applyNotification(session, text, t) {
  const tag = (name) => {
    const m = text.match(new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`));
    return m ? m[1] : null;
  };
  const status = tag('status');
  if (status && /^(running|pending|started|queued)$/i.test(status)) return false;
  // A Monitor event: the watch goes on, unless the event says it expired.
  if (!status && /<event>/.test(text) && !/<event>\s*\[Monitor expired/.test(text)) return false;
  const toolUseId = tag('tool-use-id');
  const taskId = tag('task-id');
  if (toolUseId) markEnded(session, `tool:${toolUseId}`, t);
  if (taskId) markEnded(session, `agent:${taskId}`, t);
  return !!(toolUseId || taskId);
}

// A helper that finished can be woken again (a follow-up message). Any new
// request or reply after it finished means it is working again.
function maybeResume(agent, t) {
  if (agent.isMain || !agent.finished || !t || t <= agent.finishedAt) return;
  agent.finished = false;
  agent.finishedAt = 0;
  agent.turnEnded = false;
  agent.interrupted = false;
}

/**
 * Apply one transcript record. `agentId` is null for the main transcript and
 * the helper's id for files under <session>/subagents/.
 * Returns true if anything visible may have changed.
 */
function applyRecord(session, rec, agentId) {
  if (!rec || typeof rec !== 'object') return false;
  // Old Claude Code versions put helper messages inline; we only track helpers
  // from their own files, so skip those to keep the main agent's state clean.
  if (!agentId && rec.isSidechain === true) return false;

  const t = recordTime(rec);
  if (rec.cwd && !agentId) session.cwd = rec.cwd;
  if (rec.gitBranch && !agentId) session.branch = rec.gitBranch;

  switch (rec.type) {
    case 'ai-title':
      if (rec.aiTitle) session.title = String(rec.aiTitle);
      return true;
    case 'custom-title':
      if (!agentId && rec.customTitle) session.customTitle = short(String(rec.customTitle), 120);
      return true;
    case 'attachment': {
      const a = rec.attachment;
      if (agentId || !a || a.commandMode !== 'task-notification') return false;
      const at = t || recordTime(a) || session.lastActivity;
      return applyNotification(session, String(a.prompt || ''), at);
    }
    case 'summary':
      if (!session.title && rec.summary) session.title = String(rec.summary);
      return true;
    case 'last-prompt':
      if (!agentId && rec.lastPrompt && !session.lastPrompt) session.lastPrompt = short(cleanPrompt(rec.lastPrompt), 600);
      return true;
    case 'api-request': {
      const agent = getAgent(session, agentId);
      const p = rec.params || {};
      if (p.model) agent.model = String(p.model);
      const effort = p.output_config && p.output_config.effort;
      if (effort) agent.effort = String(effort);
      maybeResume(agent, t);
      if (agent.turnEnded && !agentId) {
        // A new turn started without a typed prompt (a task notification, a skill command).
        agent.turn += 1;
        agent.turnEnded = false;
        agent.interrupted = false;
      }
      touch(session, agent, t);
      return true;
    }
    case 'assistant':
      return applyAssistant(session, getAgent(session, agentId), rec, t);
    case 'user':
      return applyUser(session, getAgent(session, agentId), rec, t, agentId);
    default:
      return false;
  }
}

function applyAssistant(session, agent, rec, t) {
  const msg = rec.message || {};
  if (msg.model && msg.model !== '<synthetic>') agent.model = String(msg.model);
  maybeResume(agent, t);
  const content = Array.isArray(msg.content) ? msg.content : [];
  let hasTool = false;
  for (const b of content) {
    if (!b) continue;
    if (b.type === 'tool_use') {
      hasTool = true;
      const input = b.input || {};
      const cls = classifyTool(b.name, input);
      // Keep only what the view needs: tool inputs can be whole files.
      const entry = { id: b.id, name: b.name, cls, ts: t || agent.lastEventTs, turn: agent.turn };
      if (isAgentTool(b.name)) entry.background = !!input.run_in_background;
      if (b.name === 'TaskStop' || b.name === 'KillShell') entry.stops = String(input.task_id || input.shell_id || input.id || '');
      if (agent.isMain && (b.name === 'Bash' || b.name === 'Monitor')) {
        // Either may go on in the background; its result says so.
        entry.bgLabel = b.name === 'Monitor' ? short(input.description || 'a running command') : cls.label;
        entry.server = b.name === 'Bash' && isServerCommand(input);
      }
      const todo = applyTodoTool(session, b.name, input);
      if (todo) entry.todo = todo;
      agent.pending.set(b.id, entry);
      agent.lastTool = entry;
      pushHistory(agent, { ts: entry.ts, icon: cls.icon, label: cls.label, room: cls.room, result: null, id: b.id });
    } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      agent.lastText = short(b.text, 400);
    }
  }
  agent.interrupted = false;
  const stop = msg.stop_reason;
  if (!hasTool && stop && stop !== 'tool_use' && stop !== 'pause_turn') {
    agent.turnEnded = true;
    if (!agent.isMain) {
      agent.finished = true;
      agent.finishedAt = t || agent.lastEventTs;
    }
  } else if (hasTool) {
    agent.turnEnded = false;
  }
  touch(session, agent, t);
  return true;
}

function applyUser(session, agent, rec, t, agentId) {
  // Compaction summaries and transcript-only notes are not prompts.
  if (rec.isCompactSummary || rec.isVisibleInTranscriptOnly) return false;
  const msg = rec.message || {};
  const c = msg.content;
  const at = t || agent.lastEventTs;
  if (Array.isArray(c) && c.some((b) => b && b.type === 'tool_result')) {
    for (const b of c) {
      if (!b || b.type !== 'tool_result') continue;
      const p = agent.pending.get(b.tool_use_id);
      if (!p) continue;
      agent.pending.delete(b.tool_use_id);
      const ok = !b.is_error;
      const h = agent.history.find((x) => x.id === b.tool_use_id);
      if (h) h.result = ok ? 'ok' : 'error';
      if (p.cls.room === 'qa') {
        session.qa.push({ ok, ts: at });
        if (session.qa.length > 8) session.qa.shift();
      }
      if (!agentId) {
        // A helper the main agent waited for has returned (or failed to start).
        if (isAgentTool(p.name) && !p.background) markEnded(session, `tool:${b.tool_use_id}`, at);
        if (p.stops && ok) markEnded(session, `agent:${p.stops}`, at);
        const taskId = p.bgLabel != null && ok ? backgroundId(p.name, textOf(b.content)) : null;
        if (taskId) startBackground(session, p, taskId, at);
      }
      if (p.todo && ok) {
        const m = textOf(b.content).match(/\bTask\s*#?(\d+)/i);
        if (m) {
          p.todo.id = m[1];
          session.taskSeq = Math.max(session.taskSeq, Number(m[1]));
        }
      }
    }
    agent.turnEnded = false;
    touch(session, agent, t);
    return true;
  }
  if (rec.isMeta) return false;
  const text = cleanPrompt(textOf(c));
  if (!text) return false;
  if (!agentId && text.startsWith('<task-notification>')) {
    return applyNotification(session, text, at);
  }
  if (/^\[Request interrupted/.test(text)) {
    if (!agentId) {
      // Esc in the main session also stops the helpers it was waiting for.
      for (const p of agent.pending.values()) {
        if (isAgentTool(p.name) && !p.background) markEnded(session, `tool:${p.id}`, at);
      }
    } else {
      agent.finished = true;
      agent.finishedAt = at;
    }
    agent.pending.clear();
    agent.turnEnded = true;
    agent.interrupted = true;
    touch(session, agent, t);
    return true;
  }
  if (/^<(local-command|bash-|command-stdout)/.test(text)) return false;
  const cmd = text.match(/<command-name>\s*([^<]+?)\s*<\/command-name>/);
  if (cmd) {
    // A slash command. Most (/model, /compact, /config) never reach the model, so
    // they don't start a turn; the ones that do are picked up by their api-request.
    if (!agentId) {
      const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/);
      session.lastPrompt = short(`${cmd[1]}${args && args[1].trim() ? ` ${args[1].trim()}` : ''}`, 600);
    }
    if (!agent.lastEventTs) agent.turnEnded = true;
    touch(session, agent, t);
    return true;
  }
  agent.turn += 1;
  agent.turnEnded = false;
  agent.interrupted = false;
  agent.pending.clear();
  if (!agentId) {
    if (!text.startsWith('<')) session.lastPrompt = short(text, 600);
  } else if (!agent.description) {
    agent.brief = short(text, 300);
  }
  touch(session, agent, t);
  return true;
}

/** Apply a helper's <agent-id>.meta.json. */
function applyMeta(session, agentId, meta, mtimeMs) {
  if (!meta || typeof meta !== 'object') return false;
  const agent = getAgent(session, agentId);
  if (meta.agentType) agent.type = String(meta.agentType);
  if (meta.description) agent.description = short(meta.description, 120);
  if (meta.toolUseId) agent.toolUseId = String(meta.toolUseId);
  // The meta file is not rewritten when a finished helper is woken again, so only
  // trust "finished" if nothing happened in the transcript after the file was written.
  if (meta.finished && !agent.finished && (mtimeMs || 0) + END_SLACK_MS >= agent.lastEventTs) {
    agent.finished = true;
    agent.finishedAt = Math.max(agent.lastEventTs || 0, mtimeMs || 0);
  }
  return true;
}

/**
 * Apply one line written by the optional hook (hooks/tiny-office-hook.js):
 * { e: 'ask', tool, agent?, t } when a permission prompt appears, or
 * { e: 'notify', kind, agent?, t } when Claude Code says a prompt is waiting.
 */
function applySignal(session, sig) {
  if (!sig || typeof sig !== 'object' || !Number.isFinite(sig.t)) return false;
  session.sawSignal = true;
  if (sig.e === 'ask') {
    getAgent(session, sig.agent || null).ask = { t: sig.t, tool: sig.tool ? String(sig.tool) : null, kind: 'permission' };
    return true;
  }
  if (sig.e === 'notify') {
    // Usually the same prompt a permission request already reported, ~6 s later.
    for (const a of session.agents.values()) {
      if (askOpen(a) && sig.t - a.ask.t < ASK_SAME_MS) return false;
    }
    const kind = sig.kind === 'elicitation_dialog' ? 'answer' : 'permission';
    getAgent(session, sig.agent || null).ask = { t: sig.t, tool: null, kind };
    return true;
  }
  return false;
}

// A prompt is open until the agent's transcript moves on: the tool's result
// (approved or denied), an interrupt, or anything else it writes.
function askOpen(a) {
  return !!a.ask && a.lastEventTs <= a.ask.t;
}

function askLabel(agent, ask) {
  if (ask.kind === 'answer') return 'Waiting for your answer';
  const p = [...agent.pending.values()].filter((x) => x.name === ask.tool).sort((x, y) => x.ts - y.ts)[0];
  if (p) return `Waiting for your OK: ${p.cls.label}`;
  return ask.tool ? `Waiting for your OK: ${classifyTool(ask.tool, {}).label}` : 'Waiting for your OK';
}

/** When a helper stopped (0 if it is still going). */
function helperEnd(session, a) {
  if (a.isMain) return 0;
  if (a.finished) return a.finishedAt || a.lastEventTs || 1;
  let ext = session.ended.get(`agent:${a.id}`) || 0;
  if (a.toolUseId) ext = Math.max(ext, session.ended.get(`tool:${a.toolUseId}`) || 0);
  // Ignore a stop the helper has since woken up from.
  return ext && ext + END_SLACK_MS >= a.lastEventTs ? ext : 0;
}

function staleAfter(a) {
  return a.pending.size ? LONG_TOOL_MS : STALE_MS;
}

function helperIsActive(session, a, now) {
  if (a.isMain || helperEnd(session, a)) return false;
  return now - a.lastEventTs < staleAfter(a);
}

function helperVisible(session, a, now) {
  if (a.isMain) return true;
  if (!a.lastEventTs && !a.model) return false;
  const end = helperEnd(session, a);
  if (end) return now - end <= DONE_LINGER_MS;
  return now - a.lastEventTs <= staleAfter(a);
}

/** True once a helper is long gone and can be dropped from memory. */
function helperForgettable(session, a, now) {
  if (a.isMain || helperVisible(session, a, now)) return false;
  const last = Math.max(helperEnd(session, a), a.lastEventTs);
  return last > 0 && now - last > FORGET_MS;
}

const ROOM_FOR_WAIT = 'break';

// Background commands the main agent will be woken by once its turn has ended.
// They die with the session's process, and one still going after an hour is
// probably a server we didn't recognise.
function waitingOnBackground(session, agent, now) {
  if (!agent.isMain || !agent.turnEnded || agent.interrupted || !session.live) return [];
  return [...session.bg.values()].filter((b) => now - b.startedAt < LONG_TOOL_MS);
}

function waitLabel(helpers, bg) {
  if (!helpers && bg.length === 1) return `Waiting on “${bg[0].label}”`;
  const parts = [];
  if (helpers) parts.push(`${helpers} helper${helpers === 1 ? '' : 's'}`);
  if (bg.length) parts.push(`${bg.length} background command${bg.length === 1 ? '' : 's'}`);
  return `Waiting on ${parts.join(' and ')}`;
}

// What kind of work an agent is in, for the overview: the room its current tool belongs
// to. Thinking counts towards the work it happens in, and as research before any work.
const PHASES = ['planning', 'research', 'dev', 'qa', 'shell', 'waiting', 'needs_you', 'idle'];
const PHASE_OF_ROOM = { planning: 'planning', library: 'research', dev: 'dev', qa: 'qa', ops: 'shell' };
const PHASE_OF_STATUS = { needs_you: 'needs_you', waiting_helpers: 'waiting', idle: 'idle' };

function phaseOf(agent, status, room) {
  if (status === 'done') return null;
  if (status !== 'thinking') return PHASE_OF_STATUS[status] || PHASE_OF_ROOM[room] || 'shell';
  const last = agent.lastTool && agent.lastTool.turn === agent.turn ? agent.lastTool.cls.room : null;
  return PHASE_OF_ROOM[last] || 'research';
}

/** Work out what an agent is doing right now. */
function deriveAgent(agent, session, now) {
  const pending = [...agent.pending.values()];
  const helpers = agent.isMain ? [...session.agents.values()].filter((a) => helperIsActive(session, a, now)) : [];
  const quiet = now - agent.lastEventTs;
  let status;
  let room;
  let icon;
  let label;

  const userWait = pending.find((p) => p.cls.needsUser);
  const ask = askOpen(agent) && (session.live || now - agent.ask.t < ASK_GONE_MS) ? agent.ask : null;
  const blocking = pending.find((p) => isAgentTool(p.name) && !p.background);
  const latest = pending.filter((p) => !isAgentTool(p.name)).sort((a, b) => b.ts - a.ts)[0];
  const bg = waitingOnBackground(session, agent, now);

  if (!agent.isMain && helperEnd(session, agent)) {
    status = 'done'; room = null; icon = 'check'; label = 'Done';
  } else if (userWait) {
    status = 'needs_you'; room = 'lobby'; icon = 'question'; label = userWait.cls.label;
  } else if (ask) {
    status = 'needs_you'; room = 'lobby'; icon = 'question'; label = askLabel(agent, ask);
  } else if (!session.hooksExact && latest && QUICK_TOOLS.has(latest.name) && now - latest.ts > PERMISSION_GUESS_MS && quiet > PERMISSION_GUESS_MS) {
    status = 'needs_you'; room = 'lobby'; icon = 'question';
    label = `Probably waiting for your OK: ${latest.cls.label}`;
  } else if (latest) {
    status = 'working'; room = latest.cls.room; icon = latest.cls.icon; label = latest.cls.label;
  } else if (blocking || (helpers.length && (agent.turnEnded || pending.length)) || bg.length) {
    const n = Math.max(helpers.length, pending.filter((p) => isAgentTool(p.name)).length);
    status = 'waiting_helpers'; room = ROOM_FOR_WAIT; icon = 'hourglass';
    label = waitLabel(n, bg);
  } else if (agent.turnEnded || (!agent.isMain && quiet > staleAfter(agent))) {
    if (!agent.isMain) {
      status = 'done'; room = null; icon = 'check'; label = 'Done';
    } else if (quiet < NEEDS_YOU_MS) {
      status = 'needs_you'; room = 'lobby'; icon = 'exclaim';
      label = agent.interrupted ? 'Stopped. Waiting for you' : 'Finished. Your turn';
    } else {
      status = 'idle'; room = 'lobby'; icon = 'zzz'; label = 'Idle';
    }
  } else if (!session.live && quiet > STALE_MS) {
    status = 'idle'; room = 'lobby'; icon = 'zzz'; label = 'Gone quiet';
  } else {
    status = 'thinking';
    room = agent.lastTool && agent.lastTool.turn === agent.turn ? agent.lastTool.cls.room : 'planning';
    if (room === 'lobby') room = 'planning';
    icon = 'dots';
    label = 'Thinking…';
  }

  const key = `${status}|${room}|${label}`;
  if (agent.statusKey !== key) {
    agent.statusKey = key;
    agent.statusSince = status === 'needs_you' || status === 'idle' ? agent.lastEventTs || now : now;
  }

  const mi = modelInfo(agent.model);
  return {
    id: agent.id,
    isMain: agent.isMain,
    type: agent.type,
    description: agent.description || agent.brief || null,
    model: agent.model,
    modelFamily: mi.family,
    modelLabel: mi.label,
    effort: agent.effort,
    status,
    phase: phaseOf(agent, status, room),
    room,
    icon,
    label,
    since: agent.statusSince,
    startedAt: agent.startedAt,
    lastEventTs: agent.lastEventTs,
    lastText: agent.lastText,
    history: agent.history.slice(-HISTORY).map(({ id, ...h }) => h),
  };
}

const STATUS_RANK = { needs_you: 0, working: 1, thinking: 1, waiting_helpers: 2, idle: 3, done: 4 };

function deriveSession(session, now) {
  const main = session.agents.get('main');
  const agents = [];
  for (const a of session.agents.values()) {
    if (!a.lastEventTs && !a.model) continue;
    if (!helperVisible(session, a, now)) continue;
    agents.push(deriveAgent(a, session, now));
  }
  if (!agents.length) return null;
  agents.sort((x, y) => (x.isMain === y.isMain ? x.startedAt - y.startedAt : x.isMain ? -1 : 1));
  const mainView = agents.find((a) => a.isMain);
  let status = mainView ? mainView.status : 'working';
  if (agents.some((a) => a.status === 'needs_you')) status = 'needs_you';
  else if (agents.some((a) => a.status === 'working' || a.status === 'thinking')) status = 'working';
  const cwd = session.cwd || '';
  const project = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : session.projectKey.split('-').filter(Boolean).pop();
  return {
    id: session.id,
    title: session.liveName || session.customTitle || session.title || (session.lastPrompt ? short(session.lastPrompt, 60) : 'Untitled session'),
    project: project || 'project',
    branch: session.branch,
    lastPrompt: session.lastPrompt,
    live: session.live,
    lastActivity: session.lastActivity,
    status,
    rank: STATUS_RANK[status] != null ? STATUS_RANK[status] : 5,
    todos: session.todos,
    qa: session.qa.slice(-6),
    agents,
    hasMain: !!main,
  };
}

module.exports = {
  createSession,
  applyRecord,
  applyMeta,
  applySignal,
  deriveAgent,
  deriveSession,
  helperForgettable,
  PHASES,
  constants: { NEEDS_YOU_MS, STALE_MS, PERMISSION_GUESS_MS, DONE_LINGER_MS, LONG_TOOL_MS, FORGET_MS },
};
