// Calc Chat server. Nothing is ever written to disk or a database:
// rooms and messages live only in RAM and auto-expire.
// Message content (text, media bytes, file names) is END-TO-END ENCRYPTED by the
// clients: this server only relays opaque ciphertext plus minimal metadata.
import express from 'express';
import cors from 'cors';
import http from 'http';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import agoraToken from 'agora-token';

const { RtcTokenBuilder, RtcRole } = agoraToken;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4000;
const MSG_TTL = Number(process.env.MSG_TTL_MS) || 30 * 60 * 1000; // 30 minutes
const SWEEP_MS = Number(process.env.SWEEP_MS) || 30 * 1000;
const ROOM_IDLE = Number(process.env.ROOM_IDLE_MS) || 24 * 60 * 60 * 1000; // nobody watching + no messages: forgotten after 24h
const MAX_FILE = 25 * 1024 * 1024; // 25 MB per media message
const MAX_TEXT = 20000; // bytes of encrypted text per message
const MAX_META = 2000; // bytes of encrypted media metadata
const ROOM_CAP = Number(process.env.ROOM_CAP) || 60 * 1024 * 1024; // media per room (oldest dropped first)
// Media of ALL rooms together. Everything lives in RAM, so this keeps a small server from running out of memory
// (which would restart it and lose every chat).
const TOTAL_CAP = Number(process.env.TOTAL_CAP) || 90 * 1024 * 1024;
const MSG_TYPES = ['text', 'gif', 'image', 'audio', 'video', 'file'];
// A reaction is exactly one emoji (also flags, skin tones, joined emojis) - never free text.
const ONE_EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*)$/u;
const isEmoji = (s) => typeof s === 'string' && s.length <= 32 && ONE_EMOJI.test(s);

/** code -> { ownerHash, guestHash|null, messages[], names, pubs, touched } */
const rooms = new Map();

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) =>
  typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const validCode = (c) => typeof c === 'string' && /^[A-HJ-NP-Z2-9]{8}$/.test(c);
const validSecret = (s) => typeof s === 'string' && /^[a-f0-9]{32,128}$/.test(s);
const roleOf = (room, secret) => {
  const h = sha(secret);
  if (same(room.ownerHash, h)) return 'owner';
  if (room.guestHash && same(room.guestHash, h)) return 'guest';
  return null;
};
const toBuf = (v) =>
  Buffer.isBuffer(v) ? v : v instanceof ArrayBuffer ? Buffer.from(v)
    : ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : null;

// Display names are optional, kept in RAM only, and shown to the other person.
const cleanName = (n) => (typeof n === 'string' ? n.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) : '');
// Public keys (ECDH P-256 JWK as a JSON string) are relayed so the two devices can derive a shared secret.
const cleanPub = (p) => (typeof p === 'string' && p.length > 0 && p.length <= 400 ? p : '');

const newRoom = (ownerHash) => ({
  ownerHash, guestHash: null, messages: [], messageExpiresAt: 0, touched: Date.now(),
  presence: { owner: false, guest: false }, lastSeen: { owner: 0, guest: 0 },
  names: { owner: '', guest: '' }, pubs: { owner: '', guest: '' },
  metas: { owner: null, guest: null }, // end-to-end encrypted profile (display name); the server cannot read it
});

function clearExpiredMessages(code, room, now = Date.now()) {
  if (!room.messages.length || !room.messageExpiresAt || room.messageExpiresAt > now) return false;
  room.messages = [];
  room.messageExpiresAt = 0;
  io.to(code).emit('cleared');
  return true;
}

