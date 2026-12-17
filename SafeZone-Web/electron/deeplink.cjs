// Parsing of safezone:// links (kept apart from main.cjs so it can be tested without Electron).
const DEEP_LINK_SCHEME = 'safezone';
const CODE_RE = /^[A-Z0-9]{4,16}$/;

/** safezone://davet/ABC123 → { type: 'invite', code: 'ABC123' }; anything else → null. */
function parseDeepLink(raw) {
    try {
        const url = new URL(String(raw));
        if (url.protocol !== `${DEEP_LINK_SCHEME}:`) return null;
        // safezone://davet/ABC123 → host "davet", path "/ABC123"
        const kind = (url.host || url.pathname.replace(/^\/+/, '').split('/')[0] || '').toLowerCase();
        const parts = (url.host ? url.pathname : url.pathname.replace(/^\/+[^/]*/, '')).split('/').filter(Boolean);
        if (kind === 'davet' || kind === 'invite') {
            const code = decodeURIComponent(parts[0] || '').trim().toUpperCase();
            if (CODE_RE.test(code)) return { type: 'invite', code };
        }
    } catch { /* not a URL */ }
    return null;
}

/** The deep link Windows passes on the command line when the app is opened by one. */
function deepLinkFromArgs(argv) {
    const arg = (argv || []).find(a => typeof a === 'string' && a.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}://`));
    return arg ? parseDeepLink(arg) : null;
}

module.exports = { DEEP_LINK_SCHEME, parseDeepLink, deepLinkFromArgs };
