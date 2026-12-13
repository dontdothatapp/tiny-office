// Who you sent home, kept in this browser. Each session is noted with its last activity
// at that moment, so it comes back by itself as soon as something happens in it.

const KEY = 'tiny-office:dismissed';
const KEEP = 50;
const RESTING = new Set(['idle', 'needs_you', 'done']);

/** Sending someone away in the middle of their work makes no sense: they would be right back. */
export const canDismiss = (session) => session.agents.every((a) => RESTING.has(a.status));

export function createDismissed(storage) {
  let seen;
  try {
    seen = new Map(Object.entries(JSON.parse(storage.getItem(KEY)) || {}));
  } catch (_) {
    seen = new Map();
  }
  return {
    has: (session) => session.lastActivity <= seen.get(session.id),
    add(session) {
      seen.set(session.id, session.lastActivity);
      seen = new Map([...seen].sort((a, b) => b[1] - a[1]).slice(0, KEEP));
      storage.setItem(KEY, JSON.stringify(Object.fromEntries(seen)));
    },
  };
}
