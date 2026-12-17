import React, { useMemo, useState } from 'react';
import { getUrl } from '../utils/api';
import ProfileCard from './ProfileCard';
import StatusDot from './common/StatusDot';
import { STATUS_LABELS, normalizeStatus } from '../utils/presence';
import { Crown, ShieldCheck } from 'lucide-react';

const memberId = (m) => m.user_id ?? m.id;
const memberName = (m) => m.display_name || m.username;
const byName = (a, b) => memberName(a).localeCompare(memberName(b), 'tr');

const MemberRow = ({ member, status, isSelected, onOpen, onContextMenu }) => {
    const offline = status === 'offline';
    const name = memberName(member);
    const isOwner = member.legacy_role === 'owner';
    return (
        <div
            role="button"
            tabIndex={0}
            aria-label={`${name}, ${STATUS_LABELS[status]}${isOwner ? ', sunucu sahibi' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={isSelected}
            className={`sz-member-row${offline ? ' is-offline' : ''}${isSelected ? ' is-selected' : ''}`}
            onClick={(e) => { e.stopPropagation(); onOpen(member, e.currentTarget); }}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onOpen(member, e.currentTarget); }
            }}
            onContextMenu={(e) => onContextMenu(e, member)}
        >
            <div className="sz-member-avatar" style={{ backgroundColor: member.avatar_color || 'var(--sz-accent)' }}>
                {member.avatar_url
                    ? <img src={getUrl(member.avatar_url)} alt="" />
                    : member.username.substring(0, 2).toUpperCase()}
                {!offline && <StatusDot status={status} size={10} ring="var(--sz-row-bg)" style={{ right: -3, bottom: -3 }} />}
            </div>
            <div className="sz-member-text">
                <div className="sz-member-name-line">
                    <span className="sz-member-name" style={{ color: member.role_color || undefined }}>{name}</span>
                    {isOwner && (
                        <span title="Sunucu Sahibi" style={{ display: 'flex' }}>
                            <Crown size={14} color="#f0b232" fill="#f0b232" aria-hidden="true" />
                        </span>
                    )}
                    {!!member.is_sysadmin && (
                        <span title="Sistem Yöneticisi" style={{ display: 'flex' }}>
                            <ShieldCheck size={14} color="var(--sz-error)" aria-hidden="true" />
                        </span>
                    )}
                </div>
                {!offline && member.custom_status && (
                    <div className="sz-member-sub" title={member.custom_status}>{member.custom_status}</div>
                )}
            </div>
        </div>
    );
};

const MemberList = ({ members, onlineUserIds, userStatuses, colors, width, onResizeStart, handleUserContextMenu, serverRoles = [], currentUser, selectedServer, authToken, onRoleToggled, onOpenDM, onEditProfile }) => {
    const [profile, setProfile] = useState(null); // { user, rect, anchor }

    const statusOf = (m) => (onlineUserIds.includes(m.username)
        ? normalizeStatus(userStatuses?.[m.username] || 'online')
        : 'offline');

    // Online members are grouped by their highest role (highest position first), then a
    // plain "online" group for members without a role, then everyone offline.
    const groups = useMemo(() => {
        const admins = [];
        const byRole = {};
        const noRole = [];
        const offline = [];
        members.forEach(m => {
            const isOnline = onlineUserIds.includes(m.username)
                && normalizeStatus(userStatuses?.[m.username] || 'online') !== 'offline';
            if (!isOnline) { offline.push(m); return; }
            if (m.is_sysadmin) { admins.push(m); return; }
            if (m.roles?.length && m.highest_role) {
                const key = m.highest_role.name;
                (byRole[key] ||= { key, label: key, position: m.highest_role.position || 0, members: [] }).members.push(m);
            } else {
                noRole.push(m);
            }
        });
        const out = [];
        if (admins.length) out.push({ key: '__admin', label: 'Sistem Yöneticisi', members: admins });
        out.push(...Object.values(byRole).sort((a, b) => b.position - a.position));
        if (noRole.length) out.push({ key: '__online', label: 'Çevrim İçi', members: noRole });
        if (offline.length) out.push({ key: '__offline', label: 'Çevrim Dışı', members: offline });
        out.forEach(g => g.members.sort(byName));
        return out;
    }, [members, onlineUserIds, userStatuses]);

    const openProfile = (member, el) => {
        setProfile(prev => (prev && memberId(prev.user) === memberId(member)
            ? null
            : { user: member, rect: el.getBoundingClientRect(), anchor: el }));
    };

    return (
        <aside
            aria-label="Üyeler"
            className="sz-member-list"
            style={{ width, minWidth: '180px', maxWidth: '400px', position: 'relative', height: '100%', display: 'flex', flexDirection: 'column' }}
        >
            {/* Resize handle */}
            <div
                onMouseDown={(e) => onResizeStart(e, 'member')}
                style={{ position: 'absolute', top: 0, left: -4, width: '6px', height: '100%', cursor: 'ew-resize', zIndex: 10 }}
            />

            <div style={{ flex: 1, overflowY: 'auto', padding: '0 8px 16px 8px' }}>
                {groups.map(group => (
                    <section key={group.key} aria-label={`${group.label}, ${group.members.length} kişi`}>
                        <h3 className="sz-member-group">{group.label} — {group.members.length}</h3>
                        {group.members.map(m => (
                            <MemberRow
                                key={memberId(m)}
                                member={m}
                                status={statusOf(m)}
                                isSelected={!!profile && memberId(profile.user) === memberId(m)}
                                onOpen={openProfile}
                                onContextMenu={handleUserContextMenu}
                            />
                        ))}
                    </section>
                ))}
                {members.length === 0 && (
                    <div style={{ padding: '24px 8px', color: 'var(--sz-text-muted)', fontSize: '13px', textAlign: 'center' }}>Üyeler yükleniyor…</div>
                )}
            </div>

            {profile && (
                <ProfileCard
                    user={profile.user}
                    rect={profile.rect}
                    anchorEl={profile.anchor}
                    placement="left"
                    colors={colors}
                    serverRoles={serverRoles}
                    currentUser={currentUser}
                    selectedServer={selectedServer}
                    authToken={authToken}
                    onRoleToggled={onRoleToggled}
                    onOpenDM={onOpenDM}
                    onEditProfile={onEditProfile}
                    onClose={() => setProfile(null)}
                />
            )}
        </aside>
    );
};

export default MemberList;
