import { useState, useRef } from 'react';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';

export const useServerData = (authState) => {
    // Data State
    const [myServers, setMyServers] = useState([]);
    const [friends, setFriends] = useState([]);
    const [friendRequests, setFriendRequests] = useState({ incoming: [], outgoing: [] });
    const [serverMembers, setServerMembers] = useState([]);
    const [serverRoles, setServerRoles] = useState([]); // Fix 5: Role list for current server

    // UI Selection State
    const [selectedServer, setSelectedServer] = useState(null);
    const [selectedChannel, setSelectedChannel] = useState(null);

    // fetchServers is also called from the lobby WebSocket handler, which keeps the
    // function from the render it was created in. Read the current selection from
    // refs so live updates (new/locked channels) reach the server that is open now.
    const selectedServerRef = useRef(selectedServer);
    selectedServerRef.current = selectedServer;
    const selectedChannelRef = useRef(selectedChannel);
    selectedChannelRef.current = selectedChannel;

    // Helpers
    const fetchServers = async () => {
        if (!authState.token) return;
        try {
            // First fetch friends to ensure data is ready (Parallel optional)
            fetchFriends();

            const res = await fetch(getUrl(`/server/list?token=${authState.token}`));
            const data = await res.json();
            if (data.status === 'success') {
                setMyServers(data.servers);
                // If currently selected server exists in new list, update it (for channels)
                const current = selectedServerRef.current;
                if (current) {
                    const updated = data.servers.find(s => s.id === current.id);
                    if (updated) {
                        setSelectedServer(updated);
                        // The open channel may have been locked for us (or deleted): fall back to the first text channel
                        const openChannel = selectedChannelRef.current;
                        if (openChannel && !updated.channels.some(c => c.id === openChannel.id)) {
                            toast.info('Bu kanala artık erişimin yok.');
                            setSelectedChannel(updated.channels.find(c => c.type === 'text') || null);
                        }
                    } else {
                        // Server deleted, or we were kicked / banned: back to home
                        toast.info(`${current.name} sunucusuna artık erişimin yok.`);
                        setSelectedServer(null);
                        setSelectedChannel(null);
                    }
                }
                return data.servers;
            }
        } catch (e) { console.error(e); }
        return null;
    }

    const fetchMembers = async (serverId) => {
        try {
            const res = await fetch(getUrl(`/server/${serverId}/members?token=${authState.token}`));
            const data = await res.json();
            if (data.status === 'success') {
                setServerMembers(data.members);
            }
        } catch (e) {
            console.error("Member fetch error:", e);
        }
    }

    const fetchRoles = async (serverId) => {
        try {
            const res = await fetch(getUrl(`/server/${serverId}/roles?token=${authState.token}`));
            const data = await res.json();
            if (data.status === 'success') {
                setServerRoles(data.roles || []);
            }
        } catch (e) {
            console.error("Roles fetch error:", e);
        }
    }

    const fetchFriends = async () => {
        if (!authState.token) return;
        try {
            const res = await fetch(getUrl(`/friends?token=${authState.token}`));
            const data = await res.json();
            if (data.status === 'success') {
                setFriends(data.friends);
                setFriendRequests(data.requests);
            }
        } catch (e) { console.error(e); }
    }

    const selectServer = (server) => {
        setSelectedServer(server);
        setSelectedChannel(null); // Reset channel when switching server
        setServerRoles([]); // Reset roles for new server
        if (server) {
            fetchMembers(server.id);
            fetchRoles(server.id); // Fix 5: Load roles for role assignment UI
            localStorage.setItem('safezone_last_server', server.id);

            // Auto-select first text channel (Discord behavior)
            const firstText = server.channels.find(c => c.type === 'text');
            if (firstText) setSelectedChannel(firstText);
        } else {
            localStorage.removeItem('safezone_last_server');
        }
    }

    // --- ACTIONS ---

    const handleCreateServer = async (serverName) => {
        try {
            const res = await fetch(getUrl('/server/create'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, name: serverName })
            });
            const data = await res.json();
            if (data.status === 'success') {
                // Open the new/joined server right away instead of leaving the user on the empty screen
                const servers = await fetchServers();
                const target = servers?.find(s => s.id === data.server_id);
                if (target) selectServer(target);
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) {
            console.error(e);
            return false;
        }
    }

    const handleJoinServer = async (inviteCode) => {
        try {
            const res = await fetch(getUrl('/server/join'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, invite_code: inviteCode })
            });
            const data = await res.json();
            if (data.status === 'success') {
                // Open the new/joined server right away instead of leaving the user on the empty screen
                const servers = await fetchServers();
                const target = servers?.find(s => s.id === data.server_id);
                if (target) selectServer(target);
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) {
            console.error(e);
            return false;
        }
    }

    const handleLeaveServer = async (serverId) => {
        if (!window.confirm("Bu sunucudan ayrılmak istiyor musun?")) return;
        try {
            const res = await fetch(getUrl('/server/leave'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, server_id: serverId })
            });
            const data = await res.json();
            if (data.status === 'success') {
                // Only leave the view if it was the open server; clear the ref now so the
                // refresh below (or a servers_changed event) doesn't warn about it
                if (selectedServerRef.current?.id === serverId) {
                    selectedServerRef.current = null;
                    setSelectedServer(null);
                    setSelectedChannel(null);
                }
                await fetchServers();
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) { console.error(e); }
    };

    const handleDeleteServer = async (serverId) => {
        if (!window.confirm("Bu sunucuyu silmek istediğine emin misin? Bu işlem geri alınamaz!")) return;
        try {
            const res = await fetch(getUrl('/server/delete'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, server_id: serverId })
            });
            const data = await res.json();
            if (data.status === 'success') {
                // Only leave the view if it was the open server; clear the ref now so the
                // refresh below (or a servers_changed event) doesn't warn about it
                if (selectedServerRef.current?.id === serverId) {
                    selectedServerRef.current = null;
                    setSelectedServer(null);
                    setSelectedChannel(null);
                }
                await fetchServers();
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) { console.error(e); }
    };

    const kickMember = async (targetUsername) => {
        if (!selectedServer || !window.confirm(`"${targetUsername}" kullanıcısını atmak istediğine emin misin?`)) return;
        try {
            const member = serverMembers.find(m => m.username === targetUsername);
            if (!member) return;
            const memberId = member.user_id || member.id;
            const res = await fetch(getUrl(`/server/${selectedServer.id}/kick`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, target_user_id: memberId })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Kullanıcı atıldı');
                await fetchMembers(selectedServer.id);
            } else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const banMember = async (targetUsername) => {
        if (!selectedServer) return;
        // Cancel = don't ban; empty = ban without a reason
        const reason = window.prompt(`"${targetUsername}" sunucudan yasaklanacak ve davet koduyla geri dönemeyecek.\nSebep (isteğe bağlı):`, '');
        if (reason === null) return;
        try {
            const member = serverMembers.find(m => m.username === targetUsername);
            if (!member) return;
            const memberId = member.user_id || member.id;
            const res = await fetch(getUrl(`/server/${selectedServer.id}/ban`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, target_user_id: memberId, reason: reason.trim() })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Kullanıcı yasaklandı');
                await fetchMembers(selectedServer.id);
            } else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const assignRole = async (targetUser, roleId) => {
        if (!selectedServer) return;
        try {
            // targetUser can be a full member object or a username string
            let userId;
            if (typeof targetUser === 'object') {
                userId = targetUser.user_id || targetUser.id;
            } else {
                const m = serverMembers.find(m => m.username === targetUser);
                userId = m ? (m.user_id || m.id) : null;
            }
            if (!userId) { toast.error('Kullanıcı bulunamadı'); return; }
            const res = await fetch(getUrl(`/server/${selectedServer.id}/roles/${roleId}/assign`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, user_id: userId })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Rol atandı');
                await fetchMembers(selectedServer.id);
            } else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const unassignRole = async (targetUser, roleId) => {
        if (!selectedServer) return;
        try {
            let userId;
            if (typeof targetUser === 'object') {
                userId = targetUser.user_id || targetUser.id;
            } else {
                const m = serverMembers.find(m => m.username === targetUser);
                userId = m ? (m.user_id || m.id) : null;
            }
            if (!userId) { toast.error('Kullanıcı bulunamadı'); return; }
            const res = await fetch(getUrl(`/server/${selectedServer.id}/roles/${roleId}/unassign`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, user_id: userId })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Rol alındı');
                await fetchMembers(selectedServer.id);
            } else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const handleCreateChannel = async (server_id, channelName, type) => {
        try {
            const res = await fetch(getUrl('/channel/create'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    token: authState.token,
                    server_id: server_id,
                    channel_name: channelName,
                    channel_type: type
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                fetchServers(); // Refresh list to show new channel
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) {
            console.error(e);
            return false;
        }
    }

    const handleDeleteChannel = async (channelId) => {
        if (!window.confirm("Bu kanalı silmek istediğine emin misin? Mesajları da silinir.")) return false;
        try {
            const res = await fetch(getUrl('/channel/delete'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    token: authState.token,
                    channel_id: channelId
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                if (selectedChannel?.id === channelId) setSelectedChannel(null);
                fetchServers();
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) {
            console.error(e);
            return false;
        }
    };

    const handleSetChannelPermissions = async (channelId, isPrivate, roleIds) => {
        try {
            const res = await fetch(getUrl('/channel/permissions'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, channel_id: channelId, is_private: isPrivate, role_ids: roleIds })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success(isPrivate ? 'Kanal kilitlendi.' : 'Kanal herkese açıldı.');
                await fetchServers();
                return true;
            }
            toast.error(data.message || 'Kaydedilemedi.');
            return false;
        } catch (e) {
            console.error(e);
            toast.error('Kaydedilemedi.');
            return false;
        }
    };

    const handleRenameChannel = async (channelId, newName, topic, slowmode) => {
        if (!newName || newName.trim() === '') return false;
        try {
            const res = await fetch(getUrl('/channel/rename'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    token: authState.token,
                    channel_id: channelId,
                    new_name: newName.trim(),
                    ...(topic !== undefined ? { topic } : {}),
                    ...(slowmode !== undefined ? { slowmode } : {})
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                if (selectedChannel?.id === channelId) {
                    setSelectedChannel(prev => ({
                        ...prev, name: newName.trim(),
                        ...(topic !== undefined ? { topic } : {}),
                        ...(slowmode !== undefined ? { slowmode } : {}),
                    }));
                }
                fetchServers();
                return true;
            } else {
                toast.error(data.message);
                return false;
            }
        } catch (e) {
            console.error(e);
            return false;
        }
    };

    // --- FRIENDS ---
    const addFriend = async (friendTag) => {
        try {
            const res = await fetch(getUrl('/friends/add'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, friend_tag: friendTag })
            });
            const data = await res.json();
            if (data.status === 'success') { toast.success("Arkadaşlık isteği gönderildi!"); fetchFriends(); return true; }
            else { toast.error(data.message); return false; }
        } catch (e) { console.error(e); return false; }
    }

    const removeFriend = async (friendId) => {
        if (!window.confirm("Arkadaşlıktan çıkarmak istiyor musun?")) return;
        try {
            await fetch(getUrl('/friends/remove'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, friend_id: friendId })
            });
            fetchFriends();
        } catch (e) { console.error(e); }
    }

    const cancelFriendRequest = async (username) => {
        try {
            const res = await fetch(getUrl('/friends/cancel'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, username })
            });
            const data = await res.json();
            if (data.status === 'success') toast.success('İstek geri çekildi.');
            fetchFriends();
        } catch (e) { console.error(e); }
    }

    const respondFriendRequest = async (senderUsername, action) => {
        try {
            const res = await fetch(getUrl('/friends/respond'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, sender_username: senderUsername, action: action })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success(action === 'accept' ? 'Arkadaşlık kabul edildi!' : 'İstek reddedildi.');
            }
            fetchFriends();
        } catch (e) { console.error(e); }
    }

    const blockUser = async (user) => {
        if (!window.confirm(`${user.username || user} engellensin mi? Bu kullanıcıya DM atamaz ve bu kullanıcıdan DM alamazsınız.`)) return;
        try {
            const username = typeof user === 'string' ? user : user.username;
            const res = await fetch(getUrl('/user/block'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, username })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.warning(`${username} engellendi.`);
                // Remove from friends list if they were a friend
                setFriends(prev => prev.filter(f => f.username !== username));
            } else {
                toast.error(data.message || 'Engelleme başarısız.');
            }
        } catch (e) {
            console.error(e);
            toast.error('Bağlantı hatası.');
        }
    }

    return {
        myServers,
        friends, setFriends,
        friendRequests,
        serverMembers, setServerMembers,
        serverRoles,
        selectedServer, selectServer, setSelectedServer,
        selectedChannel, setSelectedChannel,

        fetchServers,
        fetchMembers,
        fetchFriends,
        fetchRoles,

        handleCreateServer,
        handleJoinServer,
        handleLeaveServer,
        handleDeleteServer,
        handleCreateChannel,
        handleDeleteChannel,
        handleRenameChannel,
        handleSetChannelPermissions,

        addFriend,
        removeFriend,
        respondFriendRequest,
        cancelFriendRequest,
        blockUser,
        kickMember,
        banMember,
        assignRole,
        unassignRole
    };
}
