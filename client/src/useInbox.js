import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { SERVER, SOCKET_OPTS } from './config.js';
import { getIdentity } from './identity.js';
import { rejoinGuest, rehostOwner } from './rejoin.js';
import { keepAlive } from './keepalive.js';

// Keeps one light "inbox" connection per chat room (own code + joined code) while the app is open,
// even when it is locked. The server sends only a tiny ping ("someone sent a message"), never content.
export function useInbox(profile, armed, onPing, onFriend, onClosed) {
  const cb = useRef(onPing);
  cb.current = onPing;
  const fcb = useRef(onFriend);
  fcb.current = onFriend;
  const ccb = useRef(onClosed);
  ccb.current = onClosed;
  const joinedCode = profile.joined?.code;
  const joinedSecret = profile.joined?.secret;

  useEffect(() => {
    if (!armed) return undefined;
    let dead = false;
    const sockets = [];
    const keepers = [];
    (async () => {
      const id = await getIdentity();
      if (dead) return;
      const rooms = [];
      if (profile.ownCode) rooms.push({ role: 'owner', code: profile.ownCode, secret: profile.ownSecret });
      if (joinedCode) rooms.push({ role: 'guest', code: joinedCode, secret: joinedSecret });
      for (const r of rooms) {
        const s = io(SERVER || undefined, {
          ...SOCKET_OPTS,
          auth: { code: r.code, secret: r.secret, pub: id?.pubJson, inbox: true },
        });
        const alive = keepAlive(s);
        keepers.push(alive);
        s.on('ping', (p) => {
          if (p?.from !== r.role) cb.current({ role: r.role, name: p?.name, time: p?.time, replay: p?.replay === true });
        });
        // Is the friend inside this chat right now? (owner room -> the guest, joined room -> the owner)
        s.on('presence', (p) => fcb.current?.(r.role, !!(r.role === 'owner' ? p?.guest : p?.owner)));
        s.on('disconnect', () => fcb.current?.(r.role, false));
        s.on('closed', () => { if (r.role === 'guest') ccb.current?.(r.code); }); // the owner deleted the chat
        s.on('connect_error', async (e) => {
          if (e.message === 'no_room' && r.role === 'owner') {
            alive.retry((await rehostOwner({ code: r.code, secret: r.secret, pub: id?.pubJson })) ? 500 : 5000);
          } else if (r.role === 'guest' && (e.message === 'no_room' || e.message === 'forbidden')) {
            // server restarted: join again with the same code + secret (or wait until the owner re-opens the room)
            const j = await rejoinGuest({ code: r.code, secret: r.secret, pub: id?.pubJson });
            if (j === 'ok') alive.retry(500);
            else if (j === 'wait') alive.retry(5000);
          } else if (!s.active) alive.retry(e.message === 'rate' ? 20000 : 5000);
        });
        sockets.push(s);
      }
    })();
    return () => { dead = true; keepers.forEach((k) => k.stop()); sockets.forEach((s) => s.disconnect()); };
  }, [armed, profile.ownCode, profile.ownSecret, joinedCode, joinedSecret]);
}
