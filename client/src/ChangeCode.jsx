import { useState } from 'react';
import { hashPin, verifyPin } from './pinhash.js';
import { randomSecret } from './storage.js';
import { setFails } from './watcher.js';

// Settings > Security > Change passcode. Needs the current code (the person is already inside, but the phone may have
// been handed over unlocked), then stores the new one the same way the first-run screen does.
export default function ChangeCode({ profile, onSave, onClose }) {
  const [cur, setCur] = useState('');
  const [n1, setN1] = useState('');
  const [n2, setN2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const digits = (set) => (e) => { set(e.target.value.replace(/\D/g, '')); setErr(''); };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!cur) return setErr('Enter your current code');
    if (!/^\d{4,8}$/.test(n1)) return setErr('New code: 4 to 8 digits');
    if (n1 !== n2) return setErr('New codes do not match');
    if (n1 === cur) return setErr('Choose a different code');
    setBusy(true);
    try {
      const { ok } = await verifyPin(profile, cur);
      if (!ok) { setCur(''); setErr('Current code is wrong'); setBusy(false); return; }
      const salt = randomSecret().slice(0, 16);
      onSave({ salt, passHash: await hashPin(salt, n1), passLen: n1.length, fails: 0 });
      setFails(0); // Android: the sealed wrong-attempt counter starts again too
      onClose(true);
    } catch {
      setErr('Could not change the code. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className="hm-dlg" onClick={() => !busy && onClose(false)}>
      <form className="hm-dlgbox hm-form" role="dialog" aria-label="Change passcode" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <b>Change passcode</b>
        <input type="password" inputMode="numeric" autoComplete="off" placeholder="Current code" value={cur} maxLength={8}
          autoFocus onChange={digits(setCur)} />
        <input type="password" inputMode="numeric" autoComplete="off" placeholder="New code (4-8 digits)" value={n1} maxLength={8}
          onChange={digits(setN1)} />
        <input type="password" inputMode="numeric" autoComplete="off" placeholder="Confirm new code" value={n2} maxLength={8}
          onChange={digits(setN2)} />
        {err && <div className="err">{err}</div>}
        <div className="hm-dlgbtns">
          <button type="button" onClick={() => onClose(false)} disabled={busy}>Cancel</button>
          <button disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
