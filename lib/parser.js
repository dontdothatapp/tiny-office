'use strict';
// Turns Claude Code transcript records (one JSON object per line) into a small
// in-memory model of sessions and their agents, and derives what each agent is
// doing right now. Pure functions: no file system access here.

const { classifyTool, isAgentTool, modelInfo, short } = require('./classify');

const NEEDS_YOU_MS = 20 * 60 * 1000; // after this long, "your turn" becomes "idle"
const STALE_MS = 5 * 60 * 1000; // a non-live session that went quiet mid-turn
const PERMISSION_GUESS_MS = 15 * 1000; // a quick tool pending this long probably waits for approval
const DONE_LINGER_MS = 25 * 1000; // finished helpers stay visible this long (to walk out)
const HISTORY = 30;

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
    liveName: null,
    lastPrompt: null,
    lastActivity: 0,
    live: false,
    todos: [],
    qa: [],
    agents: new Map(),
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
    const id = String(session.todos.length + 1);
    session.todos.push({
      id,
      content: short(input.subject || input.description || 'Task', 120),
      active: short(input.activeForm || input.subject || '', 120),
      status: 'pending',
    });
  } else if (name === 'TaskUpdate' && input.taskId != null) {
    const t = session.todos.find((x) => x.id === String(input.taskId));
    if (t) {
      if (input.status) t.status = input.status === 'deleted' ? 'deleted' : input.status;
      if (input.subject) t.content = short(input.subject, 120);
    }
    session.todos = session.todos.filter((x) => x.status !== 'deleted');
  }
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
      if (agent.turnEnded && !agentId) agent.turnEnded = false; // a new turn started (e.g. a task notification)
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
  const content = Array.isArray(msg.content) ? msg.content : [];
  let hasTool = false;
  for (const b of content) {
    if (!b) continue;
    if (b.type === 'tool_use') {
      hasTool = true;
      const input = b.input || {};
      const cls = classifyTool(b.name, input);
      const entry = { id: b.id, name: b.name, input, cls, ts: t || agent.lastEventTs, turn: agent.turn };
      if (isAgentTool(b.name)) entry.background = !!input.run_in_background;
      agent.pending.set(b.id, entry);
      agent.lastTool = entry;
      pushHistory(agent, { ts: entry.ts, icon: cls.icon, label: cls.label, room: cls.room, result: null, id: b.id });
      applyTodoTool(session, b.name, input);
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
  const msg = rec.message || {};
  const c = msg.content;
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
        session.qa.push({ ok, ts: t || agent.lastEventTs });
        if (session.qa.length > 8) session.qa.shift();
      }
    }
    agent.turnEnded = false;
    touch(session, agent, t);
    return true;
  }
  if (rec.isMeta) return false;
  const text = cleanPrompt(textOf(c));
  if (!text) return false;
  if (/^\[Request interrupted/.test(text)) {
    agent.pending.clear();
    agent.turnEnded = true;
    agent.interrupted = true;
    touch(session, agent, t);
    return true;
  }
  if (/^<(local-command|bash-|command-stdout)/.test(text)) return false;
  agent.turn += 1;
  agent.turnEnded = false;
  agent.interrupted = false;
  agent.pending.clear();
  if (!agentId) {
    const cmd = text.match(/^<command-name>\s*([^<]+)<\/command-name>/);
    if (cmd) session.lastPrompt = cmd[1].trim();
    else if (!text.startsWith('<')) session.lastPrompt = short(text, 600);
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
  if (meta.finished && !agent.finished) {
    agent.finished = true;
    agent.finishedAt = Math.max(agent.lastEventTs || 0, mtimeMs || 0);
  }
  return true;
}

function helperIsActive(a, now) {
  if (a.isMain) return false;
  if (a.finished) return false;
  return now - a.lastEventTs < STALE_MS;
}

const ROOM_FOR_WAIT = 'break';

/** Work out what an agent is doing right now. */
function deriveAgent(agent, session, now) {
  const pending = [...agent.pending.values()];
  const helpers = agent.isMain ? [...session.agents.values()].filter((a) => helperIsActive(a, now)) : [];
  const quiet = now - agent.lastEventTs;
  let status;
  let room;
  let icon;
  let label;

  const userWait = pending.find((p) => p.cls.needsUser);
  const blocking = pending.find((p) => isAgentTool(p.name) && !p.background);
  const latest = pending.filter((p) => !isAgentTool(p.name)).sort((a, b) => b.ts - a.ts)[0];

  if (!agent.isMain && agent.finished) {
    status = 'done'; room = null; icon = 'check'; label = 'Done';
  } else if (userWait) {
    status = 'needs_you'; room = 'lobby'; icon = 'question'; label = userWait.cls.label;
  } else if (latest && QUICK_TOOLS.has(latest.name) && now - latest.ts > PERMISSION_GUESS_MS && quiet > PERMISSION_GUESS_MS) {
    status = 'needs_you'; room = 'lobby'; icon = 'question';
    label = `Probably waiting for your OK: ${latest.cls.label}`;
  } else if (latest) {
    status = 'working'; room = latest.cls.room; icon = latest.cls.icon; label = latest.cls.label;
  } else if (blocking || (helpers.length && (agent.turnEnded || pending.length))) {
    const n = Math.max(helpers.length, pending.filter((p) => isAgentTool(p.name)).length);
    status = 'waiting_helpers'; room = ROOM_FOR_WAIT; icon = 'hourglass';
    label = `Waiting on ${n} helper${n === 1 ? '' : 's'}`;
  } else if (agent.turnEnded || (!agent.isMain && quiet > STALE_MS)) {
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
    if (!a.isMain && a.finished && now - (a.finishedAt || a.lastEventTs) > DONE_LINGER_MS) continue;
    if (!a.isMain && !a.finished && now - a.lastEventTs > STALE_MS) continue;
    if (!a.lastEventTs && !a.model) continue;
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
    title: session.liveName || session.title || (session.lastPrompt ? short(session.lastPrompt, 60) : 'Untitled session'),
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
  deriveAgent,
  deriveSession,
  constants: { NEEDS_YOU_MS, STALE_MS, PERMISSION_GUESS_MS, DONE_LINGER_MS },
};
