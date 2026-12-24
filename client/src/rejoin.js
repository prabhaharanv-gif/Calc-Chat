import { post } from './api.js';
import { joinedChats, load, ownedChats } from './storage.js';

// After a server restart the room (and the guest's place in it) is gone. The guest re-joins with the same code + secret.
// -> 'ok' joined again | 'wait' the owner has not re-opened the room yet (or no network): try again later
//    | 'full' somebody else took the place meanwhile | 'fail'
export async function rejoinGuest({ code, secret, pub }) {
  // Never re-join a chat this device has left or wiped meanwhile.
  const now = joinedChats().find((x) => x.code === code && x.secret === secret);
  if (!now) return 'fail';
  try {
    const r = await post('/api/join', { code, secret, pub });
    if (r.ok) return 'ok';
    if (r.status === 404 || r.status === 429) return 'wait';
    if (r.status === 409) return 'full';
    return 'fail';
  } catch { return 'wait'; }
}

// The owner registers the room again after a server restart. Only for the code this device still owns, so a deleted
// or wiped chat is never brought back. -> true when the server accepted it.
export async function rehostOwner({ code, secret, pub }) {
  const p = load();
  if (!ownedChats(p).some((x) => x.code === code && x.secret === secret)) return false;
  try { return (await post('/api/host', { code, secret, pub })).ok; } catch { return false; }
}
