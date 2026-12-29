import { useState, useCallback, useEffect, useRef } from 'react';
import Games from './Games.jsx';
import Setup from './Setup.jsx';
import Home from './Home.jsx';
import { post, wakeServer } from './api.js';
import { verifyPin } from './pinhash.js';
import { joinedChats, load, ownedChats, save } from './storage.js';
import { useScreenGuard } from './useScreenGuard.js';
import { useInbox } from './useInbox.js';
import { deriveKey, decText } from './e2e.js';
import Icon from './Icon.jsx';
import { OnlineContext } from './OnlineContext.js';
import { SERVER } from './config.js';
import { getIdentity, resetIdentity } from './identity.js';
import { isNative, startWatcher, stopWatcher, wipeWatcher } from './watcher.js';
import { serial, beginAttempt, finishAttempt, silentWipe, flushQueue, readQueue } from './autowipe.js';

const WAIT_WINDOW = 30 * 60 * 1000;

export default function App() {
  const [profile, setProfile] = useState(load);
  const [unlocked, setUnlocked] = useState(false);
  const [pings, setPings] = useState({}); // time of the newest message from the friend, per chat
  const [inboxPreviews, setInboxPreviews] = useState({}); // decrypted latest-message previews, held in RAM only
  const owners = ownedChats(profile);
  const guests = joinedChats(profile);
  const ownerKey = owners.map((x) => `${x.code}:${x.secret}`).join('|');
  const guestKey = guests.map((x) => `${x.code}:${x.secret}`).join('|');
  useScreenGuard();
  const unlockedRef = useRef(false);
  const activeRoom = useRef(null); // which chat is open right now ('owner' | 'guest' | null)
  const talkAudio = useRef(null);
  useEffect(() => { unlockedRef.current = unlocked; }, [unlocked]);

  const update = useCallback((patch) => setProfile(save(patch)), []);

  // Light/dark theme: saved choice, else follow the phone's setting.
  const theme = profile.theme
    || (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const toggleTheme = useCallback(() => update({ theme: theme === 'dark' ? 'light' : 'dark' }), [theme, update]);

  // ---- secret "message waiting" signal ----
  // The inbox keeps listening (even before unlock). When a friend's message is newer than the last one
  // you opened, the front screen shows a green title. Content is never involved.
  // Only the title colour changes: no banner or any other notification.
  const applyInboxPreview = useCallback(async ({ role, time, type, payload, pub, id, delivered, read, mine = false }) => {
    if (!type) return;
    const textByType = { image: 'Photo', gif: 'GIF', video: 'Video', audio: 'Voice message', file: 'File' };
    let text = textByType[type] || 'Message';
    if (type === 'text' && payload && pub) {
      try {
        const [kind, code] = role.split(':');
        const rooms = kind === 'owner' ? ownedChats(load()) : joinedChats(load());
        const room = rooms.find((item) => item.code === code);
        const identity = await getIdentity();
        if (!room || !identity?.privJwk) return;
        text = await decText(await deriveKey(identity.privJwk, pub, room.code), payload);
      } catch { text = 'Message'; }
    }
    const item = { id: id || time, time: time || 0, text, mine: !!mine, delivered: !!delivered, read: !!read };
    setInboxPreviews((current) => {
      const old = current[role];
      if (old && ((old.time || 0) > item.time || (old.id === item.id && old.text === item.text && old.delivered === item.delivered && old.read === item.read))) return current;
      return { ...current, [role]: item };
    });
  }, []);
  const onPing = useCallback(({ role, time, ...message }) => {
    setPings((p) => ({ ...p, [role]: Math.max(p[role] || 0, time || Date.now()) }));
    return applyInboxPreview({ role, time, ...message, mine: false });
  }, [applyInboxPreview]);
  const onInboxPreview = useCallback((item) => applyInboxPreview(item), [applyInboxPreview]);
  const onReceipt = useCallback(({ role, ids, state }) => {
    setInboxPreviews((current) => {
      const item = current[role];
      if (!item || !ids?.includes(item.id)) return current;
      const read = state === 'read' || item.read;
      if (item.delivered && item.read === read) return current;
      return { ...current, [role]: { ...item, delivered: true, read } };
    });
  }, []);
  const onPreviewChange = useCallback((role, item) => {
    setInboxPreviews((current) => {
      const old = current[role];
      if (!item) { if (!old) return current; const next = { ...current }; delete next[role]; return next; }
      if (old && ((old.time || 0) > (item.time || 0) || (old.id === item.id && old.text === item.text && old.delivered === item.delivered && old.read === item.read))) return current;
      return { ...current, [role]: item };
    });
  }, []);
  const [friendStatus, setFriendStatus] = useState({}); // online + last-seen status for each chat
  const [chatOpen, setChatOpen] = useState(false); // the chat box itself is on screen (no Online button there)
  const onFriend = useCallback((role, onlineNow, lastSeen) => setFriendStatus((all) => {
    const old = all[role] || {};
    const next = { online: !!onlineNow, lastSeen: Number.isFinite(lastSeen) ? lastSeen : (old.lastSeen || 0) };
    if (old.online === next.online && old.lastSeen === next.lastSeen) return all;
    return { ...all, [role]: next };
  }), []);
  // The owner deleted the chat we had joined: forget it, so a new code can be entered.
  const onClosed = useCallback((code) => {
    const p = load();
    const rooms = joinedChats(p).filter((x) => x.code !== code);
    if (rooms.length !== joinedChats(p).length) update({ joinedChats: rooms, joined: null });
  }, [update]);
  const onTalk = useCallback(() => {
    if (isNative || load().notify === false) return; // Android's background service owns playback there.
    try {
      if (!talkAudio.current) talkAudio.current = new Audio(`${import.meta.env.BASE_URL}kucoo_sound.m4a`);
      talkAudio.current.currentTime = 0;
      talkAudio.current.play().catch(() => {}); // browser policy may require a previous tap in this tab
    } catch { /* audio is optional if this browser cannot play it */ }
  }, []);
  const onRemoteGameMode = useCallback(() => setUnlocked(false), []);
  useInbox(profile, !!profile.passHash, onPing, onFriend, onClosed, onTalk, onReceipt, onRemoteGameMode, onInboxPreview);

  // Android: keep the background watcher running so a generic game notification can appear while the app is closed.
  const notifyOn = profile.notify !== false;
  useEffect(() => {
    if (!profile.passHash || !notifyOn || !SERVER) { stopWatcher(); return; }
    let dead = false;
    (async () => {
      const id = await getIdentity();
      if (dead) return;
      const rooms = [];
      for (const room of ownedChats(profile)) rooms.push({ role: 'owner', code: room.code, secret: room.secret, pub: id?.pubJson });
      for (const room of joinedChats(profile)) rooms.push({ role: 'guest', code: room.code, secret: room.secret, pub: id?.pubJson });
      if (rooms.length) startWatcher({ server: SERVER, rooms });
      else stopWatcher(); // no chat yet: nothing to listen for
    })();
    return () => { dead = true; };
  }, [profile.passHash, notifyOn, ownerKey, guestKey]);
  const online = owners.some((room) => friendStatus[`owner:${room.code}`]?.online)
    || guests.some((room) => friendStatus[`guest:${room.code}`]?.online);
  useEffect(() => { if (!unlocked) setChatOpen(false); }, [unlocked]);
  // A new code / a different friend starts fresh.
  // The chat screen calls this when it shows the friend's newest message.
  const markSeen = useCallback((role, time) => {
    const seen = load().seen || {};
    if ((seen[role] || 0) >= time) return;
    setProfile(save({ seen: { ...seen, [role]: time } }));
  }, []);

  const waiting = (role, oldRole) => Date.now() - pings[role] < WAIT_WINDOW && pings[role] > (profile.seen?.[role] || (oldRole ? profile.seen?.[oldRole] : 0) || 0);
  const unreadChats = profile.notify === false ? 0 : owners.filter((room, i) => waiting(`owner:${room.code}`, i === 0 ? 'owner' : null)).length
    + guests.filter((room, i) => waiting(`guest:${room.code}`, i === 0 ? 'guest' : null)).length;
  const signal = unreadChats > 0;

  // Show unread chats in the browser tab without opening an OS notification or revealing message text.
  useEffect(() => {
    if (isNative) return undefined;
    document.title = unreadChats ? `(${unreadChats}) Gamaroon` : 'Gamaroon';
    return () => { document.title = 'Gamaroon'; };
  }, [unreadChats]);


  // Wake a sleeping host as soon as the app opens or comes back to the screen, so the first real request is not slow.
  useEffect(() => {
    wakeServer();
    const wake = () => { if (document.visibilityState !== 'hidden') wakeServer(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => { document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); };
  }, []);

  // Server deletions that are still waiting for the server's confirmation (after a silent auto-wipe) are retried
  // at start, when the network comes back and every minute. Nothing is shown to the user.
  useEffect(() => {
    const retry = () => { if (readQueue().length) flushQueue(post); };
    retry();
    const t = setInterval(retry, 60000);
    window.addEventListener('online', retry);
    return () => { clearInterval(t); window.removeEventListener('online', retry); };
  }, []);

  // Called by the hidden PIN pad (opened by holding a game title). Attempts run one at a time; 3 wrong in a row
  // trigger the silent auto-wipe (if it is switched on in Settings): no alert, then the app restarts at first-time setup.
  const onCode = useCallback((digits, opts) => serial(async () => {
    const p = load();
    if (opts?.bypass) { // only honoured when the passcode lock is switched off in Settings
      if (p.pinOn !== false) return 'wrong';
      setUnlocked(true); // opens straight away, no transition
      return 'unlock';
    }
    if (digits.length !== p.passLen && !opts?.explicit) return 'ignore';
    const tries = await beginAttempt(); // counted before the check, so it cannot be dodged
    const { ok, upgrade } = await verifyPin(p, digits);
    if (ok && upgrade) save({ passHash: upgrade }); // old weak hash -> strong hash
    const r = await finishAttempt(ok, tries);
    if (r === 'ok') {
      setUnlocked(true); // opens straight away, no transition
      return 'unlock';
    }
    if (r === 'wipe') {
      await silentWipe({ post, nativeWipe: wipeWatcher, resetIdentity });
      window.location.reload();
    }
    return 'wrong';
  }), []);

  let screen;
  if (!profile.passHash) screen = <Setup onDone={update} />;
  else if (!unlocked) {
    screen = (
      <div className="front">
        <Games onCode={onCode} passLen={profile.passLen} signal={signal} />
      </div>
    );
  } else {
    screen = (
      <div className="homein">
        <Home profile={profile} update={update} onLock={() => setUnlocked(false)} theme={theme} onTheme={toggleTheme}
          activeRoom={activeRoom} onSeen={markSeen} onClosed={onClosed} onView={(v) => setChatOpen(!!v)}
          inboxPreviews={inboxPreviews} onPreviewChange={onPreviewChange} friendStatus={friendStatus} />
      </div>
    );
  }

  return (
    <OnlineContext.Provider value={online}>
      {screen}
    </OnlineContext.Provider>
  );
}
