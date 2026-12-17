import React, { useEffect, useRef, useState, useLayoutEffect, useCallback } from 'react';
import { getUrl } from '../utils/api';
import { formatDay } from '../utils/time';
import { useLobbyContext } from '../contexts/LobbyContext';
import StatusDot from './common/StatusDot';
import { STATUS_LABELS, normalizeStatus } from '../utils/presence';
import { X, Plus, Crown, ShieldCheck, Pencil, Shield } from 'lucide-react';

const MANAGE_ROLES_PERM = 4;
const MARGIN = 12;

const ProfileCard = ({
    user, onClose, serverRoles = [], rect, anchorEl, placement = 'right',
    currentUser, selectedServer, authToken, onRoleToggled, onOpenDM, onEditProfile,
}) => {
    const cardRef = useRef(null);
    const [position, setPosition] = useState({ opacity: 0 }); // hidden until measured
    const [showRolePicker, setShowRolePicker] = useState(false);
    const [dmText, setDmText] = useState('');
    const lobby = useLobbyContext();

    // /members gives user_id, other sources give id
    const userId = user?.user_id || user?.id;
    const myId = currentUser?.user_id || currentUser?.id;
    const isSelf = !!user && (user.username === currentUser?.username);

    const [assignedRoleIds, setAssignedRoleIds] = useState(() => (user?.roles || [])
        .map(r => (typeof r === 'object' ? (r.id ?? r.role_id) : r))
        .filter(Boolean));
    const [roleLoading, setRoleLoading] = useState(null);

    const canManageRoles = !!selectedServer && (currentUser?.is_sysadmin
        || (myId != null && selectedServer.owner_id === myId)
        || ((selectedServer.my_permissions ?? 0) & MANAGE_ROLES_PERM) === MANAGE_ROLES_PERM);

    const toggleRole = useCallback(async (role) => {
        if (!authToken || !selectedServer || !userId) return;
        const hasRole = assignedRoleIds.includes(role.id);
        setRoleLoading(role.id);
        try {
            const res = await fetch(getUrl(`/server/${selectedServer.id}/roles/${role.id}/${hasRole ? 'unassign' : 'assign'}`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken, user_id: userId })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setAssignedRoleIds(prev => (hasRole ? prev.filter(id => id !== role.id) : [...prev, role.id]));
                onRoleToggled?.();
            }
        } catch (e) { console.error('Role toggle error:', e); }
        finally { setRoleLoading(null); }
    }, [assignedRoleIds, authToken, selectedServer, userId, onRoleToggled]);

    // Close on outside click (the row that opened the card toggles it itself) and on Escape
    useEffect(() => {
        const onDown = (e) => {
            if (cardRef.current?.contains(e.target)) return;
            if (anchorEl?.contains(e.target)) return;
            onClose();
        };
        const onKey = (e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            onClose();
            anchorEl?.focus?.();
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey, true);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey, true);
        };
    }, [onClose, anchorEl]);

    // Place beside the element that opened it, flipping and clamping to stay on screen.
    // Re-measures when the card grows (roles added, picker opened).
    useLayoutEffect(() => {
        const card = cardRef.current;
        if (!card) return;
        if (!rect) {
            setPosition({ top: '50%', left: '50%', transform: 'translate(-50%, -50%)', opacity: 1 });
            return;
        }
        const cardH = card.offsetHeight;
        const cardW = card.offsetWidth || 300;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const leftSide = rect.left - cardW - MARGIN;
        const rightSide = rect.right + MARGIN;
        let leftPx = placement === 'left'
            ? (leftSide >= MARGIN ? leftSide : rightSide)
            : (rightSide + cardW <= vw - MARGIN ? rightSide : leftSide);
        let topPx = rect.top;
        if (topPx + cardH > vh - MARGIN) topPx = vh - cardH - MARGIN;
        leftPx = Math.max(MARGIN, Math.min(leftPx, vw - cardW - MARGIN));
        topPx = Math.max(MARGIN, topPx);
        setPosition({ left: `${leftPx}px`, top: `${topPx}px`, opacity: 1, transform: 'none' });
    }, [rect, placement, assignedRoleIds.length, showRolePicker]);

    useEffect(() => { cardRef.current?.focus({ preventScroll: true }); }, []);

    if (!user) return null;

    const name = user.display_name || user.username;
    const status = lobby?.onlineUserIds?.includes(user.username)
        ? normalizeStatus(lobby.userStatuses?.[user.username] || 'online')
        : 'offline';
    const accent = user.avatar_color || 'var(--sz-accent)';
    const isOwner = user.legacy_role === 'owner' || (!!selectedServer && userId != null && selectedServer.owner_id === userId);
    const assignedRoles = serverRoles
        .filter(r => assignedRoleIds.includes(r.id))
        .sort((a, b) => (b.position || 0) - (a.position || 0)); // highest rank first
    const unassignedRoles = serverRoles.filter(r => !assignedRoleIds.includes(r.id));
    const showRoles = !!selectedServer && (assignedRoles.length > 0 || canManageRoles || user.is_sysadmin);
    const created = user.created_at ? formatDay(user.created_at) : null;
    const joined = selectedServer && user.joined_at ? formatDay(user.joined_at) : null;

    const sendDM = () => {
        const text = dmText.trim();
        onClose();
        onOpenDM?.(user.username, text);
    };

    return (
        <div
            ref={cardRef}
            role="dialog"
            aria-label={`${name} profili`}
            tabIndex={-1}
            className="sz-profile-card"
            onMouseDown={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
            style={{ ...position }}
        >
            <div className="sz-profile-banner" style={{ background: `color-mix(in srgb, ${accent} 70%, #000)` }} />

            <div className="sz-profile-head">
                <div className="sz-profile-avatar" style={{ backgroundColor: accent }}>
                    {user.avatar_url
                        ? <img src={getUrl(user.avatar_url)} alt="" />
                        : (name[0] || '?').toUpperCase()}
                    <StatusDot status={status} size={16} ring="var(--sz-pop-bg)" style={{ right: 0, bottom: 0 }} />
                </div>
                {(isOwner || user.is_sysadmin) && (
                    <div className="sz-profile-badges">
                        {isOwner && <span title="Sunucu Sahibi" aria-label="Sunucu Sahibi" role="img"><Crown size={16} color="#f0b232" fill="#f0b232" /></span>}
                        {!!user.is_sysadmin && <span title="Sistem Yöneticisi" aria-label="Sistem Yöneticisi" role="img"><ShieldCheck size={16} color="var(--sz-error)" /></span>}
                    </div>
                )}
            </div>

            <div className="sz-profile-body">
                <div className="sz-profile-name">{name}</div>
                <div className="sz-profile-tag">
                    {user.username}{user.discriminator ? `#${user.discriminator}` : ''}
                    <span aria-hidden="true"> • </span>
                    <span>{STATUS_LABELS[status]}</span>
                </div>
                {user.custom_status && status !== 'offline' && <div className="sz-profile-status">{user.custom_status}</div>}

                <div className="sz-profile-panel">
                    {(created || joined) && (
                        <section>
                            <h4>Üyelik Tarihi</h4>
                            <div className="sz-profile-dates">
                                {created && (
                                    <span title="SafeZone'a katıldı"><Shield size={14} aria-hidden="true" /> {created}</span>
                                )}
                                {created && joined && <span aria-hidden="true" className="sz-profile-dot" />}
                                {joined && (
                                    <span title={`${selectedServer.name} sunucusuna katıldı`}>
                                        <span className="sz-profile-server-chip" aria-hidden="true">{selectedServer.name?.substring(0, 1).toUpperCase()}</span>
                                        {joined}
                                    </span>
                                )}
                            </div>
                        </section>
                    )}

                    {showRoles && (
                        <section>
                            <h4>{assignedRoles.length + (user.is_sysadmin ? 1 : 0) > 1 ? 'Roller' : 'Rol'}</h4>
                            <div className="sz-profile-roles">
                                {!!user.is_sysadmin && (
                                    <span className="sz-role-chip"><span className="sz-role-dot" style={{ background: 'var(--sz-error)' }} />Sistem Yöneticisi</span>
                                )}
                                {assignedRoles.map(role => {
                                    const loading = roleLoading === role.id;
                                    const color = role.color || 'var(--sz-accent)';
                                    return (
                                        <span key={role.id} className="sz-role-chip" style={{ opacity: loading ? 0.5 : 1 }}>
                                            {canManageRoles ? (
                                                <button
                                                    type="button"
                                                    className="sz-role-remove"
                                                    style={{ background: color }}
                                                    disabled={loading}
                                                    onClick={() => toggleRole(role)}
                                                    aria-label={`${role.name} rolünü kaldır`}
                                                    title="Rolü kaldır"
                                                >
                                                    <X size={10} strokeWidth={3} aria-hidden="true" />
                                                </button>
                                            ) : (
                                                <span className="sz-role-dot" style={{ background: color }} />
                                            )}
                                            {role.name}
                                        </span>
                                    );
                                })}
                                {canManageRoles && unassignedRoles.length > 0 && (
                                    <button
                                        type="button"
                                        className={`sz-role-add${showRolePicker ? ' is-open' : ''}`}
                                        onClick={() => setShowRolePicker(v => !v)}
                                        aria-expanded={showRolePicker}
                                        aria-label="Rol ekle"
                                        title="Rol ekle"
                                    >
                                        <Plus size={14} aria-hidden="true" />
                                    </button>
                                )}
                                {!user.is_sysadmin && assignedRoles.length === 0 && !canManageRoles && (
                                    <span className="sz-role-chip is-empty">Rol yok</span>
                                )}
                            </div>
                            {showRolePicker && unassignedRoles.length > 0 && (
                                <div className="sz-role-picker" role="listbox" aria-label="Eklenecek rol">
                                    {unassignedRoles.map(role => (
                                        <button
                                            key={role.id}
                                            type="button"
                                            role="option"
                                            aria-selected="false"
                                            disabled={roleLoading === role.id}
                                            onClick={() => toggleRole(role)}
                                        >
                                            <span className="sz-role-dot" style={{ background: role.color || 'var(--sz-accent)' }} />
                                            {role.name}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </section>
                    )}
                </div>

                {isSelf ? (
                    onEditProfile && (
                        <button type="button" className="sz-profile-edit" onClick={() => { onClose(); onEditProfile(); }}>
                            <Pencil size={14} aria-hidden="true" /> Profili Düzenle
                        </button>
                    )
                ) : (
                    onOpenDM && (
                        <input
                            className="sz-profile-dm"
                            type="text"
                            value={dmText}
                            maxLength={2000}
                            onChange={e => setDmText(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); sendDM(); } }}
                            placeholder={`@${name} kişisine mesaj gönder`}
                            aria-label={`${name} kişisine özel mesaj gönder`}
                        />
                    )
                )}
            </div>
        </div>
    );
};

export default ProfileCard;
