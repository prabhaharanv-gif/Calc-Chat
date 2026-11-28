// Clearing reminders: node reminder-test.mjs
import assert from 'assert';
import { createReminder } from './src/reminder.js';

const M = 60000;
const msg = (sentAtMin) => ({ expiresAt: (sentAtMin + 30) * M });
const run = (check, msgs, from, to) => {
  const out = [];
  for (let t = from * M; t <= to * M; t += 2000) { const text = check(msgs, t); if (text) out.push([Math.round(t / M), text]); }
  return out;
};

// one burst of messages: exactly two reminders, in the 25th and 29th minute
let out = run(createReminder(), [msg(0), msg(0.2), msg(0.5)], 0, 32);
assert.deepEqual(out.map((x) => x[0]), [25, 29]);
assert.equal(out[0][1], 'This chat will be cleared automatically in 5 mins');
assert.equal(out[1][1], 'This chat will be cleared automatically in 1 min');

// a long conversation: older messages first, no popup for every single message
out = run(createReminder(), [0, 1, 2, 3, 4, 12, 13, 14].map(msg), 0, 46);
assert.deepEqual(out.map((x) => x[0]), [25, 29, 37, 41]);
assert.ok(out[0][1].startsWith('Older messages') && out[2][1].startsWith('This chat'));

// opened late: says how long is really left; a second look does not repeat it
const late = createReminder();
assert.equal(late([msg(0)], 27.5 * M), 'This chat will be cleared automatically in 3 mins');
assert.equal(late([msg(0)], 27.6 * M), null);
assert.equal(createReminder()([msg(0)], 29.5 * M), 'This chat will be cleared automatically in 1 min');

// cleared chat: nothing left to warn about, and a new message starts afresh
const c = createReminder();
assert.ok(c([msg(0)], 25 * M));
assert.equal(c([], 26 * M), null);
assert.equal(c([msg(26)], 27 * M), null);
assert.ok(c([msg(26)], 51 * M));
console.log('ok  reminders 5 and 1 minutes before clearing, without repeats\n\nREMINDER TESTS PASSED');
