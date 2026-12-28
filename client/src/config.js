// Vite dev uses its local proxy. Production builds need an absolute relay URL because
// the Android WebView is hosted at capacitor://localhost, not at the chat server.
const PRODUCTION_SERVER = 'https://p01--calc-chat--d8ms72pm8vqv.code.run';
export const SERVER = import.meta.env.VITE_SERVER_URL || (import.meta.env.DEV ? '' : PRODUCTION_SERVER);
// Chat connections use a WebSocket directly (faster, fewer round trips to a distant server) and fall back to HTTP
// long-polling on networks that block WebSockets.
// `timeout`: how long one connection attempt may take (a sleeping host needs longer than the 20 s default to wake up).
// Retries start after 1 s and never wait longer than 5 s between tries, so the chat is back quickly when the network is.
export const SOCKET_OPTS = {
  transports: ['websocket', 'polling'], tryAllTransports: true,
  timeout: 30000, reconnectionDelay: 1000, reconnectionDelayMax: 5000,
};