function relayTalk(socket, code, role) {
  if (tooMany(socket, 'ev', EVENT_RATE)) return false;
  io.to(code).to(`${code}:inbox`).emit('talk', { from: role, time: Date.now() });
  return true;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '10kb' }));
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// GIPHY keys are public client API identifiers. The GIF search itself stays in the browser, as required by GIPHY;
// this tiny endpoint only passes the configured key to the picker and never proxies search results or media.
app.get('/api/giphy-config', (_req, res) => {
  res.json({ key: process.env.GIPHY_API_KEY || '' });
});
// Agora's App Certificate stays on the server. A room member receives a short-lived
// publisher token for the room channel and their role-specific UID.
app.post('/api/agora/token', (req, res) => {
  if (limited(req, 30)) return res.status(429).json({ error: 'rate' });
  const { code, secret } = req.body || {};
  if (!validCode(code) || !validSecret(secret)) return res.status(400).json({ error: 'bad_request' });
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ error: 'no_room' });
  const role = roleOf(room, secret);
  if (!role) return res.status(403).json({ error: 'forbidden' });
  const appId = process.env.AGORA_APP_ID || '5570cb2e74034bab808914f7cb7f5f9f';
  const appCertificate = process.env.AGORA_APP_CERTIFICATE;
  if (!appCertificate) return res.status(503).json({ error: 'agora_not_configured' });
  const channel = `gc-${code.toLowerCase()}`;
  const uid = role === 'owner' ? 1 : 2;
  const expiresIn = 60 * 60;
  try {
    const token = RtcTokenBuilder.buildTokenWithUid(
      appId, appCertificate, channel, uid, RtcRole.PUBLISHER, expiresIn, expiresIn,
    );
    res.json({ appId, channel, uid, token });
  } catch {
    res.status(500).json({ error: 'token_generation_failed' });
  }
});

// Per-connection limits so one client cannot flood a room: at most MSG_RATE messages and EVENT_RATE events of any
// kind per 10 seconds, and CONN_RATE new socket connections per minute from one address.
const MSG_RATE = Number(process.env.MSG_RATE) || 30;
const EVENT_RATE = Number(process.env.EVENT_RATE) || 120;
const CONN_RATE = Number(process.env.CONN_RATE) || 240;
const connHits = new Map();
const tooMany = (socket, kind, max) => {
  const now = Date.now();
  const list = ((socket.data.rate ||= {})[kind] ||= []).filter((t) => now - t < 10000);
  list.push(now);
  socket.data.rate[kind] = list;
  return list.length > max;
};

// HTTP rate limits per client address and per minute. Behind a hosting proxy the proxy's own address is the same for
// everybody, so the client address is the first X-Forwarded-For entry (falls back to the connection address). That entry can
// be forged, so each endpoint also has a GLOBAL cap per minute: guessing codes stays impractical even with forged addresses.
const hits = new Map();
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip;
const bumped = (key, windowMs) => {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length;
};
const limited = (req, max, globalMax = max * 20) =>
  bumped(clientIp(req) + req.path, 60000) > max || bumped('*' + req.path, 60000) > globalMax;

const server = http.createServer(app);
// Node closes an idle connection after 5 s by default, shorter than the hosting proxy's own idle limit. The proxy then
// sends a request down a connection that is already closed and the app sees "cannot reach server" for no reason.
// Keeping connections open longer than the proxy does removes that.
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: MAX_FILE + 1024 * 1024,
  pingTimeout: 60000, // generous: a large photo or video on a slow network delays the ping replies
  pingInterval: 20000, // a little more often than the default 25 s, so proxies never see a connection as idle
});

// Keep the media of all rooms under TOTAL_CAP: the oldest media message anywhere is removed first.
function trimMedia() {
  let total = 0;
  for (const r of rooms.values()) for (const m of r.messages) total += m.data?.length || 0;
  while (total > TOTAL_CAP) {
    let code = null, oldest = null;
    for (const [c, r] of rooms) {
      const m = r.messages.find((x) => x.data);
      if (m && (!oldest || m.time < oldest.time)) { oldest = m; code = c; }
    }
    if (!oldest) return;
    const r = rooms.get(code);
    r.messages = r.messages.filter((x) => x !== oldest);
    total -= oldest.data.length;
    io.to(code).emit('deleted', { id: oldest.id });
  }
}

