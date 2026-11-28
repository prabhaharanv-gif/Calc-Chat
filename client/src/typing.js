// Tells the friend "I am typing". It stays on while there is unsent text, also after switching to another window:
// "on" is repeated every 2 seconds (the friend's screen forgets it after 5), and one "off" follows when the box is
// emptied, the message is sent or the chat is closed. If nothing at all is typed for 30 seconds it is switched off too.
export function typingSender(send, { every = 2000, idle = 30000 } = {}) {
  let timer = null; // running = the friend is being told that we type
  let lastKey = 0;
  const stop = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    send(false);
  };
  const input = (value) => {
    if (!value.trim()) return stop();
    lastKey = Date.now();
    if (timer) return;
    send(true);
    timer = setInterval(() => { if (Date.now() - lastKey >= idle) stop(); else send(true); }, every);
  };
  return { input, stop };
}
