import React, { useState } from 'react';
import { getUrl } from '../utils/api';
import { Check, MessageCircle, Search, UserPlus, UserX, Users, X, Clock } from 'lucide-react';
import StatusDot from './common/StatusDot';
import { STATUS_LABELS, normalizeStatus } from '../utils/presence';

const TABS = [
    { id: 'online', label: 'Çevrim İçi' },
    { id: 'all', label: 'Tümü' },
    { id: 'pending', label: 'Bekleyen' },
];

const nameOf = (u) => u.display_name || u.username;

const Avatar = ({ user, status }) => (
    <div className="sz-friend-avatar" style={{ backgroundColor: user.avatar_color || 'var(--sz-accent)' }}>
        {user.avatar_url ? <img src={getUrl(user.avatar_url)} alt="" /> : user.username.slice(0, 2).toUpperCase()}
        {status && <StatusDot status={status} size={10} ring="var(--sz-row-bg)" style={{ right: -3, bottom: -3 }} />}
    </div>
);

const RoundAction = ({ label, onClick, danger, success, children }) => (
    <button
        type="button"
        className={`sz-friend-action${danger ? ' is-danger' : ''}${success ? ' is-success' : ''}`}
        onClick={(e) => { e.stopPropagation(); onClick(); }}
        aria-label={label}
        title={label}
    >
        {children}
    </button>
);

const EmptyState = ({ icon, text }) => (
    <div className="sz-friends-empty">
        {React.createElement(icon, { size: 48, 'aria-hidden': true })}
        <div>{text}</div>
    </div>
);

