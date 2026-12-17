import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Compass, Folder, MessageCircle, Plus, Settings, ShieldCheck } from 'lucide-react';
import ServerIcon from './ServerIcon';
import RailItem from './RailItem';
import { getUrl } from '../utils/api';
import { useUIContext } from '../contexts/UIContext';
import { useNotificationContext } from '../contexts/NotificationContext';
import { useAuthContext } from '../contexts/AuthContext';
import { useServerLayout } from '../hooks/useServerLayout';
import { FOLDER_COLORS, FOLDER_COLOR_NAMES, applyDrop, dissolveFolder, moveByStep, serverInitials, updateFolder } from '../utils/serverLayout';

const Divider = () => <div className="sz-rail-divider" role="separator" aria-hidden="true" />;

const OPEN_FOLDERS_KEY = 'safezone_open_folders'; // which folders are expanded, per device
const readOpenFolders = () => {
    try { return new Set(JSON.parse(localStorage.getItem(OPEN_FOLDERS_KEY)) || []); } catch { return new Set(); }
};

const folderTitle = (folder, byId) => folder.name || folder.servers.map(id => byId.get(id)?.name).filter(Boolean).slice(0, 3).join(', ') || 'Klasör';

/** Right-click menu of a folder: name, colour, ungroup. Changes apply as you go. */
const FolderMenu = ({ folder, x, y, onChange, onDissolve, onClose }) => {
    const ref = useRef(null);
    const [name, setName] = useState(folder.name || '');
    useEffect(() => {
        const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose(); };
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
    }, [onClose]);
    const saveName = () => { if (name.trim() !== (folder.name || '')) onChange({ name: name.trim().slice(0, 32) }); };

    return createPortal(
        <div ref={ref} className="sz-folder-menu" role="dialog" aria-label="Klasör ayarları"
            style={{ left: Math.min(Math.max(x, 84), window.innerWidth - 250), top: Math.max(8, Math.min(y - 20, window.innerHeight - 230)) }}>
            <label className="sz-set-label" htmlFor="sz-folder-name">Klasör Adı</label>
            <input
                id="sz-folder-name"
                className="sz-input"
                autoFocus
                maxLength={32}
                placeholder="Adsız klasör"
                value={name}
                onChange={e => setName(e.target.value)}
                onBlur={saveName}
                onKeyDown={e => { if (e.key === 'Enter') { saveName(); onClose(); } }}
            />
            <div className="sz-set-label" style={{ marginTop: 12 }}>Renk</div>
            <div className="sz-folder-colors" role="radiogroup" aria-label="Klasör rengi">
                {FOLDER_COLORS.map((c, i) => (
                    <button key={c} type="button" role="radio" aria-checked={(folder.color || FOLDER_COLORS[0]) === c} aria-label={FOLDER_COLOR_NAMES[i]} title={FOLDER_COLOR_NAMES[i]}
                        style={{ background: c }} onClick={() => onChange({ color: c })}>
                        {(folder.color || FOLDER_COLORS[0]) === c && <Check size={14} aria-hidden="true" />}
                    </button>
                ))}
            </div>
            <button type="button" className="sz-folder-menu-danger" onClick={() => { onDissolve(); onClose(); }}>
                Klasörü Dağıt
            </button>
        </div>,
        document.body
    );
};