async function presenceState(code) {
  const room = rooms.get(code);
  if (!room) return null;
  const socks = await io.in(code).fetchSockets();
  // A person who chose "appear offline" for this chat is not counted as online.
  const roles = new Set(socks.filter((s) => !s.data.hidden).map((s) => s.data.role));
  return {
    owner: roles.has('owner'),
    guest: roles.has('guest'),
    ownerLastSeen: room.lastSeen?.owner || 0,
    guestLastSeen: room.lastSeen?.guest || 0,
    ownerName: room.names.owner,
    guestName: room.names.guest,
    ownerPub: room.pubs.owner,
    guestPub: room.pubs.guest,
    ownerMeta: room.metas.owner,
    guestMeta: room.metas.guest,
  };
}

async function presence(code) {
  const room = rooms.get(code);
  const state = await presenceState(code);
  if (!state || !room) return;
  const now = Date.now();
  for (const role of ['owner', 'guest']) {
    if (room.presence?.[role] && !state[role]) room.lastSeen[role] = now;
  }
  room.presence = { owner: state.owner, guest: state.guest };
  state.ownerLastSeen = room.lastSeen.owner;
  state.guestLastSeen = room.lastSeen.guest;
  io.to(code).emit('presence', state);
  // Inbox sockets get presence and last-seen timestamps, with no names or message content.
  io.to(`${code}:inbox`).emit('presence', {
    owner: state.owner, guest: state.guest,
    ownerLastSeen: state.ownerLastSeen, guestLastSeen: state.guestLastSeen,
  });
}

// Delivery receipts: a message counts as delivered once the other person's device is connected (chat screen or
// background inbox). Only flags + ids are sent, never content.
function markDelivered(code, forRole) {
  const room = rooms.get(code);
  if (!room) return;
  const ids = [];
  for (const m of room.messages) {
    if (m.from !== forRole && !m.delivered) { m.delivered = true; ids.push(m.id); }
  }
  if (ids.length) io.to(code).to(`${code}:inbox`).emit('receipt', { ids, state: 'delivered' });
}

// Owner registers (or re-registers after a server restart) their room.
app.post('/api/host', (req, res) => {
  if (limited(req, 60)) return res.status(429).json({ error: 'rate' });
  const { code, secret, name, pub } = req.body || {};
  if (!validCode(code) || !validSecret(secret)) return res.status(400).json({ error: 'bad_request' });
  let room = rooms.get(code);
  if (!room) {
    room = newRoom(sha(secret));
    rooms.set(code, room);
  } else if (!same(room.ownerHash, sha(secret))) {
    return res.status(403).json({ error: 'forbidden' });
  }
  // Register name + public key now, so the friend can encrypt even if we are offline.
  if (cleanName(name)) room.names.owner = cleanName(name);
  if (cleanPub(pub)) room.pubs.owner = cleanPub(pub);
  room.touched = Date.now();
  res.json({ ok: true, guest: !!room.guestHash });
});

// Second person joins using the owner's code.
app.post('/api/join', (req, res) => {
  if (limited(req, 40, 300)) return res.status(429).json({ error: 'rate' });
  const { code, secret, name, pub } = req.body || {};
  if (!validCode(code) || !validSecret(secret)) return res.status(400).json({ error: 'bad_code' });
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  const h = sha(secret);
  if (same(room.ownerHash, h)) return res.status(400).json({ error: 'own_code' });
  if (!room.guestHash) room.guestHash = h;
  else if (!same(room.guestHash, h)) return res.status(409).json({ error: 'full' });
  if (cleanName(name)) room.names.guest = cleanName(name);
  if (cleanPub(pub)) room.pubs.guest = cleanPub(pub);
  room.touched = Date.now();
  presence(code);
  res.json({ ok: true });
});

// Delete every message in the room, for both sides (used by "wrong passcode x3").
app.post('/api/wipe', (req, res) => {
  if (limited(req, 30)) return res.status(429).json({ error: 'rate' });
  const { code, secret } = req.body || {};
  if (!validCode(code) || !validSecret(secret)) return res.status(400).json({ error: 'bad_request' });
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ error: 'not_found' });
  if (!roleOf(room, secret)) return res.status(403).json({ error: 'forbidden' });
  room.messages = [];
  room.messageExpiresAt = 0;
  io.to(code).emit('cleared');
  res.json({ ok: true });
});

