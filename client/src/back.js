import { useEffect, useRef } from 'react';

// Android back button (see MainActivity): the newest handler that returns true wins. If none does, the app is only
// moved to the background, so it stays where it was.
const stack = [];
if (typeof window !== 'undefined') {
  window.ccBack = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].current()) return true;
    return false;
  };
}
export function useBack(handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    stack.push(ref);
    return () => { stack.splice(stack.indexOf(ref), 1); };
  }, []);
}
