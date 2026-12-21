
// Constants
export const STUN_SERVERS = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ]
}

// ── Dynamic Server URL ────────────────────────────────────────────────────────
// Resolution order:
//   1. Electron IPC → main.cjs reads server-config.json (host, port, useHttps):
//      the only place the production address is written
//   2. Vite env var VITE_SERVER_URL (for browser dev mode)
//   3. Browser dev without it: the API on this machine, port 8000
//
// Nothing may call getUrl() before initServerUrl() has finished: AppProviders
// renders the app only after that. getUrl() refuses instead of guessing, so a
// request (and the token in it) can never go to a server that isn't the configured one.
//
// Switching the server IP or enabling HTTPS only requires editing
// electron/server-config.json.

let _serverBase = null;   // "host:port"
let _useHttps = false;  // determines http/ws vs https/wss

/**
 * Resolve and cache the server base (host:port) and protocol flag.
 * Call once at app startup (AppProviders).
 */
export async function initServerUrl() {
    if (_serverBase) return _serverBase;

    // Electron path: ask main process (reads server-config.json)
    if (window.SAFEZONE_API?.getServerConfig) {
        try {
            const cfg = await window.SAFEZONE_API.getServerConfig();
            _serverBase = `${cfg.host}:${cfg.port}`;
            _useHttps = cfg.useHttps ?? false;
            console.log(`[api] Server: ${_useHttps ? 'https' : 'http'}://${_serverBase}`);
            return _serverBase;
        } catch (e) {
            console.warn('[api] getServerConfig IPC failed, trying fallbacks.', e);
        }
    }

    // Vite env override (for development: VITE_SERVER_URL=192.168.x.x:8000)
    if (import.meta.env?.VITE_SERVER_URL) {
        _serverBase = import.meta.env.VITE_SERVER_URL;
        _useHttps = import.meta.env.VITE_USE_HTTPS === 'true';
        console.log(`[api] Server from VITE_SERVER_URL: ${_serverBase}`);
        return _serverBase;
    }

    // Plain browser without VITE_SERVER_URL: only ever a development setup
    _serverBase = `${window.location.hostname || '127.0.0.1'}:8000`;
    _useHttps = false;
    console.warn('[api] No server configured, using the local API:', _serverBase);
    return _serverBase;
}

/** True once initServerUrl() has resolved the server. */
export const isServerUrlReady = () => _serverBase !== null;

/** Returns the resolved server base. Throws if initServerUrl() hasn't finished. */
function getBase() {
    if (!_serverBase) throw new Error('[api] getUrl() called before initServerUrl() resolved the server');
    return _serverBase;
}

// Helpers
export const getUrl = (endpoint, protocol = 'http') => {
    if (!endpoint) return '';
    if (endpoint.startsWith('http') || endpoint.startsWith('ws')) return endpoint;

    const base = getBase();

    if (protocol === 'ws') {
        return `${_useHttps ? 'wss' : 'ws'}://${base}${endpoint}`;
    } else {
        return `${_useHttps ? 'https' : 'http'}://${base}${endpoint}`;
    }
}

// ── Session token out of URLs ────────────────────────────────────────────────
// Many calls still build `...?token=...` URLs. URLs end up in proxy and server logs, so
// every request to our own server gets the token moved into the X-SafeZone-Token
// header here, in one place (the server reads it back the same way). Requests to any
// other host, and WebSocket tickets (single use), are left alone.
let _fetchPatched = false;
export function installTokenHeader() {
    if (_fetchPatched || typeof window === 'undefined' || !window.fetch) return;
    _fetchPatched = true;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
        if (typeof input === 'string' && _serverBase && input.includes('token=')) {
            try {
                const url = new URL(input, window.location.href);
                const token = url.searchParams.get('token');
                if (token && url.host === new URL(`http://${_serverBase}`).host) {
                    url.searchParams.delete('token');
                    const headers = new Headers(init?.headers);
                    if (!headers.has('X-SafeZone-Token')) headers.set('X-SafeZone-Token', token);
                    return nativeFetch(url.toString(), { ...init, headers });
                }
            } catch { /* not a URL we can read: send it unchanged */ }
        }
        return nativeFetch(input, init);
    };
}

// ── ICE servers (STUN + short-lived TURN credentials from our server) ─────────
// TURN relays voice when two users can't connect directly (strict NAT, mobile
// data, some home routers). Credentials expire, so they are fetched per session
// and refreshed shortly before expiry. Falls back to public STUN on any error.
let _iceCache = null; // { config, expiresAt }

export async function fetchIceServers(token) {
    const now = Math.floor(Date.now() / 1000);
    if (_iceCache && (!_iceCache.expiresAt || _iceCache.expiresAt - now > 3600)) {
        return _iceCache.config;
    }
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch(getUrl(`/voice/ice-servers?token=${encodeURIComponent(token)}`), { signal: ctrl.signal });
        clearTimeout(timer);
        const data = await res.json();
        if (data.status === 'success' && Array.isArray(data.iceServers)) {
            _iceCache = { config: { iceServers: data.iceServers }, expiresAt: data.expiresAt || null };
            return _iceCache.config;
        }
    } catch (e) {
        console.warn('[api] ICE server fetch failed, using public STUN only.', e);
    }
    return STUN_SERVERS;
}

/**
 * Obtain a short-lived, single-use WebSocket ticket from the server.
 * This avoids sending the persistent auth token in WebSocket URLs
 * (which appear in proxy logs, browser DevTools, etc).
 * Falls back to the raw token if ticket endpoint fails.
 */
export const getWsTicket = async (authToken) => {
    try {
        const res = await fetch(getUrl('/auth/ws-ticket'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: authToken })
        });
        const data = await res.json();
        if (data.status === 'success' && data.ticket) {
            return data.ticket;
        }
    } catch {
        // Silent fallback to raw token
    }
    return authToken; // Fallback: use raw token (backward compat)
}
