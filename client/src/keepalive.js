// Keeps a chat socket connected. socket.io retries network errors by itself, but NOT when the server refused the
// connection, and after the phone slept it can take a long time to notice that a connection is dead.
// A disconnect ordered by the server (chat deleted / left) is final: nothing here brings it back.
// `busy` tells that a large transfer is running; the connection is not tested then (the answer would be stuck behind it).
export function keepAlive(s, busy = () => false) {
  let timer = null;
  let stopped = false;
  let removed = false;
  // Try again later (only needed when socket.io has given up: s.active is false then).
  const retry = (ms = 4000) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!stopped && !removed && !s.connected) s.connect(); }, ms);
  };
  // Back on screen / network is back: reconnect now, or check that the open connection really works.
  const wake = () => {
    if (stopped || removed || document.visibilityState === 'hidden') return;
    if (!s.connected) {
      if (s.io._readyState === 'opening') return; // already connecting: do not cut that attempt off
      s.disconnect(); s.connect(); return;
    }
    if (busy()) return;
    s.timeout(8000).emit('hb', (err) => { if (err && !stopped && !busy() && s.connected) s.io.engine.close(); });
  };
  s.on('connect', () => { removed = false; });
  s.on('disconnect', (reason) => { if (reason === 'io server disconnect') removed = true; });
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
  };
  return { retry, stop };
}
