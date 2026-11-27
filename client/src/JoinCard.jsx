import { useState } from 'react';
import Icon from './Icon.jsx';

// Reads a code out of whatever was typed or pasted (also the whole "... Code: ABCD2345" share message).
export function pickCode(text) {
  const up = String(text || '').toUpperCase();
  const shared = up.match(/CODE:\s*([A-Z0-9]{4}\s?[A-Z0-9]{4})/);
  return (shared ? shared[1] : up).replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

// Shown in two groups of four: "ABCD 2345".
const spaced = (code) => (code.length > 4 ? `${code.slice(0, 4)} ${code.slice(4)}` : code);

export default function JoinCard({ joined, value, onChange, onSubmit, busy, onOpen, onLeave }) {
  const [hint, setHint] = useState('');
  const paste = async () => {
    try {
      const code = pickCode(await navigator.clipboard.readText());
      if (code) { onChange(code); setHint(''); } else setHint('Nothing to paste yet.');
    } catch { setHint('Long-press the box and choose Paste.'); }
  };

  if (joined) {
    return (
      <section className="jn-card">
        <h2>You&apos;re connected</h2>
        <p>You joined the chat with this code.</p>
        <div className="jn-code">{spaced(joined.code)}</div>
        <button className="jn-btn" onClick={onOpen}>Open chat</button>
        <button className="jn-link bad" onClick={onLeave}>Leave this chat</button>
      </section>
    );
  }
  return (
    <form className="jn-card" onSubmit={onSubmit}>
      <h2>Enter invite code</h2>
      <p>The 8-letter code your friend shared.</p>
      <input className="jn-input" autoFocus value={spaced(value)} placeholder="XXXX XXXX" aria-label="Friend's 8-letter code"
        autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck="false" enterKeyHint="go"
        onChange={(e) => { setHint(''); onChange(pickCode(e.target.value)); }}
        onPaste={(e) => { e.preventDefault(); onChange(pickCode(e.clipboardData.getData('text'))); }} />
      <button type="button" className="jn-link" onClick={paste}>Paste code</button>
      {hint && <small className="jn-hint">{hint}</small>}
      <button className="jn-btn" disabled={busy || value.length !== 8}>{busy ? 'Joining...' : 'Join chat'}</button>
      <small className="jn-note"><Icon name="lock" size={12} />End-to-end encrypted</small>
    </form>
  );
}
