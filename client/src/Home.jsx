import { useCallback, useEffect, useRef, useState } from 'react';
import Chat from './Chat.jsx';
import Icon from './Icon.jsx';
import JoinCard from './JoinCard.jsx';
import ChangeCode from './ChangeCode.jsx';
import { post } from './api.js';
import { queueTargets, flushQueue } from './autowipe.js';
import { useBack } from './back.js';
import { joinedChats, newChat, ownedChats, randomSecret, load } from './storage.js';
import { getIdentity } from './identity.js';
import { isNative, getSecure, setSecure } from './watcher.js';

const JOIN_ERRORS = {
  not_found: 'Code not found. Ask your friend to open the app once, then try again.',
  full: 'That chat already has two people.',
  own_code: 'That is your own code. Share it with a friend instead.',
  rate: 'Too many tries. Wait a minute.',
  bad_code: 'Code looks wrong (8 letters/numbers).',
};

const PRIVACY = [
  ['lock', 'End-to-end encrypted'],
  ['clock', 'Messages vanish after 30 minutes'],
  ['shield', 'Nothing is ever saved'],
  ['eyeoff', 'No account, no phone number'],
];

// 8-character code shown as two groups of four tiles.
function Tiles({ code, small }) {
  return (
    <div className={`hm-tiles ${small ? 'small' : ''}`}>
      {[0, 4].map((s) => (
        <div className="hm-tg" key={s}>
          {code.slice(s, s + 4).split('').map((c, i) => <span key={i} className="hm-tile">{c}</span>)}
        </div>
      ))}
    </div>
  );
}

function lastSeenLabel(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Last seen unavailable';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'Last seen unavailable';
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const value = sameDay
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `Last seen ${value}`;
}

