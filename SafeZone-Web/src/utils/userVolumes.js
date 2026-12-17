// Per-user playback volume (0–2, where 1 = 100%), remembered across sessions.
const KEY = 'safezone_user_volumes';

export const readUserVolumes = () => {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; }
};

export const getUserVolume = (userId) => {
    const v = readUserVolumes()[userId];
    return typeof v === 'number' && v >= 0 && v <= 2 ? v : 1;
};

export const saveUserVolume = (userId, value) => {
    const all = readUserVolumes();
    all[userId] = Math.max(0, Math.min(2, value));
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage blocked */ }
    return all;
};
