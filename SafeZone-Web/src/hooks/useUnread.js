import { useState, useCallback, useEffect, useRef } from 'react';
import { getUrl } from '../utils/api';

// Unread badges. Live changes come from the sockets; the starting state comes from
// the server (/user/read-states), and reading a channel or DM is reported back
// (/user/read-states/ack), so badges survive reloads and follow the user across devices.
export const useUnread = (token) => {
    // Map<channelId, count> for per-channel unread counts
    const [unreadChannels, setUnreadChannels] = useState(new Map());
    const [unreadDMs, setUnreadDMs] = useState(new Set());
    // Map<channelId, count> of unread messages that mention the user (red badge)
    const [unreadMentions, setUnreadMentions] = useState(new Map());

    const tokenRef = useRef(token);
    tokenRef.current = token;
    const ackedRef = useRef(new Map()); // target -> newest message id already reported

    // Load the saved state once per login. Live counts that arrived meanwhile are kept (max).
    useEffect(() => {
        if (!token) {
            setUnreadChannels(new Map()); setUnreadMentions(new Map()); setUnreadDMs(new Set());
            ackedRef.current = new Map();
            return;
        }
        let cancelled = false;
        fetch(`${getUrl('/user/read-states')}?token=${encodeURIComponent(token)}`)
            .then(r => r.json())
            .then(data => {
                if (cancelled || data.status !== 'success') return;
                const merge = (field) => prev => {
                    const next = new Map(prev);
                    for (const [id, v] of Object.entries(data.channels || {})) {
                        if (v[field] > 0) next.set(id, Math.max(next.get(id) || 0, v[field]));
                    }
                    return next;
                };
                setUnreadChannels(merge('count'));
                setUnreadMentions(merge('mentions'));
                if (data.dms?.length) setUnreadDMs(prev => new Set([...prev, ...data.dms]));
            })
            .catch(() => { /* offline: badges start empty, live updates still work */ });
        return () => { cancelled = true; };
    }, [token]);

    /** Tell the server a channel / DM is read up to messageId (or to its newest message). */
    const ackRead = useCallback((target, messageId) => {
        const t = tokenRef.current;
        if (!t || !target) return;
        const key = target.channelId ? `ch:${target.channelId}` : `dm:${target.dm}`;
        const id = Number.isInteger(messageId) ? messageId : null;
        if (id !== null && id <= (ackedRef.current.get(key) || 0)) return; // already reported
        if (id !== null) ackedRef.current.set(key, id);
        fetch(getUrl('/user/read-states/ack'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: t, channel_id: target.channelId || null, dm: target.dm || null, message_id: id }),
        }).catch(() => { /* best effort; the next read reports again */ });
    }, []);

    const incrementChannelUnread = useCallback((channelId, mentioned = false) => {
        if (!channelId) return;
        setUnreadChannels(prev => {
            const next = new Map(prev);
            next.set(channelId, (next.get(channelId) || 0) + 1);
            return next;
        });
        if (mentioned) {
            setUnreadMentions(prev => {
                const next = new Map(prev);
                next.set(channelId, (next.get(channelId) || 0) + 1);
                return next;
            });
        }
    }, []);

    const markChannelRead = useCallback((channelId) => {
        const drop = prev => {
            if (!prev.has(channelId)) return prev;
            const next = new Map(prev);
            next.delete(channelId);
            return next;
        };
        setUnreadChannels(drop);
        setUnreadMentions(drop);
    }, []);

    const getMentionCount = useCallback((channelId) => unreadMentions.get(channelId) || 0, [unreadMentions]);

    // Legacy: check if channel has any unread (used in ChannelList)
    const hasUnread = useCallback((channelId) => {
        return unreadChannels.has(channelId);
    }, [unreadChannels]);

    const getUnreadCount = useCallback((channelId) => {
        return unreadChannels.get(channelId) || 0;
    }, [unreadChannels]);

    const markDMUnread = useCallback((username) => {
        setUnreadDMs(prev => {
            const next = new Set(prev);
            next.add(username);
            return next;
        });
    }, []);

    const markDMRead = useCallback((username) => {
        setUnreadDMs(prev => {
            if (!prev.has(username)) return prev;
            const next = new Set(prev);
            next.delete(username);
            return next;
        });
    }, []);

    return {
        unreadChannels,    // Map<channelId, count>
        unreadDMs,         // Set<username>
        unreadMentions,    // Map<channelId, count>
        getMentionCount,
        incrementChannelUnread,
        markChannelRead,
        markChannelUnread: incrementChannelUnread, // backwards compat alias
        hasUnread,
        getUnreadCount,
        markDMUnread,
        markDMRead,
        ackRead,           // ({ channelId } | { dm }, messageId?) => void
    };
};