// Owner: destroy the room. Guest: leave it (messages are wiped, slot freed).
app.post('/api/close', async (req, res) => {
  if (limited(req, 30)) return res.status(429).json({ error: 'rate' });
  const { code, secret, silent } = req.body || {};
  if (!validCode(code) || !validSecret(secret)) return res.status(400).json({ error: 'bad_request' });
  const room = rooms.get(code);
  if (!room) return res.json({ ok: true }); // already gone: closing is idempotent
  const role = roleOf(room, secret);
  if (!role) return res.status(403).json({ error: 'forbidden' });
  if (role === 'owner') {
    // `silent` (auto-wipe): the other device just leaves quietly, with no "closed" alert.
    io.to(code).to(`${code}:inbox`).emit('closed', { silent: silent === true });
    io.in(code).disconnectSockets(true);
    io.in(`${code}:inbox`).disconnectSockets(true);
    rooms.delete(code);
  } else {
    room.guestHash = null;
    room.names.guest = '';
    room.pubs.guest = '';
    room.metas.guest = null;
    room.messages = [];
    room.messageExpiresAt = 0;
    io.to(code).emit('cleared');
    for (const s of await io.in(code).fetchSockets()) if (s.data.role === 'guest') s.disconnect(true);
    for (const s of await io.in(`${code}:inbox`).fetchSockets()) if (s.data.role === 'guest') s.disconnect(true);
    presence(code);
  }
  res.json({ ok: true });
});