const FriendsDashboard = ({
    friends,
    friendRequests,
    onlineUserIds = [],
    userStatuses = {},
    handleRespondRequest,
    handleCancelRequest,
    handleStartDM,
    handleRemoveFriend,
    handleAddFriend,
}) => {
    const [activeTab, setActiveTab] = useState('online');
    const [query, setQuery] = useState('');
    const [addInput, setAddInput] = useState('');
    const [adding, setAdding] = useState(false);

    const statusOf = (u) => (onlineUserIds.includes(u.username)
        ? normalizeStatus(userStatuses[u.username] || 'online')
        : 'offline');

    const all = (Array.isArray(friends) ? friends : []).filter(f => f?.username);
    const online = all.filter(f => statusOf(f) !== 'offline');
    const incoming = friendRequests?.incoming || [];
    const outgoing = friendRequests?.outgoing || [];

    const q = query.trim().toLocaleLowerCase('tr');
    const matches = (u) => !q || nameOf(u).toLocaleLowerCase('tr').includes(q) || u.username.toLocaleLowerCase('tr').includes(q);
    const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), 'tr');

    const submitAdd = async () => {
        const tag = addInput.trim();
        if (!tag || adding) return;
        setAdding(true);
        const ok = await handleAddFriend(tag);
        setAdding(false);
        if (ok) setAddInput('');
    };

    const switchTab = (id) => { setActiveTab(id); setQuery(''); };

    const friendRow = (f) => {
        const status = statusOf(f);
        return (
            <div
                key={f.username}
                role="button"
                tabIndex={0}
                className="sz-friend-row"
                onClick={() => handleStartDM(f)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleStartDM(f); }}
                aria-label={`${nameOf(f)}, ${STATUS_LABELS[status]}. Mesaj gönder`}
            >
                <Avatar user={f} status={status} />
                <div className="sz-friend-text">
                    <div className="sz-friend-name">
                        {nameOf(f)}
                        <span className="sz-friend-tag">{f.username}#{f.discriminator}</span>
                    </div>
                    <div className="sz-friend-sub">{status !== 'offline' && f.custom_status ? f.custom_status : STATUS_LABELS[status]}</div>
                </div>
                <div className="sz-friend-actions">
                    <RoundAction label="Mesaj Gönder" onClick={() => handleStartDM(f)}><MessageCircle size={18} aria-hidden="true" /></RoundAction>
                    <RoundAction label="Arkadaşlıktan Çıkar" danger onClick={() => handleRemoveFriend(f.id || f.username)}><UserX size={18} aria-hidden="true" /></RoundAction>
                </div>
            </div>
        );
    };

    const requestRow = (r, direction) => (
        <div key={`${direction}-${r.username}`} className="sz-friend-row">
            <Avatar user={r} />
            <div className="sz-friend-text">
                <div className="sz-friend-name">
                    {nameOf(r)}
                    <span className="sz-friend-tag">{r.username}#{r.discriminator}</span>
                </div>
                <div className="sz-friend-sub">{direction === 'in' ? 'Gelen Arkadaşlık İsteği' : 'Giden Arkadaşlık İsteği'}</div>
            </div>
            <div className="sz-friend-actions is-visible">
                {direction === 'in' ? (
                    <>
                        <RoundAction label={`${nameOf(r)} isteğini kabul et`} success onClick={() => handleRespondRequest(r.username, 'accept')}><Check size={18} aria-hidden="true" /></RoundAction>
                        <RoundAction label={`${nameOf(r)} isteğini reddet`} danger onClick={() => handleRespondRequest(r.username, 'reject')}><X size={18} aria-hidden="true" /></RoundAction>
                    </>
                ) : (
                    <RoundAction label={`${nameOf(r)} isteğini geri çek`} danger onClick={() => handleCancelRequest(r.username)}><X size={18} aria-hidden="true" /></RoundAction>
                )}
            </div>
        </div>
    );

    let list = [];
    let title = '';
    let empty = null;
    if (activeTab === 'online') {
        list = online.filter(matches).sort(byName).map(friendRow);
        title = `Çevrim İçi — ${list.length}`;
        empty = <EmptyState icon={Users} text={online.length ? 'Aramanla eşleşen arkadaş yok.' : 'Şu an çevrim içi arkadaşın yok.'} />;
    } else if (activeTab === 'all') {
        list = all.filter(matches).sort(byName).map(friendRow);
        title = `Tüm Arkadaşlar — ${list.length}`;
        empty = <EmptyState icon={Users} text={all.length ? 'Aramanla eşleşen arkadaş yok.' : 'Henüz arkadaşın yok. "Arkadaş Ekle" ile başlayabilirsin.'} />;
    } else if (activeTab === 'pending') {
        list = [
            ...incoming.filter(matches).map(r => requestRow(r, 'in')),
            ...outgoing.filter(matches).map(r => requestRow(r, 'out')),
        ];
        title = `Bekleyen — ${list.length}`;
        empty = <EmptyState icon={Clock} text="Bekleyen arkadaşlık isteği yok." />;
    }

    return (
        <div className="sz-friends">
            <div className="sz-friends-bar" role="tablist" aria-label="Arkadaşlar">
                <div className="sz-friends-title">
                    <Users size={20} aria-hidden="true" />
                    Arkadaşlar
                </div>
                <div className="sz-friends-sep" aria-hidden="true" />
                {TABS.map(t => (
                    <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === t.id}
                        className={`sz-friends-tab${activeTab === t.id ? ' is-active' : ''}`}
                        onClick={() => switchTab(t.id)}
                    >
                        {t.label}
                        {t.id === 'pending' && incoming.length > 0 && (
                            <span className="sz-mention-badge" aria-label={`${incoming.length} gelen istek`}>{incoming.length}</span>
                        )}
                    </button>
                ))}
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'add'}
                    className={`sz-friends-tab sz-friends-add${activeTab === 'add' ? ' is-active' : ''}`}
                    onClick={() => switchTab('add')}
                >
                    Arkadaş Ekle
                </button>
            </div>

            {activeTab === 'add' ? (
                <div className="sz-friends-body">
                    <div className="sz-friends-add-panel">
                        <h2>Arkadaş Ekle</h2>
                        <p>Kullanıcı adı ve etiketiyle arkadaş ekleyebilirsin, örneğin <strong>ayse#1234</strong>.</p>
                        <div className="sz-friends-add-box">
                            <input
                                value={addInput}
                                onChange={(e) => setAddInput(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') submitAdd(); }}
                                placeholder="KullanıcıAdı#0000"
                                aria-label="Kullanıcı adı ve etiket"
                                autoFocus
                            />
                            <button type="button" onClick={submitAdd} disabled={!addInput.trim() || adding}>
                                Arkadaşlık İsteği Gönder
                            </button>
                        </div>
                    </div>
                    <EmptyState icon={UserPlus} text="Arkadaşlarını ekle, buradan sohbete başla." />
                </div>
            ) : (
                <div className="sz-friends-body">
                    <label className="sz-friends-search">
                        <input
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Ara"
                            aria-label="Arkadaşlarda ara"
                        />
                        <Search size={18} aria-hidden="true" />
                    </label>
                    <h3 className="sz-friends-count">{title}</h3>
                    {list.length ? <div>{list}</div> : empty}
                </div>
            )}
        </div>
    );
};

export default FriendsDashboard;
