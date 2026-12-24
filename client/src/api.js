import { SERVER } from './config.js';

// One try gives up after 25 s. A hosting plan that puts idle apps to sleep needs 10-40 s to wake one up, and the proxy
// in front usually holds the request until the app is ready, so cutting it off earlier only makes things worse.
const TRY_MS = 25000;
// A proxy answers 502/503/504 while the app behind it is starting or restarting: that is "try again", not "no".
const RETRY_STATUS = [502, 503, 504];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// A request that fails (no answer, or the proxy says "not ready") is tried again up to `tries` times with a growing
// pause. Safe: every endpoint can be repeated. Resolves with the last answer; throws only if no try got any answer.
export async function post(path, body, tries = 3) {
  let res = null;
  let err = null;
  for (let i = 0; i < tries; i++) {
    if (i) await pause(1200 * i);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), TRY_MS);
    try {
      const r = await fetch(SERVER + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: stop.signal,
      });
      let j = {};
      try { j = await r.json(); } catch { /* empty body */ }
      res = { ok: r.ok, status: r.status, ...j };
      err = null;
      if (!RETRY_STATUS.includes(r.status)) return res;
    } catch (e) {
      err = e;
    } finally { clearTimeout(timer); }
  }
  if (err) throw err;
  return res;
}

// Wakes a sleeping host (free plans stop idle apps) so the first real request does not have to wait for it.
// Never fails and never shows anything: if the server is still asleep, the normal retries above take over.
let waking = null;
export function wakeServer() {
  if (waking) return waking;
  waking = (async () => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 45000);
    try { await fetch(`${SERVER}/healthz`, { cache: 'no-store', signal: stop.signal }); } catch { /* asleep or offline */ }
    clearTimeout(timer);
  })().finally(() => { waking = null; });
  return waking;
}
