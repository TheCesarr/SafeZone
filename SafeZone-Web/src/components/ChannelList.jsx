import React from 'react';
import { BellOff, ChevronDown, Hash, HeadphoneOff, Lock, MicOff, MonitorUp, Plus, Settings, UserPlus, Video, Volume2, X } from 'lucide-react';
import { getUrl } from '../utils/api';
import HomeSidebar from './HomeSidebar';
import UserFooter from './UserFooter';
import { PERMISSIONS, hasPermission } from '../utils/permissions';
import toast from '../utils/toast';
import { useUIContext } from '../contexts/UIContext';
import { useNotificationContext } from '../contexts/NotificationContext';

// Collapsible category section for channels
const CategorySection = ({ label, channels, colors, unreadChannels, renderChannelItem, onAdd, addLabel }) => {
    const [collapsed, setCollapsed] = React.useState(false);
    const hasUnread = channels.some(ch => unreadChannels?.has(ch.id));

    return (
        <div style={{ marginBottom: '4px' }}>
            {/* Category Header */}
            <div className="sz-category" style={{ color: colors.textMuted }}>
                <button
                    type="button"
                    className="sz-category-toggle"
                    aria-expanded={!collapsed}
                    onClick={() => setCollapsed(c => !c)}
                >
                    <ChevronDown size={12} strokeWidth={2.5} aria-hidden="true" style={{
                        transition: 'transform 0.2s cubic-bezier(0.4,0,0.2,1)',
                        transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                        flexShrink: 0,
                    }} />
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }}>{label}</span>
                    {/* Unread dot when collapsed */}
                    {collapsed && hasUnread && (
                        <span aria-label="okunmamış" style={{ width: '7px', height: '7px', borderRadius: '50%', background: colors.text, display: 'inline-block', flexShrink: 0 }} />
                    )}
                </button>
                {onAdd && (
                    <button type="button" className="sz-category-add" title={addLabel} aria-label={addLabel} onClick={onAdd}>
                        <Plus size={16} aria-hidden="true" />
                    </button>
                )}
            </div>
            {/* Channels */}
            {/* Reaches 8px further left so the unread pill at the sidebar edge isn't clipped */}
            <div inert={collapsed} style={{ /* inert: collapsed channels can't be tabbed to */
                overflow: 'hidden',
                margin: '0 0 0 -8px',
                padding: '0 0 0 8px',
                maxHeight: collapsed ? '0px' : '9999px',
                transition: 'max-height 0.22s cubic-bezier(0.4,0,0.2,1)',
            }}>
                {channels.map(ch => renderChannelItem(ch))}
            </div>
        </div>
    );
};