io.use((socket, next) => {
  const ip = String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
  const now = Date.now();
  const list = (connHits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  connHits.set(ip, list);
  if (list.length > CONN_RATE) return next(new Error('rate'));
  const { code, secret, name, pub, inbox, hidden, have } = socket.handshake.auth || {};
  if (!validCode(code) || !validSecret(secret)) return next(new Error('bad_auth'));
  const room = rooms.get(code);
  if (!room) return next(new Error('no_room'));
  const role = roleOf(room, secret);
  if (!role) return next(new Error('forbidden'));
  // "inbox" sockets only listen for a tiny "new message" ping (no content, not counted as being in the chat).
  socket.data = { code, role, inbox: inbox === true || inbox === 'true', hidden: hidden === true || hidden === 'true' };
  // ids of media messages the app still holds from before a reconnect: their bytes are not sent again
  socket.data.have = Array.isArray(have) ? have.slice(0, 500).filter((x) => typeof x === 'string') : [];
  const n = cleanName(name);
  if (n) room.names[role] = n;
  const p = cleanPub(pub);
  if (p) room.pubs[role] = p;
  next();
});

// The socket.io clients refuse a packet that carries more than 10 binary parts (and then reconnect for ever). Every
// message has one to two, so the history packet takes only the first ones that fit; the rest follow one by one, in
// order, as ordinary messages - which every app version understands.
const MAX_PARTS = 10;
const parts = (m) => [m.payload, m.data, m.meta].filter(Boolean).length;
function sendHistory(socket, messages, have) {
  // media the app still holds from before a reconnect is only marked as such, without its bytes
  const slim = messages.map((m) => {
    if (!m.data || !have.has(m.id)) return m;
    const { data, meta, ...rest } = m;
    return { ...rest, kept: true };
  });
  let used = 0;
  let cut = 0;
  while (cut < slim.length && used + parts(slim[cut]) <= MAX_PARTS) used += parts(slim[cut++]);
  socket.emit('history', slim.slice(0, cut));
  for (const m of messages.slice(cut)) socket.emit('message', m); // complete: "kept" only exists in the history
}

io.on('connection', (socket) => {
  const { code, role } = socket.data;
  const room = rooms.get(code);
  if (!room) { socket.disconnect(true); return; } // closed while this connection was being set up
  room.touched = Date.now();
  if (socket.data.inbox) {
    socket.join(`${code}:inbox`);
    clearExpiredMessages(code, room);
    // A device that just connected learns about the newest message from the other person (for the "unread" signal).
    const last = [...room.messages].reverse().find((m) => m.from !== role && m.expiresAt > Date.now());
    if (last) socket.emit('ping', {
      from: last.from, name: room.names[last.from], time: last.time, replay: true,
      id: last.id, type: last.type, payload: last.payload, pub: room.pubs[last.from], delivered: last.delivered, read: last.read,
    });
    // Restore the chat-list preview after a refresh, including when the newest message was sent by this device.
    // Only the existing end-to-end encrypted payload is sent; plaintext remains on the client.
    const latest = [...room.messages].reverse().find((m) => m.expiresAt > Date.now());
    if (latest) {
      const peer = role === 'owner' ? 'guest' : 'owner';
      socket.emit('inbox-preview', {
        from: latest.from, id: latest.id, time: latest.time, type: latest.type,
        payload: latest.payload, pub: room.pubs[peer], delivered: latest.delivered, read: latest.read,
      });
    }
    presenceState(code).then((s) => { if (s) socket.emit('presence', {
      owner: s.owner, guest: s.guest,
      ownerLastSeen: s.ownerLastSeen, guestLastSeen: s.guestLastSeen,
    }); });
    markDelivered(code, role);
    socket.on('talk', (ack) => {
      const sent = relayTalk(socket, code, role);
      if (typeof ack === 'function') ack({ ok: sent });
    });
    return;
  }
  socket.join(code);
  markDelivered(code, role);
  sendHistory(socket, room.messages.filter((m) => m.expiresAt > Date.now()), new Set(socket.data.have));
  presence(code);

  // "Are you still there?" - the app asks after coming back to the screen, to spot a dead connection quickly.
  socket.on('hb', (ack) => { if (!tooMany(socket, 'ev', EVENT_RATE) && typeof ack === 'function') ack(); });
  socket.on('talk', (ack) => {
    const sent = relayTalk(socket, code, role);
    if (typeof ack === 'function') ack({ ok: sent });
  });

  // Agora carries encrypted voice/video; this socket only announces and accepts a private call.
  socket.on('call:offer', (p) => {
    if (tooMany(socket, 'ev', EVENT_RATE)) return;
    socket.to(code).emit('call:offer', { from: role, video: p?.video === true });
  });
  socket.on('call:answer', (p) => {
    if (tooMany(socket, 'ev', EVENT_RATE) || p?.accepted !== true) return;
    socket.to(code).emit('call:answer', { from: role, accepted: true });
  });
  socket.on('call:reject', () => {
    if (!tooMany(socket, 'ev', EVENT_RATE)) socket.to(code).emit('call:reject', { from: role });
  });
  socket.on('call:end', () => {
    if (!tooMany(socket, 'ev', EVENT_RATE)) socket.to(code).emit('call:end', { from: role });
  });
  // Let one participant switch the other device back to the app's game home screen.
  socket.on('game:mode', (ack) => {
    if (tooMany(socket, 'ev', EVENT_RATE)) return ack?.({ ok: false, error: 'rate' });
    const targetRole = role === 'owner' ? 'guest' : 'owner';
    const inChat = io.sockets.adapter.rooms.get(code) || [];
    const inInbox = io.sockets.adapter.rooms.get(`${code}:inbox`) || [];
    const targetConnected = [...inChat, ...inInbox].some((id) => io.sockets.sockets.get(id)?.data?.role === targetRole);
    if (!targetConnected) return ack?.({ ok: false, error: 'offline' });
    const packet = { from: role };
    socket.to(code).emit('game:mode', packet);
    io.to(`${code}:inbox`).emit('game:mode', packet);
    ack?.({ ok: true });
  });

  socket.on('message', (m, reply) => {
    const ack = typeof reply === 'function' ? reply : undefined; // anything else must not be called
    const r = rooms.get(code);
    if (!r || !m) return;
    if (tooMany(socket, 'msg', MSG_RATE) || tooMany(socket, 'ev', EVENT_RATE)) return ack?.({ ok: false, error: 'rate' });
    if (!MSG_TYPES.includes(m.type)) return ack?.({ ok: false });
    const now = Date.now();
    clearExpiredMessages(code, r, now);
    const msg = { id: crypto.randomUUID(), from: role, type: m.type, time: now, reactions: {}, delivered: false, read: false };
    if (m.type === 'text' || m.type === 'gif') {
      const payload = toBuf(m.payload);
      if (!payload || !payload.length || payload.length > MAX_TEXT) return ack?.({ ok: false, error: 'size' });
      msg.payload = payload;
    } else {
      const data = toBuf(m.data);
      const meta = toBuf(m.meta);
      if (!data || !data.length || data.length > MAX_FILE + 64) return ack?.({ ok: false, error: 'size' });
      msg.data = data;
      if (meta && meta.length <= MAX_META) msg.meta = meta;
    }
    if (!r.messages.length) r.messageExpiresAt = now + MSG_TTL;
    msg.expiresAt = r.messageExpiresAt;
    if (typeof m.replyTo === 'string' && r.messages.some((x) => x.id === m.replyTo)) msg.replyTo = m.replyTo;
    if (typeof m.clientId === 'string' && /^[a-f0-9-]{36}$/i.test(m.clientId)) msg.clientId = m.clientId;
    r.messages.push(msg);
    r.touched = now;
    let bytes = r.messages.reduce((n, x) => n + (x.data?.length || 0), 0);
    while ((bytes > ROOM_CAP || r.messages.length > 500) && r.messages.length) {
      bytes -= r.messages.shift().data?.length || 0;
    }
    io.to(code).emit('message', msg);
    trimMedia();
    // Tiny notification ping for devices that are not inside the chat (no message content).
    io.to(`${code}:inbox`).emit('ping', {
      from: role, name: r.names[role], time: now, id: msg.id, type: msg.type,
      payload: msg.payload, pub: r.pubs[role], delivered: msg.delivered, read: msg.read,
    });
    ack?.({ ok: true });
    // Is the other person's device connected (chat screen or inbox)? Then the message is delivered right away.
    Promise.all([io.in(code).fetchSockets(), io.in(`${code}:inbox`).fetchSockets()]).then(([a, b]) => {
      if ([...a, ...b].some((x) => x.data.role !== role)) markDelivered(code, role === 'owner' ? 'guest' : 'owner');
    }).catch(() => {});
  });

  // "Typing..." signal: only a yes/no passed to the other person in the chat; nothing is kept. Not sent for people
  // who chose to appear offline in this chat.
  socket.on('typing', (on) => {
    if (socket.data.hidden || tooMany(socket, 'typing', 30)) return;
    socket.to(code).emit('typing', { from: role, on: on === true });
  });

  // Read receipts: the recipient's chat screen reports which of the other person's messages it showed.
  // Ignored for people who chose to appear offline in this chat.
  socket.on('read', (p) => {
    if (socket.data.hidden || tooMany(socket, 'ev', EVENT_RATE)) return;
    const r = rooms.get(code);
    if (!r || !Array.isArray(p?.ids)) return;
    const want = new Set(p.ids.slice(0, 300).filter((x) => typeof x === 'string'));
    const done = [];
    for (const m of r.messages) {
      if (want.has(m.id) && m.from !== role && !m.read) { m.read = true; m.delivered = true; done.push(m.id); }
    }
    if (done.length) io.to(code).to(`${code}:inbox`).emit('receipt', { ids: done, state: 'read' });
  });

  // The client's encrypted display name. Stored as opaque bytes and handed to the other person.
  socket.on('meta', (b) => {
    if (tooMany(socket, 'ev', EVENT_RATE)) return;
    const buf = toBuf(b);
    const r = rooms.get(code);
    if (!r || !buf || !buf.length || buf.length > 256) return;
    r.metas[role] = buf;
    presence(code);
  });

  const findMsg = (id) => rooms.get(code)?.messages.find((x) => x.id === id);

  // One reaction per person per message; same emoji again removes it.
  socket.on('react', (p) => {
    if (tooMany(socket, 'ev', EVENT_RATE)) return;
    const msg = findMsg(p?.id);
    if (!msg || !isEmoji(p.emoji)) return;
    if (msg.reactions[role] === p.emoji) delete msg.reactions[role];
    else msg.reactions[role] = p.emoji;
    io.to(code).emit('update', { id: msg.id, reactions: msg.reactions });
  });

  // Edit: only your own text messages (the new ciphertext replaces the old one).
  socket.on('edit', (p) => {
    if (tooMany(socket, 'ev', EVENT_RATE)) return;
    const msg = findMsg(p?.id);
    if (!msg || msg.from !== role || msg.type !== 'text') return;
    const payload = toBuf(p.payload);
    if (!payload || !payload.length || payload.length > MAX_TEXT) return;
    msg.payload = payload;
    msg.edited = true;
    io.to(code).emit('update', { id: msg.id, payload, edited: true });
  });

  // Delete for everyone: only your own messages.
  socket.on('delete', (p) => {
    if (tooMany(socket, 'ev', EVENT_RATE)) return;
    const r = rooms.get(code);
    const msg = findMsg(p?.id);
    if (!r || !msg || msg.from !== role) return;
    r.messages = r.messages.filter((x) => x.id !== msg.id);
    if (!r.messages.length) r.messageExpiresAt = 0;
    io.to(code).emit('deleted', { id: msg.id });
  });

  // "Clear chat": wipes it for both people.
  socket.on('clear', () => {
    const r = rooms.get(code);
    if (!r) return;
    r.messages = [];
    r.messageExpiresAt = 0;
    io.to(code).emit('cleared');
  });

  socket.on('disconnect', () => presence(code));
});

// Memory sweeper: drop expired messages and forgotten empty rooms.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    clearExpiredMessages(code, room, now);
    // somebody in the chat, or only watching it (app locked / closed with the background watcher): keep the room
    const watched = io.sockets.adapter.rooms.get(code)?.size || io.sockets.adapter.rooms.get(`${code}:inbox`)?.size;
    if (watched) room.touched = now;
    else if (!room.messages.length && now - room.touched > ROOM_IDLE) rooms.delete(code);
  }
  for (const [k, list] of hits) if (!list.some((t) => now - t < 60000)) hits.delete(k);
  for (const [k, list] of connHits) if (!list.some((t) => now - t < 60000)) connHits.delete(k);
}, SWEEP_MS).unref();

