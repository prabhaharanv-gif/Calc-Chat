import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { SERVER, SOCKET_OPTS } from './config.js';
import Icon from './Icon.jsx';
import { deriveKey, encryptBytes, decryptBytes, encText, decText, safetyNumber } from './e2e.js';
import { getIdentity } from './identity.js';
import { load, save } from './storage.js';
import { wakeServer } from './api.js';
import { rejoinGuest, rehostOwner } from './rejoin.js';
import { keepAlive } from './keepalive.js';
import { useBack } from './back.js';
import { typingSender } from './typing.js';
import { createReminder } from './reminder.js';
import EmojiPicker from './EmojiPicker.jsx';
import GifPicker, { trackGiphyAction } from './GifPicker.jsx';
import ImageViewer from './ImageViewer.jsx';

const MAX_FILE = 25 * 1024 * 1024;
const formatCallTime = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const LABELS = { image: 'Photo', gif: 'GIF', video: 'Video', audio: 'Voice message', file: 'File' };
const QICON = { image: 'image', gif: 'image', video: 'video', audio: 'mic', file: 'file' };
const preview = (m) => {
  if (!m) return 'Message deleted';
  if (m.failed) return 'Message';
  if (m.type === 'text') return m.text;
  if (m.type === 'file') return m.name || 'File';
  if (m.type === 'gif') return 'GIF';
  return LABELS[m.type] || 'Message';
};
// Sent (one tick) / Delivered (two ticks) / Read (two green ticks), shown on your own messages.
const tickState = (m) => (m.read ? 'read' : m.delivered ? 'delivered' : 'sent');
const TICK_LABEL = { sent: 'Sent', delivered: 'Delivered', read: 'Read' };
function Ticks({ state }) {
  return (
    <svg className={`ticks ${state}`} viewBox="0 0 26 24" width="20" height="17" role="img" aria-label={TICK_LABEL[state]}>
      <title>{TICK_LABEL[state]}</title>
      <path d="M2 13l5 5L17 7" />
      {state !== 'sent' && <path d="M7 13l5 5L22 7" />}
    </svg>
  );
}
const revoke = (list) => list.forEach((m) => m.url && URL.revokeObjectURL(m.url));

// Decrypt one message from the server. Media becomes a temporary in-memory blob URL.
async function open(m, key) {
  const { payload, data, meta, ...rest } = m;
  try {
    if (m.type === 'text') return { ...rest, text: await decText(key, payload) };
    if (m.type === 'gif') {
      const gif = JSON.parse(await decText(key, payload));
      const url = new URL(gif.url);
      if (url.protocol !== 'https:' || !(url.hostname === 'giphy.com' || url.hostname.endsWith('.giphy.com'))) throw new Error('bad_gif_url');
      return { ...rest, gifUrl: url.toString(), gifId: gif.id, gifAnalytics: gif.analytics };
    }
    const info = meta ? JSON.parse(await decText(key, meta)) : {};
    const bytes = await decryptBytes(key, data);
    return {
      ...rest,
      name: info.name,
      duration: info.duration,
      url: URL.createObjectURL(new Blob([bytes], { type: info.mime || 'application/octet-stream' })),
    };
  } catch {
    return { ...rest, failed: true, text: '' };
  }
}

