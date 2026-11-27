import { SERVER } from './config.js';

// A request that gets no answer is given up after 12 s and tried once more (safe: every endpoint can be repeated).
export async function post(path, body, tries = 2) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 12000);
  try {
    const r = await fetch(SERVER + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: stop.signal,
    });
    let j = {};
    try { j = await r.json(); } catch { /* empty body */ }
    return { ok: r.ok, status: r.status, ...j };
  } catch (e) {
    if (tries > 1) return await post(path, body, tries - 1);
    throw e;
  } finally { clearTimeout(timer); }
}
