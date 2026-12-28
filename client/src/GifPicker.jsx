import { useEffect, useMemo, useRef, useState } from 'react';
import { SERVER } from './config';

const CUSTOMER_KEY = 'giphy_customer_id';
const customerId = () => {
  try {
    let id = sessionStorage.getItem(CUSTOMER_KEY);
    if (!id) { id = crypto.randomUUID(); sessionStorage.setItem(CUSTOMER_KEY, id); }
    return id;
  } catch { return crypto.randomUUID(); }
};

export function trackGiphyAction(action) {
  const raw = action?.url;
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.hostname !== 'giphy-analytics.giphy.com') return;
    url.searchParams.set('ts', String(Date.now()));
    url.searchParams.set('customer_id', customerId());
    fetch(url, { mode: 'no-cors', keepalive: true }).catch(() => {});
  } catch { /* tracking never blocks a GIF */ }
}

export default function GifPicker({ onClose, onPick }) {
  const [key, setKey] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [state, setState] = useState('loading');
  const [offset, setOffset] = useState(0);
  const [more, setMore] = useState(false);
  const [reload, setReload] = useState(0);
  const searchId = useRef(0);
  const seen = useRef(new Set());
  const inputRef = useRef(null);
  const customer = useMemo(customerId, []);

  useEffect(() => {
    fetch(`${SERVER}/api/giphy-config`, { cache: 'no-store' })
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((data) => {
        if (!data.key) throw new Error('missing_key');
        setKey(data.key);
      })
      .catch(() => setState('unconfigured'));
  }, []);

  useEffect(() => {
    if (!key) return undefined;
    const id = ++searchId.current;
    if (!offset) setResults([]);
    const timer = setTimeout(async () => {
      setState('loading');
      const params = new URLSearchParams({ api_key: key, rating: 'pg', limit: '24', offset: String(offset), bundle: 'messaging_non_clips', customer_id: customer });
      if (query.trim()) params.set('q', query.trim().slice(0, 50));
      try {
        const endpoint = query.trim() ? 'search' : 'trending';
        const response = await fetch(`https://api.giphy.com/v1/gifs/${endpoint}?${params}`);
        if (!response.ok) throw new Error('giphy');
        const payload = await response.json();
        if (id !== searchId.current) return;
        setResults((current) => offset ? [...current, ...(payload.data || [])] : (payload.data || []));
        setMore((payload.data || []).length === 24);
        setState('ready');
      } catch {
        if (id === searchId.current) setState('error');
      }
    }, query.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [key, query, offset, reload, customer]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    inputRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = (gif) => {
    trackGiphyAction(gif.analytics?.onclick);
    onPick({ id: gif.id, title: gif.title || 'GIF', url: gif.images?.original?.url || gif.images?.fixed_width?.url, analytics: gif.analytics });
  };

  return (
    <div className="gif-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="gif-sheet" role="dialog" aria-modal="true" aria-label="Choose a GIF">
        <header className="gif-head"><b>GIFs</b><button type="button" onClick={onClose} aria-label="Close GIF picker">×</button></header>
        <input ref={inputRef} className="gif-search" value={query} onChange={(e) => { setQuery(e.target.value); setOffset(0); }} placeholder="Search GIFs" maxLength={50} />
        <div className="gif-results" onScroll={(e) => {
          const node = e.currentTarget;
          if (state === 'ready' && more && node.scrollHeight - node.scrollTop - node.clientHeight < 120) {
            setOffset((n) => n + 24); setMore(false);
          }
        }}>
          {state === 'unconfigured' && <p className="gif-state">GIF search needs a GIPHY key.</p>}
          {state === 'loading' && !results.length && <p className="gif-state">Loading GIFs…</p>}
          {state === 'error' && <button className="gif-state gif-retry" type="button" onClick={() => { setState('loading'); setReload((n) => n + 1); }}>Could not load GIFs. Tap to retry.</button>}
          {state === 'ready' && !results.length && <p className="gif-state">No GIFs found.</p>}
          <div className="gif-grid">
            {results.map((gif) => {
              const image = gif.images?.fixed_width_small?.url || gif.images?.fixed_width?.url;
              if (!image) return null;
              return <button type="button" key={gif.id} className="gif-result" aria-label={`Send ${gif.title || 'GIF'}`} onClick={() => pick(gif)}>
                <img src={image} alt={gif.title || 'GIF'} loading="lazy" onLoad={() => {
                  if (!seen.current.has(gif.id)) { seen.current.add(gif.id); trackGiphyAction(gif.analytics?.onload); }
                }} />
              </button>;
            })}
          </div>
          {state === 'loading' && results.length > 0 && <div className="gif-state">Loading…</div>}
        </div>
        <footer className="gif-attribution">Powered by <strong>GIPHY</strong></footer>
      </section>
    </div>
  );
}
