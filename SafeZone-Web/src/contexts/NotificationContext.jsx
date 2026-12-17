import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuthContext } from './AuthContext';
import { useUIContext } from './UIContext';
import { useServerContext } from './ServerContext';
import { getUrl } from '../utils/api';
import SoundManager from '../utils/SoundManager';
import toast from '../utils/toast';
import {
    decideChannelAlert, isMutedEntry, loadDevicePrefs, resolveTarget, saveDevicePrefs, settingKey,
} from '../utils/notificationPrefs';
import { hideSpoilers } from '../utils/spoiler';

/**
 * Everything about "should this ping me?":
 *  - per-server / per-channel level + mute (stored on the server, synced across devices)
 *  - per-device sound / desktop / DM toggles (localStorage)
 *  - handling of incoming channel messages and DMs (unread badges, sound, desktop notification)
 *
 * Clicking a desktop notification dispatches a `safezone:navigate` window event that
 * AppLayout turns into "open that channel / DM".
 */
const NotificationContext = createContext(null);

const isWindowFocused = () => !document.hidden && document.hasFocus();

const truncate = (raw, n = 80) => {
    const text = hideSpoilers(raw);
    return text && text.length > n ? `${text.slice(0, n)}…` : text || '';
};

const showDesktopNotification = (title, body, target) => {
    if (window.SAFEZONE_API?.notify) {
        // Electron shows it only while the window is unfocused and reports clicks back
        window.SAFEZONE_API.notify(title, body, target);
        return;
    }
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || isWindowFocused()) return;
    try {
        const n = new Notification(title, { body, tag: target?.channelId || target?.dm || undefined });
        n.onclick = () => {
            window.focus();
            window.dispatchEvent(new CustomEvent('safezone:navigate', { detail: target }));
            n.close();
        };
    } catch { /* some browsers only allow notifications from a service worker */ }
};

export const NotificationProvider = ({ children }) => {
    const { authState } = useAuthContext();
    const { unread } = useUIContext();
    const { myServers, selectedChannel } = useServerContext();

    const [settings, setSettings] = useState(() => new Map());
    const [device, setDevice] = useState(loadDevicePrefs);
    const [now, setNow] = useState(() => Date.now());

    // Handlers run from long-lived WebSocket callbacks: read current values from refs
    const stateRef = useRef({});
    stateRef.current = { settings, device, myServers, selectedChannel, username: authState.user?.username };

    // --- Load server-side preferences after login ---
    useEffect(() => {
        if (!authState.token || !authState.user) { setSettings(new Map()); return; }
        let cancelled = false;
        fetch(`${getUrl('/user/notification-settings')}?token=${encodeURIComponent(authState.token)}`)
            .then(r => r.json())
            .then(data => {
                if (cancelled || data.status !== 'success') return;
                setSettings(new Map(data.settings.map(s => [settingKey(s.target_type, s.target_id), s])));
            })
            .catch(() => { /* offline: keep defaults */ });
        return () => { cancelled = true; };
    }, [authState.token, authState.user?.username]); // eslint-disable-line react-hooks/exhaustive-deps

    // Re-render when a timed mute runs out so dimmed channels light up again
    useEffect(() => {
        const timed = [...settings.values()].filter(s => s.muted_until > 0 && s.muted_until > Date.now());
        if (!timed.length) return;
        const nextEnd = Math.min(...timed.map(s => s.muted_until));
        const id = setTimeout(() => setNow(Date.now()), Math.max(1000, nextEnd - Date.now() + 500));
        return () => clearTimeout(id);
    }, [settings, now]);

    /** Change level and/or mute for a server or channel. Pass level/muted_until = null to clear. */
    const updateSetting = useCallback(async (targetType, targetId, patch) => {
        const key = settingKey(targetType, targetId);
        const prev = stateRef.current.settings.get(key);
        const next = { target_type: targetType, target_id: targetId, level: prev?.level ?? null, muted_until: prev?.muted_until ?? null, ...patch };
        // Expired mutes are the same as "not muted"
        if (next.muted_until !== null && !isMutedEntry(next)) next.muted_until = null;

        const apply = (entry) => setSettings(old => {
            const m = new Map(old);
            if (!entry || (entry.level === null && entry.muted_until === null)) m.delete(key);
            else m.set(key, entry);
            return m;
        });
        apply(next); // optimistic
        try {
            const res = await fetch(getUrl('/user/notification-settings'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, target_type: targetType, target_id: targetId, level: next.level, muted_until: next.muted_until }),
            });
            const data = await res.json();
            if (data.status !== 'success') throw new Error(data.message);
            return true;
        } catch (e) {
            apply(prev || null);
            toast.error(e?.message || 'Bildirim ayarı kaydedilemedi.');
            return false;
        }
    }, [authState.token]);

    const updateDevicePrefs = useCallback(async (patch) => {
        if (patch.desktop && !window.SAFEZONE_API && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') {
                toast.error('Tarayıcı bildirim iznini reddetti.');
                patch = { ...patch, desktop: false };
            }
        }
        setDevice(prev => {
            const next = { ...prev, ...patch };
            saveDevicePrefs(next);
            return next;
        });
    }, []);

    const getTargetState = useCallback(
        (serverId, channelId = null) => resolveTarget(settings, serverId, channelId, now),
        [settings, now]
    );

    /**
     * A message arrived in a channel.
     * Remote ones (another channel) come from the lobby socket; local ones from the open channel.
     */
    const handleChannelMessage = useCallback(({ serverId, channelId, channelName, sender, senderName, preview, mentioned, isLocal }) => {
        const { settings: s, device: d, myServers: servers, selectedChannel: open } = stateRef.current;
        const viewing = open?.id === channelId && isWindowFocused();
        if (viewing) return; // reading it right now: nothing to signal

        if (!isLocal) unread.incrementChannelUnread(channelId, mentioned);

        const { sound, desktop } = decideChannelAlert({ settings: s, device: d, serverId, channelId, mentioned });
        if (sound) (mentioned ? SoundManager.playMention() : SoundManager.playMessage());
        if (desktop) {
            const serverName = servers?.find(x => x.id === serverId)?.name;
            const where = `#${channelName || 'kanal'}${serverName ? ` · ${serverName}` : ''}`;
            const title = mentioned ? `${senderName || sender} seni etiketledi (${where})` : `${senderName || sender} (${where})`;
            showDesktopNotification(title, truncate(preview), { serverId, channelId });
        }
    }, [unread]);

    const handleDirectMessage = useCallback(({ sender, preview, viewing }) => {
        const { device: d } = stateRef.current;
        if (viewing && isWindowFocused()) return;
        if (!d.dms) return;
        if (d.sounds) SoundManager.playMessage();
        if (d.desktop) showDesktopNotification(`DM · ${sender}`, truncate(preview), { dm: sender });
    }, []);

    // Electron: clicks on native notifications
    useEffect(() => {
        if (!window.SAFEZONE_API?.onNotificationClick) return;
        return window.SAFEZONE_API.onNotificationClick(target => {
            window.dispatchEvent(new CustomEvent('safezone:navigate', { detail: target }));
        });
    }, []);

    const value = {
        settings,
        device,
        updateSetting,
        updateDevicePrefs,
        getTargetState,
        handleChannelMessage,
        handleDirectMessage,
    };
    return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
};

export const useNotificationContext = () => {
    const ctx = useContext(NotificationContext);
    if (!ctx) throw new Error('useNotificationContext must be used inside <NotificationProvider>');
    return ctx;
};

export default NotificationContext;
