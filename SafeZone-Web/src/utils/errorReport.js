// Crash and error reports to our own server (POST /diagnostics/error), so a bug that only
// happens on someone else's computer still reaches us. Only what broke is sent: the error
// message, its stack, the app version and the OS. Never message text, never the token in
// the body (the server scrubs reports again). Users can switch this off in Settings > About.
import { getUrl, isServerUrlReady } from './api';

const PREF_KEY = 'safezone_error_reports'; // browser builds; the desktop app keeps it in desktop-settings.json
const MAX_PER_SESSION = 15;
const sent = new Set();
let count = 0;
let enabled = true;

// Errors that are not ours or say nothing: browser extensions, cancelled requests, the
// harmless ResizeObserver notice, and cross-origin "Script error." without details
const NOISE = [
    /ResizeObserver loop/i,
    /^Script error\.?$/i,
    /AbortError|The user aborted a request|signal is aborted/i,
    /chrome-extension:\/\/|moz-extension:\/\//i,
    /Failed to fetch|NetworkError|Load failed/i, // offline / server down: not a bug in the app
];

/** Whether reports are on. Desktop: read from the main process once at start. */
export const errorReportsEnabled = () => enabled;

export async function loadErrorReportPref() {
    try {
        const desktop = await window.SAFEZONE_API?.getDesktopSettings?.();
        if (desktop && typeof desktop.errorReports === 'boolean') { enabled = desktop.errorReports; return enabled; }
    } catch { /* fall back to the browser setting */ }
    enabled = localStorage.getItem(PREF_KEY) !== 'off';
    return enabled;
}

export async function setErrorReportsEnabled(on) {
    enabled = !!on;
    localStorage.setItem(PREF_KEY, enabled ? 'on' : 'off');
    await window.SAFEZONE_API?.setDesktopSettings?.({ errorReports: enabled });
}

/** Report one error. Never throws, never reports the same error twice in a session. */
export function reportError(kind, error, extraStack = '') {
    try {
        if (!enabled || count >= MAX_PER_SESSION || !isServerUrlReady()) return;
        const message = String(error?.message ?? error ?? '').slice(0, 1000);
        const stack = `${error?.stack || ''}${extraStack ? `\n${extraStack}` : ''}`.slice(0, 8000);
        if (!message || NOISE.some(re => re.test(message) || re.test(stack))) return;
        const key = `${kind}|${message}`;
        if (sent.has(key)) return;
        sent.add(key);
        count++;

        const headers = { 'Content-Type': 'application/json' };
        const token = localStorage.getItem('safezone_token');
        if (token) headers['X-SafeZone-Token'] = token; // only to count affected users
        fetch(getUrl('/diagnostics/error'), {
            method: 'POST',
            headers,
            keepalive: true,
            body: JSON.stringify({
                kind,
                message,
                stack,
                version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '',
                platform: navigator.userAgentData?.platform || navigator.platform || '',
            }),
        }).catch(() => { /* reporting must never cause another error */ });
    } catch { /* ditto */ }
}

/** Window-level handlers: errors no component caught, and rejected promises nobody handled. */
export function installErrorReporting() {
    loadErrorReportPref();
    window.addEventListener('error', (e) => {
        if (e.error || e.message) reportError('beklenmeyen', e.error || e.message);
    });
    window.addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));
}
