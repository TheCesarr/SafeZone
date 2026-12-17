import { createContext, useContext, useRef } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useChat } from '../hooks/useChat';
import { useAuthContext } from './AuthContext';
import { useServerContext } from './ServerContext';
import { useNotificationContext } from './NotificationContext';
import { messageMentionsMe } from '../utils/notificationPrefs';

const ChatContext = createContext(null);

// Shared WebSocket refs — created once, shared across Chat and Voice providers
export const chatWsRef = { current: null };
export const roomWsRef = { current: null };

export const ChatProvider = ({ children }) => {
    const { authState } = useAuthContext();
    const { selectedChannel, selectedServer } = useServerContext();
    const notifications = useNotificationContext();
    const selectedServerRef = useRef(null);
    selectedServerRef.current = selectedServer;

    const uuid = useRef(localStorage.getItem('safezone_uuid') || uuidv4());
    const selectedChannelRef = useRef(null);

    const chat = useChat(
        authState,
        uuid,
        chatWsRef,
        roomWsRef,
        (msg) => {
            // A message in the channel that is open: no unread badge, but a sound /
            // desktop notification when the window is in the background (per settings)
            const channel = selectedChannelRef.current;
            if (!channel) return;
            notifications.handleChannelMessage({
                serverId: selectedServerRef.current?.id,
                channelId: channel.id,
                channelName: channel.name,
                sender: msg.sender,
                preview: msg.text || (msg.attachment_url ? '📎 Dosya' : ''),
                mentioned: messageMentionsMe(msg, authState.user?.username),
                isLocal: true,
            });
        }
    );

    // Keep selectedChannelRef in sync
    if (selectedChannel) selectedChannelRef.current = selectedChannel;

    const value = {
        ...chat,
        uuid,
        selectedChannelRef,
    };

    return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
};

export const useChatContext = () => {
    const ctx = useContext(ChatContext);
    if (!ctx) throw new Error('useChatContext must be used inside <ChatProvider>');
    return ctx;
};

export default ChatContext;