export default function Home({ profile, update, onLock, theme, onTheme, activeRoom, onSeen, onView, onClosed, inboxPreviews, onPreviewChange, friendStatus }) {
  const [view, setView] = useState(null); // null | 'owner' | 'guest'
  const [tab, setTab] = useState(profile.name ? 'chat' : 'settings');
  const [joinInput, setJoinInput] = useState('');
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(!profile.name); // ask for a name if none is set yet
  const [nameDraft, setNameDraft] = useState(profile.name || '');
  const guests = joinedChats(profile);
  const owners = ownedChats(profile);
  const currentOwn = owners[owners.length - 1];
  const ownerKey = owners.map((x) => `${x.code}:${x.secret}`).join('|');
  const timer = useRef(null);
  const [renaming, setRenaming] = useState(null); // chat key while a chat name is being edited
  const [renameDraft, setRenameDraft] = useState('');
  const [chatMenu, setChatMenu] = useState(null);
  const [lastPreviews, setLastPreviews] = useState({});
  const [otherChatNotice, setOtherChatNotice] = useState(null);
  const previousInbox = useRef(null);
  const updatePreview = useCallback((key, item) => {
    setLastPreviews((current) => {
      const before = current[key];
      if (item && before && (before.time || 0) > (item.time || 0)) return current;
      if (before && item && before.id === item.id && before.text === item.text && before.delivered === item.delivered && before.read === item.read) return current;
      if (!item && !before) return current;
      if (!item) { const next = { ...current }; delete next[key]; return next; }
      return { ...current, [key]: item };
    });
    onPreviewChange?.(key, item);
  }, [onPreviewChange]);
  useEffect(() => {
    for (const [key, item] of Object.entries(inboxPreviews || {})) updatePreview(key, item);
  }, [inboxPreviews, updatePreview]);
  useEffect(() => {
    const current = inboxPreviews || {};
    const previous = previousInbox.current;
    if (previous && view) {
      let newest = null;
      for (const [key, item] of Object.entries(current)) {
        if (key === view || item?.mine || !item?.id || previous[key]?.id === item.id) continue;
        if (!newest || (item.time || 0) > (newest.time || 0)) newest = { key, id: item.id, text: item.text, time: item.time };
      }
      if (newest) setOtherChatNotice(newest);
    }
    previousInbox.current = current;
  }, [inboxPreviews, view]);
  useEffect(() => {
    if (otherChatNotice?.key === view) setOtherChatNotice(null);
  }, [otherChatNotice, view]);
  const chatName = (key) => profile.chatNames?.[key]
    || (key === `owner:${owners[0]?.code}` ? profile.chatNames?.owner : '')
    || (key === `guest:${guests[0]?.code}` ? profile.chatNames?.guest : '')
    || (key.startsWith('owner:') ? 'My chat' : "Friend's chat");
  const startRename = (key) => { setRenameDraft(chatName(key)); setRenaming(key); };
  const saveRename = (e) => {
    e.preventDefault();
    const n = renameDraft.trim().slice(0, 24);
    update({ chatNames: { ...(profile.chatNames || {}), [renaming]: n } }); // empty = back to the default name
    setRenaming(null);
  };
  const [ask, setAsk] = useState(null); // in-app confirm dialog (native confirm() is blocked in some app webviews)
  const [showCode, setShowCode] = useState(false); // window with my chat code, opened by "Create a chat"
  const [changeCode, setChangeCode] = useState(false); // Settings > Change passcode window

  const flash = useCallback((text, err = false) => {
    clearTimeout(timer.current);
    setToast({ text, err });
    timer.current = setTimeout(() => setToast(null), 2400);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Tell the app which chat is open (so it does not notify about it), and open one when a banner is tapped.
  useEffect(() => {
    if (activeRoom) activeRoom.current = view;
    return () => { if (activeRoom) activeRoom.current = null; };
  }, [view, activeRoom]);
  useEffect(() => { onView?.(view); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  const autoWipe = profile.autoWipe !== false;
  const toggleAutoWipe = () => {
    if (autoWipe) { update({ autoWipe: false, fails: 0 }); return; }
    setAsk({
      text: 'Silent Auto-Wipe can permanently delete your private chats. After 3 wrong PIN attempts in a row, all chat data on this device is erased and the chat is deleted on the server. This may also remove the conversation for your friend. It happens without any warning.',
      yes: 'Turn on',
      run: () => update({ autoWipe: true, fails: 0 }),
    });
  };
  const hold = profile.holdMs === 0 ? 0 : profile.holdMs || 2000;
  const [shotsBlocked, setShotsBlocked] = useState(true); // Android: screenshots / recent-apps preview blocked
  useEffect(() => { if (isNative) getSecure().then(setShotsBlocked); }, []);
  const toggleShots = () => { const next = !shotsBlocked; setShotsBlocked(next); setSecure(next); };
  const pinOn = profile.pinOn !== false;
  const togglePin = () => {
    if (!pinOn) { update({ pinOn: true }); return; }
    setAsk({
      text: 'Turn the passcode off? Anyone who holds a game title for a moment will open your chats without a code. Silent Auto-Wipe cannot protect you while it is off.',
      yes: 'Turn off',
      run: () => update({ pinOn: false, fails: 0 }),
    });
  };
  const signalOn = profile.notify !== false;
  const toggleSignal = () => update({ notify: !signalOn });

  // The joined chat vanished (the owner deleted it): do not keep pointing at it.
  useEffect(() => {
    if (typeof view === 'string' && view.startsWith('guest:') && !guests.some((x) => `guest:${x.code}` === view)) setView(null);
  }, [view, guests]);

  useBack(() => {
    if (view) return false; // the open chat handles it
    if (changeCode) setChangeCode(false);
    else if (ask) setAsk(null);
    else if (showCode) setShowCode(false);
    else if (tab !== 'chat') setTab('chat');
    else return false;
    return true;
  });

  // Registers my chat on the server (and again after every server restart). A slow or sleeping server is nothing the
  // person has to see: it is retried quietly with growing pauses, and only a lasting failure shows a message.
  useEffect(() => {
    if (!owners.length) return undefined; // no chat created yet
    let dead = false;
    let running = false;
    let timer = null;
    let fails = 0;
    const run = async () => {
      if (dead || running) return;
      running = true;
      clearTimeout(timer);
      try {
        const id = await getIdentity();
        for (const room of owners) {
          const r = await post('/api/host', { code: room.code, secret: room.secret, pub: id?.pubJson });
          if (dead) return;
          if (!r.ok && r.status !== 400 && r.status !== 403) throw new Error(String(r.status));
        }
        fails = 0;
      } catch {
        if (dead) return;
        fails += 1;
        if (fails === 3) flash('Server is not responding. Still trying...', true);
        timer = setTimeout(run, Math.min(60000, 3000 * 2 ** (fails - 1)));
      } finally { running = false; }
    };
    const again = () => { if (fails > 0 && document.visibilityState !== 'hidden') { fails = 0; run(); } };
    run();
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      dead = true;
      clearTimeout(timer);
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [ownerKey, flash]);

  const saveName = (e) => {
    e.preventDefault();
    const n = nameDraft.trim().slice(0, 24);
    if (!n) return;
    update({ name: n });
    setEditing(false);
    if (!profile.name) setTab('chat');
  };

  const copy = async () => {
    if (!currentOwn) return;
    try {
      await navigator.clipboard.writeText(currentOwn.code);
      setShowCode(false); // copied: the code window has done its job
      flash('Code copied');
    } catch { flash('Copy blocked by the browser', true); } // stays open, so the code can still be read
  };
  const share = () => currentOwn && navigator.share?.({ text: `Join my private chat. Code: ${currentOwn.code}` }).catch(() => {});

  const addOwned = (room) => update({ ownedChats: [...owners, room], ownCode: room.code, ownSecret: room.secret });
  const addNewOwned = () => {
    const room = newChat();
    addOwned({ code: room.ownCode, secret: room.ownSecret });
  };

  // Show the newest code, creating the first one if needed.
  const [fresh, setFresh] = useState(false); // this window shows a chat that was only just created
  const create = () => {
    if (!currentOwn) { addNewOwned(); setFresh(true); }
    else setFresh(false);
    setShowCode(true);
  };
  const newCode = () => setAsk({ text: 'Create another chat code? Your existing codes will stay active.', yes: 'Create code', run: () => {
    addNewOwned();
    setFresh(true);
    setShowCode(true);
    flash('New code created');
  } });
  const deleteOwn = (code) => {
    const left = owners.find((x) => x.code === code);
    if (!left) return;
    setAsk({ text: 'Delete this chat? Its messages will be deleted.', yes: 'Delete', run: async () => {
      const next = owners.filter((x) => x.code !== code);
      const latest = next[next.length - 1];
      update({ ownedChats: next, ownCode: latest?.code, ownSecret: latest?.secret });
      if (currentOwn?.code === code) setShowCode(false);
      flash('Chat deleted');
      let done = false;
      try { done = (await post('/api/close', left)).ok; } catch { /* offline */ }
      if (!done) { queueTargets([left]); flushQueue(post); }
    } });
  };
  const chatRows = [
    ...owners.filter((room) => !(showCode && fresh && room.code === currentOwn?.code))
      .map((room) => ({ key: `owner:${room.code}`, role: 'owner', code: room.code, act: () => deleteOwn(room.code), label: 'Delete' })),
    ...guests.map((room) => ({ key: `guest:${room.code}`, role: 'guest', code: room.code, act: () => leave(room.code), label: 'Leave' })),
  ];

  const join = async (e) => {
    e.preventDefault();
    const code = joinInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 8) return flash(JOIN_ERRORS.bad_code, true);
    setBusy(true);
    try {
      // The same secret is used again for the same code: if an earlier try reached the server but the answer was lost,
      // a new secret would be refused with "already has two people".
      const prev = load().pendingJoin;
      const secret = prev?.code === code ? prev.secret : randomSecret();
      update({ pendingJoin: { code, secret } });
      const id = await getIdentity();
      const r = await post('/api/join', { code, secret, pub: id?.pubJson });
      if (r.ok) {
        update({ joinedChats: [...guests.filter((x) => x.code !== code), { code, secret }], joined: null, pendingJoin: null });
        setJoinInput('');
        setView(`guest:${code}`);
      } else flash(JOIN_ERRORS[r.error] || 'Could not join.', true);
    } catch { flash('Cannot reach server. Check your internet and try again.', true); }
    setBusy(false);
  };

  const leave = (code) => {
    const left = guests.find((x) => x.code === code);
    if (!left) return;
    setAsk({ text: 'Leave this chat? Its messages will be deleted.', yes: 'Leave', run: () => doLeave(left) });
  };
  const doLeave = async (left) => {
    update({ joinedChats: guests.filter((x) => x.code !== left.code), joined: null }); // remove only this chat
    let done = false;
    try { done = (await post('/api/close', left)).ok; } catch { /* offline */ }
    // Not confirmed: keep trying later, otherwise our place stays taken and nobody can join with that code again.
    if (!done) { queueTargets([left]); flushQueue(post); }
  };

  const activeOwner = owners.find((x) => `owner:${x.code}` === view);
  if (activeOwner) {
    const key = `owner:${activeOwner.code}`;
    const oldHidden = key === `owner:${owners[0]?.code}` ? profile.hide?.owner : false;
    const notice = otherChatNotice?.key !== key ? otherChatNotice : null;
    return <Chat key={key} role="owner" code={activeOwner.code} secret={activeOwner.secret} name={profile.name}
      hidden={!!(profile.hide?.[key] ?? oldHidden)} onBack={() => setView(null)} onLock={onLock} theme={theme} onTheme={onTheme}
      onSeen={(role, time) => onSeen?.(key, time)} onPreview={(item) => updatePreview(key, item)}
      otherChatNotice={notice ? { ...notice, name: chatName(notice.key) } : null}
      onOpenOtherChat={() => { const next = otherChatNotice?.key; setOtherChatNotice(null); if (next) setView(next); }}
      onDismissOtherChat={() => setOtherChatNotice(null)} />;
  }
  const activeGuest = guests.find((x) => `guest:${x.code}` === view);
  if (activeGuest) {
    const key = `guest:${activeGuest.code}`;
    const notice = otherChatNotice?.key !== key ? otherChatNotice : null;
    return <Chat key={key} role="guest" code={activeGuest.code} secret={activeGuest.secret}
      name={profile.name} hidden={!!profile.hide?.[key]} onBack={() => setView(null)} onLock={onLock} theme={theme} onTheme={onTheme}
      onSeen={(role, time) => onSeen?.(key, time)} onClosed={onClosed} onPreview={(item) => updatePreview(key, item)}
      otherChatNotice={notice ? { ...notice, name: chatName(notice.key) } : null}
      onOpenOtherChat={() => { const next = otherChatNotice?.key; setOtherChatNotice(null); if (next) setView(next); }}
      onDismissOtherChat={() => setOtherChatNotice(null)} />;
  }

  return (
    <div className="page hm">
      <div className="hm-blob b1" />
      <div className="hm-blob b2" />

      <header className="hm-head">
        {tab === 'chat' ? (
          <div>
            <div className="hm-hello">{profile.name ? 'Hello,' : 'Welcome'}</div>
            <div className="hm-name">{profile.name || 'Set up your profile'}</div>
          </div>
        ) : (
          <div className="row">
            <button className="iconbtn glass" onClick={() => setTab('chat')} aria-label="Back"><Icon name="back" /></button>
            <div className="hm-name">{tab === 'join' ? 'Join a chat' : 'Settings'}</div>
          </div>
        )}
        <div className="row">
          {tab === 'chat' && <>
            <button className="hm-head-pill" onClick={create} title="Create a chat"><Icon name="plus" size={15} /><span>Create</span></button>
            <button className="hm-head-pill secondary" onClick={() => setTab('join')} title="Join a chat"><Icon name="user" size={15} /><span>Join</span></button>
          </>}
          <button className="iconbtn glass" onClick={onTheme} aria-label="Switch theme">
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
          <button className="iconbtn glass" onClick={() => setTab('settings')} aria-label="Settings"><Icon name="gear" /></button>
          <button className="iconbtn glass" onClick={onLock} aria-label="Lock"><Icon name="lock" /></button>
        </div>
      </header>

      <main className="hm-main">
        <div className={`hm-stack ${tab === 'settings' ? 'set' : ''}`} key={tab}>
          {tab === 'chat' && (
            <>
              {chatRows.length > 0 && <div className="hm-sec hm-chatlist-heading">Chats</div>}
              <div className="hm-chatlist">
              {chatRows.map(({ key, role, code, act, label }) => {
                const hide = profile.hide?.[key] ?? (key === `guest:${guests[0]?.code}` ? profile.hide?.guest
                  : key === `owner:${owners[0]?.code}` ? profile.hide?.owner : false);
                const visible = !hide;
                const online = !!friendStatus?.[key]?.online;
                return (
                  <article className={`hm-chat hm-chatlist-row ${chatMenu === key ? 'has-menu' : ''}`} key={key}>
                    {renaming === key ? (
                      <form className="hm-chat-main hm-rename" onSubmit={saveRename}>
                        <input autoFocus value={renameDraft} maxLength={24} placeholder="Chat name"
                          onChange={(e) => setRenameDraft(e.target.value)} onBlur={saveRename} />
                        <button className="hm-save">Save</button>
                      </form>
                    ) : (
                      <button className="hm-chat-main" onClick={() => setView(key)}>
                        <span className={`hm-av ${visible ? 'on' : ''}`}>{(chatName(key)[0] || '?').toUpperCase()}</span>
                        <span className="hm-chatlist-info">
                          <span className="hm-chatlist-top">
                            <span className="hm-chat-titleline">
                              <i className={`hm-chat-status ${online ? 'online' : ''}`} aria-label={online ? 'Online' : 'Offline'} title={online ? 'Online' : 'Offline'} />
                              <b>{chatName(key)}</b>
                            </span>
                            <small className={`hm-chat-presence ${online ? 'online' : ''}`}>
                              {online ? 'Online' : lastSeenLabel(friendStatus?.[key]?.lastSeen || 0)}
                            </small>
                          </span>
                          <small className="hm-chat-preview">
                            <span className="hm-preview-label">Last message:</span>
                            {lastPreviews[key]?.mine && <span className={`hm-preview-ticks ${lastPreviews[key].read ? 'read' : ''}`} aria-label={lastPreviews[key].read ? 'Read' : lastPreviews[key].delivered ? 'Delivered' : 'Sent'}>{lastPreviews[key].delivered || lastPreviews[key].read ? '✓✓' : '✓'}</span>}
                            <span className="hm-preview-text">{lastPreviews[key]?.text || 'No messages yet'}</span>
                            {lastPreviews[key]?.time ? <time className="hm-preview-time">{new Date(lastPreviews[key].time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time> : null}
                          </small>
                        </span>
                      </button>
                    )}
                    <div className="hm-chatlist-side">
                      <button className="hm-chat-more" aria-label={`Options for ${chatName(key)}`} aria-expanded={chatMenu === key}
                        onClick={() => setChatMenu((open) => open === key ? null : key)}><Icon name="more" size={19} /></button>
                    </div>
                    {chatMenu === key && <>
                      <button className="hm-chat-menu-backdrop" aria-label="Close chat options" onClick={() => setChatMenu(null)} />
                      <div className="hm-chat-options" role="menu">
                        <button className="hm-code-option" role="menuitem" onClick={async () => { try { await navigator.clipboard.writeText(code); flash('Code copied'); } catch { flash(`Code: ${code}`, true); } setChatMenu(null); }}>
                          <Icon name="lock" size={16} /><span>Invite code<small>{code}</small></span><Icon name="copy" size={15} />
                        </button>
                        <button role="menuitem" onClick={() => { update({ hide: { ...(profile.hide || {}), [key]: visible } }); setChatMenu(null); }}>
                          <Icon name="eyeoff" size={16} />Show me {visible ? 'offline' : 'online'}
                        </button>
                        <button role="menuitem" onClick={() => { setChatMenu(null); startRename(key); }}><Icon name="edit" size={16} />Rename chat</button>
                        <button className="danger" role="menuitem" onClick={() => { setChatMenu(null); act(); }}><Icon name="trash" size={16} />{label} chat</button>
                      </div>
                    </>}
                  </article>
                );
              })}
              </div>

            </>
          )}

          {tab === 'join' && (
            <JoinCard value={joinInput} onChange={setJoinInput} onSubmit={join} busy={busy} />
          )}

          {tab === 'settings' && (
            <>
              <section className="hm-group">
                <h4>Profile</h4>
                <div className="hm-row">
                  <span className="hm-k">Name</span>
                  {editing ? (
                    <form className="hm-nameform" onSubmit={saveName}>
                      <input autoFocus value={nameDraft} maxLength={24} placeholder="Your name"
                        onChange={(e) => setNameDraft(e.target.value)} />
                      <button className="hm-save">Save</button>
                    </form>
                  ) : (
                    <>
                      <span className="hm-v grow">{profile.name}</span>
                      <button className="hm-edit" aria-label="Edit name"
                        onClick={() => { setNameDraft(profile.name || ''); setEditing(true); }}><Icon name="edit" size={16} /></button>
                    </>
                  )}
                </div>
              </section>

              <section className="hm-group">
                <h4>Security</h4>
                <div className="hm-row">
                  <span className="hm-pi"><Icon name="lock" size={16} /></span>
                  <span className="hm-v grow">Passcode lock
                    <small>{pinOn ? 'A code is needed after you hold a game title.' : 'Off: holding a game title opens your chats directly.'}</small>
                  </span>
                  <button className={`hm-switch ${pinOn ? 'on' : ''}`} onClick={togglePin}
                    role="switch" aria-checked={pinOn} aria-label="Passcode lock" />
                </div>
                <div className="hm-row">
                  <span className="hm-pi"><Icon name="refresh" size={16} /></span>
                  <span className="hm-v grow">Change passcode
                    <small>Set a new code. Your current code is needed.</small>
                  </span>
                  <button className="hm-save" onClick={() => setChangeCode(true)}>Change</button>
                </div>
                {isNative && (
                  <div className="hm-row">
                    <span className="hm-pi"><Icon name="eyeoff" size={16} /></span>
                    <span className="hm-v grow">Block screenshots
                      <small>{shotsBlocked ? 'Screenshots, screen recording and the recent-apps preview are blocked.' : 'Off: screenshots and screen recording are allowed.'}</small>
                    </span>
                    <button className={`hm-switch ${shotsBlocked ? 'on' : ''}`} onClick={toggleShots}
                      role="switch" aria-checked={shotsBlocked} aria-label="Block screenshots" />
                  </div>
                )}
                <div className="hm-row">
                  <span className="hm-pi"><Icon name="shield" size={16} /></span>
                  <span className="hm-v grow">Silent Auto-Wipe
                    <small>Automatically reset private chat data after 3 consecutive incorrect PIN attempts.</small>
                  </span>
                  <button className={`hm-switch ${autoWipe ? 'on' : ''}`} onClick={toggleAutoWipe}
                    role="switch" aria-checked={autoWipe} aria-label="Silent Auto-Wipe" />
                </div>
              </section>

              <section className="hm-group">
                <h4>Hold time</h4>
                <div className="hm-row">
                  <span className="hm-v grow">Hold a game title to open the PIN pad
                    <small>{hold === 0 ? 'No hold: just tap a game title.' : 'How long you press before it opens.'}</small>
                  </span>
                  <div className="hm-seg" role="radiogroup" aria-label="Hold time">
                    <button role="radio" aria-checked={hold === 0} aria-label="No hold (tap)" title="No hold (tap)"
                      className={`off ${hold === 0 ? 'on' : ''}`} onClick={() => update({ holdMs: 0 })}><Icon name="ban" size={16} /></button>
                    {[1000, 2000, 3000].map((ms) => (
                      <button key={ms} role="radio" aria-checked={hold === ms}
                        className={hold === ms ? 'on' : ''} onClick={() => update({ holdMs: ms })}>{ms / 1000}s</button>
                    ))}
                  </div>
                </div>
              </section>

              <section className="hm-group">
                <h4>Message signal</h4>
                <div className="hm-row">
                  <span className="hm-pi"><Icon name="message" size={16} /></span>
                  <span className="hm-v grow">Secret signal
                    <small>Every game title turns green when a message is waiting (maroon = none).</small>
                  </span>
                  <button className={`hm-switch ${signalOn ? 'on' : ''}`} onClick={toggleSignal}
                    role="switch" aria-checked={signalOn} aria-label="Secret message signal" />
                </div>
              </section>

              <section className="hm-group hm-privacy">
                <h4>Privacy</h4>
                {PRIVACY.map(([icon, text]) => (
                  <div className="hm-row" key={text}>
                    <span className="hm-pi"><Icon name={icon} size={16} /></span>
                    <span className="hm-v">{text}</span>
                  </div>
                ))}
              </section>
            </>
          )}
        </div>
      </main>

      {showCode && currentOwn && (
        <div className="hm-dlg" onClick={() => setShowCode(false)}>
          <div className="hm-dlgbox hm-codebox" role="dialog" aria-label="Your chat code" onClick={(e) => e.stopPropagation()}>
            <b>Your chat code</b>
            <button className="hm-codetap" onClick={copy} aria-label="Copy your code"><Tiles code={currentOwn.code} small /></button>
            <p>Share this code with one friend. They tap &quot;Join a chat&quot; and enter it.</p>
            <div className="hm-codeacts">
              <button onClick={copy}><Icon name="copy" size={16} />Copy</button>
              {navigator.share && <button onClick={share}><Icon name="share" size={16} />Share</button>}
              <button onClick={newCode}><Icon name="refresh" size={16} />New code</button>
            </div>
            <div className="hm-dlgbtns">
              <button onClick={() => setShowCode(false)}>Done</button>
              <button onClick={() => { setShowCode(false); setView(`owner:${currentOwn.code}`); }}>Open chat</button>
            </div>
          </div>
        </div>
      )}
      {changeCode && (
        <ChangeCode profile={profile} onSave={update}
          onClose={(done) => { setChangeCode(false); if (done) flash('Passcode changed'); }} />
      )}
      {ask && (
        <div className="hm-dlg" onClick={() => setAsk(null)}>
          <div className="hm-dlgbox" onClick={(e) => e.stopPropagation()}>
            <p>{ask.text}</p>
            <div className="hm-dlgbtns">
              <button onClick={() => setAsk(null)}>Cancel</button>
              <button className={ask.yes === 'Turn on' ? '' : 'bad'} onClick={() => { const r = ask.run; setAsk(null); r(); }}>{ask.yes}</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className={`hm-toast ${toast.err ? 'err' : ''}`}>{toast.text}</div>}

    </div>
  );
}
