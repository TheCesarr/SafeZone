import { useState, useRef, useEffect } from 'react';
import { getUrl, getWsTicket } from '../utils/api';
import SoundManager from '../utils/SoundManager';

export const useLobby = (authState, uuid, fetchServers, onFriendRequest, onUnreadDM, onOnlineUsersUpdate, handlers = {}) => {
    // The socket handler is created once per connection: read the latest callbacks / DM from refs
    const handlersRef = useRef(handlers);
    handlersRef.current = handlers;
    const lobbyWs = useRef(null);
    const [onlineUserIds, setOnlineUserIds] = useState([]);
    const [userStatuses, setUserStatuses] = useState({});
    const [totalUsers, setTotalUsers] = useState(0);
    const [roomDetails, setRoomDetails] = useState({});
    const [ping, setPing] = useState(null);

    // DM State
    const [dmHistory, setDmHistory] = useState([]);
    const [selectedDM, setSelectedDM] = useState(null);
    const selectedDMRef = useRef(null);
    selectedDMRef.current = selectedDM;
    // Everyone I have DMs with, most recent first (home sidebar)
    const [conversations, setConversations] = useState([]);

    const fetchConversations = async () => {
        if (!authState.token) return;
        try {
            const res = await fetch(getUrl('/dm/conversations'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token })
            });
            const data = await res.json();
            if (data.status === 'success') setConversations(data.conversations || []);
        } catch (e) { console.error(e); }
    };
    const fetchConversationsRef = useRef(fetchConversations);
    fetchConversationsRef.current = fetchConversations;

    // Move a conversation to the top after a message; unknown people need a refetch for their profile
    const conversationsRef = useRef(conversations);
    conversationsRef.current = conversations;
    // `messageId` keeps last_id current, so a DM closed earlier reappears on a newer message
    const bumpConversation = (username, messageId) => {
        if (!conversationsRef.current.some(c => c.username === username)) {
            fetchConversationsRef.current();
            return;
        }
        setConversations(prev => {
            const i = prev.findIndex(c => c.username === username);
            if (i < 0) return prev;
            const next = [...prev];
            const [c] = next.splice(i, 1);
            return [messageId != null ? { ...c, last_id: Math.max(c.last_id ?? 0, messageId) } : c, ...next];
        });
    };
    const bumpRef = useRef(bumpConversation);
    bumpRef.current = bumpConversation;
    const [dmTypingUser, setDmTypingUser] = useState(null);
    const [dmHasMore, setDmHasMore] = useState(false);
    const [dmIsLoadingMore, setDmIsLoadingMore] = useState(false);
    const dmTypingTimer = useRef(null);

    // Reconnect state
    const reconnectTimer = useRef(null);
    const reconnectDelay = useRef(1000); // starts at 1s, max 30s
    const shouldReconnect = useRef(true);
    const connectGen = useRef(0);    // newest connectToLobby call; older ones give up
    const revokedRef = useRef(false); // session ended: never reconnect

    // Connect
    const connectToLobby = async () => {
        if (!authState.token || !authState.user?.username) return;

        const gen = ++connectGen.current;
        // Get short-lived ticket instead of sending persistent token in URL
        const ticket = await getWsTicket(authState.token);
        if (gen !== connectGen.current || !shouldReconnect.current) return; // superseded / logged out meanwhile
        const old = lobbyWs.current;
        if (old) { old.onclose = null; old.close(); } // a replaced socket must not schedule a reconnect
        const wsUrl = getUrl(`/ws/lobby/${authState.user.username}?token=${encodeURIComponent(ticket)}`, 'ws');
        const ws = new WebSocket(wsUrl);
        lobbyWs.current = ws;

        lobbyWs.current.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === 'lobby_update') {
                    setTotalUsers(data.total_online);

                    // Only trigger server refresh if room occupancy actually changed
                    const newRoomDetails = data.room_details || {};
                    setRoomDetails(prev => {
                        const prevStr = JSON.stringify(prev);
                        const newStr = JSON.stringify(newRoomDetails);
                        if (prevStr !== newStr && fetchServers) {
                            // Debounce: only fetch after brief settle
                            clearTimeout(lobbyWs.current._serverRefreshTimer);
                            lobbyWs.current._serverRefreshTimer = setTimeout(() => fetchServers(), 2000);
                        }
                        return prevStr !== newStr ? newRoomDetails : prev;
                    });

                    // Parse Online Users
                    const ids = [];
                    const statuses = {};
                    if (data.online_users && data.online_users.length > 0) {
                        data.online_users.forEach(u => {
                            if (typeof u === 'string') {
                                ids.push(u); // Legacy support
                            } else {
                                if (u.status === 'invisible' && u.username !== uuid.current) return;
                                ids.push(u.username);
                                statuses[u.username] = u.status;
                            }
                        });
                        if (onOnlineUsersUpdate) onOnlineUsersUpdate(data.online_users);
                        // Keep names / avatars in the DM list (and the open DM header) current
                        const byName = new Map(data.online_users.filter(u => typeof u === 'object').map(u => [u.username, u]));
                        const patch = (c) => {
                            const u = byName.get(c.username);
                            if (!u || (c.display_name === u.display_name && c.avatar_url === u.avatar_url && c.avatar_color === u.avatar_color)) return c;
                            return { ...c, display_name: u.display_name, avatar_url: u.avatar_url, avatar_color: u.avatar_color };
                        };
                        setConversations(prev => {
                            const next = prev.map(patch);
                            return next.some((c, i) => c !== prev[i]) ? next : prev;
                        });
                        setSelectedDM(prev => (prev ? patch(prev) : prev));
                    }
                    setOnlineUserIds(ids);
                    setUserStatuses(prev => ({ ...prev, ...statuses }));

                } else if (data.type === 'servers_changed') {
                    // A server / channel / role changed: reload the list (coalesced)
                    clearTimeout(lobbyWs.current?._serversChangedTimer);
                    if (lobbyWs.current) {
                        lobbyWs.current._serversChangedTimer = setTimeout(() => {
                            if (handlersRef.current.onServersChanged) handlersRef.current.onServersChanged();
                            else if (fetchServers) fetchServers();
                        }, 300);
                    }

                } else if (data.type === 'session_revoked') {
                    // This device was logged out from another device (or the account was deleted)
                    revokedRef.current = true;
                    handlersRef.current.onSessionRevoked?.();

                } else if (data.type === 'channel_message') {
                    // A message in a channel we are not connected to (badges, @mentions, notifications)
                    handlersRef.current.onChannelMessage?.(data);

                } else if (data.type === 'dm_received') {
                    const viewing = selectedDMRef.current?.username === data.sender;
                    setDmTypingUser(prev => (prev === data.sender ? null : prev));
                    if (viewing) {
                        setDmHistory(prev => [...prev, {
                            id: data.id,
                            sender: data.sender,
                            content: data.content,
                            timestamp: data.timestamp
                        }]);
                    } else if (onUnreadDM) {
                        onUnreadDM(data.sender);
                    }
                    bumpRef.current(data.sender, data.id);
                    // Sound / desktop notification, according to the user's settings
                    handlersRef.current.onDirectMessage?.({ sender: data.sender, preview: data.content, viewing });
                } else if (data.type === 'dm_edited') {
                    // Update the message content in DM history
                    setDmHistory(prev => prev.map(m =>
                        m.id === data.message_id ? { ...m, content: data.new_content, edited_at: new Date().toISOString() } : m
                    ));
                } else if (data.type === 'dm_deleted') {
                    // Remove the deleted message from DM history
                    setDmHistory(prev => prev.filter(m => m.id !== data.message_id));
                } else if (data.type === 'dm_typing') {
                    setDmTypingUser(data.sender);
                    // Auto-clear typing indicator after 3 seconds
                    if (dmTypingTimer.current) clearTimeout(dmTypingTimer.current);
                    dmTypingTimer.current = setTimeout(() => setDmTypingUser(null), 3000);
                } else if (data.type === 'friend_request') {
                    // Friend request notification
                    SoundManager.playMessage();
                    if (onFriendRequest) onFriendRequest(data.sender, data.discriminator);
                } else if (data.type === 'friends_changed') {
                    // Someone accepted my request
                    handlersRef.current.onFriendsChanged?.();
                } else if (data.type === 'pong') {
                    setPing(Date.now() - data.timestamp);
                }
            } catch (e) { console.error("Lobby msg error", e); }
        };
        lobbyWs.current.onerror = (err) => {
            console.warn('[useLobby] WebSocket error:', err);
        };

        lobbyWs.current.onclose = (event) => {
            if (lobbyWs.current !== ws) return; // replaced by a newer socket
            console.warn(`[useLobby] Connection closed (code=${event.code}). shouldReconnect=${shouldReconnect.current}`);
            if (event.code === 4001) {
                // Session no longer valid (logged out elsewhere, expired, account deleted)
                shouldReconnect.current = false;
                if (!revokedRef.current) { revokedRef.current = true; handlersRef.current.onSessionRevoked?.(); }
                return;
            }
            if (!shouldReconnect.current) return;
            clearTimeout(reconnectTimer.current);
            // Schedule reconnect with exponential backoff
            reconnectTimer.current = setTimeout(() => {
                console.log(`[useLobby] Reconnecting after ${reconnectDelay.current}ms...`);
                reconnectDelay.current = Math.min(reconnectDelay.current * 2, 30000);
                connectToLobby();
            }, reconnectDelay.current);
        };

        lobbyWs.current.onopen = () => {
            console.log('[useLobby] Connected to Lobby WS.');
            reconnectDelay.current = 1000; // Reset delay on successful connection
            // Initial server list load on first connect
            if (fetchServers) fetchServers();
        };
    }

    // Ping Loop + Auto-Reconnect lifecycle
    useEffect(() => {
        if (authState.token) {
            shouldReconnect.current = true;
            revokedRef.current = false;
            reconnectDelay.current = 1000;
            connectToLobby();
            fetchConversations();
            // Every 5 s while the window is shown (the footer displays the latency); in the tray
            // or minimised every 30 s is enough to keep the connection alive and saves data.
            let lastPing = 0;
            const interval = setInterval(() => {
                const now = Date.now();
                if (document.hidden && now - lastPing < 30000) return;
                if (lobbyWs.current?.readyState === WebSocket.OPEN) {
                    lastPing = now;
                    lobbyWs.current.send(JSON.stringify({ type: 'ping', timestamp: now }));
                }
            }, 5000);
            return () => {
                // Signal onclose NOT to reconnect (token changed = logout)
                shouldReconnect.current = false;
                clearInterval(interval);
                if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
                // Plain counter, not a DOM ref: bumping it here is the point (cancels an in-flight connect)
                // eslint-disable-next-line react-hooks/exhaustive-deps
                connectGen.current++; // a ticket request still in flight must not open a socket
                if (lobbyWs.current) { lobbyWs.current.onclose = null; lobbyWs.current.close(); lobbyWs.current = null; }
            };
        }
        // username too: on a restored session the token is known at once but the
        // user only arrives after /auth/verify, and connectToLobby needs both.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authState.token, authState.user?.username]);

    const handleStatusChange = (newStatus) => {
        if (lobbyWs.current?.readyState === WebSocket.OPEN) {
            lobbyWs.current.send(JSON.stringify({ type: 'status_update', status: newStatus }));
        }
    }

    // DM Actions
    const fetchDMHistory = async (friend) => {
        try {
            const res = await fetch(getUrl('/dm/history'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, username: friend.username, limit: 50 })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setDmHistory(data.messages);
                setDmHasMore(data.messages.length === 50);
            }
        } catch (e) { console.error(e); }
    }

    const loadMoreDMs = async () => {
        if (!selectedDM || dmIsLoadingMore || !dmHasMore) return;
        const firstId = dmHistory[0]?.id;
        if (!firstId) return;
        setDmIsLoadingMore(true);
        try {
            const res = await fetch(getUrl('/dm/history'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, username: selectedDM.username, before_id: firstId, limit: 50 })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setDmHistory(prev => [...data.messages, ...prev]);
                setDmHasMore(data.messages.length === 50);
            }
        } catch (e) { console.error(e); }
        finally { setDmIsLoadingMore(false); }
    }

    const startDM = (friend) => {
        setSelectedDM(friend);
        fetchDMHistory(friend);
    }

    const sendDM = (content) => {
        if (!selectedDM || !content.trim()) return;

        // Optimistic; the real id arrives with the reply so the message can be edited / deleted
        const tempId = `tmp-${Date.now()}`;
        const peer = selectedDM.username;
        setDmHistory(prev => [...prev, {
            tempId,
            sender: authState.user.username,
            content: content,
            timestamp: new Date().toISOString()
        }]);

        fetch(getUrl('/dm/send'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                token: authState.token,
                receiver_username: peer,
                content: content
            })
        })
            .then(r => r.json())
            .then(data => {
                if (data.status !== 'success') return;
                if (data.id != null) setDmHistory(prev => prev.map(m => (m.tempId === tempId ? { ...m, id: data.id } : m)));
                bumpConversation(peer, data.id);
            })
            .catch(e => console.error(e));
    }

    const deleteDM = async (msg) => {
        if (!msg?.id) return;
        try {
            await fetch(getUrl('/dm/delete'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, message_id: msg.id })
            });
            setDmHistory(prev => prev.filter(m => m.id !== msg.id));
        } catch (e) { console.error(e); }
    }

    const editDM = async (msgId, newContent) => {
        try {
            await fetch(getUrl('/dm/edit'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, message_id: msgId, content: newContent })
            });
            setDmHistory(prev => prev.map(m => m.id === msgId ? { ...m, content: newContent, text: newContent } : m));
        } catch (e) { console.error(e); }
    }

    // Typing indicator — debounced: called when user types in DM input
    const typingCooldown = useRef(null);
    const sendDMTyping = () => {
        if (!selectedDM) return;
        if (typingCooldown.current) return; // Throttle: send at most once per 2s
        typingCooldown.current = setTimeout(() => { typingCooldown.current = null; }, 2000);
        fetch(getUrl('/dm/typing'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: authState.token, receiver_username: selectedDM.username })
        }).catch(() => {});
    }

    return {
        onlineUserIds,
        userStatuses,
        totalUsers,
        roomDetails,
        ping,
        selectedDM, setSelectedDM,
        dmHistory, setDmHistory,
        conversations, fetchConversations,
        dmHasMore,
        dmIsLoadingMore,
        dmTypingUser,

        startDM,
        sendDM,
        loadMoreDMs,
        deleteDM,
        editDM,
        sendDMTyping,
        handleStatusChange,
        connectToLobby
    };
}
