// Empty = same origin (dev proxy / server hosts the app). For the Android app,
// build with VITE_SERVER_URL=https://your-server.example.com
export const SERVER = import.meta.env.VITE_SERVER_URL || '';
export const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
// Chat connections use a WebSocket directly (faster, fewer round trips to a distant server) and fall back to HTTP
// long-polling on networks that block WebSockets.
// `timeout`: how long one connection attempt may take (a sleeping host needs longer than the 20 s default to wake up).
// Retries start after 1 s and never wait longer than 5 s between tries, so the chat is back quickly when the network is.
export const SOCKET_OPTS = {
  transports: ['websocket', 'polling'], tryAllTransports: true,
  timeout: 30000, reconnectionDelay: 1000, reconnectionDelayMax: 5000,
};