const ChannelList = ({
    colors,
    width,
    showFriendsList,
    friendRequests,
    friends,
    onlineUserIds,
    handleStartDM,
    selectedServer,
    serverMembers,
    handleChannelClick,
    setContextMenu,
    handleUserContextMenu,
    selectedChannel,
    activeVoiceChannel,
    roomDetails,
    speakingUsers,
    voiceStates,
    // UserFooter props
    authState,
    canSpeak,
    isMuted,
    isDeafened,
    isNoiseCancelled,
    isScreenSharing,
    isCameraOn = false,
    ping,
    onDisconnect,
    onToggleMute,
    onToggleDeafen,
    onToggleNoiseCancellation,
    onScreenShare,
    stopScreenShare,
    onStatusChange,
    userStatuses,
    unreadChannels, // Set<channelId>
    unreadDMs, // Set<username>
    serverMenuOpen = false, // the server-name drop-down is open
    onCreateChannel, // (type) => open the create-channel dialog
    onEditChannel, // (channel) => open channel settings
    conversations = [], // DM partners, most recent first
    selectedDM = null,
    onOpenFriends, // show the Friends page on home
    children
}) => {
    const { unread } = useUIContext();
    const { getTargetState } = useNotificationContext();
    return (
        <div style={{ width: `${width}px`, flexShrink: 0, background: colors.sidebar, display: 'flex', flexDirection: 'column', position: 'relative', order: 2 }}>
            {showFriendsList ? (
                <HomeSidebar
                    friends={friends}
                    conversations={conversations}
                    selectedDM={selectedDM}
                    onlineUserIds={onlineUserIds}
                    userStatuses={userStatuses}
                    unreadDMs={unreadDMs}
                    incomingRequestCount={friendRequests.length}
                    onOpenFriends={onOpenFriends}
                    onOpenDM={handleStartDM}
                    onUserContextMenu={handleUserContextMenu}
                />
            ) : selectedServer ? (
                <>
                    <button
                        type="button"
                        className={`sz-server-header${serverMenuOpen ? ' is-open' : ''}`}
                        aria-haspopup="menu"
                        aria-expanded={serverMenuOpen}
                        style={{ boxShadow: `0 1px 0 ${colors.divider}, 0 2px 2px rgba(0,0,0,0.06)` }}
                        onClick={(e) => {
                            // stop the document "click closes menus" listener from closing it right away
                            e.stopPropagation();
                            if (serverMenuOpen) { setContextMenu(null); return; }
                            const r = e.currentTarget.getBoundingClientRect();
                            setContextMenu({ x: r.left + 8, y: r.bottom + 8, width: Math.max(200, r.width - 16), serverId: selectedServer.id, fromHeader: true });
                        }}
                    >
                        <span style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: '15px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: colors.text, textAlign: 'left' }}>{selectedServer.name}</span>
                        {serverMenuOpen
                            ? <X size={18} aria-hidden="true" style={{ flexShrink: 0, color: colors.text }} />
                            : <ChevronDown size={18} aria-hidden="true" style={{ flexShrink: 0, color: colors.text }} />}
                    </button>

                    <div style={{ flexGrow: 1, padding: '8px 8px 8px 8px', overflowY: 'auto', overflowX: 'hidden' }}>
                        {(() => {
                            const textChannels = selectedServer.channels?.filter(ch => ch.type !== 'voice' && (selectedServer.my_permissions === undefined || hasPermission(selectedServer.my_permissions, PERMISSIONS.VIEW_CHANNELS))) || [];
                            const voiceChannels = selectedServer.channels?.filter(ch => ch.type === 'voice' && (selectedServer.my_permissions === undefined || hasPermission(selectedServer.my_permissions, PERMISSIONS.VIEW_CHANNELS))) || [];

                            const canCreate = !!onCreateChannel && hasPermission(selectedServer.my_permissions, PERMISSIONS.MANAGE_CHANNELS);

                            const renderChannelItem = (ch) => {
                                const isActive = selectedChannel?.id === ch.id;
                                const isVoiceActive = activeVoiceChannel?.id === ch.id;
                                // Muted channels: no bold "unread" state, dimmed; @mentions still get the red badge
                                const isMuted = getTargetState(selectedServer.id, ch.id).muted;
                                const hasUnread = !isMuted && unreadChannels?.has(ch.id);
                                const mentionCount = unread.getMentionCount(ch.id);

                                const canManageChannels = hasPermission(selectedServer.my_permissions, PERMISSIONS.MANAGE_CHANNELS);
                                const openChannel = () => {
                                    if (ch.type === 'voice') {
                                        const canConnect = selectedServer.my_permissions !== undefined ? hasPermission(selectedServer.my_permissions, PERMISSIONS.CONNECT_VOICE) : true;
                                        if (!canConnect) { toast.error('Ses odasına bağlanma yetkin yok.'); return; }
                                    }
                                    handleChannelClick(ch);
                                };
                                const voiceUsers = ch.type === 'voice' ? (roomDetails[ch.id] || []) : [];

                                return (
                                    <div key={ch.id}>
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            aria-current={isActive ? 'page' : undefined}
                                            aria-label={`${ch.name} (${ch.type === 'voice' ? 'ses kanalı' : 'metin kanalı'})${hasUnread ? ', okunmamış' : ''}`}
                                            className={`sz-channel-row${isActive ? ' is-active' : ''}${hasUnread ? ' is-unread' : ''}${isMuted ? ' is-muted' : ''}${isVoiceActive ? ' is-connected' : ''}`}
                                            onClick={openChannel}
                                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChannel(); } }}
                                            onContextMenu={(e) => {
                                                e.preventDefault();
                                                setContextMenu({ x: e.clientX, y: e.clientY, channelId: ch.id, channel: ch });
                                            }}
                                        >
                                            {/* White pill at the sidebar edge: new messages here */}
                                            {hasUnread && !isActive && <span className="sz-unread-pill" aria-hidden="true" />}
                                            {ch.type === 'voice'
                                                ? <Volume2 size={20} aria-hidden="true" className="sz-channel-icon" />
                                                : <Hash size={20} aria-hidden="true" className="sz-channel-icon" />}
                                            <span className="sz-channel-name">{ch.name}</span>
                                            {ch.is_private && (
                                                <span title="Kilitli kanal: sadece izin verilen roller görebilir" aria-label="Kilitli kanal" className="sz-channel-flag"><Lock size={13} aria-hidden="true" /></span>
                                            )}
                                            {isMuted && (
                                                <span title="Sessizde" aria-label="Sessizde" className="sz-channel-flag"><BellOff size={13} aria-hidden="true" /></span>
                                            )}
                                            {/* Shown on hover / for the open channel */}
                                            <span className="sz-channel-actions">
                                                <button
                                                    type="button"
                                                    className="sz-channel-action"
                                                    title="Davet Oluştur"
                                                    aria-label="Davet kodunu kopyala"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        if (!selectedServer.invite_code) return;
                                                        navigator.clipboard.writeText(selectedServer.invite_code)
                                                            .then(() => toast.success(`Davet kodu kopyalandı: ${selectedServer.invite_code}`))
                                                            .catch(() => toast.info(`Davet kodu: ${selectedServer.invite_code}`));
                                                    }}
                                                ><UserPlus size={16} aria-hidden="true" /></button>
                                                {canManageChannels && onEditChannel && (
                                                    <button
                                                        type="button"
                                                        className="sz-channel-action"
                                                        title="Kanalı Düzenle"
                                                        aria-label={`${ch.name} kanalını düzenle`}
                                                        onClick={(e) => { e.stopPropagation(); onEditChannel(ch); }}
                                                    ><Settings size={16} aria-hidden="true" /></button>
                                                )}
                                            </span>
                                            {mentionCount > 0 && (
                                                <span title={`${mentionCount} bahsetme`} aria-label={`${mentionCount} okunmamış bahsetme`} className="sz-mention-badge">
                                                    {mentionCount > 99 ? '99+' : mentionCount}
                                                </span>
                                            )}
                                        </div>
                                        {/* People in the voice channel */}
                                        {voiceUsers.length > 0 && (
                                            <div role="list" aria-label={`${ch.name} kanalındakiler`} style={{ padding: '0 0 6px 28px' }}>
                                                {voiceUsers.map(uid => {
                                                    const member = serverMembers.find(m => m.username === uid || m.id === uid || m.uuid === uid);
                                                    const displayName = member ? (member.display_name || member.username) : uid;
                                                    const isCurrentUser = authState.user && (uid === authState.user.username || uid === authState.user.uuid);
                                                    const isSpeaking = speakingUsers.has(uid);
                                                    const userVoiceState = isCurrentUser ? { isMuted, isDeafened, isScreenSharing, isCameraOn } : (voiceStates[uid] || {});
                                                    return (
                                                        <div
                                                            key={uid}
                                                            role="listitem"
                                                            className={`sz-voice-user${isSpeaking ? ' is-speaking' : ''}`}
                                                            onContextMenu={(e) => { if (handleUserContextMenu) handleUserContextMenu(e, member || { username: uid }); }}
                                                        >
                                                            <span className="sz-voice-avatar" style={{ backgroundColor: member?.avatar_color || colors.accent }}>
                                                                {member?.avatar_url
                                                                    ? <img src={getUrl(member.avatar_url)} alt="" />
                                                                    : displayName.slice(0, 1).toUpperCase()}
                                                            </span>
                                                            <span className="sz-voice-name" title={displayName}>{displayName}</span>
                                                            {(userVoiceState.isMuted || userVoiceState.isDeafened || userVoiceState.isScreenSharing || userVoiceState.isCameraOn) && (
                                                                <span style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0, color: colors.textMuted }}>
                                                                    {userVoiceState.isScreenSharing && <span title="Yayında" className="sz-live-badge"><MonitorUp size={10} aria-hidden="true" />CANLI</span>}
                                                                    {userVoiceState.isCameraOn && <Video size={14} aria-label="Kamera açık" />}
                                                                    {userVoiceState.isMuted && <MicOff size={14} aria-label="Mikrofon kapalı" />}
                                                                    {userVoiceState.isDeafened && <HeadphoneOff size={14} aria-label="Sesi kapalı" />}
                                                                </span>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                );
                            };

                            return (
                                <>
                                    {/* TEXT CHANNELS CATEGORY */}
                                    {textChannels.length > 0 && (
                                        <CategorySection
                                            label="METİN KANALLARI"
                                            channels={textChannels}
                                            colors={colors}
                                            unreadChannels={unreadChannels}
                                            renderChannelItem={renderChannelItem}
                                            onAdd={canCreate ? () => onCreateChannel('text') : null}
                                            addLabel="Metin Kanalı Oluştur"
                                        />
                                    )}
                                    {/* VOICE CHANNELS CATEGORY */}
                                    {voiceChannels.length > 0 && (
                                        <CategorySection
                                            label="SES KANALLARI"
                                            channels={voiceChannels}
                                            colors={colors}
                                            unreadChannels={unreadChannels}
                                            renderChannelItem={renderChannelItem}
                                            onAdd={canCreate ? () => onCreateChannel('voice') : null}
                                            addLabel="Ses Kanalı Oluştur"
                                        />
                                    )}
                                </>
                            );
                        })()}
                    </div>

                </>
            ) : (
                <div style={{ flexGrow: 1, padding: '20px', color: colors?.textMuted || '#666', textAlign: 'center', marginTop: '50px' }}>
                    <p>Bir sunucu seçin veya oluşturun.</p>
                </div>
            )
            }

            <UserFooter
                myPermissions={selectedServer?.my_permissions}
                authState={authState}
                activeVoiceChannel={activeVoiceChannel}
                selectedServer={selectedServer}
                isMuted={isMuted}
                canSpeak={canSpeak}
                isDeafened={isDeafened}
                isNoiseCancelled={isNoiseCancelled}
                isScreenSharing={isScreenSharing}
                ping={ping}
                onDisconnect={onDisconnect}
                onToggleMute={onToggleMute}
                onToggleDeafen={onToggleDeafen}
                onToggleNoiseCancellation={onToggleNoiseCancellation}
                onScreenShare={onScreenShare}
                stopScreenShare={stopScreenShare}
                onStatusChange={onStatusChange}
                colors={colors}
                onOpenVoiceChannel={activeVoiceChannel && selectedServer?.channels?.some(c => c.id === activeVoiceChannel.id)
                    ? () => handleChannelClick(selectedServer.channels.find(c => c.id === activeVoiceChannel.id)) : null}
            />

            {children}
        </div >
    );
};

export default ChannelList;
