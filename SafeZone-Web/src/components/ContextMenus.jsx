import React, { useState } from 'react';
import {
    Bell, BellOff, Check, ChevronDown, ChevronRight, CirclePlus, Copy, Flag, Gavel, LogOut, Pencil, Settings,
    Pin, PinOff, Reply, ShieldBan, SmilePlus, Tag, Trash2, UserMinus, UserPlus,
} from 'lucide-react';
import { PERMISSIONS, hasPermission } from '../utils/permissions';
import { useNotificationContext } from '../contexts/NotificationContext';
import { LEVELS, MUTE_OPTIONS, formatMuteEnd, muteUntilFromMinutes } from '../utils/notificationPrefs';

// --- Shared menu pieces (colours come from the theme's CSS variables) ---

const menuBox = (contextMenu, minWidth = 220) => ({
    position: 'fixed',
    top: contextMenu.y,
    left: contextMenu.x,
    background: 'var(--sz-floating)',
    border: '1px solid var(--sz-divider)',
    borderRadius: '6px',
    padding: '6px 8px',
    zIndex: 20000,
    boxShadow: '0 8px 16px rgba(0,0,0,0.24)',
    minWidth: `${minWidth}px`,
    fontSize: '14px',
});

// Keeps a menu inside the window (runs after every render, so a moved menu is re-checked)
const clampToViewport = (el) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) el.style.top = `${Math.max(8, window.innerHeight - r.height - 8)}px`;
    if (r.right > window.innerWidth - 8) el.style.left = `${Math.max(8, window.innerWidth - r.width - 8)}px`;
};

const Divider = () => <div role="separator" style={{ height: '1px', background: 'var(--sz-divider)', margin: '4px 4px' }} />;

/**
 * One menu row: label on the left, icon / hint on the right. Hover fills it with the
 * accent colour (red for dangerous actions).
 */
const MenuItem = ({ label, icon: Icon, onClick, danger = false, accent = false, hint, right, role = 'menuitem', checked, expanded, indent = false, muted = false }) => {
    const [hover, setHover] = useState(false);
    const base = danger ? 'var(--sz-error)' : accent ? 'color-mix(in srgb, var(--sz-accent) 60%, var(--sz-text))' : muted ? 'var(--sz-text-secondary)' : 'var(--sz-text)';
    return (
        <div
            role={role}
            tabIndex={-1}
            aria-checked={checked}
            aria-expanded={expanded}
            onClick={onClick}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            style={{
                padding: indent ? '6px 8px 6px 20px' : '6px 8px',
                minHeight: '20px',
                margin: '2px 0',
                borderRadius: '2px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                fontSize: indent ? '13px' : '14px',
                fontWeight: 500,
                color: hover ? '#fff' : base,
                background: hover ? (danger ? 'var(--sz-error)' : 'var(--sz-accent)') : 'transparent',
            }}
        >
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, fontSize: '12px', color: hover ? '#fff' : 'var(--sz-text-muted)' }}>
                {hint}
                {right}
                {Icon && <Icon size={16} aria-hidden="true" style={{ color: hover ? '#fff' : base }} />}
            </span>
        </div>
    );
};

const Chevron = ({ open }) => (open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />);

/**
 * Mute + notification level for one server or channel (per user, synced via the server).
 * Clicks that only expand a list stop propagation so the menu stays open.
 */
