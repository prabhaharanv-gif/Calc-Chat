// Regression tests for connection handling (logout / join problems): node connection-test.mjs
// Uses the real server (port 4112) with the app's own modules; the browser globals they need are faked.
import { spawn } from 'child_process';
import { createRequire } from 'module';
import assert from 'assert';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const listeners = {};
const target = {
  visibilityState: 'visible',
  addEventListener: (n, f) => (listeners[n] ||= new Set()).add(f),
  removeEventListener: (n, f) => listeners[n]?.delete(f),
};
globalThis.document = target;
globalThis.window = target;

const { io } = createRequire(new URL('../server/package.json', import.meta.url))('socket.io-client');
const { keepAlive } = await import('./src/keepalive.js');
const { getIdentity, resetIdentity } = await import('./src/identity.js');

const PORT = 4112;
const base = `http://localhost:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const start = () => spawn('node', ['index.js'], { cwd: new URL('../server/', import.meta.url), env: { ...process.env, PORT }, stdio: 'ignore' });
const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
const OWN = 'a'.repeat(48), GUEST = 'b'.repeat(48);
let srv = start();
const sockets = [];

try {
  await wait(800);

  // refused connection (room not there yet): socket.io alone never retries
  const owner = io(base, { auth: { code: 'CCCC4444', secret: OWN }, transports: ['websocket'], reconnectionDelay: 200, reconnectionDelayMax: 500 });
  sockets.push(owner);
  const k = keepAlive(owner);
  owner.on('connect_error', () => { if (!owner.active) k.retry(300); });
  await wait(300);
  assert.equal(owner.connected, false);
  await post('/api/host', { code: 'CCCC4444', secret: OWN });
  await wait(900);
  assert.ok(owner.connected, 'connects once the room exists');
  console.log('ok  a refused connection is retried');

  // "back on screen" reconnects a closed connection at once
  owner.disconnect();
  listeners.visibilitychange.forEach((f) => f());
  await wait(400);
  assert.ok(owner.connected);
  console.log('ok  coming back to the screen reconnects');

  // switching back to the screen while a connection is still being set up must not cut it off
  const slow = io(base, { auth: { code: 'CCCC4444', secret: OWN }, transports: ['websocket'], forceNew: true });
  sockets.push(slow);
  const sk = keepAlive(slow);
  let cut = 0;
  slow.on('disconnect', () => cut++);
  const engine = slow.io.engine;
  listeners.visibilitychange.forEach((f) => f());
  assert.equal(slow.io.engine, engine, 'the attempt in progress is kept');
  for (let i = 0; i < 30 && !slow.connected; i++) await wait(100);
  assert.ok(slow.connected && cut === 0);
  sk.stop(); slow.disconnect();
  console.log('ok  a connection in progress is left alone');

  // a removal ordered by the server is final (a left or deleted chat must not come back)
  await post('/api/join', { code: 'CCCC4444', secret: GUEST });
  const guest = io(base, { auth: { code: 'CCCC4444', secret: GUEST }, transports: ['websocket'] });
  sockets.push(guest);
  const gk = keepAlive(guest);
  let attempts = 0;
  guest.on('connect_error', () => attempts++);
  await wait(300);
  await post('/api/close', { code: 'CCCC4444', secret: GUEST });
  await wait(300);
  listeners.visibilitychange.forEach((f) => f());
  gk.retry(100);
  await wait(500);
  assert.equal(guest.connected, false);
  assert.equal(attempts, 0, 'no attempt to get back in');
  console.log('ok  removal by the server is respected');

  // server restart: the client notices and comes back after the room is registered again
  srv.kill();
  await wait(500);
  srv = start();
  owner.on('connect_error', () => post('/api/host', { code: 'CCCC4444', secret: OWN }).catch(() => {}));
  for (let i = 0; i < 60 && !owner.connected; i++) await wait(200);
  assert.ok(owner.connected, 'owner is back after a restart');
  console.log('ok  recovery after a server restart');

  // everyone asking for the identity at once gets the same key pair
  {
    resetIdentity();
    const ids = await Promise.all([getIdentity(), getIdentity(), getIdentity()]);
    assert.equal(new Set(ids.map((i) => i.pubJson)).size, 1);
    assert.equal(JSON.stringify(JSON.parse(store.get('cc_profile_v2')).e2e.pub), ids[0].pubJson, 'stored key matches');
    console.log('ok  one identity key even with parallel requests');
  }

  k.stop(); gk.stop();
  console.log('\nCONNECTION TESTS PASSED');
} catch (e) {
  console.error('CONNECTION TEST FAILED:', e.message);
  process.exitCode = 1;
} finally {
  sockets.forEach((s) => s.disconnect());
  srv.kill();
  setTimeout(() => process.exit(), 200);
}