export default function Chat({ role, code, secret, name, hidden = false, onBack, onLock, theme, onTheme, onSeen, onClosed, onPreview,
  otherChatNotice, onOpenOtherChat, onDismissOtherChat }) {
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('connecting');
  const [error, setError] = useState('');
  const [presence, setPresence] = useState({ owner: false, guest: false });
  const [ready, setReady] = useState(false); // shared encryption key established
  const [safety, setSafety] = useState('');
  const [peerNameE2E, setPeerNameE2E] = useState(''); // friend's name, decrypted on this device only
  const [verified, setVerified] = useState(false); // the two people compared the safety number
  const [keyChange, setKeyChange] = useState(false); // friend's key differs from the one we trusted before
  const [info, setInfo] = useState(false);
  const [recording, setRecording] = useState(false);
  const [menu, setMenu] = useState(null); // message whose action dropdown is open
  const [menuPos, setMenuPos] = useState(null); // bubble rectangle the dropdown hangs from
  const [picker, setPicker] = useState(null); // message being reacted to with any emoji
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const [pickedGif, setPickedGif] = useState(null);
  const giphyLoaded = useRef(new Set());
  const [zoom, setZoom] = useState(null); // photo shown full screen (in-memory URL)
  const [pickedMedia, setPickedMedia] = useState(null); // selected locally; sent only after the user taps Send
  const [call, setCall] = useState({ state: 'idle' });
  const [callElapsed, setCallElapsed] = useState(0);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [callMuted, setCallMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [headerMenu, setHeaderMenu] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [flash, setFlash] = useState(null);
  const [talkToast, setTalkToast] = useState('');
  const sock = useRef(null);
  const talkToastTimer = useRef(null);
  const callRef = useRef({ state: 'idle' });
  const rtcClientRef = useRef(null);
  const localTracksRef = useRef([]);
  const callTimer = useRef(null);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const setCallState = (next) => { callRef.current = next; setCall(next); };
  useEffect(() => {
    if (call.state !== 'active') { setCallElapsed(0); return; }
    const startedAt = Date.now();
    setCallElapsed(0);
    const interval = setInterval(() => setCallElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [call.state]);
  const finishCall = (notify = false) => {
    clearTimeout(callTimer.current);
    callTimer.current = null;
    if (notify && sock.current?.connected) sock.current.emit('call:end');
    const client = rtcClientRef.current;
    rtcClientRef.current = null;
    if (client) {
      client.removeAllListeners();
      client.leave().catch(() => {});
    }
    for (const track of localTracksRef.current) {
      try { track.stop(); track.close(); } catch { /* already released */ }
    }
    localTracksRef.current = [];
    setLocalStream(null);
    setRemoteStream(null);
    setCallMuted(false);
    setCameraOff(false);
    setCallState({ state: 'idle' });
  };
  const getAgoraToken = async () => {
    const response = await fetch(`${SERVER}/api/agora/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, secret }), cache: 'no-store',
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'agora_unavailable');
    return result;
  };
  const joinAgora = async (video) => {
    const { default: AgoraRTC } = await import('agora-rtc-sdk-ng');
    const auth = await getAgoraToken();
    const audioTrack = await AgoraRTC.createMicrophoneAudioTrack({
      encoderConfig: 'speech_standard', AEC: true, AGC: true, ANS: true,
    });
    let videoTrack = null;
    try {
      if (video) videoTrack = await AgoraRTC.createCameraVideoTrack();
      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
      rtcClientRef.current = client;
      client.on('user-published', async (user, mediaType) => {
        if (rtcClientRef.current !== client) return;
        try {
          await client.subscribe(user, mediaType);
          const track = mediaType === 'audio' ? user.audioTrack : user.videoTrack;
          if (mediaType === 'audio') track?.play();
          setRemoteStream((current) => ({ ...current, [mediaType]: track }));
          clearTimeout(callTimer.current);
          callTimer.current = null;
          setCallState({ ...callRef.current, state: 'active' });
        } catch {
          finishCall(true);
          setError('Could not receive the call media. Try again.');
        }
      });
      client.on('user-unpublished', (_user, mediaType) => {
        setRemoteStream((current) => current ? { ...current, [mediaType]: null } : current);
      });
      client.on('user-left', () => {
        if (rtcClientRef.current === client) finishCall(false);
      });
      localTracksRef.current = [audioTrack, ...(videoTrack ? [videoTrack] : [])];
      setLocalStream({ audio: audioTrack, video: videoTrack });
      await client.join(auth.appId, auth.channel, auth.token, auth.uid);
      await client.publish(localTracksRef.current);
    } catch (error) {
      audioTrack.stop(); audioTrack.close();
      if (videoTrack) { videoTrack.stop(); videoTrack.close(); }
      throw error;
    }
  };
  const startCall = async (video = false) => {
    if (!sock.current?.connected || callRef.current.state !== 'idle') return;
    try {
      setCallState({ state: 'outgoing', video });
      await joinAgora(video);
      sock.current.emit('call:offer', { video });
      callTimer.current = setTimeout(() => finishCall(true), 45000);
    } catch (e) {
      finishCall(false);
      alert(e.message === 'agora_not_configured'
        ? 'Agora server setup pending. Add the App Certificate as AGORA_APP_CERTIFICATE in Northflank.'
        : e?.name === 'NotAllowedError' ? 'Camera or microphone permission denied.'
          : 'Could not start the Agora call. Check internet and microphone/camera access.');
    }
  };
  const answerCall = async () => {
    const incoming = callRef.current;
    if (incoming.state !== 'incoming') return;
    try {
      setCallState({ state: 'connecting', video: incoming.video });
      await joinAgora(incoming.video);
      sock.current?.emit('call:answer', { accepted: true });
    } catch (e) {
      finishCall(true);
      alert(e.message === 'agora_not_configured'
        ? 'Agora server setup pending. Add the App Certificate as AGORA_APP_CERTIFICATE in Northflank.'
        : 'Could not answer the Agora call. Check internet and microphone/camera access.');
    }
  };
  const rejectCall = () => {
    sock.current?.emit('call:reject');
    finishCall(false);
  };
  const toggleCallMute = () => {
    const next = !callMuted;
    localStream?.audio?.setEnabled(!next).catch(() => {});
    setCallMuted(next);
  };
  const toggleCamera = () => {
    const next = !cameraOff;
    localStream?.video?.setEnabled(!next).catch(() => {});
    setCameraOff(next);
  };
  useEffect(() => {
    if (localVideoRef.current && localStream?.video) localStream.video.play(localVideoRef.current);
    if (remoteVideoRef.current && remoteStream?.video) remoteStream.video.play(remoteVideoRef.current);
  }, [localStream, remoteStream]);
  useEffect(() => () => {
    rtcClientRef.current?.leave().catch(() => {});
    localTracksRef.current.forEach((track) => { track.stop(); track.close(); });
  }, []);
  // A photo that expires or is deleted while open is closed (its temporary URL is gone).
  useEffect(() => { if (zoom && !msgs.some((m) => m.url === zoom || m.gifUrl === zoom)) setZoom(null); }, [msgs, zoom]);
  const [reminder, setReminder] = useState(''); // "will be cleared in ... min" popup
  const [remind] = useState(createReminder);
  const [peerTyping, setPeerTyping] = useState(false);
  const typingTimer = useRef(null);
  // The friend counts as typing until they say they stopped, a message arrives, or nothing is heard for a while.
  const showTyping = (on) => {
    clearTimeout(typingTimer.current);
    setPeerTyping(on);
    if (on) typingTimer.current = setTimeout(() => setPeerTyping(false), 5000);
  };
  const [typing] = useState(() => typingSender((on) => { if (sock.current?.connected) sock.current.volatile.emit('typing', on); }));
  // Typing stays on when the person switches to another window or app with unsent text (it ends by itself after 30 s).
  useEffect(() => () => { clearTimeout(typingTimer.current); typing.stop(); }, [typing]);
  const msgsRef = useRef([]);
  const recRef = useRef(null);
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const keyBox = useRef({ pub: null, key: null, waiters: [], pending: null, activate: null, lastPresence: null });
  const chain = useRef(Promise.resolve());
  const transfer = useRef({ history: false, uploads: 0 }); // large transfers in progress

  const setAll = (next) => { msgsRef.current = next; setMsgs(next); };

  useEffect(() => {
    if (!msgs.length) return;
    const latest = msgs.reduce((a, b) => (b.time || 0) >= (a.time || 0) ? b : a);
    const text = latest.failed ? 'Message' : latest.type === 'text' ? latest.text : LABELS[latest.type] || 'Message';
    onPreview?.({ id: latest.id || latest.clientId || latest.time, time: latest.time || 0, text, mine: latest.from === role, delivered: !!latest.delivered, read: !!latest.read });
  }, [msgs, role, onPreview]);

  useEffect(() => {
    let dead = false;
    let s = null;
    let alive = null;
    const box = keyBox.current;
    box.pub = null;
    box.key = null;
    box.waiters = [];
    chain.current = Promise.resolve();
    // Events are processed in order, even though decryption is asynchronous.
    const enqueue = (fn) => { chain.current = chain.current.then(fn).catch(() => {}); };
    const waitKey = async () => {
      while (!box.key) await new Promise((r) => box.waiters.push(r));
      return box.key;
    };

    (async () => {
      const id = await getIdentity();
      if (dead) return;
      if (!id) { setError('Secure chat needs HTTPS or the Android app.'); return; }
      const sendMeta = async () => {
        if (!box.key) return;
        try { s.emit('meta', await encText(box.key, name || '', { min: 64, max: 200 })); } catch { /* ignore */ }
      };
      // On every (re)connect the server is told which media this screen already holds, so it is not downloaded again.
      const auth = (send) => send({ code, secret, pub: id.pubJson, hidden, have: msgsRef.current.filter((m) => m.url).map((m) => m.id) });
      s = io(SERVER || undefined, { ...SOCKET_OPTS, auth });
      sock.current = s;
      alive = keepAlive(s, () => transfer.current.history || transfer.current.uploads > 0);

      let errs = 0; // failed connection attempts in a row
      s.on('connect', () => { errs = 0; transfer.current.history = true; setStatus('online'); setError(''); sendMeta(); }); // the server forgets our encrypted name when it restarts
      s.on('disconnect', () => { transfer.current = { history: false, uploads: 0 }; showTyping(false); setStatus('offline'); finishCall(false); });
      s.on('call:offer', (offer) => {
        if (offer?.from === role) return;
        if (callRef.current.state !== 'idle') { s.emit('call:reject'); return; }
        setCallState({ state: 'incoming', video: offer.video === true });
        callTimer.current = setTimeout(() => {
          if (callRef.current.state === 'incoming') { s.emit('call:reject'); finishCall(false); }
        }, 45000);
      });
      s.on('call:answer', (answer) => {
        if (answer?.from === role || answer?.accepted !== true) return;
        if (callRef.current.state !== 'active') setCallState({ ...callRef.current, state: 'connecting' });
      });
      s.on('call:reject', (packet) => {
        if (packet?.from !== role) { finishCall(false); setError('Call declined.'); }
      });
      s.on('call:end', (packet) => { if (packet?.from !== role) finishCall(false); });
      s.on('typing', (t) => { if (t?.from !== role) showTyping(t?.on === true); });
      s.on('connect_error', async (e) => {
        if (e.message === 'no_room' && role === 'owner' && await rehostOwner({ code, secret, pub: id.pubJson })) { alive.retry(300); return; }
        if (role === 'guest' && (e.message === 'no_room' || e.message === 'forbidden')) {
          // The server restarted and forgot the room: join again (same code + secret), or wait for the owner to re-open it.
          const r = await rejoinGuest({ code, secret, pub: id.pubJson });
          if (r === 'ok') { alive.retry(300); return; }
          if (r === 'wait') { setError('Reconnecting...'); setStatus('offline'); alive.retry(5000); return; }
        }
        if (e.message === 'no_room') setError('Chat not available yet. Ask the owner to open the app.');
        else if (e.message === 'forbidden') setError('You no longer have access to this chat.');
        else {
          // One or two failed tries are normal (network switch, sleeping host): only a lasting problem is worded as one.
          errs += 1;
          if (errs === 3) wakeServer();
          setError(errs < 3 ? 'Reconnecting...' : 'Cannot reach server. Retrying...');
        }
        setStatus('offline');
        if (!s.active && e.message !== 'forbidden') alive.retry(e.message === 'rate' ? 20000 : 5000);
      });

      s.on('history', (h) => {
        transfer.current.history = false;
        enqueue(async () => {
          const key = await waitKey();
          const held = new Map(msgsRef.current.map((m) => [m.id, m]));
          const out = [];
          for (const m of h) {
            if (!m.kept) { out.push(await open(m, key)); continue; }
            const old = held.get(m.id); // media we still have: keep it, take the newer reactions / receipts
            if (old) { const { kept, ...rest } = m; out.push({ ...old, ...rest }); }
          }
          const urls = new Set(out.map((m) => m.url));
          revoke(msgsRef.current.filter((m) => !urls.has(m.url)));
          setAll(out);
        });
      });
      s.on('message', (m) => enqueue(async () => {
        if (m.from !== role) showTyping(false);
        const o = await open(m, await waitKey());
        const pending = m.clientId && msgsRef.current.find((item) => item.clientId === m.clientId);
        if (pending) {
          if (o.url) URL.revokeObjectURL(o.url);
          setAll(msgsRef.current.map((item) => item.clientId === m.clientId
            ? { ...o, url: item.url, pending: false }
            : item));
        } else setAll([...msgsRef.current, o]);
      }));
      s.on('update', (u) => enqueue(async () => {
        const { payload, ...rest } = u;
        if (payload) {
          try { rest.text = await decText(await waitKey(), payload); } catch { rest.failed = true; }
        }
        setAll(msgsRef.current.map((m) => (m.id === rest.id ? { ...m, ...rest } : m)));
      }));
      s.on('receipt', ({ ids, state }) => enqueue(async () => {
        const hit = new Set(ids || []);
        setAll(msgsRef.current.map((m) => (hit.has(m.id) ? { ...m, delivered: true, read: state === 'read' ? true : m.read } : m)));
      }));
      s.on('deleted', ({ id: gone }) => enqueue(async () => {
        const m = msgsRef.current.find((x) => x.id === gone);
        if (m) revoke([m]);
        setAll(msgsRef.current.filter((x) => x.id !== gone));
        setReplyTo((r) => (r?.id === gone ? null : r));
        setEditing((e) => { if (e?.id === gone) { setText(''); return null; } return e; });
      }));
      s.on('cleared', () => enqueue(async () => {
        revoke(msgsRef.current);
        setAll([]);
        setReplyTo(null);
        setEditing(null);
        setMenu(null);
      }));
      s.on('closed', (d) => {
        if (!d?.silent && role === 'guest') alert('This chat was closed by the owner.');
        onBack();
        if (role === 'guest') onClosed?.(code);
      });

      // The friend's public key arrives here; combine it with ours to get the shared secret.
      // Trust on first use: the first safety number we see for this chat is remembered. If the friend's key later
      // changes, nothing is decrypted or sent until the user compares the new number and chooses to trust it.
      // Display names are sent encrypted ("meta"): the server only ever holds opaque bytes.
      const refreshPeerName = async () => {
        const p = box.lastPresence;
        const meta = p && (role === 'owner' ? p.guestMeta : p.ownerMeta);
        if (!meta || !box.key) return;
        try { setPeerNameE2E(String(await decText(box.key, meta)).slice(0, 24)); } catch { /* old key: wait for the new one */ }
      };
      const activate = async (peerPub, sn) => {
        const k = await deriveKey(id.privJwk, peerPub, code);
        if (box.pub !== peerPub) return;
        box.key = k;
        box.pending = null;
        setSafety(sn);
        const trust = load().trust || {};
        if (trust[code]?.safety !== sn) save({ trust: { ...trust, [code]: { safety: sn, verified: false } } });
        setVerified(!!load().trust?.[code]?.verified);
        setKeyChange(false);
        setReady(true);
        box.waiters.splice(0).forEach((r) => r());
        await sendMeta();
        await refreshPeerName();
      };
      box.activate = activate;
      s.on('presence', async (p) => {
        setPresence(p);
        box.lastPresence = p;
        const peerPub = (role === 'owner' ? p.guestPub : p.ownerPub) || null;
        if (peerPub === box.pub) { refreshPeerName(); return; }
        box.pub = peerPub;
        if (!peerPub) { box.key = null; box.pending = null; setReady(false); setSafety(''); setKeyChange(false); setPeerNameE2E(''); return; }
        try {
          const sn = await safetyNumber(id.pubJson, peerPub);
          if (box.pub !== peerPub) return;
          const known = load().trust?.[code];
          if (known && known.safety !== sn) {
            box.key = null; box.pending = { peerPub, sn };
            setReady(false); setSafety(sn); setVerified(false); setKeyChange(true);
            return;
          }
          await activate(peerPub, sn);
        } catch { setError("Your friend's encryption key is invalid."); }
      });
    })();

    // Local auto-delete when a message reaches its 30 minute limit.
    const timer = setInterval(() => {
      const now = Date.now();
      const keep = [];
      const drop = [];
      msgsRef.current.forEach((m) => (m.expiresAt > now ? keep : drop).push(m));
      if (drop.length) { revoke(drop); setAll(keep); }
    }, 10000);

    return () => {
      dead = true;
      clearInterval(timer);
      alive?.stop();
      finishCall(false);
      s?.disconnect();
      revoke(msgsRef.current);
      msgsRef.current = [];
      recRef.current?.stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, secret, role]);

  // Two reminders before messages reach their time limit; each stays for 2 seconds or until tapped.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'hidden') return; // keep it for when the screen is looked at again
      const text = remind(msgsRef.current);
      if (text) setReminder(text);
    };
    look();
    const t = setInterval(look, 2000);
    return () => clearInterval(t);
  }, [remind, msgs.length]);
  useEffect(() => {
    if (!reminder) return undefined;
    const t = setTimeout(() => setReminder(''), 2000);
    return () => clearTimeout(t);
  }, [reminder]);

  // Read receipts: tell the sender which of their messages this screen has shown. Not sent while the screen is
  // hidden, or when you chose to appear offline in this chat.
  const readSent = useRef(new Set());
  useEffect(() => {
    const send = () => {
      if (hidden || document.visibilityState !== 'visible' || !ready) return;
      const ids = msgs.filter((m) => m.from !== role && !m.read && !readSent.current.has(m.id)).map((m) => m.id);
      if (!ids.length) return;
      ids.forEach((id) => readSent.current.add(id));
      sock.current?.emit('read', { ids });
    };
    send();
    document.addEventListener('visibilitychange', send);
    return () => document.removeEventListener('visibilitychange', send);
  }, [msgs, role, hidden, ready]);

  // Everything from the friend that is on screen counts as read (turns the front-screen signal back off).
  useEffect(() => {
    let t = 0;
    for (const m of msgs) if (m.from !== role && m.time > t) t = m.time;
    if (t) onSeen?.(role, t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs, role]);

  const acceptKey = async () => {
    const pd = keyBox.current.pending;
    if (!pd) return;
    const trust = load().trust || {};
    save({ trust: { ...trust, [code]: { safety: pd.sn, verified: false } } });
    try { await keyBox.current.activate(pd.peerPub, pd.sn); } catch { setError("Your friend's encryption key is invalid."); }
  };
  const toggleVerified = () => {
    const trust = load().trust || {};
    if (!trust[code]) return;
    save({ trust: { ...trust, [code]: { ...trust[code], verified: !verified } } });
    setVerified(!verified);
  };

  const peerName = peerNameE2E || 'Friend';
  const peerOnline = role === 'owner' ? presence.guest : presence.owner;
  const typingNow = peerTyping && peerOnline && status === 'online';
  const sub = error || (status !== 'online' ? 'Connecting...' : typingNow ? 'typing...' : peerOnline ? 'Online' : 'Waiting for friend');
  // Bring the typing dots into view, but only for someone who is already at the bottom of the chat.
  useEffect(() => {
    const box = endRef.current?.parentElement;
    if (typingNow && box && box.scrollHeight - box.scrollTop - box.clientHeight < 140) endRef.current.scrollIntoView({ behavior: 'smooth' });
  }, [typingNow]);

  // Messages typed before the friend has joined wait here (in memory only, never saved). They are encrypted and
  // sent automatically as soon as the shared key exists.
  const [outbox, setOutbox] = useState([]);
  const outboxRef = useRef([]);
  const setBox = (next) => { outboxRef.current = next; setOutbox(next); };
  const queueItem = (item) => setBox([...outboxRef.current, { pid: `${Date.now()}-${Math.random()}`, ...item }]);

  // Jump straight to the latest message; history can arrive as a batch when reopening the chat.
  useEffect(() => { endRef.current?.scrollIntoView(); }, [msgs.length, outbox.length]);

  const transmitText = async (key, t, replyId) => {
    const payload = await encText(key, t);
    sock.current?.emit('message', { type: 'text', payload, replyTo: replyId });
  };
  const transmitGif = async (gif) => {
    const key = keyBox.current.key;
    if (!gif?.url) return;
    if (!key) { queueItem({ kind: 'gif', gif }); return; }
    const payload = await encText(key, JSON.stringify({ id: gif.id, url: gif.url, analytics: gif.analytics }));
    sock.current?.emit('message', { type: 'gif', payload }, (result) => {
      if (result?.ok) trackGiphyAction(gif.analytics?.onsent);
      else setError('Could not send this GIF. Check the connection and try again.');
    });
  };
  const transmitBlob = async (key, blob, type, extra, replyId, clientId) => {
    transfer.current.uploads++;
    try {
      const meta = await encText(key, JSON.stringify({ name: blob.name || '', mime: blob.type || '', ...extra }), { min: 256, max: 1900 });
      const data = await encryptBytes(key, await blob.arrayBuffer(), { min: 4096, max: 26214400 - 64 });
      return await new Promise((resolve) => {
        sock.current?.emit('message', { type, data, meta, replyTo: replyId, clientId }, (r) => {
          transfer.current.uploads = Math.max(0, transfer.current.uploads - 1);
          if (!r?.ok) {
            const failed = msgsRef.current.find((m) => m.clientId === clientId);
            if (failed) revoke([failed]);
            setAll(msgsRef.current.filter((m) => m.clientId !== clientId));
            alert(r?.error === 'size' ? 'Could not send: max file size is 25 MB.' : 'Could not send. Check the connection and try again.');
          }
          resolve();
        });
      });
    } catch (e) {
      transfer.current.uploads = Math.max(0, transfer.current.uploads - 1);
      const failed = clientId && msgsRef.current.find((m) => m.clientId === clientId);
      if (failed) { revoke([failed]); setAll(msgsRef.current.filter((m) => m.clientId !== clientId)); }
      throw e;
    }
  };

  // The friend joined (key ready): send everything that was waiting, in order.
  useEffect(() => {
    if (!ready || !outboxRef.current.length) return;
    const items = outboxRef.current;
    setBox([]);
    (async () => {
      const key = keyBox.current.key;
      if (!key) return;
      for (const it of items) {
        if (it.kind === 'text') await transmitText(key, it.text, it.replyId);
        else if (it.kind === 'gif') await transmitGif(it.gif);
        else await transmitBlob(key, it.blob, it.type, it.extra, it.replyId);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const sendText = async (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t && !pickedMedia && !pickedGif) return;
    typing.stop();
    const key = keyBox.current.key;
    if (pickedGif) {
      const selected = pickedGif;
      setPickedGif(null);
      await transmitGif(selected);
    }
    if (pickedMedia) {
      const selected = pickedMedia;
      setPickedMedia(null);
      await sendBlob(selected.blob, selected.type, selected.extra);
    }
    if (!t) { inputRef.current?.focus(); return; }
    if (editing) {
      if (!key) return;
      sock.current?.emit('edit', { id: editing.id, payload: await encText(key, t) });
      setEditing(null);
    } else {
      if (key) await transmitText(key, t, replyTo?.id);
      else queueItem({ kind: 'text', text: t, replyId: replyTo?.id });
      setReplyTo(null);
    }
    setText('');
    inputRef.current?.focus(); // keep the keyboard open for the next message
  };

  const sendBlob = async (blob, type, extra = {}) => {
    const key = keyBox.current.key;
    const rid = replyTo?.id;
    setReplyTo(null);
    if (!key) { queueItem({ kind: 'blob', blob, type, extra, replyId: rid }); return; }
    const clientId = crypto.randomUUID();
    const local = {
      id: `local-${clientId}`, clientId, from: role, type, time: Date.now(),
      name: blob.name || '', duration: extra.duration, url: URL.createObjectURL(blob), pending: true,
    };
    setAll([...msgsRef.current, local]);
    await transmitBlob(key, blob, type, extra, rid, clientId);
  };

  const onPick = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > MAX_FILE) return alert('Max file size is 25 MB.');
    // Some mobile pickers report GIFs as application/octet-stream or leave the MIME type blank.
    const gif = /\.gif$/i.test(f.name);
    const mime = gif ? 'image/gif' : f.type;
    const type = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video'
      : mime.startsWith('audio/') ? 'audio' : 'file';
    setPickedMedia({ blob: f, type, extra: gif ? { mime } : {} });
  };

  const onPickGif = (gif) => {
    if (!gif?.url) return;
    setPickedMedia(null);
    setPickedGif(gif);
    setGifOpen(false);
    inputRef.current?.focus();
  };

  const toggleRecord = async () => {
    if (recRef.current) { recRef.current.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      return alert('Voice messages need HTTPS or the Android app.');
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { autoGainControl: true, noiseSuppression: true, echoCancellation: true },
      });
      let recorderStream = stream;
      let audioContext = null;
      try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
          audioContext = new AudioContext();
          await audioContext.resume();
          const source = audioContext.createMediaStreamSource(stream);
          const compressor = audioContext.createDynamicsCompressor();
          compressor.threshold.value = -26;
          compressor.knee.value = 18;
          compressor.ratio.value = 4;
          compressor.attack.value = 0.01;
          compressor.release.value = 0.2;
          const gain = audioContext.createGain();
          gain.gain.value = 1.35;
          const destination = audioContext.createMediaStreamDestination();
          source.connect(compressor).connect(gain).connect(destination);
          recorderStream = destination.stream;
        }
      } catch {
        await audioContext?.close().catch(() => {});
        audioContext = null;
        recorderStream = stream;
      }
      const mr = new MediaRecorder(recorderStream);
      const chunks = [];
      const t0 = Date.now();
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        recorderStream.getTracks().forEach((t) => t.stop());
        audioContext?.close().catch(() => {});
        recRef.current = null;
        setRecording(false);
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        if (blob.size) sendBlob(blob, 'audio', { duration: Math.round((Date.now() - t0) / 1000) });
      };
      mr.start();
      recRef.current = mr;
      setRecording(true);
    } catch { alert('Microphone permission denied.'); }
  };

  const clearChat = () => {
    if (confirm('Clear this chat for both people?')) sock.current?.emit('clear');
  };
  const requestTalk = () => {
    const socket = sock.current;
    if (!socket?.connected) { setError('Connecting...'); return; }
    socket.timeout(5000).emit('talk', (err, result) => {
      if (err || !result?.ok) { setError('Could not send the talk notification. Try again.'); return; }
      setTalkToast('The Kucoo is calling now');
      clearTimeout(talkToastTimer.current);
      talkToastTimer.current = setTimeout(() => setTalkToast(''), 3000);
    });
  };
  const switchFriendToGameMode = () => {
    const socket = sock.current;
    setHeaderMenu(false);
    if (!socket?.connected) { setError('Connecting...'); return; }
    socket.timeout(5000).emit('game:mode', (err, result) => {
      if (err || !result?.ok) {
        setError(result?.error === 'offline' ? 'Your friend needs to open the app to switch to Game mode.' : 'Could not switch your friend to Game mode. Try again.');
        return;
      }
      setTalkToast(`${peerName}'s app switched to Game mode`);
      clearTimeout(talkToastTimer.current);
      talkToastTimer.current = setTimeout(() => setTalkToast(''), 3000);
    });
  };

  // ---- message actions ----
  const react = (id, emoji) => sock.current?.emit('react', { id, emoji });
  const closeMenu = () => setMenu(null);
  const doReact = (emoji) => { react(menu.id, emoji); closeMenu(); };
  const doReply = () => { setReplyTo(menu); setEditing(null); closeMenu(); inputRef.current?.focus(); };
  const doEdit = () => { setEditing(menu); setReplyTo(null); setText(menu.text); closeMenu(); inputRef.current?.focus(); };
  const doCopy = async () => {
    try { await navigator.clipboard.writeText(menu.text); } catch { /* clipboard blocked */ }
    closeMenu();
  };
  const doDelete = () => {
    const id = menu.id;
    closeMenu();
    if (confirm('Unsend this message for everyone?')) sock.current?.emit('delete', { id });
  };
  const cancelCtx = () => { setReplyTo(null); setEditing(null); setText(''); };

  const jump = (id) => {
    const el = document.getElementById(`m-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setFlash(id);
    setTimeout(() => setFlash(null), 1200);
  };

  const openMenu = (bubble, m) => {
    const r = bubble.getBoundingClientRect();
    setMenuPos({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    setMenu(m);
  };
  const onBubbleClick = (e, m) => {
    if (['AUDIO', 'VIDEO', 'A'].includes(e.target.tagName)) return;
    // Tap a photo: open it full screen with zoom. (Long-press the photo, or tap the rest of the bubble, for the menu.)
    if (e.target.tagName === 'IMG' && m.type === 'image' && m.url) { setZoom(m.url); return; }
    if (e.target.tagName === 'IMG' && m.type === 'gif' && m.gifUrl) {
      trackGiphyAction(m.gifAnalytics?.onclick);
      setZoom(m.gifUrl);
      return;
    }
    openMenu(e.currentTarget, m);
  };

  const groupReactions = (m) => {
    const groups = {};
    Object.entries(m.reactions || {}).forEach(([r, em]) => {
      if (!groups[em]) groups[em] = [];
      groups[em].push(r);
    });
    return Object.entries(groups);
  };

  // The text box grows with its lines (up to a limit set in the styles).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 82)}px`;
  }, [text]);
  // Phone keyboards: Enter starts a new line (the Send button sends). Computer keyboards: Enter sends, Shift+Enter
  // starts a new line.
  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  };

  const insertEmoji = (emoji) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? text.length;
    const end = input?.selectionEnd ?? start;
    const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
    setText(next);
    setEmojiOpen(false);
    if (!hidden && !editing) typing.input(next);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  useBack(() => {
    if (picker) setPicker(null);
    else if (emojiOpen) setEmojiOpen(false);
    else if (menu) setMenu(null);
    else if (headerMenu) setHeaderMenu(false);
    else if (info) setInfo(false);
    else if (callRef.current.state !== 'idle') finishCall(true);
    else onBack();
    return true;
  });

  const ctx = editing || replyTo;

  return (
    <div className="page chat">
      <header className={`bar chat-header ${headerMenu ? 'menu-open' : ''}`}>
        <button className="iconbtn" onClick={onBack} aria-label="Back"><Icon name="back" /></button>
        <div className="grow chat-header-title" onClick={() => setInfo(true)} style={{ cursor: 'pointer' }}>
          <div>{peerName}</div>
          <div className="muted small subline">
            {ready && !error && <span className={verified ? 'vf' : ''}><Icon name={verified ? 'shield' : 'lock'} size={11} /></span>}<span className="subtxt">{sub}</span>
          </div>
        </div>
        <div className="chat-header-actions">
          <button className="talk-btn" onClick={requestTalk} aria-label="Tell your friend you want to talk" title="Ask to talk">
            <Icon name="message" size={17} /><span>Talk</span>
          </button>
          <button className="iconbtn call-launch" onClick={() => startCall(false)} disabled={!ready || status !== 'online' || !peerOnline || call.state !== 'idle'} aria-label="Start voice call" title={peerOnline ? 'Voice call' : 'Friend must be in the chat to call'}><Icon name="phone" size={19} /></button>
          <button className="iconbtn call-launch" onClick={() => startCall(true)} disabled={!ready || status !== 'online' || !peerOnline || call.state !== 'idle'} aria-label="Start video call" title={peerOnline ? 'Video call' : 'Friend must be in the chat to call'}><Icon name="video" size={19} /></button>
          <button className="iconbtn" onClick={onTheme} aria-label="Switch theme"><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
          <button className="iconbtn" onClick={clearChat} aria-label="Clear chat for both"><Icon name="trash" /></button>
          <button className="iconbtn" onClick={onLock} aria-label="Lock"><Icon name="lock" /></button>
        </div>
        <button className="iconbtn chat-mobile-more" onClick={() => setHeaderMenu((open) => !open)} aria-label="More chat options" aria-expanded={headerMenu}>
          <Icon name="more" />
        </button>
        {headerMenu && <>
          <button className="chat-menu-backdrop" aria-label="Close menu" onClick={() => setHeaderMenu(false)} />
          <div className="chat-more-menu" role="menu">
            <button className="chat-menu-item" role="menuitem" onClick={() => { setHeaderMenu(false); requestTalk(); }}><Icon name="message" size={18} />Ask to talk</button>
            <button className="chat-menu-item" role="menuitem" disabled={!ready || status !== 'online' || !peerOnline || call.state !== 'idle'} onClick={() => { setHeaderMenu(false); startCall(false); }}><Icon name="phone" size={18} />Voice call</button>
            <button className="chat-menu-item" role="menuitem" disabled={!ready || status !== 'online' || !peerOnline || call.state !== 'idle'} onClick={() => { setHeaderMenu(false); startCall(true); }}><Icon name="video" size={18} />Video call</button>
            <button className="chat-menu-item" role="menuitem" disabled={status !== 'online'} onClick={switchFriendToGameMode}><Icon name="grid" size={18} />Switch friend to Game mode</button>
          </div>
        </>}
      </header>

      {otherChatNotice && (
        <div className="other-chat-notice" role="status">
          <button className="other-chat-notice-main" onClick={onOpenOtherChat}
            aria-label={`Open ${otherChatNotice.name}'s chat. New message`}>
            <span className="other-chat-notice-icon"><Icon name="bell" size={17} /></span>
            <span className="other-chat-notice-copy"><b>{otherChatNotice.name}</b><small>New message</small></span>
            <span className="other-chat-notice-open">Open</span>
          </button>
          <button className="other-chat-notice-dismiss" onClick={onDismissOtherChat} aria-label="Dismiss notification"><Icon name="x" size={15} /></button>
        </div>
      )}

      {talkToast && <div className="talk-toast" role="status">{talkToast}</div>}

      {reminder && msgs.length > 0 && (
        <div className="remindwrap">
          <button className="remind" role="status" onClick={() => setReminder('')}>
            <Icon name="clock" size={16} /><span>{reminder}</span><Icon name="x" size={14} />
          </button>
        </div>
      )}

      <div className="msgs">
        {keyChange && (
          <div className="keywarn" role="alert">
            <b>Safety number changed</b>
            <span>{peerName}&apos;s encryption key is different from before (new phone, reinstall or wipe), or someone may be
              listening in. Messages are paused. Compare the new number with {peerName} first.</span>
            <div className="row">
              <button onClick={() => setInfo(true)}>Compare</button>
              <button className="bad" onClick={acceptKey}>Trust new key</button>
            </div>
          </div>
        )}
        {msgs.map((m) => {
          const mine = m.from === role;
          const orig = m.replyTo ? msgs.find((x) => x.id === m.replyTo) : null;
          const timeEl = (
            <div className="time">
              {m.edited && <span>edited</span>}
              {new Date(m.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              {mine && <Ticks state={tickState(m)} />}
            </div>
          );
          const broken = <div className="txt muted"><i>Can&apos;t decrypt this message</i></div>;
          return (
            <div key={m.id} id={`m-${m.id}`} className={`bubble ${mine ? 'me' : ''} ${flash === m.id ? 'flash' : ''} ${groupReactions(m).length ? 'hasr' : ''}`}
              onClick={(e) => onBubbleClick(e, m)}>
              {m.replyTo && (
                <div className="quote" onClick={(e) => { e.stopPropagation(); jump(m.replyTo); }}>
                  <b>{orig ? (orig.from === role ? 'You' : peerName) : 'Message'}</b>
                  <span>
                    {orig && QICON[orig.type] && <Icon name={QICON[orig.type]} size={15} />}
                    {preview(orig)}
                  </span>
                </div>
              )}
              {m.type === 'text' && (
                <div className="line">
                  {m.failed ? broken : <div className="txt">{m.text}</div>}
                  {timeEl}
                </div>
              )}
              {m.type !== 'text' && (m.failed ? broken : (
                <>
                  {m.type === 'image' && (
                    <img src={m.url} alt="" draggable={false}
                      onContextMenu={(e) => { e.preventDefault(); openMenu(e.currentTarget.closest('.bubble'), m); }} />
                  )}
                  {m.type === 'gif' && (
                    <img className="gif-message" src={m.gifUrl} alt="GIF" draggable={false}
                      onLoad={() => { if (!giphyLoaded.current.has(m.id)) { giphyLoaded.current.add(m.id); trackGiphyAction(m.gifAnalytics?.onload); } }}
                      onContextMenu={(e) => { e.preventDefault(); openMenu(e.currentTarget.closest('.bubble'), m); }} />
                  )}
                  {m.type === 'video' && <video src={m.url} controls playsInline controlsList="nodownload" />}
                  {m.type === 'audio' && <audio src={m.url} controls controlsList="nodownload" />}
                  {m.type === 'file' && <a href={m.url} download={m.name || 'file'}>📎 {m.name || 'file'}</a>}
                </>
              ))}
              {groupReactions(m).length > 0 && (
                <div className="reacts">
                  {groupReactions(m).map(([em, roles]) => (
                    <button key={em} className={`rchip ${roles.includes(role) ? 'on' : ''}`}
                      onClick={(e) => { e.stopPropagation(); react(m.id, em); }}>
                      {em}{roles.length > 1 && <span>{roles.length}</span>}
                    </button>
                  ))}
                </div>
              )}
              {m.type !== 'text' && timeEl}
              {m.pending && <div className="time">Sending…</div>}
            </div>
          );
        })}
        {outbox.map((o) => (
          <div key={o.pid} className="bubble me pending">
            <div className="line">
              <div className="txt">
                {o.kind === 'text' ? o.text : o.type === 'image' ? 'Photo' : o.type === 'video' ? 'Video' : o.type === 'audio' ? 'Voice message' : (o.blob.name || 'File')}
              </div>
              <div className="time"><span className="waitmark"><Icon name="clock" size={11} />waiting for friend</span></div>
            </div>
          </div>
        ))}
        {typingNow && (
          <div className="bubble typing" role="status" aria-label={`${peerName} is typing`}><i /><i /><i /></div>
        )}
        <div ref={endRef} />
      </div>

      {ctx && (
        <div className="ctxbar">
          <div className="ctxbody">
            <div className="ctxlabel">
              {editing ? 'Editing message' : `Replying to ${replyTo.from === role ? 'yourself' : peerName}`}
            </div>
            <div className="ctxtext">{preview(ctx)}</div>
          </div>
          <button className="iconbtn small" onClick={cancelCtx} aria-label="Cancel"><Icon name="x" size={16} /></button>
        </div>
      )}

      {(pickedMedia || pickedGif) && (
        <div className="ctxbar">
          <div className="ctxbody">
            <div className="ctxlabel">Ready to send</div>
            <div className="ctxtext">{pickedGif ? 'GIF' : pickedMedia.blob.name || LABELS[pickedMedia.type] || 'File'}</div>
          </div>
          <button type="button" className="iconbtn small" onClick={() => { setPickedMedia(null); setPickedGif(null); }} aria-label="Remove selected media">
            <Icon name="x" size={16} />
          </button>
        </div>
      )}

      <form className="composer" onSubmit={sendText}>
        <textarea ref={inputRef} rows={1} value={text} onKeyDown={onKeyDown} onChange={(e) => { setText(e.target.value); if (!hidden && !editing) typing.input(e.target.value); }}
          disabled={recording}
          placeholder={recording ? '● Recording... tap mic to send' : 'Type a message'} />
        <div className="composer-tools" role="group" aria-label="Attachments and stickers">
          <label className="composer-tool" title="Photo, video or file" aria-label="Attach photo, video or file">
            <Icon name="clip" size={20} />
            <input type="file" accept="image/*,.gif,video/*,audio/*,*/*" onChange={onPick} hidden />
          </label>
          <button type="button" className="composer-tool" onMouseDown={(e) => e.preventDefault()} onClick={() => setEmojiOpen(true)} disabled={recording} aria-label="Choose emoji" title="Emoji">😊</button>
          <button type="button" className="composer-tool gif-trigger" onMouseDown={(e) => e.preventDefault()} onClick={() => setGifOpen(true)} disabled={recording} aria-label="Choose GIF" title="GIF">GIF</button>
        </div>
        {text.trim() || pickedMedia || pickedGif ? (
          // onMouseDown/onTouchStart keep the text box focused, so tapping Send does not close the keyboard
          <button className="send" onMouseDown={(e) => e.preventDefault()}>{editing ? 'Save' : 'Send'}</button>
        ) : (
          <button type="button" className={`icon mic ${recording ? 'rec' : ''}`} onClick={toggleRecord}><Icon name="mic" size={20} /></button>
        )}
      </form>

      {emojiOpen && <EmojiPicker current="" onClose={() => setEmojiOpen(false)} onPick={insertEmoji} />}
      {gifOpen && <GifPicker onClose={() => setGifOpen(false)} onPick={onPickGif} />}
      {zoom && <ImageViewer src={zoom} onClose={() => setZoom(null)} />}

      {call.state !== 'idle' && (
        <div className="call-screen" role="dialog" aria-modal="true" aria-label={`${call.video ? 'Video' : 'Voice'} call with ${peerName}`}>
          <div className="call-title"><b>{peerName}</b><span>{call.state === 'incoming' ? `Incoming ${call.video ? 'video' : 'voice'} call` : call.state === 'outgoing' ? 'Calling...' : call.state === 'active' ? `Connected · ${formatCallTime(callElapsed)}` : 'Connecting...'}</span></div>
          <div className={`call-stage ${call.video ? 'has-video' : ''}`}>
            {call.video && <div ref={remoteVideoRef} className="call-remote-video" />}
            {!call.video && <div className="call-avatar">{peerName.slice(0, 1).toUpperCase()}</div>}
            {call.video && localStream && <div ref={localVideoRef} className="call-local-video" />}
          </div>
          <div className="call-controls">
            {call.state === 'incoming' ? (
              <>
                <button className="call-control reject" onClick={rejectCall} aria-label="Reject call"><Icon name="phone" size={21} /></button>
                <button className="call-control accept" onClick={answerCall} aria-label="Answer call"><Icon name={call.video ? 'video' : 'phone'} size={21} /></button>
              </>
            ) : (
              <>
                <button className={`call-control ${callMuted ? 'toggled' : ''}`} onClick={toggleCallMute} aria-label={callMuted ? 'Unmute microphone' : 'Mute microphone'}><Icon name="mic" size={21} /></button>
                {call.video && <button className={`call-control ${cameraOff ? 'toggled' : ''}`} onClick={toggleCamera} aria-label={cameraOff ? 'Turn camera on' : 'Turn camera off'}><Icon name="video" size={21} /></button>}
                <button className="call-control reject" onClick={() => finishCall(true)} aria-label="End call"><Icon name="phone" size={21} /></button>
              </>
            )}
          </div>
        </div>
      )}

      {info && (
        <div className="popwrap" onClick={() => setInfo(false)}>
          <div className="pop infopop" onClick={(e) => e.stopPropagation()}>
            <div className="infohead"><Icon name="shield" size={18} />End-to-end encrypted</div>
            {ready || keyChange ? (
              <>
                <p>Only you and {peerName} can read these messages. Not even the server can.</p>
                <div className="muted small">Safety number</div>
                <div className="safety">{safety}</div>
                <p className="muted small">Compare this number with your friend (call or in person). If it matches, nobody is listening in.</p>
                {ready && (
                  <button className={`verifybtn ${verified ? 'on' : ''}`} onClick={toggleVerified}>
                    <Icon name="shield" size={15} />{verified ? 'Verified (tap to undo)' : 'Mark as verified'}
                  </button>
                )}
              </>
            ) : (
              <p>Encryption starts as soon as your friend joins.</p>
            )}
          </div>
        </div>
      )}

      {menu && menuPos && (() => {
        const isMine = menu.from === role;
        const canText = menu.type === 'text' && !menu.failed;
        const rows = 1 + (canText ? 1 : 0) + (isMine && canText ? 1 : 0) + (isMine ? 1 : 0);
        const W = 262;
        const H = 56 + rows * 38;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const left = Math.max(8, Math.min(isMine ? menuPos.right - W : menuPos.left, vw - W - 8));
        let top = menuPos.bottom + 6;
        if (top + H > vh - 8) {
          top = menuPos.top - H - 6;
          if (top < 8) top = Math.max(8, vh - H - 8);
        }
        return (
          <div className="popwrap" onClick={closeMenu}>
            <div className="pop" style={{ left, top, width: W }} onClick={(e) => e.stopPropagation()}>
              <div className="reactrow">
                {REACTIONS.map((em) => (
                  <button key={em} className={`rbtn ${menu.reactions?.[role] === em ? 'on' : ''}`} onClick={() => doReact(em)}>{em}</button>
                ))}
                <button className="rbtn more" aria-label="More emojis" onClick={() => { setPicker(menu); closeMenu(); }}>+</button>
              </div>
              <button className="act" onClick={doReply}><Icon name="reply" size={17} />Reply</button>
              {canText && <button className="act" onClick={doCopy}><Icon name="copy" size={17} />Copy</button>}
              {isMine && canText && <button className="act" onClick={doEdit}><Icon name="edit" size={17} />Edit</button>}
              {isMine && <button className="act bad" onClick={doDelete}><Icon name="trash" size={17} />Unsend</button>}
            </div>
          </div>
        );
      })()}

      {picker && (
        <EmojiPicker current={msgs.find((x) => x.id === picker.id)?.reactions?.[role]} onClose={() => setPicker(null)}
          onPick={(em) => { react(picker.id, em); setPicker(null); }} />
      )}
    </div>
  );
}
