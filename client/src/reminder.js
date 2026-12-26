// "Messages are about to clear" reminders: one 5 minutes and one 1 minute before the oldest messages reach their
// time limit (with the 30 minute rule: in the 25th and 29th minute). The rule itself is the server's; this only tells.
const MIN = 60 * 1000;
const GROUP = 5 * MIN; // messages that clear within 5 minutes of a warned one are covered by the same two warnings

// -> check(msgs, now): the text to show right now, or null. Each warning is returned once.
export function createReminder() {
  let cycle = null; // { at: when the warned messages clear, five: bool, one: bool }
  let after = 0; // the next cycle starts with messages that clear later than this
  return function check(msgs, now = Date.now()) {
    const alive = msgs.filter((m) => m.expiresAt > now);
    if (cycle && now >= cycle.at) { after = cycle.at + GROUP; cycle = null; }
    // the warned messages were deleted or the chat was cleared: forget the cycle
    if (cycle && !alive.some((m) => m.expiresAt >= cycle.at && m.expiresAt < cycle.at + GROUP)) cycle = null;
    if (!alive.length) { cycle = null; after = 0; return null; }
    if (!cycle) {
      const next = alive.filter((m) => m.expiresAt >= after).map((m) => m.expiresAt);
      if (!next.length) return null;
      cycle = { at: Math.min(...next), five: false, one: false };
    }
    const left = cycle.at - now;
    let minutes = 0;
    if (left <= MIN && !cycle.one) { cycle.one = cycle.five = true; minutes = 1; }
    else if (left > MIN && left <= 5 * MIN && !cycle.five) { cycle.five = true; minutes = Math.ceil(left / MIN); }
    if (!minutes) return null;
    // "this chat" only when everything in it goes at about the same time (within 2 minutes)
    const all = alive.every((m) => m.expiresAt - cycle.at <= 2 * MIN);
    const subject = all ? 'All chat messages' : 'Older messages';
    return `${subject} will be auto-deleted in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  };
}
