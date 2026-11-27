// Empty = same origin (dev proxy / server hosts the app). For the Android app,
// build with VITE_SERVER_URL=https://your-server.example.com
export const SERVER = import.meta.env.VITE_SERVER_URL || '';
// Chat connections use a WebSocket directly (faster, fewer round trips to a distant server) and fall back to HTTP
// long-polling on networks that block WebSockets.
export const SOCKET_OPTS = { transports: ['websocket', 'polling'], tryAllTransports: true };
