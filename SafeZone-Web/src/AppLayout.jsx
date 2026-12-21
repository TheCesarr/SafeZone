import React, { useState, useRef, useCallback, useEffect, useMemo, lazy, Suspense } from 'react';
import { AtSign, Hash, Home, MessageSquareText, Volume2 } from 'lucide-react';
import { useAuthContext } from './contexts/AuthContext';
import { useUIContext } from './contexts/UIContext';
import { useServerContext } from './contexts/ServerContext';
import { useChatContext } from './contexts/ChatContext';
import { useVoiceContext } from './contexts/VoiceContext';
import { useLobbyContext } from './contexts/LobbyContext';
import toast from './utils/toast';
import { copyInvite } from './utils/copyInvite';
import { extractInviteCode } from './utils/links';
import { PERMISSIONS, hasPermission } from './utils/permissions';

import ServerSidebar from './components/ServerSidebar';
import ChannelList from './components/ChannelList';
import ChatArea from './components/ChatArea';
import MemberList from './components/MemberList';
import VoiceRoom from './components/VoiceRoom';
import FriendsDashboard from './components/FriendsDashboard';
import ChannelSettingsModal from './components/ChannelSettingsModal';
import ReportModal from './components/ReportModal';
import { preloadEmojiPickerWhenIdle } from './utils/lazyEmojiPicker';

// Opened on demand: kept out of the startup bundle
import ErrorBoundary from './components/ErrorBoundary';
const ServerSettings = lazy(() => import('./components/ServerSettings'));
const SettingsPanel = lazy(() => import('./components/SettingsPanel'));
const AdminDashboard = lazy(() => import('./components/AdminDashboard'));
import CommandPalette from './components/CommandPalette';
import StreamOverlay from './components/StreamOverlay';
import Modal from './components/Modal';
import UpdateNotifier from './components/UpdateNotifier';
import { ServerContextMenu, UserContextMenu, MessageContextMenu, ChannelContextMenu } from './components/ContextMenus';
import ToastContainer from './components/common/Toast';
import StatusDot from './components/common/StatusDot';
import { getUrl } from './utils/api';
import { saveUserVolume, getUserVolume } from './utils/userVolumes';

const MemoChannelList = React.memo(ChannelList);
const MemoChatArea = React.memo(ChatArea);
const MemoMemberList = React.memo(MemberList);
const MemoServerSidebar = React.memo(ServerSidebar);
const MemoVoiceRoom = React.memo(VoiceRoom);

