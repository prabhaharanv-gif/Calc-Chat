// Tells the friend "I am typing" without sending an event for every key: at most one "on" every 2 seconds, and one
// "off" when the box is emptied, the message is sent, or nothing was typed for 3 seconds.
export function typingSender(send, { every = 2000, idle = 3000 } = {}) {
  let last = 0; // time of the last "on" (0 = the friend is not being told we type)
  let timer = null;
  const stop = () => {
    clearTimeout(timer);
    if (last) { last = 0; send(false); }
  };
  const input = (value) => {
    if (!value.trim()) return stop();
    const now = Date.now();
    if (!last || now - last >= every) { last = now; send(true); }
    clearTimeout(timer);
    timer = setTimeout(stop, idle);
  };
  return { input, stop };
}
