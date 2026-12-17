// Public web addresses the app links to. When the site moves to its own domain,
// changing SITE_URL here is enough.
export const SITE_URL = 'https://thecesarr.github.io/SafeZone';
export const RELEASES_URL = 'https://github.com/TheCesarr/SafeZone/releases';
export const PRIVACY_URL = `${SITE_URL}/gizlilik/`;
export const TERMS_URL = `${SITE_URL}/kosullar/`;
export const RELEASE_API = (version) =>
    `https://api.github.com/repos/TheCesarr/SafeZone/releases/tags/v${encodeURIComponent(version)}`;

// The code goes after "#" so it never reaches the web server's logs.
export const inviteLink = (code) => `${SITE_URL}/davet/#${encodeURIComponent(code)}`;

const CODE_RE = /^[A-Z0-9]{4,16}$/;

/**
 * Accepts a bare invite code or anything that carries one: the site's invite link
 * (…/davet/#ABC123 or …/davet/?kod=ABC123) or safezone://davet/ABC123.
 * Returns the code in upper case, or the trimmed input when no code can be found
 * (the server then answers "invalid code" as before).
 */
export function extractInviteCode(input) {
    const text = String(input || '').trim();
    const bare = text.toUpperCase();
    if (CODE_RE.test(bare)) return bare;
    try {
        const url = new URL(text);
        const candidates = [
            url.hash.replace(/^#/, ''),
            url.searchParams.get('kod') || '',
            url.searchParams.get('code') || '',
            url.pathname.split('/').filter(Boolean).pop() || '',
        ];
        for (const c of candidates) {
            const code = decodeURIComponent(c).trim().toUpperCase();
            if (CODE_RE.test(code)) return code;
        }
    } catch { /* not a link */ }
    return text;
}