const AppLayout = () => {
    // --- Contexts ---
    const {
        authState, buildType, adminView, setAdminView,
        handleLogout: hookLogout, updateUser,
    } = useAuthContext();

    const {
        colors, theme, setTheme, toasts, removeToast, unread,
        showCommandPalette, setShowCommandPalette,
        inputDevices, outputDevices,
        selectedInputId, setSelectedInputId,
        selectedOutputId, setSelectedOutputId,
        audioSettings, setAudioSettings,
        keybinds, setKeybind, clearKeybind, isPTTMode, setIsPTTMode, getFriendlyName,
    } = useUIContext();

    const serverData = useServerContext();
    const chat = useChatContext();
    const webrtc = useVoiceContext();
    const lobby = useLobbyContext();

    // --- Local UI state (only layout-level concerns remain here) ---
    const [showCreateServer, setShowCreateServer] = useState(false);
    const [showJoinServer, setShowJoinServer] = useState(false);
    const [modalInput, setModalInput] = useState('');

    const [showChannelCreateModal, setShowChannelCreateModal] = useState(false);
    const [editingChannel, setEditingChannel] = useState(null);
    const [newChannelName, setNewChannelName] = useState('');
    const [newChannelType, setNewChannelType] = useState('text');

    const [contextMenu, setContextMenu] = useState(null);
    const [userContextMenu, setUserContextMenu] = useState(null);

    const [showSettings, setShowSettings] = useState(false);
    const [showServerSettings, setShowServerSettings] = useState(false);
    const [reportMessage, setReportMessage] = useState(null); // channel message being reported

    const [channelListWidth, setChannelListWidth] = useState(240);
    const [memberListWidth] = useState(240);
    // Member list beside text channels: toggled from the header, remembered on this device
    const [showMemberList, setShowMemberList] = useState(() => localStorage.getItem('safezone_member_list') !== '0');
    const toggleMemberList = useCallback(() => setShowMemberList(v => {
        localStorage.setItem('safezone_member_list', v ? '0' : '1');
        return !v;
    }), []);
    // ChatArea renders its header buttons (pins, members, search) into this slot
    const [headerActionsEl, setHeaderActionsEl] = useState(null);
    const [isResizing, setIsResizing] = useState(null);
    const resizeStartX = useRef(0);
    const resizeStartWidth = useRef(0);

    const [showFriendsList, setShowFriendsList] = useState(false);

    // --- Clicked desktop notification: open the channel / DM it came from ---
    const navigateRef = useRef(null);
    navigateRef.current = (target) => {
        if (!target) return;
        if (target.dm) {
            // Not a friend? Fall back to the server member so the header shows their display name
            const friend = serverData.friends?.find(f => f.username === target.dm)
                || serverData.serverMembers?.find(m => m.username === target.dm)
                || { username: target.dm };
            serverData.selectServer(null);
            // Home view, so the sidebar lists DMs instead of "pick a server"
            setShowFriendsList(true);
            lobby.startDM(friend);
            unread.markDMRead(target.dm);
            return;
        }
        const server = serverData.myServers?.find(s => s.id === target.serverId);
        const channel = server?.channels?.find(c => c.id === target.channelId);
        if (!server || !channel) return; // left the server or lost access meanwhile
        serverData.selectServer(server);
        serverData.setSelectedChannel(channel);
        unread.markChannelRead(channel.id);
    };
    useEffect(() => {
        const onNavigate = (e) => navigateRef.current?.(e.detail);
        window.addEventListener('safezone:navigate', onNavigate);
        return () => window.removeEventListener('safezone:navigate', onNavigate);
    }, []);
    // The emoji picker is code-split; fetch it in the background once the app is idle
    useEffect(() => { preloadEmojiPickerWhenIdle(); }, []);

    // --- Channel selection effect ---
    useEffect(() => {
        if (serverData.selectedChannel) {
            // Note: currentChannelId is set inside connectToChannel/fetchChannelMessages (single source of truth)
            unread.markChannelRead(serverData.selectedChannel.id);
            if (serverData.selectedChannel.type === 'voice') {
                const userPerms = serverData.selectedServer?.my_permissions || 0;
                const isOwner = serverData.selectedServer?.owner_id === authState.user?.id;
                const isAdmin = (userPerms & 8) === 8;
                const canSpeakPerm = (userPerms & 2048) === 2048;
                const hasSpeak = isOwner || isAdmin || canSpeakPerm;
                
                webrtc.connectToRoom(serverData.selectedChannel, hasSpeak);
            } else {
                chat.connectToChannel(serverData.selectedChannel);
                chat.fetchChannelMessages(serverData.selectedChannel.id);
            }
        }
        // Keyed on the channel's identity: a refreshed server list or a rename/slow-mode change
        // hands over a new object for the same channel, which must not reconnect and reload it
    }, [serverData.selectedChannel?.id, serverData.selectedChannel?.type]); // eslint-disable-line react-hooks/exhaustive-deps

    // --- Helpers ---
    const doLogout = useCallback(() => {
        webrtc.disconnectVoice();
        hookLogout();
    }, [webrtc, hookLogout]);

    const handleResizeStart = useCallback((e, panel) => {
        e.preventDefault();
        setIsResizing(panel);
        resizeStartX.current = e.clientX;
        resizeStartWidth.current = panel === 'channel' ? channelListWidth : memberListWidth;
    }, [channelListWidth, memberListWidth]);

    const handleResizeMove = useCallback((e) => {
        if (!isResizing) return;
        const delta = e.clientX - resizeStartX.current;
        if (isResizing === 'channel') setChannelListWidth(Math.max(180, Math.min(600, resizeStartWidth.current + delta)));
    }, [isResizing]);

    const handleResizeEnd = useCallback(() => setIsResizing(null), []);

    useEffect(() => {
        if (isResizing) {
            document.addEventListener('mousemove', handleResizeMove);
            document.addEventListener('mouseup', handleResizeEnd);
            return () => {
                document.removeEventListener('mousemove', handleResizeMove);
                document.removeEventListener('mouseup', handleResizeEnd);
            };
        }
    }, [isResizing, handleResizeMove, handleResizeEnd]);

    const handleServerRightClick = useCallback((e, server) => {
        e.preventDefault();
        setContextMenu({ x: e.clientX, y: e.clientY, serverId: server.id });
    }, []);

    // Stable handle, so the memoised callback below doesn't change every render
    const fetchConversationsRef = useRef(lobby.fetchConversations);
    fetchConversationsRef.current = lobby.fetchConversations;
    // Profile card "send message": deliver the typed text (if any), then open that DM
    const handleOpenDM = useCallback(async (username, text) => {
        if (text) {
            try {
                await fetch(getUrl('/dm/send'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: authState.token, receiver_username: username, content: text })
                });
                fetchConversationsRef.current();
            } catch (e) {
                console.error(e);
                toast.error('Mesaj gönderilemedi.');
            }
        }
        navigateRef.current({ dm: username });
    }, [authState.token]);
    const handleEditProfile = useCallback(() => setShowSettings(true), []);
    const openDMByName = useCallback((username) => navigateRef.current({ dm: username }), []);

    // Unread DMs as rail shortcuts (newest conversation first, at most 5), minus the one open now
    const unreadDMUsers = useMemo(() => {
        const names = [...(unread.unreadDMs || [])].filter(n => n !== lobby.selectedDM?.username);
        const find = (n) => lobby.conversations.find(c => c.username === n)
            || serverData.friends?.find(f => f.username === n)
            || { username: n };
        const rank = (n) => { const i = lobby.conversations.findIndex(c => c.username === n); return i < 0 ? 1e9 : i; };
        return names.sort((a, b) => rank(a) - rank(b)).slice(0, 5).map(find);
    }, [unread.unreadDMs, lobby.selectedDM?.username, lobby.conversations, serverData.friends]);

    // Friendship buttons under the DM welcome, depending on where the two of you stand
    const dmWelcomeActions = (() => {
        const dm = lobby.selectedDM;
        if (!dm) return null;
        const friend = serverData.friends?.find(f => f.username === dm.username);
        const incoming = serverData.friendRequests?.incoming?.some(r => r.username === dm.username);
        const outgoing = serverData.friendRequests?.outgoing?.some(r => r.username === dm.username);
        if (friend) {
            return <button type="button" className="sz-welcome-btn" onClick={() => serverData.removeFriend(friend.id)}>Arkadaşlıktan Çıkar</button>;
        }
        if (incoming) {
            return (
                <>
                    <button type="button" className="sz-welcome-btn is-primary" onClick={() => serverData.respondFriendRequest(dm.username, 'accept')}>İsteği Kabul Et</button>
                    <button type="button" className="sz-welcome-btn" onClick={() => serverData.respondFriendRequest(dm.username, 'reject')}>Yoksay</button>
                </>
            );
        }
        if (outgoing) {
            return <button type="button" className="sz-welcome-btn" disabled>Arkadaşlık İsteği Gönderildi</button>;
        }
        if (!dm.discriminator) return null;
        return <button type="button" className="sz-welcome-btn is-primary" onClick={() => serverData.addFriend(`${dm.username}#${dm.discriminator}`)}>Arkadaş Ekle</button>;
    })();

    const handleUserContextMenu = useCallback((e, user) => {
        e.preventDefault();
        e.stopPropagation();
        setUserContextMenu({ x: e.clientX, y: e.clientY, user });
    }, []);

    const handleRemoteVolume = useCallback((userId, vol) => {
        saveUserVolume(userId, vol); // remembered, and applied again on the next connection
        const pc = webrtc.peerConnections.current?.[userId];
        if (pc && pc._gainNode) { pc._gainNode.gain.value = vol; vol = 1.0; }
        if (!webrtc.remoteAudioRefs.current) return;
        const safeVol = Math.max(0, Math.min(1, vol));
        const audios = webrtc.remoteAudioRefs.current[userId];
        if (Array.isArray(audios)) audios.forEach(a => { if (a) a.volume = safeVol; });
        else if (audios) audios.volume = safeVol;
    }, [webrtc]);

    const handleRemoteMute = useCallback((userId) => {
        if (!webrtc.remoteAudioRefs.current) return;
        const audios = webrtc.remoteAudioRefs.current[userId];
        const isMuted = Array.isArray(audios) ? audios[0]?.muted : audios?.muted;
        if (Array.isArray(audios)) audios.forEach(a => { if (a) a.muted = !isMuted; });
        else if (audios) audios.muted = !isMuted;
        setUserContextMenu(prev => (prev?.user ? { ...prev } : prev)); // refresh only an open menu
    }, [webrtc]);

    const handleShareServer = useCallback((serverId) => {
        const srv = serverData.myServers.find(s => s.id === serverId);
        if (srv?.invite_code) copyInvite(srv.invite_code);
        setContextMenu(null);
    }, [serverData.myServers]);

    // safezone://davet/KOD from the website: open the join dialog with the code filled in.
    // The user still confirms with "Katıl"; a link never joins a server on its own.
    useEffect(() => {
        if (!window.SAFEZONE_API?.onDeepLink) return undefined;
        return window.SAFEZONE_API.onDeepLink((link) => {
            if (link?.type !== 'invite' || !link.code) return;
            setShowCreateServer(false);
            setModalInput(link.code);
            setShowJoinServer(true);
        });
    }, []);

    useEffect(() => { const c = () => setContextMenu(null); if (contextMenu) document.addEventListener('click', c); return () => document.removeEventListener('click', c); }, [contextMenu]);
    useEffect(() => { const c = () => setUserContextMenu(null); if (userContextMenu) document.addEventListener('click', c); return () => document.removeEventListener('click', c); }, [userContextMenu]);

    // --- Admin View ---
    if (authState.user?.is_sysadmin && adminView && buildType === 'admin') {
        return (
            <Suspense fallback={<div className="sz-lazy-screen" role="status">Yönetim paneli yükleniyor…</div>}>
                <AdminDashboard
                    authState={authState}
                    onLogout={doLogout}
                    colors={colors}
                    onJoinServer={(server) => { setAdminView(false); if (server) serverData.selectServer(server); }}
                    onSwitchToClient={() => setAdminView(false)}
                />
            </Suspense>
        );
    }

    // --- Main Layout ---
    return (
        <div style={{ display: 'flex', flexDirection: 'row', width: '100vw', height: '100vh', background: colors.background, color: colors.text, overflow: 'hidden' }}>

            {/* SIDEBAR */}
            <MemoServerSidebar
                myServers={serverData.myServers}
                selectedServer={serverData.selectedServer}
                showFriendsList={showFriendsList || !serverData.selectedServer}
                unreadChannels={unread.unreadChannels}
                unreadDMUsers={unreadDMUsers}
                onOpenDM={openDMByName}
                friendRequestsCount={serverData.friendRequests.incoming.length}
                onServerClick={(s) => { serverData.selectServer(s); setShowFriendsList(false); lobby.setSelectedDM(null); }}
                onFriendsClick={() => { setShowFriendsList(true); serverData.selectServer(null); lobby.setSelectedDM(null); }}
                onCreateServerClick={() => setShowCreateServer(true)}
                onJoinServerClick={() => setShowJoinServer(true)}
                onSettingsClick={() => setShowSettings(true)}
                handleServerRightClick={handleServerRightClick}
                colors={colors}
                isSysAdmin={authState.user?.is_sysadmin && buildType === 'admin'}
                onAdminClick={() => setAdminView(true)}
            />

            {/* CHANNEL / FRIENDS LIST */}
            <MemoChannelList
                colors={colors}
                width={channelListWidth}
                showFriendsList={showFriendsList || !serverData.selectedServer}
                friendRequests={serverData.friendRequests.incoming || []}
                friends={serverData.friends}
                onlineUserIds={lobby.onlineUserIds}
                userStatuses={lobby.userStatuses}
                conversations={lobby.conversations}
                selectedDM={lobby.selectedDM}
                onOpenFriends={() => lobby.setSelectedDM(null)}
                selectedServer={serverData.selectedServer}
                serverMembers={serverData.serverMembers}
                setShowChannelCreateModal={setShowChannelCreateModal}
                unreadChannels={unread.unreadChannels}
                unreadDMs={unread.unreadDMs}
                handleChannelClick={(ch) => { serverData.setSelectedChannel(ch); unread.markChannelRead(ch.id); }}
                handleStartDM={(friend) => { lobby.startDM(friend); unread.markDMRead(friend.username); }}
                setContextMenu={setContextMenu}
                handleUserContextMenu={handleUserContextMenu}
                selectedChannel={serverData.selectedChannel}
                activeVoiceChannel={webrtc.activeVoiceChannel}
                roomDetails={lobby.roomDetails}
                speakingUsers={webrtc.speakingUsers}
                voiceStates={webrtc.voiceStates}
                authState={authState}
                isMuted={webrtc.isMuted}
                isDeafened={webrtc.isDeafened}
                isNoiseCancelled={webrtc.isNoiseCancelled}
                ping={lobby.ping}
                onDisconnect={webrtc.disconnectVoice}
                onToggleMute={webrtc.toggleMute}
                onToggleDeafen={webrtc.toggleDeafen}
                onToggleNoiseCancellation={webrtc.toggleNoiseCancellation}
                onStatusChange={lobby.handleStatusChange}
                onScreenShare={webrtc.startScreenShare}
                stopScreenShare={webrtc.stopScreenShare}
                isScreenSharing={webrtc.isScreenSharing}
                isCameraOn={webrtc.isCameraOn}
                canSpeak={webrtc.canSpeak}
                handleServerSettings={() => setShowServerSettings(true)}
                serverMenuOpen={!!contextMenu?.fromHeader && contextMenu?.serverId === serverData.selectedServer?.id}
                onCreateChannel={(type) => { setNewChannelType(type); setShowChannelCreateModal(true); }}
                onEditChannel={(ch) => setEditingChannel(ch)}
            >
                <div onMouseDown={(e) => handleResizeStart(e, 'channel')} style={{ position: 'absolute', top: 0, right: -2, width: '4px', height: '100%', cursor: 'ew-resize', zIndex: 10 }} />
            </MemoChannelList>

            {/* MAIN AREA */}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: colors.background, order: 3 }}>
                {/* Header: 48px bar with a hairline shadow, like the rest of the top edges.
                    The Friends page on home draws its own bar with tabs. */}
                {(lobby.selectedDM || serverData.selectedServer) && (
                <div style={{ height: '48px', boxSizing: 'border-box', padding: '0 16px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: colors.background, boxShadow: `0 1px 0 ${colors.divider}, 0 2px 2px rgba(0,0,0,0.06)`, zIndex: 2 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: '1 1 auto' }}>
                        {/* '#' only makes sense for a channel; the home/friends view gets its own icon and title */}
                        {lobby.selectedDM && (() => {
                            // DM: the other person's avatar with their presence, like a profile chip
                            const dm = lobby.selectedDM;
                            const st = lobby.onlineUserIds.includes(dm.username) ? (lobby.userStatuses[dm.username] || 'online') : 'offline';
                            return (
                                <div style={{ position: 'relative', width: '24px', height: '24px', borderRadius: '50%', flexShrink: 0, background: dm.avatar_color || colors.accent, color: '#fff', fontSize: '10px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                    {dm.avatar_url ? <img src={getUrl(dm.avatar_url)} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} /> : dm.username.slice(0, 2).toUpperCase()}
                                    <StatusDot status={st} size={8} ring={colors.background} style={{ right: -3, bottom: -3 }} />
                                </div>
                            );
                        })()}
                        {!lobby.selectedDM && (() => {
                            const HeaderIcon = lobby.selectedDM ? AtSign
                                : serverData.selectedChannel?.type === 'voice' ? Volume2
                                    : (serverData.selectedChannel || serverData.selectedServer) ? Hash : Home;
                            return <HeaderIcon size={22} color={colors.textMuted} aria-hidden="true" />;
                        })()}
                        <span style={{ fontWeight: 600, fontSize: '16px', color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0, maxWidth: '50%' }}>{lobby.selectedDM ? (lobby.selectedDM.display_name || lobby.selectedDM.username) : (serverData.selectedChannel?.name || (serverData.selectedServer ? 'Kanal seçin' : 'Ana Sayfa'))}</span>
                        {(() => {
                            // Topic from the server list, so edits by others show up without reselecting the channel
                            if (lobby.selectedDM || serverData.selectedChannel?.type !== 'text') return null;
                            const live = serverData.selectedServer?.channels?.find(c => c.id === serverData.selectedChannel.id);
                            const topic = (live?.topic ?? serverData.selectedChannel.topic ?? '').trim();
                            if (!topic) return null;
                            return (
                                <>
                                    <div aria-hidden="true" style={{ width: '1px', height: '24px', background: colors.border, margin: '0 4px', flexShrink: 0 }} />
                                    <span title={topic} style={{ fontSize: '14px', color: colors.textSecondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{topic}</span>
                                </>
                            );
                        })()}
                    </div>
                    <div ref={setHeaderActionsEl} style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0, marginLeft: '16px' }} />
                </div>
                )}

                {/* Content */}
                <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                    {(serverData.selectedChannel?.type === 'text' || lobby.selectedDM) ? (
                        <>
                            <MemoChatArea
                                colors={colors}
                                selectedChannel={serverData.selectedChannel}
                                selectedDM={lobby.selectedDM}
                                messages={lobby.selectedDM ? lobby.dmHistory : chat.messages}
                                dmHistory={lobby.dmHistory}
                                currentUser={authState.user}
                                inputText={chat.inputText}
                                setInputText={chat.setInputText}
                                onSendMessage={chat.sendChatMessage}
                                slowmodeUntil={chat.slowmodeUntil}
                                onSendDM={() => { lobby.sendDM(chat.inputText); chat.setInputText(''); }}
                                handleTyping={lobby.selectedDM ? lobby.sendDMTyping : chat.handleTyping}
                                typingUsers={lobby.selectedDM ? (lobby.dmTypingUser ? new Set([lobby.dmTypingUser]) : new Set()) : chat.typingUsers}
                                attachment={chat.attachment}
                                setAttachment={chat.setAttachment}
                                isUploading={chat.isUploading}
                                handleFileSelect={chat.handleFileSelect}
                                setAttachmentOriginal={chat.setAttachmentOriginal}
                                handleMessageContextMenu={chat.handleMessageContextMenu}
                                editingMessageId={chat.editingMessageId}
                                setEditingMessageId={chat.setEditingMessageId}
                                editText={chat.editText}
                                setEditText={chat.setEditText}
                                submitEdit={lobby.selectedDM
                                    ? () => lobby.editDM(chat.editingMessageId, chat.editText).then(() => chat.setEditingMessageId(null))
                                    : chat.submitEdit}
                                handleDeleteMessage={lobby.selectedDM ? lobby.deleteDM : chat.handleDeleteMessage}
                                onlineMembers={serverData.serverMembers || []}
                                serverMembers={serverData.serverMembers || []}
                                loadMoreMessages={lobby.selectedDM ? lobby.loadMoreDMs : chat.loadMoreMessages}
                                hasMore={lobby.selectedDM ? lobby.dmHasMore : chat.hasMore}
                                isLoadingMore={lobby.selectedDM ? lobby.dmIsLoadingMore : chat.isLoadingMore}
                                replyingTo={chat.replyingTo}
                                setReplyingTo={chat.setReplyingTo}
                                activeEmojiPickerId={chat.activeEmojiPickerId}
                                myPermissions={serverData.selectedServer?.my_permissions}
                                setActiveEmojiPickerId={chat.setActiveEmojiPickerId}
                                emojiPickerPosition={chat.emojiPickerPosition}
                                setEmojiPickerPosition={chat.setEmojiPickerPosition}
                                authToken={authState.token}
                                setMessages={lobby.selectedDM ? lobby.setDmHistory : chat.setMessages}
                                serverRoles={serverData.serverRoles || []}
                                onOpenDM={handleOpenDM}
                                onEditProfile={handleEditProfile}
                                dmWelcomeActions={dmWelcomeActions}
                                selectedServer={serverData.selectedServer}
                                onRoleToggled={() => serverData.fetchMembers(serverData.selectedServer?.id)}
                                headerActionsTarget={headerActionsEl}
                                showMemberList={showMemberList}
                                onToggleMemberList={toggleMemberList}
                            />

                            {serverData.selectedChannel?.type === 'text' && !lobby.selectedDM && showMemberList && (
                                <MemoMemberList
                                    members={serverData.serverMembers}
                                    onlineUserIds={lobby.onlineUserIds}
                                    userStatuses={lobby.userStatuses}
                                    colors={colors}
                                    width={memberListWidth}
                                    onResizeStart={handleResizeStart}
                                    handleUserContextMenu={handleUserContextMenu}
                                    serverRoles={serverData.serverRoles || []}
                                    currentUser={authState.user}
                                    selectedServer={serverData.selectedServer}
                                    authToken={authState.token}
                                    onRoleToggled={() => serverData.fetchMembers(serverData.selectedServer?.id)}
                                    onOpenDM={handleOpenDM}
                                    onEditProfile={handleEditProfile}
                                />
                            )}
                        </>
                    ) : (serverData.selectedChannel?.type === 'voice') ? (
                        <MemoVoiceRoom
                            colors={colors}
                            connectedUsers={webrtc.connectedUsers}
                            speakingUsers={webrtc.speakingUsers}
                            voiceStates={webrtc.voiceStates}
                            channelName={serverData.selectedChannel.name}
                            remoteStreams={webrtc.remoteStreams}
                            activeUsersRef={{ current: webrtc.connectedUsers }}
                            isScreenSharing={webrtc.isScreenSharing}
                            screenStreamRef={webrtc.screenStreamRef}
                            remoteScreenStreams={webrtc.remoteScreenStreams}
                            remoteCameraStreams={webrtc.remoteCameraStreams}
                            localCameraStream={webrtc.localCameraStream}
                            isCameraOn={webrtc.isCameraOn}
                            onToggleCamera={webrtc.isCameraOn ? webrtc.stopCamera : webrtc.startCamera}
                            remoteAudioRefs={webrtc.remoteAudioRefs}
                            serverMembers={serverData.serverMembers}
                            screenSources={webrtc.screenSources}
                            startScreenShareWithSource={webrtc.startScreenShareWithSource}
                            onCancelScreenPicker={() => webrtc.setScreenSources([])}
                            isConnected={webrtc.activeVoiceChannel?.id === serverData.selectedChannel.id}
                            myUsername={authState.user?.username}
                            isMuted={webrtc.isMuted}
                            isDeafened={webrtc.isDeafened}
                            canSpeak={webrtc.canSpeak}
                            onToggleMute={webrtc.toggleMute}
                            onToggleDeafen={webrtc.toggleDeafen}
                            onScreenShare={webrtc.startScreenShare}
                            stopScreenShare={webrtc.stopScreenShare}
                            onDisconnect={webrtc.disconnectVoice}
                            onJoin={() => webrtc.connectToRoom(serverData.selectedChannel)}
                            previewUsers={lobby.roomDetails?.[serverData.selectedChannel.id] || []}
                            inviteCode={serverData.selectedServer?.invite_code}
                            onVolumeChange={handleRemoteVolume}
                            onToggleUserMute={handleRemoteMute}
                        />
                    ) : serverData.selectedServer ? (
                        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: colors.textMuted, fontSize: '15px' }}>
                            Soldan bir kanal seç.
                        </div>
                    ) : (
                        <FriendsDashboard
                            friends={serverData.friends}
                            friendRequests={serverData.friendRequests}
                            onlineUserIds={lobby.onlineUserIds}
                            userStatuses={lobby.userStatuses}
                            handleAddFriend={serverData.addFriend}
                            handleRemoveFriend={serverData.removeFriend}
                            handleRespondRequest={serverData.respondFriendRequest}
                            handleCancelRequest={serverData.cancelFriendRequest}
                            handleStartDM={(friend) => { lobby.startDM(friend); unread.markDMRead(friend.username); }}
                        />
                    )}
                </div>
            </div>

            {/* --- GLOBAL PERSISTENT AUDIO --- */}
            {webrtc.connectedUsers.map(user => (
                <audio
                    key={user.uuid || user.username}
                    ref={el => {
                        if (!webrtc.remoteAudioRefs?.current) return;
                        const key = user.uuid || user.username;
                        // Unmounting (they left): drop the entry so no loop meets a null element
                        if (!el) { delete webrtc.remoteAudioRefs.current[key]; return; }
                        if (!webrtc.remoteAudioRefs.current[key]) webrtc.remoteAudioRefs.current[key] = [];
                        webrtc.remoteAudioRefs.current[key][0] = el;
                        if (el && webrtc.remoteStreams && webrtc.remoteStreams[key]) {
                            if (el.srcObject !== webrtc.remoteStreams[key]) el.srcObject = webrtc.remoteStreams[key];
                        }
                    }}
                    autoPlay
                    playsInline
                    onPlay={(e) => {
                        if (selectedOutputId && selectedOutputId !== 'default' && e.target.setSinkId) {
                            e.target.setSinkId(selectedOutputId).catch(console.error);
                        }
                    }}
                />
            ))}

            {/* MODALS */}
            {showCreateServer && (
                <Modal title="Sunucu Oluştur" onClose={() => { setShowCreateServer(false); setModalInput(''); }} colors={colors}>
                    <p style={{ color: colors.textSecondary, marginTop: 0, marginBottom: '16px' }}>Yeni sunucunun adı ne olsun?</p>
                    <input autoFocus type="text" placeholder="Sunucu Adı" value={modalInput} onChange={e => setModalInput(e.target.value)} onKeyDown={async e => { if (e.key === 'Enter') { const ok = await serverData.handleCreateServer(modalInput); if (ok) { setShowCreateServer(false); setModalInput(''); setShowFriendsList(false); lobby.setSelectedDM(null); } } }} style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '4px', border: 'none', background: colors.rail, color: colors.text, fontSize: '15px' }} />
                    <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '16px' }}>
                        <button onClick={() => { setShowCreateServer(false); setModalInput(''); }} style={{ padding: '8px 16px', background: 'transparent', color: colors.text, border: 'none', cursor: 'pointer' }}>İptal</button>
                        <button onClick={async () => { const ok = await serverData.handleCreateServer(modalInput); if (ok) { setShowCreateServer(false); setModalInput(''); setShowFriendsList(false); lobby.setSelectedDM(null); } }} style={{ padding: '8px 16px', background: colors.accent, color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Oluştur</button>
                    </div>
                </Modal>
            )}

            {showJoinServer && (
                <Modal title="Sunucuya Katıl" onClose={() => { setShowJoinServer(false); setModalInput(''); }} colors={colors}>
                    <p style={{ color: colors.textSecondary, marginTop: 0, marginBottom: '16px' }}>Arkadaşının attığı davet kodunu ya da linkini yapıştır.</p>
                    <input autoFocus type="text" placeholder="Davet kodu veya linki" value={modalInput} onChange={e => setModalInput(e.target.value)} onKeyDown={async e => { if (e.key === 'Enter') { const ok = await serverData.handleJoinServer(extractInviteCode(modalInput)); if (ok) { setShowJoinServer(false); setModalInput(''); setShowFriendsList(false); lobby.setSelectedDM(null); } } }} style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '4px', border: 'none', background: colors.rail, color: colors.text, fontSize: '15px' }} />
                    <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '16px' }}>
                        <button onClick={() => { setShowJoinServer(false); setModalInput(''); }} style={{ padding: '8px 16px', background: 'transparent', color: colors.text, border: 'none', cursor: 'pointer' }}>İptal</button>
                        <button onClick={async () => { const ok = await serverData.handleJoinServer(extractInviteCode(modalInput)); if (ok) { setShowJoinServer(false); setModalInput(''); setShowFriendsList(false); lobby.setSelectedDM(null); } }} style={{ padding: '8px 16px', background: colors.accent, color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Katıl</button>
                    </div>
                </Modal>
            )}

            {showChannelCreateModal && (
                <Modal title="Kanal Oluştur" onClose={() => setShowChannelCreateModal(false)} colors={colors}>
                    <input autoFocus type="text" placeholder="Kanal ismi" value={newChannelName} onChange={e => setNewChannelName(e.target.value)} onKeyDown={async e => { if (e.key === 'Enter') { const ok = await serverData.handleCreateChannel(serverData.selectedServer.id, newChannelName, newChannelType); if (ok) { setShowChannelCreateModal(false); setNewChannelName(''); } } }} style={{ width: '100%', padding: '10px', marginBottom: '16px', borderRadius: '4px', border: 'none', background: colors.rail, color: colors.text, fontSize: '15px' }} />
                    <div style={{ marginBottom: '16px', display: 'flex', gap: '10px' }}>
                        <button onClick={() => setNewChannelType('text')} aria-pressed={newChannelType === 'text'} style={{ flex: 1, padding: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: newChannelType === 'text' ? colors.accent : colors.cardHover, color: newChannelType === 'text' ? '#fff' : colors.text, border: 'none', borderRadius: '4px', cursor: 'pointer' }}><MessageSquareText size={18} aria-hidden="true" /> Yazılı</button>
                        <button onClick={() => setNewChannelType('voice')} aria-pressed={newChannelType === 'voice'} style={{ flex: 1, padding: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: newChannelType === 'voice' ? colors.accent : colors.cardHover, color: newChannelType === 'voice' ? '#fff' : colors.text, border: 'none', borderRadius: '4px', cursor: 'pointer' }}><Volume2 size={18} aria-hidden="true" /> Sesli</button>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                        <button onClick={() => { setShowChannelCreateModal(false); setNewChannelName(''); }} style={{ padding: '8px 16px', background: 'transparent', color: colors.text, border: 'none', cursor: 'pointer' }}>İptal</button>
                        <button onClick={async () => { const ok = await serverData.handleCreateChannel(serverData.selectedServer.id, newChannelName, newChannelType); if (ok) { setShowChannelCreateModal(false); setNewChannelName(''); } }} style={{ padding: '8px 16px', background: colors.accent, color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Oluştur</button>
                    </div>
                </Modal>
            )}


            {/* SETTINGS (code-split: fetched the first time it is opened) */}
            {showSettings && (
            <ErrorBoundary title="Ayarlar açılamadı" onClose={() => setShowSettings(false)}>
            <Suspense fallback={null}>
            <SettingsPanel
                show={showSettings}
                onClose={() => setShowSettings(false)}
                authState={authState}
                onProfileUpdate={updateUser}
                theme={theme}
                setTheme={setTheme}
                colors={colors}
                onLogout={doLogout}
                inputDevices={inputDevices}
                outputDevices={outputDevices}
                selectedInputId={selectedInputId}
                setSelectedInputId={setSelectedInputId}
                selectedOutputId={selectedOutputId}
                setSelectedOutputId={setSelectedOutputId}
                audioSettings={audioSettings}
                setAudioSettings={setAudioSettings}
                keybinds={keybinds}
                setKeybind={setKeybind}
                clearKeybind={clearKeybind}
                isPTTMode={isPTTMode}
                setIsPTTMode={setIsPTTMode}
                getFriendlyName={getFriendlyName}
            />
            </Suspense>
            </ErrorBoundary>
            )}

            {showServerSettings && (
                <ErrorBoundary title="Sunucu ayarları açılamadı" onClose={() => setShowServerSettings(false)}>
                <Suspense fallback={null}>
                    <ServerSettings
                        server={serverData.selectedServer}
                        onClose={() => setShowServerSettings(false)}
                        authState={authState}
                        colors={colors}
                        onRolesChanged={() => { serverData.fetchRoles(serverData.selectedServer?.id); serverData.fetchMembers(serverData.selectedServer?.id); }}
                        onServerUpdated={serverData.fetchServers}
                    />
                </Suspense>
                </ErrorBoundary>
            )}

            {/* CONTEXT MENUS */}
            {contextMenu?.serverId && (
                <ServerContextMenu
                    contextMenu={contextMenu}
                    onDelete={(id) => { serverData.handleDeleteServer(id); setContextMenu(null); }}
                    onLeave={(id) => { serverData.handleLeaveServer(id); setContextMenu(null); }}
                    onShare={handleShareServer}
                    isOwner={serverData.myServers.find(s => s.id === contextMenu.serverId)?.owner_id === authState.user?.id || authState.user?.is_sysadmin}
                    onDone={() => setContextMenu(null)}
                    onSettings={contextMenu.serverId === serverData.selectedServer?.id && hasPermission(serverData.selectedServer?.my_permissions, PERMISSIONS.MANAGE_SERVER)
                        ? () => setShowServerSettings(true) : null}
                    onCreateChannel={contextMenu.serverId === serverData.selectedServer?.id && hasPermission(serverData.selectedServer?.my_permissions, PERMISSIONS.MANAGE_CHANNELS)
                        ? () => { setNewChannelType('text'); setShowChannelCreateModal(true); } : null}
                />
            )}

            {/* Channel settings: rename + lock to roles ("Odayı Düzenle" used to open nothing) */}
            {editingChannel && (
                <ChannelSettingsModal
                    key={editingChannel.id}
                    channel={editingChannel}
                    roles={serverData.serverRoles || []}
                    colors={colors}
                    onClose={() => setEditingChannel(null)}
                    onRename={serverData.handleRenameChannel}
                    onSavePermissions={serverData.handleSetChannelPermissions}
                />
            )}

            {contextMenu?.channelId && (
                <ChannelContextMenu
                    contextMenu={contextMenu}
                    onDelete={(id) => { serverData.handleDeleteChannel(id); setContextMenu(null); }}
                    onEdit={(channelId, channelObj) => { setEditingChannel(serverData.selectedServer?.channels?.find(c => c.id === channelId) || { id: channelId, name: channelObj?.name || '' }); setContextMenu(null); }}
                    myPermissions={serverData.selectedServer?.my_permissions}
                    serverId={serverData.selectedServer?.id}
                    onDone={() => setContextMenu(null)}
                />
            )}

            <UserContextMenu
                // Roles come from the live member list, so the submenu ticks update right after a change
                contextMenu={userContextMenu?.user ? {
                    ...userContextMenu,
                    user: {
                        ...userContextMenu.user,
                        roles: serverData.serverMembers.find(m => m.username === userContextMenu.user.username)?.roles ?? userContextMenu.user.roles,
                    },
                } : userContextMenu}
                onAddFriend={(u) => serverData.addFriend(u.username + '#' + (u.discriminator || '0000'))}
                onBlock={serverData.blockUser}
                onCopyId={(id) => {
                    if (id) navigator.clipboard.writeText(id).then(() => toast.success('Kullanıcı ID kopyalandı.')).catch(() => toast.error('Kopyalanamadı.'));
                    setUserContextMenu(null);
                }}
                isFriend={!!userContextMenu?.user && serverData.friends.some(f => f.username === userContextMenu.user.username)}
                isSelf={!!userContextMenu?.user && userContextMenu.user.username === authState.user?.username}
                onMute={handleRemoteMute}
                onVolumeChange={handleRemoteVolume}
                volume={userContextMenu?.user ? getUserVolume(userContextMenu.user.uuid || userContextMenu.user.username) : 1}
                isMuted={userContextMenu?.user && webrtc.remoteAudioRefs.current[userContextMenu.user.uuid || userContextMenu.user.username]?.[0]?.muted}
                myPermissions={serverData.selectedServer?.my_permissions}
                onKick={(u) => { serverData.kickMember(u.username); setUserContextMenu(null); }}
                onBan={(u) => { serverData.banMember(u.username); setUserContextMenu(null); }}
                onAssignRole={(u, roleId) => serverData.assignRole(u, roleId)}
                onUnassignRole={(u, roleId) => serverData.unassignRole(u, roleId)}
                serverRoles={serverData.serverRoles}
            />

            <MessageContextMenu
                contextMenu={chat.messageContextMenu}
                currentUser={authState.user}
                myPermissions={serverData.selectedServer?.my_permissions}
                onDelete={lobby.selectedDM ? lobby.deleteDM : chat.handleDeleteMessage}
                onEdit={(msg) => {
                    if (lobby.selectedDM) {
                        chat.setEditingMessageId(msg.id);
                        chat.setEditText(msg.content || msg.text || '');
                        chat.setMessageContextMenu(null);
                    } else {
                        chat.startEditing(msg);
                    }
                }}
                onReply={(msg) => { chat.setReplyingTo({ id: msg.id, sender: msg.sender, text: msg.text }); setTimeout(() => chat.setMessageContextMenu(null), 0); }}
                onReactClick={(context) => { chat.setActiveEmojiPickerId(context.msg.id); chat.setEmojiPickerPosition({ x: context.x, y: context.y }); setTimeout(() => chat.setMessageContextMenu(null), 0); }}
                onPin={async (msg) => {
                    const isPinned = msg.is_pinned;
                    const channelId = serverData.selectedChannel?.id;
                    const token = authState.token;
                    const endpoint = isPinned ? `/message/${msg.id}/unpin?token=${token}` : `/message/${msg.id}/pin?token=${token}&channel_id=${channelId}`;
                    try {
                        const res = await fetch(getUrl(endpoint), { method: 'POST' });
                        const data = await res.json();
                        if (data.status === 'success') {
                            chat.setMessages(prev => prev.map(m => m.id === msg.id ? { ...m, is_pinned: !isPinned } : m));
                            toast.success(isPinned ? 'Sabitleme kaldırıldı.' : 'Mesaj sabitlendi.');
                        } else {
                            toast.error(data.message || 'İşlem başarısız.');
                        }
                    } catch (e) { console.error(e); toast.error('Bağlantı hatası.'); }
                    setTimeout(() => chat.setMessageContextMenu(null), 0);
                }}
                onCopyId={(id) => {
                    navigator.clipboard?.writeText(id).then(() => toast.success('Mesaj ID kopyalandı.')).catch(() => toast.error('Kopyalanamadı.'));
                    chat.setMessageContextMenu(null);
                }}
                onReport={lobby.selectedDM ? undefined : (msg) => { setReportMessage(msg); setTimeout(() => chat.setMessageContextMenu(null), 0); }}
            />

            {reportMessage && (
                <ReportModal
                    message={reportMessage}
                    senderName={serverData.serverMembers?.find(m => m.username === reportMessage.sender)?.display_name}
                    authToken={authState.token}
                    colors={colors}
                    onClose={() => setReportMessage(null)}
                />
            )}

            {/* Screen Share Overlay */}
            {webrtc.isScreenSharing && webrtc.screenStreamRef.current && serverData.selectedChannel?.type !== 'voice' && (
                <StreamOverlay stream={webrtc.screenStreamRef.current} label="Ekranın Paylaşılıyor" onStop={webrtc.stopScreenShare} />
            )}

            {/* Command Palette */}
            <CommandPalette
                open={showCommandPalette}
                onClose={() => setShowCommandPalette(false)}
                servers={serverData.myServers || []}
                friends={[]}
                colors={colors}
                onSelectChannel={(server, channel) => { serverData.setSelectedServer(server); serverData.setSelectedChannel(channel); }}
                onSelectFriend={() => { }}
            />

            {/* Toast & Updater */}
            <UpdateNotifier colors={colors} />
            <ToastContainer toasts={toasts} onRemove={removeToast} />

        </div>
    );
};

export default AppLayout;
