import { useState, useRef, useEffect } from 'react';
import { getUrl } from '../utils/api';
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

    // Connect
    const connectToLobby = () => {
        if (!authState.token || !authState.user?.username) return;

        if (lobbyWs.current) lobbyWs.current.close();
        // Use username for Lobby ID so backend updates the correct user row
        const wsUrl = getUrl(`/ws/lobby/${authState.user.username}?token=${encodeURIComponent(authState.token)}`, 'ws');
        lobbyWs.current = new WebSocket(wsUrl);

        lobbyWs.current.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === 'lobby_update') {
                    console.log("[useLobby] Update:", data);
                    setTotalUsers(data.total_online);
                    setRoomDetails(data.room_details || {});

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
                    }
                    setOnlineUserIds(ids);
                    setUserStatuses(prev => ({ ...prev, ...statuses }));

                    // Trigger server refresh to update channel user counts if needed
                    if (fetchServers) fetchServers();

                } else if (data.type === 'session_revoked') {
                    // This device was logged out from another device (or the account was deleted)
                    handlersRef.current.onSessionRevoked?.();

                } else if (data.type === 'channel_message') {
                    // A message in a channel we are not connected to (badges, @mentions, notifications)
                    handlersRef.current.onChannelMessage?.(data);

                } else if (data.type === 'dm_received') {
                    const viewing = selectedDMRef.current?.username === data.sender;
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
    }

    // Ping Loop
    useEffect(() => {
        if (authState.token) {
            connectToLobby();
            fetchConversations();
            const interval = setInterval(() => {
                if (lobbyWs.current?.readyState === WebSocket.OPEN) {
                    lobbyWs.current.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
                }
            }, 5000);
            return () => {
                clearInterval(interval);
                if (lobbyWs.current) lobbyWs.current.close();
            }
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
                body: JSON.stringify({ token: authState.token, username: friend.username })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setDmHistory(data.messages);
            }
        } catch (e) { console.error(e); }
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

    return {
        onlineUserIds,
        userStatuses,
        totalUsers,
        roomDetails,
        ping,
        selectedDM, setSelectedDM,
        dmHistory, setDmHistory,
        conversations, fetchConversations,

        startDM,
        sendDM,
        deleteDM,
        editDM,
        handleStatusChange,
        connectToLobby
    };
}