const ServerSidebar = ({
    myServers,
    selectedServer,
    showFriendsList,
    onServerClick,
    onFriendsClick,
    onCreateServerClick,
    onJoinServerClick,
    onSettingsClick,
    handleServerRightClick,
    colors,
    unreadChannels,
    friendRequestsCount,
    unreadDMUsers = [], // people with unread DMs, shown under Home
    onOpenDM,
    isSysAdmin,
    onAdminClick
}) => {
    const { unread } = useUIContext();
    const { getTargetState } = useNotificationContext();
    const { authState } = useAuthContext();
    const { entries, commit } = useServerLayout(authState?.token, myServers);
    const byId = useMemo(() => new Map(myServers.map(s => [s.id, s])), [myServers]);

    const [openFolders, setOpenFolders] = useState(readOpenFolders);
    const toggleFolder = (id) => setOpenFolders(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        try { localStorage.setItem(OPEN_FOLDERS_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
        return next;
    });
    const [folderMenu, setFolderMenu] = useState(null); // { id, x, y }

    // ── Badges ──
    const stateOf = (s) => {
        const serverState = getTargetState(s.id);
        return {
            muted: serverState.muted,
            mentions: s.channels?.reduce((n, ch) => n + unread.getMentionCount(ch.id), 0) || 0,
            unread: !serverState.muted && !!s.channels?.some(ch => unreadChannels?.has(ch.id) && !getTargetState(s.id, ch.id).muted),
        };
    };

    // ── Drag & drop ──
    const dragRef = useRef(null);              // { kind, id }
    const [drop, setDrop] = useState(null);    // { key, pos, ref }
    const keyOf = (ref) => `${ref.kind}:${ref.id}`;

    const dndProps = (ref) => ({
        draggable: true,
        onDragStart: (e) => {
            dragRef.current = { kind: ref.kind, id: ref.id };
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', ref.id);
        },
        onDragOver: (e) => {
            const drag = dragRef.current;
            if (!drag || (drag.kind === ref.kind && drag.id === ref.id)) return;
            if (drag.kind === 'folder' && ref.folderId === drag.id) return; // a folder onto its own contents
            const r = e.currentTarget.getBoundingClientRect();
            const y = (e.clientY - r.top) / r.height;
            let pos;
            if (drag.kind === 'folder') pos = y < 0.5 ? 'before' : 'after';
            else if (y < 0.25) pos = 'before';
            else if (y > 0.75) pos = 'after';
            else if (ref.kind === 'folder') pos = 'into';
            else pos = ref.folderId ? (y < 0.5 ? 'before' : 'after') : 'merge';
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const key = keyOf(ref);
            setDrop(prev => (prev?.key === key && prev.pos === pos ? prev : { key, pos, ref }));
        },
        onDragLeave: (e) => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            setDrop(prev => (prev?.key === keyOf(ref) ? null : prev));
        },
        onDrop: (e) => {
            e.preventDefault();
            e.stopPropagation();
            const drag = dragRef.current;
            if (drag && drop) commit(applyDrop(entries, drag, drop));
            dragRef.current = null;
            setDrop(null);
        },
        onDragEnd: () => { dragRef.current = null; setDrop(null); },
    });
    const dropClass = (ref) => (drop?.key === keyOf(ref) ? ` is-drop-${drop.pos}` : '');

    // ── Keyboard: Alt+↑ / Alt+↓ moves the focused server or folder ──
    const pendingFocus = useRef(null);
    useEffect(() => {
        if (!pendingFocus.current) return;
        document.querySelector(`.sz-rail [data-rail-id="${pendingFocus.current}"]`)?.focus();
        pendingFocus.current = null;
    });
    const moveKeys = (item) => (e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const next = moveByStep(entries, item, e.key === 'ArrowUp' ? -1 : 1);
        if (next === entries) return;
        pendingFocus.current = `${item.kind === 'server' ? 's' : 'f'}:${item.id}`;
        commit(next);
    };

    const homeLabel = ['Ana Sayfa: arkadaşlar ve özel mesajlar',
        friendRequestsCount > 0 ? `${friendRequestsCount} arkadaşlık isteği` : null,
        unreadDMUsers.length > 0 ? 'okunmamış özel mesaj var' : null,
    ].filter(Boolean).join(', ');

    const renderServer = (s, folderId = null) => {
        const st = stateOf(s);
        const ref = { kind: 'server', id: s.id, folderId };
        return (
            <div key={s.id} className={`sz-rail-dnd${dropClass(ref)}`} {...dndProps(ref)}>
                <ServerIcon
                    server={s}
                    selected={selectedServer?.id === s.id}
                    onClick={() => onServerClick(s)}
                    onContextMenu={(e) => handleServerRightClick(e, s)}
                    onKeyDown={moveKeys({ kind: 'server', id: s.id })}
                    hasUnread={st.unread}
                    mentionCount={st.mentions}
                    muted={st.muted}
                />
            </div>
        );
    };

    const renderFolder = (folder) => {
        const servers = folder.servers.map(id => byId.get(id)).filter(Boolean);
        const states = servers.map(stateOf);
        const mentions = states.reduce((n, x) => n + x.mentions, 0);
        const anyUnread = states.some(x => x.unread);
        const open = openFolders.has(folder.id);
        const containsSelected = servers.some(s => s.id === selectedServer?.id);
        const color = folder.color || FOLDER_COLORS[0];
        const title = folderTitle(folder, byId);
        const ref = { kind: 'folder', id: folder.id };
        const label = [`Klasör: ${title}`, `${servers.length} sunucu`, open ? 'açık' : 'kapalı',
            mentions > 0 ? `${mentions} bahsetme` : null, anyUnread && !mentions ? 'okunmamış mesaj' : null].filter(Boolean).join(', ');

        return (
            <div key={folder.id} className={`sz-rail-folder${open ? ' is-open' : ''}`} style={{ '--folder-color': color }}>
                <div className={`sz-rail-dnd${dropClass(ref)}`} {...dndProps(ref)}>
                    <RailItem
                        label={label}
                        railId={`f:${folder.id}`}
                        expanded={open}
                        active={!open && containsSelected}
                        unread={!open && anyUnread}
                        tint={color}
                        className="is-folder"
                        onClick={() => toggleFolder(folder.id)}
                        onKeyDown={moveKeys(ref)}
                        onContextMenu={(e) => { e.preventDefault(); setFolderMenu({ id: folder.id, x: e.clientX, y: e.clientY }); }}
                        tooltip={(
                            <>
                                <div className="sz-rail-tooltip-title">{title}</div>
                                <div className="sz-rail-tooltip-sub">{servers.length} sunucu · sağ tık: ayarlar</div>
                            </>
                        )}
                        badge={!open && mentions > 0 && <span className="sz-rail-badge" aria-hidden="true">{mentions > 99 ? '99+' : mentions}</span>}
                    >
                        {open ? (
                            <Folder size={22} aria-hidden="true" style={{ color }} fill="currentColor" />
                        ) : (
                            <span className="sz-rail-folder-grid" aria-hidden="true">
                                {servers.slice(0, 4).map(s => (
                                    <span key={s.id} style={s.icon_url ? { backgroundImage: `url(${getUrl(s.icon_url)})` } : undefined}>
                                        {!s.icon_url && serverInitials(s.name).slice(0, 1)}
                                    </span>
                                ))}
                            </span>
                        )}
                    </RailItem>
                </div>
                {open && servers.map(s => renderServer(s, folder.id))}
            </div>
        );
    };

    const menuFolder = folderMenu && entries.find(e => e.type === 'folder' && e.id === folderMenu.id);

    return (
        <nav aria-label="Sunucular" className="sz-rail" style={{ background: colors.rail }}>
            <div className="sz-rail-scroll">
                {/* Home: friends and direct messages */}
                <RailItem
                    label={homeLabel}
                    tooltip={<div className="sz-rail-tooltip-title">Özel Mesajlar</div>}
                    active={showFriendsList}
                    unread={unreadDMUsers.length > 0 && !showFriendsList}
                    onClick={onFriendsClick}
                    badge={friendRequestsCount > 0 && (
                        <span className="sz-rail-badge" aria-hidden="true">{friendRequestsCount}</span>
                    )}
                >
                    <MessageCircle size={26} aria-hidden="true" />
                </RailItem>

                {/* Unread DMs pop up under Home, like a shortcut */}
                {unreadDMUsers.map(u => (
                    <RailItem
                        key={u.username}
                        label={`${u.display_name || u.username}, okunmamış özel mesaj`}
                        tooltip={<div className="sz-rail-tooltip-title">{u.display_name || u.username}</div>}
                        image={u.avatar_url ? getUrl(u.avatar_url) : null}
                        tint={u.avatar_color || undefined}
                        className="is-dm"
                        onClick={() => onOpenDM?.(u.username)}
                        badge={<span className="sz-rail-badge is-dot" aria-hidden="true" />}
                    >
                        <span className="sz-rail-initials" style={{ background: u.avatar_color || 'var(--sz-accent)' }}>
                            {u.username.slice(0, 2).toLocaleUpperCase('tr')}
                        </span>
                    </RailItem>
                ))}

                <Divider />

                {isSysAdmin && (
                    <>
                        <RailItem label="Admin Paneli" onClick={onAdminClick} tint="var(--sz-error)" iconColor="var(--sz-error)">
                            <ShieldCheck size={24} aria-hidden="true" />
                        </RailItem>
                        <Divider />
                    </>
                )}

                {/* The user's own order; sürükle-bırak or Alt+↑/↓ */}
                <div className="sz-rail-servers" aria-description="Sıralamak için sürükle veya Alt+Yukarı/Aşağı. Bir sunucuyu diğerinin üstüne bırakınca klasör olur.">
                    {entries.map(e => {
                        if (e.type === 'folder') return renderFolder(e);
                        const s = byId.get(e.id);
                        return s ? renderServer(s) : null;
                    })}
                </div>

                <RailItem label="Sunucu Oluştur" onClick={onCreateServerClick} tint="var(--sz-success)" iconColor="var(--sz-success)">
                    <Plus size={24} aria-hidden="true" />
                </RailItem>
                <RailItem label="Davet Koduyla Katıl" onClick={onJoinServerClick} tint="var(--sz-success)" iconColor="var(--sz-success)">
                    <Compass size={24} aria-hidden="true" />
                </RailItem>
            </div>

            <div className="sz-rail-bottom">
                <RailItem label="Ayarlar" onClick={onSettingsClick} iconColor="var(--sz-text-muted)">
                    <Settings size={22} aria-hidden="true" />
                </RailItem>
            </div>

            {menuFolder && (
                <FolderMenu
                    folder={menuFolder}
                    x={folderMenu.x}
                    y={folderMenu.y}
                    onChange={(patch) => commit(updateFolder(entries, menuFolder.id, patch))}
                    onDissolve={() => commit(dissolveFolder(entries, menuFolder.id))}
                    onClose={() => setFolderMenu(null)}
                />
            )}
        </nav>
    );
};

export default ServerSidebar;
