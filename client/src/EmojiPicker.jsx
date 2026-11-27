import { useState } from 'react';
import { EMOJI_GROUPS, isEmoji } from './emoji.js';

// Every reaction emoji: pick one from the grid, or type any other from the phone's emoji keyboard.
export default function EmojiPicker({ current, onPick, onClose }) {
  const [typed, setTyped] = useState('');
  const type = (value) => {
    const v = value.trim();
    if (isEmoji(v)) onPick(v);
    else setTyped(value);
  };
  return (
    <div className="popwrap" onClick={onClose}>
      <div className="emojisheet" role="dialog" aria-label="Choose a reaction" onClick={(e) => e.stopPropagation()}>
        <input value={typed} onChange={(e) => type(e.target.value)} placeholder="Or type any emoji here" maxLength={32} />
        <div className="emojiscroll">
          {EMOJI_GROUPS.map(([title, items]) => (
            <section key={title}>
              <h5>{title}</h5>
              <div className="emojigrid">
                {items.map((em) => <button key={em} className={current === em ? 'on' : ''} onClick={() => onPick(em)}>{em}</button>)}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
