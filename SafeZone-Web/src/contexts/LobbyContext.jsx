import { createContext, useContext } from 'react';
import { useLobby } from '../hooks/useLobby';
import { useAuthContext } from './AuthContext';
import { useUIContext } from './UIContext';
import { useServerContext } from './ServerContext';
import { useChatContext } from './ChatContext';
import { useNotificationContext } from './NotificationContext';

const LobbyContext = createContext(null);

export const LobbyProvider = ({ children }) => {
    const { authState, signOutLocally } = useAuthContext();
    const { unread, showToast } = useUIContext();
    const { fetchServers, fetchFriends, setServerMembers, setFriends, fetchMembers, selectedServer } = useServerContext();
    const { uuid } = useChatContext();
    const notifications = useNotificationContext();

    // Update serverMembers when online users change
    const updateGlobalUsers = (usersArray) => {
        if (!usersArray) return;
        setServerMembers(prev => {
            let changed = false;
            const next = prev.map(m => {
                const up = usersArray.find(u => u.username === m.username);
                if (up) {
                    if (
                        m.avatar_url !== up.avatar_url ||
                        m.display_name !== up.display_name ||
                        m.avatar_color !== up.avatar_color ||
                        m.status !== up.status ||
                        m.custom_status !== up.custom_status
                    ) {
                        changed = true;
                        return { ...m, ...up };
                    }
                }
                return m;
            });
            return changed ? next : prev;
        });
        // Friends list: name, avatar and custom status follow live too (status comes from userStatuses)
        setFriends(prev => {
            let changed = false;
            const next = prev.map(f => {
                const up = usersArray.find(u => u.username === f.username);
                if (up && (f.display_name !== up.display_name || f.avatar_url !== up.avatar_url ||
                    f.avatar_color !== up.avatar_color || f.custom_status !== up.custom_status)) {
                    changed = true;
                    return { ...f, display_name: up.display_name, avatar_url: up.avatar_url, avatar_color: up.avatar_color, custom_status: up.custom_status };
                }
                return f;
            });
            return changed ? next : prev;
        });
    };

    const lobby = useLobby(
        authState,
        uuid,
        fetchServers,
        (sender, disc) => {
            showToast(`${sender}#${disc} sana arkadaşlık isteği gönderdi!`, 'info');
            fetchFriends();
        },
        (sender) => {
            unread.markDMUnread(sender);
        },
        updateGlobalUsers,
        {
            onChannelMessage: (data) => notifications.handleChannelMessage({
                serverId: data.server_id,
                channelId: data.channel_id,
                channelName: data.channel_name,
                sender: data.sender,
                senderName: data.sender_display_name,
                preview: data.preview,
                mentioned: data.mentioned,
                isLocal: false,
            }),
            onDirectMessage: notifications.handleDirectMessage,
            onFriendsChanged: fetchFriends,
            // Servers / channels / members changed somewhere: reload the list and the open server's members
            onServersChanged: async () => {
                const servers = await fetchServers();
                if (selectedServer && servers?.some(s => s.id === selectedServer.id)) fetchMembers(selectedServer.id);
            },
            onSessionRevoked: () => signOutLocally('Bu cihazdaki oturum kapatıldı. Devam etmek için tekrar giriş yap.'),
        }
    );

    return <LobbyContext.Provider value={lobby}>{children}</LobbyContext.Provider>;
};

export const useLobbyContext = () => {
    const ctx = useContext(LobbyContext);
    if (!ctx) throw new Error('useLobbyContext must be used inside <LobbyProvider>');
    return ctx;
};

export default LobbyContext;
