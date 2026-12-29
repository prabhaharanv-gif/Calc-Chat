import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { SERVER, SOCKET_OPTS } from './config.js';
import { getIdentity } from './identity.js';
import { rejoinGuest, rehostOwner } from './rejoin.js';
import { keepAlive } from './keepalive.js';
import { joinedChats, ownedChats } from './storage.js';

// Keeps one light "inbox" connection per chat room (own code + joined code) while the app is open,
// even when it is locked. Message previews arrive as ciphertext and are decrypted on this device.
export function useInbox(profile, armed, onPing, onFriend, onClosed, onTalk, onReceipt, onRemoteGameMode, onPreview) {
  const cb = useRef(onPing);
  cb.current = onPing;
  const fcb = useRef(onFriend);
  fcb.current = onFriend;
  const ccb = useRef(onClosed);
  ccb.current = onClosed;
  const tcb = useRef(onTalk);
  tcb.current = onTalk;
  const rcb = useRef(onReceipt);
  rcb.current = onReceipt;
  const gcb = useRef(onRemoteGameMode);
  gcb.current = onRemoteGameMode;
  const pcb = useRef(onPreview);
  pcb.current = onPreview;
  const guests = joinedChats(profile);
  const owners = ownedChats(profile);
  const guestKey = guests.map((x) => `${x.code}:${x.secret}`).join('|');
  const ownerKey = owners.map((x) => `${x.code}:${x.secret}`).join('|');

  useEffect(() => {
    if (!armed) return undefined;
    let dead = false;
    const sockets = [];
    const keepers = [];
    (async () => {
      const id = await getIdentity();
      if (dead) return;
      const rooms = [];
      for (const room of owners) rooms.push({ role: 'owner', key: `owner:${room.code}`, code: room.code, secret: room.secret });
      for (const room of guests) rooms.push({ role: 'guest', key: `guest:${room.code}`, code: room.code, secret: room.secret });
      for (const r of rooms) {
        const s = io(SERVER || undefined, {
          ...SOCKET_OPTS,
          auth: { code: r.code, secret: r.secret, pub: id?.pubJson, inbox: true },
        });
        const alive = keepAlive(s);
        keepers.push(alive);
        s.on('ping', (p) => { if (p?.from !== r.role) cb.current({ ...p, role: r.key }); });
        s.on('inbox-preview', (p) => pcb.current?.({ ...p, role: r.key, mine: p?.from === r.role }));
        s.on('receipt', (p) => rcb.current?.({ ...p, role: r.key }));
        // Is the friend in this chat, and when were they last seen here?
        s.on('presence', (p) => {
          const peer = r.role === 'owner' ? 'guest' : 'owner';
          fcb.current?.(r.key, !!p?.[peer], p?.[`${peer}LastSeen`]);
        });
        s.on('disconnect', () => fcb.current?.(r.key, false));
        s.on('closed', () => { if (r.role === 'guest') ccb.current?.(r.code); }); // the owner deleted the chat
        s.on('talk', (p) => { if (p?.from !== r.role) tcb.current?.({ role: r.key, time: p?.time }); });
        s.on('game:mode', (p) => { if (p?.from !== r.role) gcb.current?.(r.key); });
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
  }, [armed, ownerKey, guestKey]);
}
