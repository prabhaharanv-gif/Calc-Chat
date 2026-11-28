// Regression tests for the problems found in the closed test (rooms vanishing, server crashes, memory, history
// re-downloads): node resilience-test.mjs   (starts its own server on port 4111)
import { spawn } from 'child_process';
import { io } from 'socket.io-client';
import assert from 'assert';

const PORT = 4111;
const base = `http://localhost:${PORT}`;
const srv = spawn('node', ['index.js'], {
  env: { ...process.env, PORT, TOTAL_CAP: '3000', ROOM_IDLE_MS: '600', SWEEP_MS: '100' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
let died = false;
srv.on('exit', () => { died = true; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status;
const OWN = 'a'.repeat(48), GUEST = 'b'.repeat(48);
const all = [];
const open = (auth) => {
  const s = io(base, { auth, transports: ['websocket'], reconnection: false });
  s.deleted = [];
  s.on('deleted', (d) => s.deleted.push(d.id));
  s.on('history', (h) => { s.history = h; });
  all.push(s);
  return s;
};
const image = (s) => new Promise((r) => s.emit('message', { type: 'image', data: Buffer.alloc(2000) }, r));
const alive = async () => { await wait(250); assert.ok(!died, 'server process is still running'); assert.equal((await fetch(base + '/healthz')).status, 200); };

try {
  await wait(800);

  // 1. a room that somebody is only watching (app locked or closed) must not be forgotten
  await post('/api/host', { code: 'WATC2222', secret: OWN });
  await post('/api/host', { code: 'EMPT2222', secret: OWN });
  open({ code: 'WATC2222', secret: OWN, inbox: true });
  await wait(1500);
  assert.equal(await post('/api/join', { code: 'WATC2222', secret: GUEST }), 200, 'watched room can still be joined');
  assert.equal(await post('/api/join', { code: 'EMPT2222', secret: GUEST }), 404, 'unwatched idle room is forgotten');
  console.log('ok  a watched room survives the idle sweep');

  // 2. repeating a join with the same secret is fine (answer lost on the first try)
  assert.equal(await post('/api/join', { code: 'WATC2222', secret: GUEST }), 200);
  console.log('ok  join can be repeated');

  // 3. broken or hostile input must never stop the server (that would erase every chat)
  await post('/api/host', { code: 'CRSH2222', secret: OWN, name: { toString: 1, valueOf: 1 }, pub: { a: 1 } });
  await alive();
  const bad = open({ code: 'CRSH2222', secret: OWN, name: { toString: 1, valueOf: 1 } });
  await wait(300);
  assert.ok(bad.connected);
  bad.emit('message', { type: 'text', payload: Buffer.from('x') }, 'not-a-function');
  bad.emit('message', { type: 'nope' }, 5);
  bad.emit('message', null, {});
  for (const ev of ['message', 'read', 'meta', 'react', 'edit', 'delete', 'typing', 'hb', 'clear']) {
    for (const arg of [undefined, null, 0, 'x', [], {}, { id: { toString: 1 } }, { ids: 5 }]) bad.emit(ev, arg);
  }
  await alive();
  console.log('ok  malformed requests and events do not crash the server');

  // 4. heartbeat + media kept under the total memory cap
  await post('/api/host', { code: 'AAAA2222', secret: OWN });
  await post('/api/host', { code: 'BBBB3333', secret: OWN });
  const a = open({ code: 'AAAA2222', secret: OWN });
  const b = open({ code: 'BBBB3333', secret: OWN });
  await wait(300);
  await new Promise((res, rej) => a.timeout(2000).emit('hb', (e) => (e ? rej(e) : res())));
  await image(a); await image(b); await wait(300);
  assert.equal(a.deleted.length, 1, 'oldest media of any room is dropped when the total cap is passed');
  assert.equal(b.deleted.length, 0);
  console.log('ok  heartbeat answered, total media cap enforced');

  // 5. after a reconnect the server does not send media again that the app still holds
  const first = open({ code: 'BBBB3333', secret: OWN });
  await wait(300);
  assert.equal(first.history[0].data.length, 2000);
  const again = open({ code: 'BBBB3333', secret: OWN, have: [first.history[0].id] });
  await wait(300);
  assert.equal(again.history[0].data, undefined);
  assert.equal(again.history[0].kept, true);
  const junk = open({ code: 'BBBB3333', secret: OWN, have: 'junk' });
  await wait(300);
  assert.equal(junk.history[0].data.length, 2000);
  console.log('ok  reconnect only transfers media the app does not have');
  await alive();

  // 6. a chat with many messages must still open. The socket library refuses a packet with more than 10 binary parts,
  // which left such a chat reconnecting for ever ("Connecting...") after a refresh or lock.
  await post('/api/host', { code: 'MANY2222', secret: OWN });
  const writer = open({ code: 'MANY2222', secret: OWN });
  await wait(300);
  const put = (m) => new Promise((r) => writer.emit('message', m, r));
  for (let i = 0; i < 25; i++) await put({ type: 'text', payload: Buffer.from('t' + i) });
  await put({ type: 'image', data: Buffer.from('img'), meta: Buffer.from('m') });
  await put({ type: 'text', payload: Buffer.from('last') });
  const reopen = async (extra = {}) => {
    const s = open({ code: 'MANY2222', secret: OWN, ...extra });
    s.got = []; s.drops = [];
    s.on('history', (h) => { s.got = [...h]; });
    s.on('message', (m) => s.got.push(m));
    s.on('disconnect', (why) => s.drops.push(why));
    await wait(900);
    return s;
  };
  const reader = await reopen();
  assert.deepEqual(reader.drops, [], 'the connection stays up');
  assert.equal(reader.got.length, 27, 'every message arrives');
  assert.deepEqual(reader.got.map((m) => (m.type === 'text' ? m.payload.toString() : m.type)),
    [...Array.from({ length: 25 }, (_, i) => 't' + i), 'image', 'last'], 'in the original order');
  const holder = await reopen({ have: [reader.got[25].id] });
  assert.deepEqual(holder.drops, []);
  assert.equal(holder.got.length, 27);
  assert.ok(holder.got[25].kept || holder.got[25].data, 'held media is either marked as held or sent complete');
  console.log('ok  a chat with many messages reopens completely');

  console.log('\nRESILIENCE TESTS PASSED');
} catch (e) {
  console.error('RESILIENCE TEST FAILED:', e.message);
  process.exitCode = 1;
} finally {
  all.forEach((s) => s.disconnect());
  srv.kill();
  setTimeout(() => process.exit(), 200);
}
