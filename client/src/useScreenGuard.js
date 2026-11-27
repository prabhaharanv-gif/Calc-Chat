import { useEffect } from 'react';

// Browsers allow screenshots (they cannot really be blocked there). Blocking is done natively in the Android app
// (FLAG_SECURE, switchable in Settings). The only thing kept here: no long-press / right-click menu on the page.
export function useScreenGuard() {
  useEffect(() => {
    // text boxes keep the menu: that is how people copy and paste there
    const noMenu = (e) => { if (!e.target?.closest?.('input, textarea')) e.preventDefault(); };
    window.addEventListener('contextmenu', noMenu);
    return () => window.removeEventListener('contextmenu', noMenu);
  }, []);
}
