import React, { useMemo, useRef, useState } from 'react';
import { Users, Plus, X, Search } from 'lucide-react';
import { getUrl } from '../utils/api';
import StatusDot from './common/StatusDot';
import { normalizeStatus } from '../utils/presence';

const HIDDEN_KEY = 'safezone_hidden_dms';
const readHidden = () => {
    try { return JSON.parse(localStorage.getItem(HIDDEN_KEY)) || {}; } catch { return {}; }
};

const nameOf = (u) => u.display_name || u.username;

const DMAvatar = ({ user, status }) => (
    <div className="sz-dm-avatar" style={{ backgroundColor: user.avatar_color || 'var(--sz-accent)' }}>
        {user.avatar_url ? <img src={getUrl(user.avatar_url)} alt="" /> : user.username.slice(0, 2).toUpperCase()}
        {status && <StatusDot status={status} size={10} ring="var(--sz-row-bg)" style={{ right: -3, bottom: -3 }} />}
    </div>
);

/**
 * Left column of the home view: search, the Friends entry, and the DM list.
 * Closing a DM only hides it on this device until a newer message arrives.
 */
const HomeSidebar = ({
    friends = [],
    conversations = [],
    selectedDM,
    onlineUserIds = [],
    userStatuses = {},
    unreadDMs,
    incomingRequestCount = 0,
    onOpenFriends,
    onOpenDM,
    onUserContextMenu,
}) => {
    const [hidden, setHidden] = useState(readHidden);
    const [query, setQuery] = useState('');
    const searchRef = useRef(null);

    const statusOf = (u) => (onlineUserIds.includes(u.username)
        ? normalizeStatus(userStatuses[u.username] || 'online')
        : 'offline');

    const visible = useMemo(() => {
        const list = conversations.filter(c => !(c.username in hidden) || (c.last_id ?? 0) > hidden[c.username]);
        // A DM opened just now (no messages yet) still gets a row while it is open
        if (selectedDM && !list.some(c => c.username === selectedDM.username)) list.unshift(selectedDM);
        return list;
    }, [conversations, hidden, selectedDM]);

    const q = query.trim().toLocaleLowerCase('tr');
    const matches = (u) => !q || nameOf(u).toLocaleLowerCase('tr').includes(q) || u.username.toLocaleLowerCase('tr').includes(q);
    const shownDMs = visible.filter(matches);
    // While searching, friends you have no conversation with yet can be started from here too
    const extraFriends = q ? friends.filter(f => matches(f) && !visible.some(c => c.username === f.username)) : [];

    const hide = (conv) => {
        const next = { ...hidden, [conv.username]: conv.last_id ?? 0 };
        setHidden(next);
        try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
        if (selectedDM?.username === conv.username) onOpenFriends();
    };

    const open = (u) => {
        if (u.username in hidden) {
            const next = { ...hidden };
            delete next[u.username];
            setHidden(next);
            try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        }
        setQuery('');
        onOpenDM(u);
    };

    const row = (u, { closable }) => {
        const active = selectedDM?.username === u.username;
        const unread = !active && unreadDMs?.has(u.username);
        const status = statusOf(u);
        return (
            <div
                key={u.username}
                role="button"
                tabIndex={0}
                aria-current={active ? 'page' : undefined}
                aria-label={`${nameOf(u)}${unread ? ', okunmamış mesaj' : ''}`}
                className={`sz-dm-row${active ? ' is-active' : ''}${unread ? ' is-unread' : ''}`}
                onClick={() => open(u)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(u); } }}
                onContextMenu={onUserContextMenu ? (e) => onUserContextMenu(e, u) : undefined}
            >
                {unread && <span className="sz-unread-pill" aria-hidden="true" />}
                <DMAvatar user={u} status={status === 'offline' ? null : status} />
                <div className="sz-dm-text">
                    <div className="sz-dm-name">{nameOf(u)}</div>
                    {status !== 'offline' && u.custom_status && <div className="sz-dm-sub">{u.custom_status}</div>}
                </div>
                {closable && (
                    <button
                        type="button"
                        className="sz-dm-close"
                        aria-label={`${nameOf(u)} sohbetini kapat`}
                        title="Sohbeti kapat"
                        onClick={(e) => { e.stopPropagation(); hide(u); }}
                    >
                        <X size={16} aria-hidden="true" />
                    </button>
                )}
            </div>
        );
    };

    return (
        <>
            <div className="sz-home-search-bar">
                <label className="sz-home-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                        ref={searchRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') setQuery('');
                            if (e.key === 'Enter') { const first = shownDMs[0] || extraFriends[0]; if (first) open(first); }
                        }}
                        placeholder="Sohbet bul veya başlat"
                        aria-label="Sohbet bul veya başlat"
                    />
                </label>
            </div>

            <nav aria-label="Özel mesajlar" style={{ flex: 1, overflowY: 'auto', padding: '8px 8px 12px' }}>
                <div
                    role="button"
                    tabIndex={0}
                    aria-current={!selectedDM ? 'page' : undefined}
                    className={`sz-dm-row sz-home-nav${!selectedDM ? ' is-active' : ''}`}
                    onClick={onOpenFriends}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenFriends(); } }}
                >
                    <Users size={20} aria-hidden="true" style={{ margin: '0 6px' }} />
                    <span className="sz-dm-name">Arkadaşlar</span>
                    {incomingRequestCount > 0 && (
                        <span className="sz-mention-badge" aria-label={`${incomingRequestCount} bekleyen istek`}>{incomingRequestCount}</span>
                    )}
                </div>

                <div className="sz-dm-header">
                    <span>Özel Mesajlar</span>
                    <button
                        type="button"
                        className="sz-category-add"
                        onClick={() => searchRef.current?.focus()}
                        aria-label="Yeni özel mesaj"
                        title="Yeni özel mesaj"
                    >
                        <Plus size={16} aria-hidden="true" />
                    </button>
                </div>

                {shownDMs.map(u => row(u, { closable: true }))}

                {extraFriends.length > 0 && (
                    <>
                        <div className="sz-dm-header"><span>Arkadaşlar</span></div>
                        {extraFriends.map(u => row(u, { closable: false }))}
                    </>
                )}

                {shownDMs.length === 0 && extraFriends.length === 0 && (
                    <div className="sz-dm-empty">
                        {q ? 'Eşleşen kimse yok.' : 'Henüz özel mesaj yok. Bir arkadaşının adına tıklayarak sohbet başlatabilirsin.'}
                    </div>
                )}
            </nav>
        </>
    );
};

export default HomeSidebar;