const NotificationMenuSection = ({ targetType, targetId, serverId, onDone }) => {
    const { getTargetState, updateSetting, settings } = useNotificationContext();
    const [open, setOpen] = useState(null); // 'mute' | 'level' | null
    const state = targetType === 'server' ? getTargetState(targetId) : getTargetState(serverId, targetId);
    const own = settings.get(`${targetType}:${targetId}`);
    const mutedHere = targetType === 'server' ? state.serverMuted : state.channelMuted;
    const levelHere = targetType === 'server' ? (own?.level || 'all') : state.channelLevel;
    const noun = targetType === 'server' ? 'Sunucuyu' : 'Kanalı';

    const toggle = (name) => (e) => { e.stopPropagation(); setOpen(o => (o === name ? null : name)); };
    const choose = (patch) => () => { updateSetting(targetType, targetId, patch); onDone?.(); };

    const levelOptions = targetType === 'server'
        ? Object.entries(LEVELS)
        : [[null, `Varsayılan (${LEVELS[state.inheritedLevel]})`], ...Object.entries(LEVELS)];

    return (
        <>
            {mutedHere ? (
                <MenuItem label={`${noun} Sesini Aç`} icon={Bell} hint={formatMuteEnd(own?.muted_until)} onClick={choose({ muted_until: null })} />
            ) : (
                <>
                    <MenuItem label={`${noun} Sessize Al`} right={<Chevron open={open === 'mute'} />} expanded={open === 'mute'} onClick={toggle('mute')} />
                    {open === 'mute' && MUTE_OPTIONS.map(o => (
                        <MenuItem key={o.minutes} label={o.label} indent muted onClick={choose({ muted_until: muteUntilFromMinutes(o.minutes) })} />
                    ))}
                </>
            )}
            {targetType === 'channel' && state.serverMuted && (
                <div style={{ padding: '2px 8px 6px', fontSize: '12px', color: 'var(--sz-text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <BellOff size={12} aria-hidden="true" /> Sunucu sessizde
                </div>
            )}
            <MenuItem
                label="Bildirimler"
                hint={levelHere ? LEVELS[levelHere] : 'Varsayılan'}
                right={<Chevron open={open === 'level'} />}
                expanded={open === 'level'}
                onClick={toggle('level')}
            />
            {open === 'level' && levelOptions.map(([value, label]) => {
                const selected = (levelHere || null) === value || (targetType === 'server' && value === 'all' && !own?.level);
                return (
                    <MenuItem
                        key={value ?? 'default'}
                        role="menuitemradio"
                        checked={selected}
                        label={label}
                        indent
                        muted={!selected}
                        right={selected ? <Check size={14} aria-hidden="true" /> : null}
                        onClick={choose({ level: value })}
                    />
                );
            })}
        </>
    );
};

/**
 * Server menu: right-click on a server icon, or the drop-down under the server name.
 * Settings / create channel only appear for the open server (those dialogs act on it).
 */
export const ServerContextMenu = ({ contextMenu, onDelete, onLeave, onShare, isOwner, onDone, onSettings, onCreateChannel }) => {
    if (!contextMenu || !contextMenu.serverId) return null;
    return (
        <div role="menu" ref={el => clampToViewport(el)} aria-label="Sunucu menüsü" style={menuBox(contextMenu, contextMenu.width || 230)} onClick={e => e.stopPropagation()}>
            <MenuItem label="İnsanları Davet Et" icon={UserPlus} accent onClick={() => onShare(contextMenu.serverId)} />
            {(onSettings || onCreateChannel) && <Divider />}
            {onSettings && <MenuItem label="Sunucu Ayarları" icon={Settings} onClick={() => { onSettings(); onDone(); }} />}
            {onCreateChannel && <MenuItem label="Kanal Oluştur" icon={CirclePlus} onClick={() => { onCreateChannel(); onDone(); }} />}
            <Divider />
            <NotificationMenuSection targetType="server" targetId={contextMenu.serverId} onDone={onDone} />
            <Divider />
            {isOwner
                ? <MenuItem label="Sunucuyu Sil" icon={Trash2} danger onClick={() => onDelete(contextMenu.serverId)} />
                : <MenuItem label="Sunucudan Ayrıl" icon={LogOut} danger onClick={() => onLeave(contextMenu.serverId)} />}
        </div>
    );
};

export const ChannelContextMenu = ({ contextMenu, onDelete, onEdit, myPermissions, serverId, onDone }) => {
    if (!contextMenu || !contextMenu.channelId) return null;
    const canManageChannels = myPermissions ? hasPermission(myPermissions, PERMISSIONS.MANAGE_CHANNELS) : false;

    return (
        <div role="menu" ref={el => clampToViewport(el)} aria-label="Kanal menüsü" style={menuBox(contextMenu, 230)}>
            {/* Everyone can change their own notifications (the menu used to be empty for regular members) */}
            {serverId && <NotificationMenuSection targetType="channel" targetId={contextMenu.channelId} serverId={serverId} onDone={onDone} />}
            {canManageChannels && (
                <>
                    <Divider />
                    <MenuItem label="Kanalı Düzenle" icon={Pencil} onClick={() => onEdit(contextMenu.channelId, contextMenu.channel)} />
                    <MenuItem label="Kanalı Sil" icon={Trash2} danger onClick={() => onDelete(contextMenu.channelId)} />
                </>
            )}
        </div>
    );
};

export const UserContextMenu = ({ contextMenu, onAddFriend, onBlock, onCopyId, onMute, onVolumeChange, volume = 1, isMuted = false, myPermissions, onKick, onBan, onAssignRole, onUnassignRole, serverRoles, isFriend = false, isSelf = false }) => {
    const [showRoleSubmenu, setShowRoleSubmenu] = useState(false);
    const [submenuFlip, setSubmenuFlip] = useState(false); // true = open left
    const hideTimer = React.useRef(null);

    const openSubmenu = () => { clearTimeout(hideTimer.current); setShowRoleSubmenu(true); };
    const closeSubmenu = () => { hideTimer.current = setTimeout(() => setShowRoleSubmenu(false), 100); };

    // Every newly opened menu starts with the roles submenu closed
    const menuKey = contextMenu?.user ? `${contextMenu.user.username}@${contextMenu.x},${contextMenu.y}` : null;
    const [lastMenuKey, setLastMenuKey] = useState(menuKey);
    if (menuKey !== lastMenuKey) {
        setLastMenuKey(menuKey);
        setShowRoleSubmenu(false);
    }

    if (!contextMenu?.user) return null;

    const canKick = myPermissions ? hasPermission(myPermissions, PERMISSIONS.KICK_MEMBERS) : false;
    const canBan = myPermissions ? hasPermission(myPermissions, PERMISSIONS.BAN_MEMBERS) : false;
    const canManageRoles = myPermissions ? hasPermission(myPermissions, PERMISSIONS.MANAGE_ROLES) : false;
    const userRoles = contextMenu.user.roles || [];
    const hasRole = (roleId) => userRoles.some(r => r.id === roleId || r === roleId);

    return (
        <div role="menu" ref={el => clampToViewport(el)} aria-label="Kullanıcı menüsü" style={menuBox(contextMenu, 200)}>
            <div style={{ padding: '6px 8px', color: 'var(--sz-text-muted)', fontSize: '12px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.02em' }}>
                {contextMenu.user.display_name || contextMenu.user.username}
            </div>

            {/* Per-user volume for people in the voice room */}
            {onMute && !isSelf && (
                <>
                    <MenuItem
                        label="Sessize Al"
                        role="menuitemcheckbox"
                        checked={isMuted}
                        right={<span aria-hidden="true" style={{ width: '16px', height: '16px', boxSizing: 'border-box', borderRadius: '4px', border: isMuted ? 'none' : '1.5px solid currentColor', background: isMuted ? 'var(--sz-accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}>{isMuted && <Check size={12} />}</span>}
                        onClick={() => onMute(contextMenu.user.uuid || contextMenu.user.username)}
                    />
                    <div style={{ padding: '6px 8px' }}>
                        <div style={{ fontSize: '12px', color: 'var(--sz-text-muted)', marginBottom: '6px' }}>Kullanıcı Sesi</div>
                        <input
                            type="range"
                            min="0" max="200"
                            aria-label="Kullanıcı sesi"
                            defaultValue={volume * 100}
                            onChange={(e) => onVolumeChange(contextMenu.user.uuid || contextMenu.user.username, e.target.value / 100)}
                            onClick={(e) => e.stopPropagation()}
                            style={{ width: '100%', cursor: 'pointer', accentColor: 'var(--sz-accent)' }}
                        />
                    </div>
                    <Divider />
                </>
            )}

            {!isFriend && !isSelf && <MenuItem label="Arkadaş Ekle" icon={UserPlus} onClick={() => onAddFriend(contextMenu.user)} />}
            {/* Member objects carry user_id, friends/DM objects carry id */}
            <MenuItem label="ID Kopyala" icon={Copy} onClick={() => onCopyId(String(contextMenu.user.user_id ?? contextMenu.user.id ?? contextMenu.user.uuid ?? ''))} />

            {canManageRoles && serverRoles && serverRoles.length > 0 && (
                <>
                    <Divider />
                    <div style={{ position: 'relative' }} onMouseEnter={openSubmenu} onMouseLeave={closeSubmenu}>
                        <MenuItem
                            label="Roller"
                            icon={Tag}
                            right={<ChevronRight size={14} aria-hidden="true" />}
                            expanded={showRoleSubmenu}
                            // Click / Enter opens it too (hover alone left keyboard and touch users out,
                            // and a click used to close the whole menu)
                            onClick={(e) => { e.stopPropagation(); clearTimeout(hideTimer.current); setShowRoleSubmenu(true); }}
                        />

                        {showRoleSubmenu && (
                            <div
                                role="menu"
                                aria-label="Roller"
                                ref={el => {
                                    // Flip to the left when it would leave the window
                                    if (el) {
                                        const rect = el.getBoundingClientRect();
                                        if (rect.right > window.innerWidth - 8 && !submenuFlip) setSubmenuFlip(true);
                                        else if (rect.left < 8 && submenuFlip) setSubmenuFlip(false);
                                    }
                                }}
                                onMouseEnter={openSubmenu}
                                onMouseLeave={closeSubmenu}
                                style={{
                                    position: 'absolute',
                                    top: '-6px',
                                    ...(submenuFlip ? { right: '100%', marginRight: '12px' } : { left: '100%', marginLeft: '12px' }),
                                    background: 'var(--sz-floating)',
                                    border: '1px solid var(--sz-divider)',
                                    borderRadius: '6px',
                                    padding: '6px 8px',
                                    minWidth: '180px',
                                    maxWidth: '240px',
                                    maxHeight: '300px',
                                    overflowY: 'auto',
                                    boxShadow: '0 8px 16px rgba(0,0,0,0.24)',
                                    zIndex: 20001
                                }}
                            >
                                {serverRoles.map(role => {
                                    const isAssigned = hasRole(role.id);
                                    return (
                                        <MenuItem
                                            key={role.id}
                                            role="menuitemcheckbox"
                                            checked={isAssigned}
                                            label={<span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}><span aria-hidden="true" style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: role.color, flexShrink: 0 }} />{role.name}</span>}
                                            muted={!isAssigned}
                                            right={isAssigned ? <Check size={14} aria-hidden="true" /> : null}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                if (isAssigned) onUnassignRole(contextMenu.user, role.id);
                                                else onAssignRole(contextMenu.user, role.id);
                                            }}
                                        />
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </>
            )}

            {!isSelf && (
                <>
                    <Divider />
                    {canKick && onKick && <MenuItem label="Sunucudan At" icon={UserMinus} danger onClick={() => onKick(contextMenu.user)} />}
                    {canBan && onBan && <MenuItem label="Sunucudan Yasakla" icon={Gavel} danger onClick={() => onBan(contextMenu.user)} />}
                    <MenuItem label="Engelle" icon={ShieldBan} danger onClick={() => onBlock(contextMenu.user)} />
                </>
            )}
        </div>
    );
};

export const MessageContextMenu = ({ contextMenu, onDelete, onEdit, onReply, onReactClick, onPin, onCopyId, onReport, myPermissions }) => {
    if (!contextMenu) return null;
    const isMe = contextMenu.msg.sender === contextMenu.currentUser?.username;
    const canManageMessages = myPermissions ? hasPermission(myPermissions, PERMISSIONS.MANAGE_MESSAGES) : false;
    const canEdit = isMe || contextMenu.currentUser?.is_sysadmin;
    const canDelete = isMe || contextMenu.currentUser?.is_sysadmin || canManageMessages;
    const canPin = canManageMessages || contextMenu.currentUser?.is_sysadmin;
    const isPinned = contextMenu.msg.is_pinned;

    return (
        <div role="menu" ref={el => clampToViewport(el)} aria-label="Mesaj menüsü" className="message-context-menu" style={menuBox(contextMenu, 190)}>
            {onReactClick && <MenuItem label="Tepki Ekle" icon={SmilePlus} onClick={(e) => { e.stopPropagation(); onReactClick(contextMenu); }} />}
            {onReply && <MenuItem label="Yanıtla" icon={Reply} onClick={() => onReply(contextMenu.msg)} />}
            {canPin && onPin && <MenuItem label={isPinned ? 'Sabitlemeyi Kaldır' : 'Mesajı Sabitle'} icon={isPinned ? PinOff : Pin} onClick={() => onPin(contextMenu.msg)} />}
            {(canEdit || canDelete) && <Divider />}
            {canEdit && <MenuItem label="Mesajı Düzenle" icon={Pencil} onClick={() => onEdit(contextMenu.msg)} />}
            {canDelete && <MenuItem label="Mesajı Sil" icon={Trash2} danger onClick={() => onDelete(contextMenu.msg)} />}
            {!isMe && onReport && (
                <>
                    {!(canEdit || canDelete) && <Divider />}
                    <MenuItem label="Mesajı Bildir" icon={Flag} danger onClick={() => onReport(contextMenu.msg)} />
                </>
            )}
            <Divider />
            <MenuItem
                label="Mesaj ID'sini Kopyala"
                icon={Copy}
                muted
                onClick={() => onCopyId?.(String(contextMenu.msg.id))}
            />
        </div>
    );
};
