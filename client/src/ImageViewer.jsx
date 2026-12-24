import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { useBack } from './back.js';

const MAX = 6;
const DOUBLE_TAP_MS = 300;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Full-screen photo viewer. Pinch or mouse wheel to zoom, drag to move a zoomed photo, double-tap (or double-click,
// both handled through pointer events) to zoom in and out. Close with the X button, the Android back button or Esc. The photo never leaves memory:
// `src` is the same temporary in-memory URL the chat already uses.
export default function ImageViewer({ src, onClose }) {
  const [v, setV] = useState({ s: 1, x: 0, y: 0 });
  const [smooth, setSmooth] = useState(false); // animate the jump of a double-tap, but never a finger drag
  const [hint, setHint] = useState(true);
  const stage = useRef(null);
  const img = useRef(null);
  const vr = useRef(v);
  vr.current = v;
  const ptrs = useRef(new Map()); // pointerId -> { x, y } relative to the centre of the screen
  const g = useRef(null); // gesture in progress
  const tap = useRef({ t: 0, x: 0, y: 0 });

  useBack(() => { onClose(); return true; });
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const t = setTimeout(() => setHint(false), 3200);
    return () => { window.removeEventListener('keydown', onKey); clearTimeout(t); };
  }, [onClose]);

  // Keep the photo from being dragged away from the screen: it may only move as far as its zoomed edge.
  const fit = (s, x, y) => {
    const st = stage.current;
    const im = img.current;
    if (!st || !im) return { s, x: 0, y: 0 };
    const mx = Math.max(0, (im.offsetWidth * s - st.clientWidth) / 2);
    const my = Math.max(0, (im.offsetHeight * s - st.clientHeight) / 2);
    return s <= 1 ? { s: 1, x: 0, y: 0 } : { s, x: clamp(x, -mx, mx), y: clamp(y, -my, my) };
  };
  // Zoom to scale `s2` while the point `p` (relative to the screen centre) stays under the finger.
  const zoomAt = (from, s2, p) => {
    const s = clamp(s2, 1, MAX);
    const k = s / from.s;
    return fit(s, p.x - k * (p.x - from.x), p.y - k * (p.y - from.y));
  };
  const rel = (e) => {
    const r = stage.current.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };
  const startGesture = () => {
    const pts = [...ptrs.current.values()];
    const base = vr.current;
    if (pts.length >= 2) {
      const [a, b] = pts;
      g.current = { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, base };
    } else if (pts.length === 1) {
      g.current = { kind: 'pan', p: pts[0], base, moved: false };
    } else g.current = null;
  };

  const down = (e) => {
    if (e.target.closest('button')) return;
    stage.current.setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, rel(e));
    setSmooth(false);
    setHint(false);
    startGesture();
  };
  const move = (e) => {
    if (!ptrs.current.has(e.pointerId)) return;
    ptrs.current.set(e.pointerId, rel(e));
    const k = g.current;
    if (!k) return;
    const pts = [...ptrs.current.values()];
    if (k.kind === 'pinch' && pts.length >= 2) {
      const [a, b] = pts;
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const s = clamp(k.base.s * (d / k.d), 1, MAX);
      const r = s / k.base.s;
      setV(fit(s, mid.x - r * (k.mid.x - k.base.x), mid.y - r * (k.mid.y - k.base.y)));
    } else if (k.kind === 'pan' && pts.length === 1) {
      const dx = pts[0].x - k.p.x;
      const dy = pts[0].y - k.p.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) k.moved = true;
      if (k.base.s > 1) setV(fit(k.base.s, k.base.x + dx, k.base.y + dy));
    }
  };
  const up = (e) => {
    const p = ptrs.current.get(e.pointerId);
    if (!p) return;
    const k = g.current;
    ptrs.current.delete(e.pointerId);
    stage.current?.releasePointerCapture?.(e.pointerId);
    // A short touch without movement is a tap; two quick taps zoom in or back out.
    if (k?.kind === 'pan' && !k.moved && ptrs.current.size === 0) {
      const now = Date.now();
      const last = tap.current;
      if (now - last.t < DOUBLE_TAP_MS && Math.hypot(p.x - last.x, p.y - last.y) < 40) {
        setSmooth(true);
        setV((cur) => (cur.s > 1 ? { s: 1, x: 0, y: 0 } : zoomAt(cur, 2.6, p)));
        tap.current = { t: 0, x: 0, y: 0 };
      } else tap.current = { t: now, x: p.x, y: p.y };
    }
    startGesture(); // fingers left: carry on from the current position (e.g. pinch -> one-finger move)
  };
  const wheel = (e) => {
    e.preventDefault();
    setSmooth(false);
    setV((cur) => zoomAt(cur, cur.s * Math.exp(-e.deltaY * 0.0022), rel(e)));
  };
  // React attaches wheel listeners as passive, so preventDefault only works with a native listener.
  useEffect(() => {
    const el = stage.current;
    el?.addEventListener('wheel', wheel, { passive: false });
    return () => el?.removeEventListener('wheel', wheel);
  });

  return (
    <div className="iv" ref={stage} role="dialog" aria-label="Photo"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <img ref={img} src={src} alt="" draggable={false} className={smooth ? 'smooth' : ''}
        style={{ transform: `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.s})` }}
        onTransitionEnd={() => setSmooth(false)} />
      <button className="iv-x" onClick={onClose} aria-label="Close photo"><Icon name="x" size={22} /></button>
      <div className={`iv-hint ${hint && v.s === 1 ? 'on' : ''}`}>Pinch or double-tap to zoom</div>
    </div>
  );
}