// Health check for hosting platforms (no data, nothing about rooms). 503 while the server is shutting down.
let shuttingDown = false;
app.get('/healthz', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(shuttingDown ? 503 : 200).json({ ok: !shuttingDown });
});

// Public privacy policy (needed by app stores). PRIVACY_EMAIL sets the contact address shown on the page.
const PRIVACY_EMAIL = process.env.PRIVACY_EMAIL || 'support@example.com';
const PRIVACY_DATE = process.env.PRIVACY_DATE || 'November 2026';
app.get('/privacy', (_req, res) => {
  try {
    const html = fs.readFileSync(path.join(__dirname, 'privacy.html'), 'utf8')
      .replaceAll('{{CONTACT_EMAIL}}', PRIVACY_EMAIL.replace(/[<>"&]/g, ''))
      .replaceAll('{{UPDATED}}', PRIVACY_DATE.replace(/[<>"&]/g, ''));
    res.set('Cache-Control', 'public, max-age=300').type('html').send(html);
  } catch { res.status(404).end(); }
});

// In production the same server can host the built web app.
const dist = path.join(__dirname, '../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

server.listen(PORT, process.env.HOST || '0.0.0.0', () => console.log(`Calc Chat server on http://localhost:${PORT}`));

// Graceful shutdown (platform restarts / redeploys send SIGTERM): stop taking new connections, close the sockets so
// the apps reconnect to the new instance, then exit. Rooms live in RAM only, so they end with the process by design.
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal}: shutting down`);
  io.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
// One bad packet must not take the whole server down: a restart forgets every chat (they live in RAM) and every
// phone shows "cannot reach server" until it has re-joined.
process.on('uncaughtException', (e) => console.error('uncaughtException', e));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
process.on('SIGINT', () => shutdown('SIGINT'));
