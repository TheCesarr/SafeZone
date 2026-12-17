import { useEffect, useState } from 'react';
import { AuthProvider } from './contexts/AuthContext';
import { UIProvider } from './contexts/UIContext';
import { ServerProvider } from './contexts/ServerContext';
import { NotificationProvider } from './contexts/NotificationContext';
import { ChatProvider } from './contexts/ChatContext';
import { VoiceProvider } from './contexts/VoiceContext';
import { LobbyProvider } from './contexts/LobbyContext';
import { initServerUrl, isServerUrlReady } from './utils/api';

/**
 * AppProviders — nests all context providers in dependency order:
 *
 *   Auth → UI → Server → Notification → Chat → Voice → Lobby
 *
 * Each provider can safely consume all providers above it.
 * Components only subscribe to the contexts they need,
 * preventing cascading re-renders from unrelated state.
 *
 * The providers mount only after initServerUrl() has resolved the server
 * (server-config.json via Electron IPC, or VITE_SERVER_URL). Child effects run
 * before parent effects, so starting it here and rendering the app at once let
 * the first requests (token check, conversations) go out before the address was known.
 */
const AppProviders = ({ children }) => {
    const [ready, setReady] = useState(isServerUrlReady);
    useEffect(() => {
        if (ready) return;
        initServerUrl().then(() => setReady(true));
    }, [ready]);

    if (!ready) return <div className="sz-boot" aria-busy="true" aria-label="SafeZone yükleniyor" />;

    return (
        <AuthProvider>
            <UIProvider>
                <ServerProvider>
                    <NotificationProvider>
                        <ChatProvider>
                            <VoiceProvider>
                                <LobbyProvider>
                                    {children}
                                </LobbyProvider>
                            </VoiceProvider>
                        </ChatProvider>
                    </NotificationProvider>
                </ServerProvider>
            </UIProvider>
        </AuthProvider>
    );
};

export default AppProviders;
