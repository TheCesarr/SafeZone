// Notification rules in one place: per-server / per-channel preferences
// (synced through the server) + per-device preferences (localStorage).
//
// Resolution (Discord-like):
//   level  = channel.level ?? server.level ?? 'all'
//   muted  = channel muted OR server muted
//   - muted:            no sound, no desktop notification; channel shown dimmed.
//                       @mentions still get a red badge.
//   - level 'none':     never a sound/desktop notification, not even for mentions
//   - level 'mentions': sound/desktop only when the user is mentioned
//   - level 'all':      every message

export const LEVELS = {
    all: 'Tüm mesajlar',
    mentions: 'Sadece @bahsetmeler',
    none: 'Hiçbiri',
};

// Mute durations offered in menus (minutes; 0 = until turned back on)
export const MUTE_OPTIONS = [
    { minutes: 15, label: '15 dakika' },
    { minutes: 60, label: '1 saat' },
    { minutes: 8 * 60, label: '8 saat' },
    { minutes: 24 * 60, label: '24 saat' },
    { minutes: 0, label: 'Ben açana kadar' },
];

export const DEFAULT_DEVICE_PREFS = { sounds: true, desktop: true, dms: true };
const DEVICE_PREFS_KEY = 'safezone_notify_prefs';

export const loadDevicePrefs = () => {
    try {
        return { ...DEFAULT_DEVICE_PREFS, ...JSON.parse(localStorage.getItem(DEVICE_PREFS_KEY) || '{}') };
    } catch {
        return { ...DEFAULT_DEVICE_PREFS };
    }
};

export const saveDevicePrefs = (prefs) => localStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(prefs));

export const settingKey = (type, id) => `${type}:${id}`;

/** muted_until: null = not muted, 0 = until unmuted, otherwise epoch ms. */
export const isMutedEntry = (entry, now = Date.now()) =>
    !!entry && entry.muted_until !== null && entry.muted_until !== undefined &&
    (entry.muted_until === 0 || entry.muted_until > now);

export const muteUntilFromMinutes = (minutes) => (minutes === 0 ? 0 : Date.now() + minutes * 60 * 1000);

export const formatMuteEnd = (mutedUntil) => {
    if (mutedUntil === 0) return 'sen açana kadar';
    const d = new Date(mutedUntil);
    const sameDay = d.toDateString() === new Date().toDateString();
    const time = d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    return sameDay ? `${time}'e kadar` : `${d.toLocaleDateString('tr-TR')} ${time}'e kadar`;
};

/** Effective state for a channel (or a whole server when channelId is null). */
export const resolveTarget = (settings, serverId, channelId, now = Date.now()) => {
    const server = settings.get(settingKey('server', serverId));
    const channel = channelId ? settings.get(settingKey('channel', channelId)) : null;
    const serverMuted = isMutedEntry(server, now);
    const channelMuted = isMutedEntry(channel, now);
    return {
        level: channel?.level || server?.level || 'all',
        inheritedLevel: server?.level || 'all', // what "default" means for a channel
        channelLevel: channel?.level || null,
        serverMuted,
        channelMuted,
        muted: serverMuted || channelMuted,
    };
};

/**
 * What to do with an incoming channel message.
 * Returns { sound, desktop } — unread counting is decided by the caller.
 */
export const decideChannelAlert = ({ settings, device, serverId, channelId, mentioned, now = Date.now() }) => {
    const t = resolveTarget(settings, serverId, channelId, now);
    let alert;
    if (t.muted || t.level === 'none') alert = false;
    else if (t.level === 'mentions') alert = !!mentioned;
    else alert = true;
    return { sound: alert && device.sounds, desktop: alert && device.desktop };
};

/** Whole-word "@username" match (so @ali does not match @alice). */
export const mentionsUser = (text, username) => {
    if (!text || !username) return false;
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\w])@${escaped}(?![\\wğüşöçıİĞÜŞÖÇ])`, 'i').test(text);
};

/** A message mentions me when it @-tags me, replies to me, or is an allowed @everyone/@here. */
export const messageMentionsMe = (msg, username) =>
    !!username && msg?.sender !== username && (
        mentionsUser(msg?.text, username) ||
        msg?.reply_to?.sender === username ||
        !!msg?.mention_everyone
    );
