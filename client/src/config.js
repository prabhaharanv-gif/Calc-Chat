// Empty = same origin (dev proxy / server hosts the app). For the Android app,
// build with VITE_SERVER_URL=https://your-server.example.com
export const SERVER = import.meta.env.VITE_SERVER_URL || '';
// Optional JSON array of RTCIceServer objects (include TURN credentials for networks
// where direct peer-to-peer ICE is blocked).
let configuredIceServers = [];
try {
  const value = import.meta.env.VITE_ICE_SERVERS;
  configuredIceServers = value ? JSON.parse(value) : [];
  if (!Array.isArray(configuredIceServers)) configuredIceServers = [];
} catch { configuredIceServers = []; }
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  ...configuredIceServers,
];
// Chat connections use a WebSocket directly (faster, fewer round trips to a distant server) and fall back to HTTP
// long-polling on networks that block WebSockets.
// `timeout`: how long one connection attempt may take (a sleeping host needs longer than the 20 s default to wake up).
// Retries start after 1 s and never wait longer than 5 s between tries, so the chat is back quickly when the network is.
export const SOCKET_OPTS = {
  transports: ['websocket', 'polling'], tryAllTransports: true,
  timeout: 30000, reconnectionDelay: 1000, reconnectionDelayMax: 5000,
};
