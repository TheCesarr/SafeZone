import { messageMentionsMe } from '../utils/notificationPrefs';

// Author shown for messages kept from deleted accounts (see /auth/delete-account)
const DELETED_USERNAME = 'silinmis_kullanici';
import React, { useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { getUrl } from '../utils/api';
import ReactMarkdown from 'react-markdown';
import { CirclePlus, Ellipsis, FileText, Hash, History, LoaderCircle, Paperclip, Pencil, Pin, Reply, Search, Smile, SmilePlus, Timer, Users, X } from 'lucide-react';
import { parseTs, dayKey, formatDay, formatTime, formatStamp, formatFull } from '../utils/time';
import remarkGfm from 'remark-gfm';
import EmojiPicker from './EmojiPicker';
import { MessageContextMenu, UserContextMenu } from './ContextMenus';
import MediaEmbed from './MediaEmbed';
import ProfileCard from './ProfileCard';
import { PERMISSIONS, hasPermission } from '../utils/permissions';
import { useUIContext } from '../contexts/UIContext';
import { SPOILER_SPLIT, hideSpoilers } from '../utils/spoiler';
import { formatBytes, MAX_UPLOAD } from '../utils/imageCompress';

// Messages from the same author closer than this are shown as one group
const NO_MESSAGES = [];
const GROUP_WINDOW_MS = 7 * 60 * 1000;

// "Yeni mesajlar" line: last message seen per conversation, kept on this device
const LAST_READ_KEY = 'safezone_last_read';
const readLastRead = () => {
    try { return JSON.parse(localStorage.getItem(LAST_READ_KEY)) || {}; } catch { return {}; }
};
const writeLastRead = (key, ts) => {
    try {
        const map = readLastRead();
        if (map[key] === ts) return;
        map[key] = ts;
        localStorage.setItem(LAST_READ_KEY, JSON.stringify(map));
    } catch { /* storage full or disabled: the line just won't show */ }
};

// @name, but not the middle of an e-mail address
const MENTION_SPLIT = /(?<![\w.@])(@[a-zA-Z0-9_ğüşöçıİĞÜŞÖÇ]+)/g;

/** ||spoiler||: hidden until clicked (or Enter/Space), then stays shown. */
const Spoiler = ({ children }) => {
    const [shown, setShown] = React.useState(false);
    if (shown) return <span className="sz-spoiler is-shown">{children}</span>;
    const reveal = (e) => { e.stopPropagation(); setShown(true); };
    return (
        <span
            className="sz-spoiler"
            role="button"
            tabIndex={0}
            title="Spoiler: göstermek için tıkla"
            aria-label="Spoiler, göstermek için tıkla"
            onClick={reveal}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(e); } }}
        >
            <span aria-hidden="true">{children}</span>
        </span>
    );
};

/** Icon button in the channel header (pins, member list). */
const HeaderIconButton = ({ label, icon, active, onClick, colors }) => (
    <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        className="sz-header-btn"
        style={{ color: active ? colors.text : undefined }}
    >
        {React.createElement(icon, { size: 20, 'aria-hidden': true })}
    </button>
);

/** Button in the toolbar that appears over a hovered message. */
const MessageActionButton = ({ label, icon, onClick }) => (
    <button type="button" title={label} aria-label={label} onClick={onClick} className="msg-action-btn">
        {React.createElement(icon, { size: 18, 'aria-hidden': true })}
    </button>
);

const REMARK_PLUGINS = [remarkGfm];
// Parsing Markdown is the costly part of drawing a message. Memoised on the text, so a new
// message, a typing indicator or a status change doesn't re-parse every message on screen.
const MessageMarkdown = React.memo(function MessageMarkdown({ text, components }) {
    return <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>{text}</ReactMarkdown>;
});

const ChatArea = ({
    selectedChannel,
    selectedDM,
    messages,
    dmHistory,
    currentUser,
    inputText,
    setInputText,
    onSendMessage,
    onSendDM,
    handleTyping,
    typingUsers,
    attachment,
    setAttachment,
    isUploading,
    handleFileSelect,
    setAttachmentOriginal,
    editingMessageId,
    setEditingMessageId,
    editText,
    setEditText,
    submitEdit,
    handleMessageContextMenu,
    onlineMembers = [],
    colors = {},
    loadMoreMessages,   // infinite scroll callback
    hasMore = false,    // are there older messages?
    isLoadingMore = false,
    serverMembers = [], // for role color lookup
    replyingTo = null,
    setReplyingTo,
    activeEmojiPickerId = null,
    setActiveEmojiPickerId,
    emojiPickerPosition = null,
    setEmojiPickerPosition,
    authToken = null,
    setMessages,
    serverRoles = [],
    selectedServer = null,
    myPermissions = undefined,
    onRoleToggled = null,
    onOpenDM,
    onEditProfile,
    dmWelcomeActions = null, // friendship buttons under the DM welcome
    headerActionsTarget = null, // element in the channel header that receives pins / members / search
    showMemberList = true,
    onToggleMemberList = null,
    slowmodeUntil = 0,  // ms timestamp until this user may send again (slow mode)
}) => {
    const currentMessages = (selectedDM ? dmHistory : messages) || NO_MESSAGES;
    const fileInputRef = useRef(null);
    const inputRef = useRef(null);
    const [lightbox, setLightbox] = React.useState(null); // { url, name } of the image opened large

    // ESC closes the image viewer
    React.useEffect(() => {
        if (!lightbox) return;
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); setLightbox(null); } };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [lightbox]);
    const messagesEndRef = useRef(null);
    const scrollContainerRef = useRef(null);
    const emojiPickerRef = useRef(null);
    const [, setMentionQuery] = React.useState(null);
    const [mentionSuggestions, setMentionSuggestions] = React.useState([]);
    const [selectedUserForProfile, setSelectedUserForProfile] = React.useState(null);
    const [showEmojiPicker, setShowEmojiPicker] = React.useState(false);
    const prevScrollHeight = useRef(0);
    // --- Search ---
    const [showSearch, setShowSearch] = React.useState(false);
    const [searchQuery, setSearchQuery] = React.useState('');
    const [searchResults, setSearchResults] = React.useState([]);
    const [searchLoading, setSearchLoading] = React.useState(false);
    // --- Pins ---
    const [showPins, setShowPins] = React.useState(false);
    const [pinnedMessages, setPinnedMessages] = React.useState([]);
    const [pinsLoading, setPinsLoading] = React.useState(false);
    // --- Edit History Modal ---
    const [editHistoryModal, setEditHistoryModal] = React.useState(null); // { msgId, edits: [], loading: true }

    const canSendMessages = !selectedChannel || selectedDM || (myPermissions !== undefined ? hasPermission(myPermissions, PERMISSIONS.SEND_MESSAGES) : false);
    const canAttachFiles = !selectedChannel || selectedDM || (myPermissions !== undefined ? hasPermission(myPermissions, PERMISSIONS.ATTACH_FILES) : false);

    // --- Slow mode (members who manage channels or messages are exempt, as on the server) ---
    const channelSlowmode = (!selectedDM && selectedChannel?.slowmode) || 0;
    const slowmodeExempt = hasPermission(myPermissions, PERMISSIONS.MANAGE_CHANNELS) || hasPermission(myPermissions, PERMISSIONS.MANAGE_MESSAGES);
    const mySlowmode = channelSlowmode && !slowmodeExempt ? channelSlowmode : 0;
    const [slowmodeNow, setSlowmodeNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        if (!mySlowmode || slowmodeUntil <= Date.now()) return undefined;
        const id = setInterval(() => {
            const now = Date.now();
            setSlowmodeNow(now);
            if (now >= slowmodeUntil) clearInterval(id);
        }, 250);
        return () => clearInterval(id);
    }, [mySlowmode, slowmodeUntil]);
    const slowmodeLeft = mySlowmode ? Math.max(0, Math.ceil((slowmodeUntil - slowmodeNow) / 1000)) : 0;
    const formatWait = (s) => (s >= 3600 ? `${Math.round(s / 360) / 10} sa` : s >= 60 ? `${Math.floor(s / 60)} dk${s % 60 ? ` ${s % 60} sn` : ''}` : `${s} sn`);

    // Close emoji picker on outside click
    React.useEffect(() => {
        if (!showEmojiPicker) return;
        const handler = (e) => {
            if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target)) {
                setShowEmojiPicker(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [showEmojiPicker]);

    // Emoji text shortcut map
    const EMOJI_SHORTCUTS = {
        ':)': '😊', ':-)': '😊', ':D': '😁', ':-D': '😁',
        ':P': '😛', ':-P': '😛', ';)': '😉', ';-)': '😉',
        ':o': '😮', ':-o': '😮', ':O': '😮',
        ':(': '😢', ':-(': '😢', ":'(": '😭',
        ':|\'': '😐', ':|': '😐', ':-|': '😐',
        '>:(': '😠', '>:-(': '😠',
        '<3': '❤️', '</3': '💔',
        ':*': '😘', ':-*': '😘',
        'B)': '😎', 'B-)': '😎',
        ':+1:': '👍', ':-1:': '👎',
        ':fire:': '🔥', ':ok:': '👌', ':wave:': '👋',
        ':100:': '💯', ':star:': '⭐', ':heart:': '❤️',
        ':laugh:': '😂', ':cry:': '😭', ':wow:': '😮',
        ':angry:': '😡', ':cool:': '😎', ':wink:': '😉',
    };

    const replaceEmojiShortcuts = (text) => {
        // Replace patterns that end with a space or end of string
        let result = text;
        const sorted = Object.keys(EMOJI_SHORTCUTS).sort((a, b) => b.length - a.length);
        for (const shortcut of sorted) {
            // Only replace when followed by space or at end
            const escaped = shortcut.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(`(?<=[^\\S]|^)(${escaped})(?=\\s|$)`, 'g');
            result = result.replace(regex, EMOJI_SHORTCUTS[shortcut]);
        }
        return result;
    };

    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }

    // Opening a channel or DM lands at the newest message at once (no smooth scroll through
    // the whole history, which also made the list briefly look "scrolled to the top" and
    // fetched an extra page of old messages). Smooth scrolling is only for new messages.
    const prevMsgCount = useRef(0);
    const needsInitialScroll = useRef(true);
    const conversationKey = selectedDM ? `dm:${selectedDM.username}` : `ch:${selectedChannel?.id}`;
    React.useLayoutEffect(() => {
        needsInitialScroll.current = true;
        prevMsgCount.current = 0;
        prevScrollHeight.current = 0;
    }, [conversationKey]);

    // Layout effect: the position is fixed before the browser paints, so nothing jumps
    React.useLayoutEffect(() => {
        const container = scrollContainerRef.current;
        if (!container) return;
        if (needsInitialScroll.current) {
            if (currentMessages.length) {
                container.scrollTop = container.scrollHeight;
                needsInitialScroll.current = false;
            }
        } else if (prevScrollHeight.current && currentMessages.length > prevMsgCount.current) {
            // Older messages were added on top: keep the same message in view
            container.scrollTop = container.scrollHeight - prevScrollHeight.current;
            prevScrollHeight.current = 0;
        } else if (container.scrollHeight - container.scrollTop - container.clientHeight < 200) {
            scrollToBottom();
        }
        prevMsgCount.current = currentMessages.length;
    }, [currentMessages, typingUsers]);

    // Images and videos finish loading after the list is drawn and make it taller: if the
    // newest message was in view, keep it in view (load doesn't bubble, so listen in capture).
    const pinnedToBottom = useRef(true);
    React.useEffect(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        const onScrollPin = () => { pinnedToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };
        const onMediaLoad = (e) => {
            if ((e.target.tagName === 'IMG' || e.target.tagName === 'VIDEO') && pinnedToBottom.current) el.scrollTop = el.scrollHeight;
        };
        el.addEventListener('scroll', onScrollPin, { passive: true });
        el.addEventListener('load', onMediaLoad, true);
        el.addEventListener('loadedmetadata', onMediaLoad, true);
        return () => {
            el.removeEventListener('scroll', onScrollPin);
            el.removeEventListener('load', onMediaLoad, true);
            el.removeEventListener('loadedmetadata', onMediaLoad, true);
        };
    }, [conversationKey]);

    // The reply bar / attachment preview make the composer taller: stay pinned to the bottom
    React.useLayoutEffect(() => {
        const container = scrollContainerRef.current;
        if (!container) return;
        if (container.scrollHeight - container.scrollTop - container.clientHeight < 120) container.scrollTop = container.scrollHeight;
    }, [replyingTo, attachment]);

    // "Yanıtla": put the cursor in the composer so you can type the reply right away
    const replyingToId = replyingTo?.id;
    React.useEffect(() => {
        if (replyingToId) inputRef.current?.focus();
    }, [replyingToId]);

    // Infinite scroll: detect scroll to top
    const handleScroll = useCallback(() => {
        const container = scrollContainerRef.current;
        if (!container || needsInitialScroll.current) return;
        if (container.scrollTop < 80 && hasMore && !isLoadingMore && loadMoreMessages) {
            prevScrollHeight.current = container.scrollHeight;
            loadMoreMessages();
        }
    }, [hasMore, isLoadingMore, loadMoreMessages]);

    // Role color helper
    const getRoleColor = useCallback((username) => {
        const member = serverMembers.find(m => m.username === username);
        return member?.role_color || null;
    }, [serverMembers]);

    // --- Search Handler ---
    const handleSearch = React.useCallback(async (q) => {
        if (!q || q.length < 2 || !selectedChannel || !authToken) return;
        setSearchLoading(true);
        try {
            const res = await fetch(getUrl(`/channel/${selectedChannel.id}/messages/search?token=${authToken}&q=${encodeURIComponent(q)}&limit=30`));
            const data = await res.json();
            if (data.status === 'success') setSearchResults(data.results || []);
        } catch (e) { console.error(e); }
        finally { setSearchLoading(false); }
    }, [selectedChannel, authToken]);

    // --- Pin Handler ---


    const fetchPins = React.useCallback(async () => {
        if (!selectedChannel || !authToken) return;
        setPinsLoading(true);
        try {
            const res = await fetch(getUrl(`/channel/${selectedChannel.id}/pins?token=${authToken}`));
            const data = await res.json();
            if (data.status === 'success') setPinnedMessages(data.pins || []);
        } catch (e) { console.error(e); }
        finally { setPinsLoading(false); }
    }, [selectedChannel, authToken]);

    React.useEffect(() => { if (showPins) fetchPins(); }, [showPins, fetchPins]);

    // --- Reaction Handler ---
    const handleReaction = React.useCallback(async (msgId, emoji, currentReactions) => {
        if (!authToken) return;
        const myName = currentUser?.username;
        const hasReacted = currentReactions[emoji]?.includes(myName);
        const method = hasReacted ? 'DELETE' : 'POST';
        try {
            const res = await fetch(getUrl(`/message/${msgId}/react?token=${authToken}&emoji=${encodeURIComponent(emoji)}`), { method });
            const data = await res.json();
            if (data.status === 'success') {
                // Optimistic update
                setMessages && setMessages(prev => prev.map(m => {
                    if (m.id !== msgId) return m;
                    const updatedReactions = { ...m.reactions };
                    if (hasReacted) {
                        updatedReactions[emoji] = (updatedReactions[emoji] || []).filter(u => u !== myName);
                        if (!updatedReactions[emoji].length) delete updatedReactions[emoji];
                    } else {
                        updatedReactions[emoji] = [...(updatedReactions[emoji] || []), myName];
                    }
                    return { ...m, reactions: updatedReactions };
                }));
            }
        } catch (e) { console.error(e); }
    }, [authToken, currentUser, setMessages]);

    // --- Profile card from an avatar / name click ---
    const openProfile = (e, sender, senderColor) => {
        e.stopPropagation();
        if (sender === DELETED_USERNAME) return;
        const member = serverMembers.find(m => m.username === sender) || { username: sender };
        setSelectedUserForProfile({
            // Full member record (roles, dates, tag); the message's colour wins for the avatar
            user: { ...member, username: sender, avatar_color: senderColor || member.avatar_color },
            rect: e.currentTarget.getBoundingClientRect()
        });
    };

    // --- Scroll to a message (reply preview, search result, pin) and flash it ---
    const jumpToMessage = (id) => {
        if (id == null) return;
        const el = document.getElementById(`msg-${id}`);
        if (!el) return; // not loaded (older than the current page)
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('is-flash');
        void el.offsetWidth; // restart the animation
        el.classList.add('is-flash');
        setTimeout(() => el.classList.remove('is-flash'), 1600);
    };

    // A new channel starts with a cleared search
    React.useEffect(() => { setSearchQuery(''); setShowSearch(false); setSearchResults([]); }, [selectedChannel?.id]);

    // Server-side read state (unread badges after a reload / on other devices)
    const ackRead = useUIContext().unread?.ackRead;
    const dmName = selectedDM?.username;
    const channelId = selectedChannel?.id;
    const reportRead = useCallback((msg) => {
        const id = Number(msg?.id);
        if (!ackRead || !Number.isInteger(id) || id <= 0) return; // optimistic message without a real id yet
        ackRead(dmName ? { dm: dmName } : { channelId }, id);
    }, [ackRead, dmName, channelId]);

    // --- "Yeni mesajlar" line ---
    const convKey = selectedDM ? `dm:${selectedDM.username}` : (selectedChannel ? `ch:${selectedChannel.id}` : null);
    const [lastReadSnapshot, setLastReadSnapshot] = React.useState(null);
    const staleMessagesRef = useRef(null); // messages still on screen from the previous conversation
    React.useEffect(() => {
        staleMessagesRef.current = currentMessages;
        setLastReadSnapshot(convKey ? (readLastRead()[convKey] || null) : null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [convKey]);

    let firstUnreadIndex = -1;
    if (currentMessages !== staleMessagesRef.current) {
        const since = parseTs(lastReadSnapshot);
        if (since) {
            const idx = currentMessages.findIndex(m => m && typeof m !== 'string' && m.sender !== currentUser.username && parseTs(m.timestamp) > since);
            // Once I've written after it, everything above counts as read
            if (idx !== -1 && !currentMessages.slice(idx + 1).some(m => m?.sender === currentUser.username)) firstUnreadIndex = idx;
        }
    }
    const firstUnreadRef = useRef(-1);
    firstUnreadRef.current = firstUnreadIndex;

    // Remember the newest message as read while the conversation is on screen
    React.useEffect(() => {
        if (!convKey || currentMessages === staleMessagesRef.current) return;
        const last = [...currentMessages].reverse().find(m => m && m.timestamp);
        if (!last || document.hidden) return;
        writeLastRead(convKey, last.timestamp);
        reportRead(last);
        // No line showing: move the marker along so messages arriving live don't get one
        if (firstUnreadRef.current === -1) setLastReadSnapshot(last.timestamp);
    }, [currentMessages, convKey, reportRead]);
    React.useEffect(() => {
        const onVisible = () => {
            if (document.hidden || !convKey) return;
            const last = [...currentMessages].reverse().find(m => m && m.timestamp);
            if (last) { writeLastRead(convKey, last.timestamp); reportRead(last); }
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [currentMessages, convKey, reportRead]);

    // --- "X yazıyor…" ---
    const typingNames = Array.from(typingUsers || []).map(u =>
        (selectedDM?.username === u ? selectedDM.display_name : null)
        || serverMembers.find(m => m.username === u)?.display_name || u);
    const typingText = typingNames.length === 0 ? ''
        : typingNames.length === 1 ? `${typingNames[0]} yazıyor…`
            : typingNames.length === 2 ? `${typingNames[0]} ve ${typingNames[1]} yazıyor…`
                : typingNames.length === 3 ? `${typingNames[0]}, ${typingNames[1]} ve ${typingNames[2]} yazıyor…`
                    : 'Birkaç kişi yazıyor…';

    // --- Markdown renderers (mentions become pills) ---
    const markdownComponents = React.useMemo(() => {
        const mentionsIn = (child) => {
            const parts = child.split(MENTION_SPLIT);
            if (parts.length === 1) return child;
            return parts.map((part, i) => {
                if (i % 2 === 0) return part;
                const name = part.slice(1);
                const member = serverMembers.find(m => m.username === name);
                const isMeMention = name === currentUser.username || name === 'everyone' || name === 'here';
                return (
                    <span key={i} className={`sz-mention${isMeMention ? ' is-me' : ''}`} title={member && member.display_name ? part : undefined}>
                        @{member?.display_name || name}
                    </span>
                );
            });
        };
        const withMentions = (children) => React.Children.map(children, (child) => {
            if (typeof child !== 'string') return child;
            const pieces = child.split(SPOILER_SPLIT);
            if (pieces.length === 1) return mentionsIn(child);
            return pieces.map((piece, i) => (i % 2 === 0
                ? <React.Fragment key={i}>{mentionsIn(piece)}</React.Fragment>
                : <Spoiler key={i}>{mentionsIn(piece)}</Spoiler>));
        });
        return {
            p: ({ children }) => <p style={{ margin: 0 }}>{withMentions(children)}</p>,
            li: ({ children }) => <li>{withMentions(children)}</li>,
            strong: ({ children }) => <strong>{withMentions(children)}</strong>,
            em: ({ children }) => <em>{withMentions(children)}</em>,
            td: ({ children }) => <td>{withMentions(children)}</td>,
            a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" style={{ color: 'var(--sz-accent)', textDecoration: 'none' }}>{children}</a>,
            code: ({ children }) => (
                <code style={{ background: 'var(--sz-card)', padding: '1px 4px', borderRadius: '4px', fontFamily: '"JetBrains Mono", Consolas, monospace', fontSize: '0.85em' }}>{children}</code>
            ),
            pre: ({ children }) => (
                <pre style={{ background: 'var(--sz-card)', padding: '8px 12px', borderRadius: '4px', overflowX: 'auto', margin: '6px 0', border: '1px solid var(--sz-border)' }}>{children}</pre>
            ),
        };
    }, [serverMembers, currentUser.username]);

    return (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>

            {/* Header actions (pins, member list, search) are rendered into the channel header bar */}
            {headerActionsTarget && selectedChannel && !selectedDM && createPortal(
                <>
                    <HeaderIconButton
                        label="Sabitlenmiş Mesajlar"
                        icon={Pin}
                        active={showPins}
                        colors={colors}
                        onClick={() => { setShowPins(s => !s); setShowSearch(false); }}
                    />
                    {onToggleMemberList && (
                        <HeaderIconButton
                            label={showMemberList ? 'Üye Listesini Gizle' : 'Üye Listesini Göster'}
                            icon={Users}
                            active={showMemberList}
                            colors={colors}
                            onClick={onToggleMemberList}
                        />
                    )}
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginLeft: '8px' }}>
                        <input
                            type="text"
                            aria-label={`#${selectedChannel.name} kanalında ara`}
                            placeholder="Ara"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && searchQuery.trim().length > 1) { setShowSearch(true); setShowPins(false); handleSearch(searchQuery.trim()); }
                                if (e.key === 'Escape') { setSearchQuery(''); setShowSearch(false); e.currentTarget.blur(); }
                            }}
                            className="sz-header-search"
                        />
                        {searchQuery
                            ? <button type="button" aria-label="Aramayı temizle" onClick={() => { setSearchQuery(''); setShowSearch(false); }} style={{ position: 'absolute', right: '4px', background: 'none', border: 'none', color: colors.textMuted, cursor: 'pointer', display: 'flex', padding: '2px' }}><X size={14} aria-hidden="true" /></button>
                            : <Search size={14} color={colors.textMuted} aria-hidden="true" style={{ position: 'absolute', right: '7px', pointerEvents: 'none' }} />}
                    </div>
                </>,
                headerActionsTarget
            )}

            <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                {/* ─── left: Main chat scroll ─── */}
                <div
                    ref={scrollContainerRef}
                    onScroll={handleScroll}
                    role="log"
                    className="message-log"
                    aria-label={selectedDM ? `${selectedDM.display_name || selectedDM.username} ile mesajlar` : `#${selectedChannel?.name || ''} mesajları`}
                    style={{ flexGrow: 1, padding: '0 0 24px', overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column' }}
                >
                    {/* Pushes short conversations to the bottom, like a chat log */}
                    <div style={{ flex: '1 1 auto' }} />

                    {isLoadingMore && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '12px', color: colors.textMuted, fontSize: '13px' }}>
                            <LoaderCircle size={16} aria-hidden="true" style={{ animation: 'spin 1s linear infinite' }} /> Eski mesajlar yükleniyor…
                        </div>
                    )}

                    {/* Beginning of the conversation */}
                    {!hasMore && !isLoadingMore && (selectedChannel || selectedDM) && (
                        <div style={{ padding: '16px 16px 4px' }}>
                            {selectedDM ? (
                                <div style={{ width: '80px', height: '80px', borderRadius: '50%', background: selectedDM.avatar_color || colors.accent, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '28px', fontWeight: 600, overflow: 'hidden', marginBottom: '12px' }}>
                                    {selectedDM.avatar_url
                                        ? <img src={getUrl(selectedDM.avatar_url)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        : (selectedDM.display_name || selectedDM.username).slice(0, 2).toUpperCase()}
                                </div>
                            ) : (
                                <div style={{ width: '68px', height: '68px', borderRadius: '50%', background: colors.cardHover, color: colors.text, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '12px' }}>
                                    <Hash size={40} aria-hidden="true" />
                                </div>
                            )}
                            <h3 style={{ margin: '0 0 6px', fontSize: '28px', fontWeight: 700, color: colors.text, lineHeight: 1.2 }}>
                                {selectedDM ? (selectedDM.display_name || selectedDM.username) : `#${selectedChannel.name} kanalına hoş geldin!`}
                            </h3>
                            <div style={{ color: colors.textSecondary, fontSize: '15px' }}>
                                {selectedDM
                                    ? <><strong style={{ color: colors.text }}>@{selectedDM.username}</strong> ile özel mesaj geçmişinin başlangıcı.</>
                                    : <>Bu, <strong style={{ color: colors.text }}>#{selectedChannel.name}</strong> kanalının başlangıcı.</>}
                            </div>
                            {selectedDM && dmWelcomeActions && (
                                <div style={{ display: 'flex', gap: '8px', marginTop: '16px', flexWrap: 'wrap' }}>{dmWelcomeActions}</div>
                            )}
                        </div>
                    )}

                    {currentMessages.map((msg, i) => {
                        const sender = typeof msg === 'string' ? msg.split(': ')[0] : msg.sender;
                        const text = (typeof msg === 'string' ? msg.split(': ').slice(1).join(': ') : (selectedDM ? msg.content : (msg.content || msg.text))) || "";
                        const isMe = sender === currentUser.username;
                        // Same identity as the member list: display name + chosen avatar colour
                        const senderMember = serverMembers.find(m => m.username === sender);
                        const isDeletedUser = sender === DELETED_USERNAME; // messages kept from a deleted account
                        const dmPeer = selectedDM && sender === selectedDM.username ? selectedDM : null;
                        const senderName = isDeletedUser ? 'Silinmiş Kullanıcı' : (senderMember?.display_name || (isMe ? currentUser.display_name : null) || dmPeer?.display_name || sender);
                        const senderColor = isDeletedUser ? '#747f8d' : (senderMember?.avatar_color || (isMe ? currentUser.avatar_color : null) || dmPeer?.avatar_color || colors.accent);
                        const senderAvatar = senderMember?.avatar_url || (isMe ? currentUser.avatar_url : null) || dmPeer?.avatar_url || null;
                        // @me (whole word), a reply to one of my messages, or an allowed @everyone/@here
                        const isMentioned = !isMe && !selectedDM && typeof msg !== 'string' &&
                            messageMentionsMe({ ...msg, sender, text }, currentUser.username);

                        const prevMsg = currentMessages[i - 1];
                        const prevSender = prevMsg ? (typeof prevMsg === 'string' ? prevMsg.split(': ')[0] : prevMsg.sender) : null;
                        const msgDate = parseTs(msg.timestamp);
                        const prevDate = parseTs(prevMsg?.timestamp);
                        const newDay = !!msgDate && (!prevMsg || dayKey(prevMsg.timestamp) !== dayKey(msg.timestamp));
                        const showNewLine = i === firstUnreadIndex;
                        // Same author within 7 minutes on the same day, not a reply: continue the group
                        const isGrouped = !!prevMsg && !newDay && !showNewLine && prevSender === sender && !msg.reply_to &&
                            !!msgDate && !!prevDate && (msgDate - prevDate) < GROUP_WINDOW_MS;
                        const canReply = !selectedDM && !!setReplyingTo && canSendMessages;
                        const canReact = !selectedDM && !!setActiveEmojiPickerId;
                        const hasReply = !!(msg.reply_to && msg.reply_to.sender);

                        return (
                            <React.Fragment key={msg.id ?? `i${i}`}>
                                {newDay && (
                                    <div role="separator" aria-label={formatDay(msg.timestamp)} style={{ display: 'flex', alignItems: 'center', margin: '24px 16px 8px', height: 0, borderTop: `1px solid ${colors.border}` }}>
                                        <span style={{ margin: '0 auto', background: colors.background, padding: '0 6px', fontSize: '12px', fontWeight: 600, color: colors.textMuted, lineHeight: '13px' }}>
                                            {formatDay(msg.timestamp)}
                                        </span>
                                    </div>
                                )}
                                {showNewLine && (
                                    <div role="separator" aria-label="Yeni mesajlar" style={{ position: 'relative', margin: newDay ? '4px 16px 8px' : '16px 16px 8px', height: 0, borderTop: `1px solid ${colors.error}` }}>
                                        <span style={{ position: 'absolute', right: 0, top: '-9px', background: colors.error, color: '#fff', fontSize: '10px', fontWeight: 700, lineHeight: '16px', padding: '0 4px 0 6px', borderRadius: '0 4px 4px 0', letterSpacing: '0.02em' }}>YENİ</span>
                                    </div>
                                )}
                                <div
                                    id={msg.id != null ? `msg-${msg.id}` : undefined}
                                    className={`message-row${msg._new ? ' is-new' : ''}${isMentioned ? ' is-mention' : ''}`}
                                    onContextMenu={(e) => handleMessageContextMenu(e, msg)}
                                    style={{
                                        marginTop: isGrouped || newDay || showNewLine ? 0 : '17px',
                                        minHeight: isGrouped ? undefined : '44px',
                                    }}
                                >
                                    {/* Reply: curved line from the avatar to a one-line preview of the original */}
                                    {hasReply && (() => {
                                        const rm = serverMembers.find(m => m.username === msg.reply_to.sender);
                                        const replyName = msg.reply_to.sender === DELETED_USERNAME ? 'Silinmiş Kullanıcı' : (rm?.display_name || msg.reply_to.sender);
                                        return (
                                            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '4px', height: '18px', marginBottom: '4px', fontSize: '13px', color: colors.textSecondary, minWidth: 0 }}>
                                                <div aria-hidden="true" className="msg-reply-spine" />
                                                <span aria-hidden="true" style={{ width: '16px', height: '16px', borderRadius: '50%', overflow: 'hidden', flexShrink: 0, background: rm?.avatar_color || colors.accent, color: '#fff', fontSize: '8px', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                    {rm?.avatar_url ? <img src={getUrl(rm.avatar_url)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : replyName.slice(0, 2).toUpperCase()}
                                                </span>
                                                <span style={{ fontWeight: 600, color: getRoleColor(msg.reply_to.sender) || colors.text, flexShrink: 0, opacity: 0.9 }}>
                                                    @{replyName}
                                                </span>
                                                <span
                                                    role="button"
                                                    tabIndex={0}
                                                    title="Mesaja git"
                                                    className="msg-reply-preview"
                                                    onClick={() => jumpToMessage(msg.reply_to.id)}
                                                    onKeyDown={e => { if (e.key === 'Enter') jumpToMessage(msg.reply_to.id); }}
                                                    style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer', minWidth: 0 }}
                                                >
                                                    {hideSpoilers(msg.reply_to.text) || 'Ek dosya'}
                                                </span>
                                            </div>
                                        );
                                    })()}

                                    {isGrouped ? (
                                        // Continuation: the time appears in the avatar column on hover
                                        <time className="msg-hover-time" dateTime={msgDate?.toISOString()} title={formatFull(msg.timestamp)}>
                                            {formatTime(msg.timestamp)}
                                        </time>
                                    ) : (
                                        <>
                                            <div
                                                aria-hidden="true"
                                                onClick={(e) => openProfile(e, sender, senderColor)}
                                                style={{
                                                    position: 'absolute',
                                                    left: '16px',
                                                    top: hasReply ? '26px' : '4px',
                                                    width: '40px',
                                                    height: '40px',
                                                    borderRadius: '50%',
                                                    background: senderColor,
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    fontSize: '15px',
                                                    fontWeight: 600,
                                                    color: '#fff',
                                                    cursor: 'pointer',
                                                    overflow: 'hidden',
                                                    userSelect: 'none',
                                                }}>
                                                {senderAvatar
                                                    ? <img src={getUrl(senderAvatar)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                    : senderName.slice(0, 2).toUpperCase()}
                                            </div>
                                            <h3 style={{ display: 'flex', alignItems: 'baseline', gap: '8px', lineHeight: '22px', minWidth: 0, margin: 0, fontSize: 'inherit', fontWeight: 'inherit' }}>
                                                <span
                                                    role="button"
                                                    tabIndex={0}
                                                    onClick={(e) => openProfile(e, sender, senderColor)}
                                                    onKeyDown={(e) => { if (e.key === 'Enter') openProfile(e, sender, senderColor); }}
                                                    className="sz-username"
                                                    style={{ fontWeight: 600, fontSize: '15px', color: getRoleColor(sender) || colors.text, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                                                    title={!isDeletedUser && senderName !== sender ? `@${sender}` : undefined}
                                                >
                                                    {senderName}
                                                </span>
                                                {msgDate && (
                                                    <time dateTime={msgDate.toISOString()} title={formatFull(msg.timestamp)} style={{ fontSize: '12px', color: colors.textMuted, fontWeight: 500, flexShrink: 0 }}>
                                                        {formatStamp(msg.timestamp)}
                                                    </time>
                                                )}
                                            </h3>
                                        </>
                                    )}

                                    {editingMessageId === msg.id ? (
                                        <div style={{ margin: '4px 0' }}>
                                            <input
                                                value={editText || ""}
                                                aria-label="Mesajı düzenle"
                                                onChange={e => setEditText(e.target.value)}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter') submitEdit();
                                                    if (e.key === 'Escape') setEditingMessageId(null);
                                                }}
                                                autoFocus
                                                style={{
                                                    width: '100%',
                                                    boxSizing: 'border-box',
                                                    background: colors.input,
                                                    border: '1px solid transparent',
                                                    borderRadius: '8px',
                                                    padding: '10px 14px',
                                                    color: colors.text,
                                                    outline: 'none',
                                                    fontSize: '15px',
                                                }}
                                            />
                                            <div style={{ fontSize: '12px', marginTop: '4px', color: colors.textSecondary }}>
                                                vazgeçmek için <span style={{ color: colors.accent }}>esc</span> • kaydetmek için <span style={{ color: colors.accent }}>enter</span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="sz-message-text" style={{ color: colors.text, fontSize: '15px', lineHeight: '1.375', wordBreak: 'break-word' }}>
                                            <MessageMarkdown text={text} components={markdownComponents} />
                                            {msg.edited_at && (
                                                <span
                                                    role="button"
                                                    tabIndex={0}
                                                    className="msg-edited"
                                                    title="Düzenleme geçmişini göster"
                                                    onClick={async (e) => {
                                                        e.stopPropagation();
                                                        if (!msg.id || !authToken) return;
                                                        setEditHistoryModal({ msgId: msg.id, edits: [], loading: true });
                                                        try {
                                                            const res = await fetch(getUrl(`/message/${msg.id}/edits?token=${authToken}`));
                                                            const data = await res.json();
                                                            setEditHistoryModal({ msgId: msg.id, edits: data.edits || [], loading: false });
                                                        } catch { setEditHistoryModal({ msgId: msg.id, edits: [], loading: false }); }
                                                    }}
                                                >(düzenlendi)</span>
                                            )}
                                        </div>
                                    )}

                                    {msg.attachment_url && (
                                        <div style={{ marginTop: '4px' }}>
                                            {msg.attachment_type === 'image' ? (
                                                <img
                                                    src={getUrl(msg.attachment_url)}
                                                    alt={msg.attachment_name || 'Resim'}
                                                    loading="lazy"
                                                    decoding="async"
                                                    style={{ maxWidth: 'min(400px, 100%)', maxHeight: '320px', borderRadius: '8px', cursor: 'pointer', display: 'block' }}
                                                    onClick={() => setLightbox({ url: getUrl(msg.attachment_url), name: msg.attachment_name || 'Resim' })}
                                                />
                                            ) : msg.attachment_type === 'video' ? (
                                                <video src={getUrl(msg.attachment_url)} controls preload="metadata" style={{ maxWidth: 'min(400px, 100%)', borderRadius: '8px', display: 'block' }} />
                                            ) : (
                                                <a href={getUrl(msg.attachment_url)} target="_blank" rel="noreferrer" style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '10px',
                                                    background: colors.card,
                                                    padding: '12px 14px',
                                                    borderRadius: '8px',
                                                    maxWidth: '400px',
                                                    textDecoration: 'none',
                                                    color: colors.accent,
                                                    border: `1px solid ${colors.divider}`,
                                                }}>
                                                    <FileText size={24} aria-hidden="true" style={{ color: colors.textMuted, flexShrink: 0 }} /> {msg.attachment_name || 'Dosya'}
                                                </a>
                                            )}
                                        </div>
                                    )}

                                    {(() => {
                                        // A link inside a spoiler gets no preview (it would give it away)
                                        const urlMatch = hideSpoilers(text).match(/(https?:\/\/[^\s]+)/);
                                        if (urlMatch && !msg.attachment_url) {
                                            return <MediaEmbed url={urlMatch[0]} />;
                                        }
                                        return null;
                                    })()}

                                    {/* Reactions */}
                                    {msg.reactions && Object.keys(msg.reactions).length > 0 && (
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '4px 0 2px' }}>
                                            {Object.entries(msg.reactions).map(([emoji, userUuids]) => {
                                                if (!userUuids.length) return null;
                                                const hasReacted = userUuids.includes(currentUser.uuid || currentUser.username);
                                                return (
                                                    <button
                                                        type="button"
                                                        key={emoji}
                                                        aria-pressed={hasReacted}
                                                        aria-label={`${emoji} tepkisi, ${userUuids.length} kişi`}
                                                        onClick={async (e) => {
                                                            e.stopPropagation();
                                                            try {
                                                                const res = await fetch(getUrl('/message/react'), {
                                                                    method: 'POST',
                                                                    headers: { 'Content-Type': 'application/json' },
                                                                    body: JSON.stringify({ token: authToken, message_id: msg.id, emoji })
                                                                });
                                                                if (res.ok) {
                                                                    const data = await res.json();
                                                                    if (data.reactions !== undefined) {
                                                                        const msgId = msg.id;
                                                                        setMessages && setMessages(prev => prev.map(m =>
                                                                            m.id === msgId ? { ...m, reactions: data.reactions } : m
                                                                        ));
                                                                    }
                                                                }
                                                            } catch (err) { console.error(err); }
                                                        }}
                                                        className={`sz-reaction${hasReacted ? ' is-mine' : ''}`}
                                                        title={`${userUuids.length} kişi tepki bıraktı`}
                                                    >
                                                        <span style={{ display: 'flex', alignItems: 'center', fontFamily: '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif' }}>{emoji}</span>
                                                        <span style={{ fontWeight: 600, fontSize: '13px' }}>{userUuids.length}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {/* Hover toolbar (shown by CSS on row hover / keyboard focus) */}
                                    {typeof msg !== 'string' && msg.id != null && editingMessageId !== msg.id && (
                                        <div className="msg-actions" role="toolbar" aria-label="Mesaj işlemleri">
                                            {canReact && (
                                                <MessageActionButton label="Tepki Ekle" icon={SmilePlus} onClick={(e) => {
                                                    const r = e.currentTarget.getBoundingClientRect();
                                                    setActiveEmojiPickerId(msg.id);
                                                    setEmojiPickerPosition && setEmojiPickerPosition({ x: r.right, y: r.bottom + 4 });
                                                }} />
                                            )}
                                            {canReply && (
                                                <MessageActionButton label="Yanıtla" icon={Reply} onClick={() => {
                                                    setReplyingTo({ id: msg.id, sender, text });
                                                    inputRef.current?.focus();
                                                }} />
                                            )}
                                            {isMe && setEditingMessageId && (
                                                <MessageActionButton label="Düzenle" icon={Pencil} onClick={() => {
                                                    setEditingMessageId(msg.id);
                                                    setEditText && setEditText(text);
                                                }} />
                                            )}
                                            <MessageActionButton label="Diğer" icon={Ellipsis} onClick={(e) => {
                                                e.stopPropagation();
                                                const r = e.currentTarget.getBoundingClientRect();
                                                handleMessageContextMenu({ preventDefault() { }, pageX: Math.max(8, r.right - 220), pageY: r.bottom + 4 }, msg);
                                            }} />
                                        </div>
                                    )}
                                </div>
                            </React.Fragment>
                        );
                    })}
                    <div ref={messagesEndRef} />
                </div>

                {/* ─── Search Results Sidebar ─── */}
                {showSearch && (
                    <div style={{ width: '340px', flexShrink: 0, background: colors.sidebar, borderLeft: `1px solid ${colors.divider}`, display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
                        <div style={{ height: '48px', boxSizing: 'border-box', padding: '0 16px', borderBottom: `1px solid ${colors.divider}`, display: 'flex', alignItems: 'center', gap: '8px', color: colors.text, fontWeight: 600, fontSize: '14px', flexShrink: 0 }}>
                            <Search size={16} aria-hidden="true" />
                            {searchLoading ? 'Aranıyor…' : `${searchResults.length} sonuç`}
                            <button onClick={() => setShowSearch(false)} aria-label="Arama sonuçlarını kapat" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: colors.textMuted, cursor: 'pointer', display: 'flex', padding: '4px' }}><X size={18} aria-hidden="true" /></button>
                        </div>
                        <div style={{ flex: 1, overflowY: 'auto', padding: '8px' }}>
                            {searchResults.length === 0 && !searchLoading && searchQuery.length > 1 && (
                                <div style={{ color: colors?.textMuted || '#888', textAlign: 'center', padding: '20px', fontSize: '13px' }}>Sonuç bulunamadı</div>
                            )}
                            {searchResults.map(r => {
                                const highlightText = (text, q) => {
                                    if (!q) return text;
                                    const idx = text.toLowerCase().indexOf(q.toLowerCase());
                                    if (idx === -1) return text;
                                    return <>{text.slice(0, idx)}<mark style={{ background: '#FAA61A33', color: '#FAA61A', borderRadius: '2px', padding: '0 2px' }}>{text.slice(idx, idx + q.length)}</mark>{text.slice(idx + q.length)}</>;
                                };
                                return (
                                    <div key={r.id} role="button" tabIndex={0} onClick={() => jumpToMessage(r.id)} onKeyDown={e => { if (e.key === 'Enter') jumpToMessage(r.id); }} className="sz-side-card">
                                        <div style={{ fontSize: '14px', color: getRoleColor(r.sender) || colors.text, fontWeight: 600, marginBottom: '2px' }}>{serverMembers.find(m => m.username === r.sender)?.display_name || r.sender} <span style={{ fontSize: '12px', fontWeight: 500, color: colors.textMuted, marginLeft: '4px' }}>{formatStamp(r.timestamp)}</span></div>
                                        <div style={{ fontSize: '13px', color: colors?.text || '#ddd', lineHeight: 1.4 }}>{highlightText(r.text, searchQuery)}</div>
                                                                                {r.is_pinned && <div style={{ fontSize: '11px', color: colors.textMuted, marginTop: '2px', display: 'flex', alignItems: 'center', gap: '4px' }}><Pin size={11} aria-hidden="true" /> Sabitlenmiş</div>}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* ─── Pinned Messages Sidebar ─── */}
                {showPins && (
                    <div style={{ width: '340px', flexShrink: 0, background: colors.sidebar, borderLeft: `1px solid ${colors.divider}`, display: 'flex', flexDirection: 'column' }}>
                        <div style={{ height: '48px', boxSizing: 'border-box', padding: '0 16px', borderBottom: `1px solid ${colors.divider}`, fontWeight: 600, color: colors.text, fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                            <Pin size={18} aria-hidden="true" /> Sabitlenmiş Mesajlar
                            <button onClick={() => setShowPins(false)} aria-label="Kapat" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: colors?.textMuted || '#888', cursor: 'pointer', display: 'flex', padding: '4px' }}><X size={18} aria-hidden="true" /></button>
                        </div>
                        <div style={{ flex: 1, overflowY: 'auto', padding: '8px' }}>
                            {pinsLoading && <div style={{ color: colors?.textMuted || '#888', textAlign: 'center', padding: '20px', fontSize: '13px' }}>Yükleniyor...</div>}
                            {!pinsLoading && pinnedMessages.length === 0 && (
                                <div style={{ color: colors?.textMuted || '#888', textAlign: 'center', padding: '20px', fontSize: '13px' }}>Bu kanalda sabitlenmiş mesaj yok</div>
                            )}
                            {pinnedMessages.map(pin => (
                                <div key={pin.id} role="button" tabIndex={0} onClick={() => jumpToMessage(pin.id)} onKeyDown={e => { if (e.key === 'Enter') jumpToMessage(pin.id); }} className="sz-side-card">
                                    <div style={{ fontSize: '14px', color: getRoleColor(pin.sender) || colors.text, fontWeight: 600, marginBottom: '2px' }}>{serverMembers.find(m => m.username === pin.sender)?.display_name || pin.sender} <span style={{ fontSize: '12px', fontWeight: 500, color: colors.textMuted, marginLeft: '4px' }}>{formatStamp(pin.timestamp)}</span></div>
                                    <div style={{ fontSize: '13px', color: colors?.text || '#ddd', lineHeight: 1.4 }}>{pin.content || pin.text}</div>
                                                                    </div>
                            ))}
                        </div>
                    </div>
                )}

            </div> {/* end flex row */}
            {activeEmojiPickerId && emojiPickerPosition && (
                <>
                    <div onClick={() => setActiveEmojiPickerId(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20001 }} />
                    <div style={{ position: 'fixed', top: Math.max(8, Math.min(emojiPickerPosition.y, window.innerHeight - 458)), left: Math.max(8, Math.min(emojiPickerPosition.x - 350, window.innerWidth - 358)), zIndex: 20002, boxShadow: '0 8px 24px rgba(0,0,0,0.4)', borderRadius: '8px' }}>
                        <EmojiPicker
                            theme={colors.mode === 'light' ? 'light' : 'dark'}
                            searchPlaceholder="Emoji ara..."
                            width={350}
                            height={450}
                            onEmojiClick={(emojiObj) => {
                                const msgId = activeEmojiPickerId;
                                const currentMsg = (messages || []).find(m => m.id === msgId);
                                setActiveEmojiPickerId(null);
                                handleReaction(msgId, emojiObj.emoji, currentMsg?.reactions || {});
                            }}

                        />
                    </div>
                </>
            )}

            {/* Replying-to bar, attached to the top of the message box */}
            {replyingTo && (
                <div style={{
                    margin: '0 16px',
                    height: '34px',
                    padding: '0 8px 0 16px',
                    background: colors.card,
                    borderRadius: '8px 8px 0 0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexShrink: 0,
                    borderBottom: `1px solid ${colors.divider}`,
                }}>
                    <span style={{ color: colors.textSecondary, fontSize: '14px', flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <strong style={{ color: colors.text, fontWeight: 600 }}>{serverMembers.find(m => m.username === replyingTo.sender)?.display_name || replyingTo.sender}</strong> kişisine yanıt veriliyor
                    </span>
                    <button
                        type="button"
                        onClick={() => setReplyingTo(null)}
                        aria-label="Yanıtı iptal et"
                        title="Yanıtı iptal et"
                        className="sz-header-btn"
                        style={{ width: '24px', height: '24px' }}
                    ><X size={16} aria-hidden="true" /></button>
                </div>
            )}

            {/* Attachment preview */}
            {attachment && (
                <div style={{
                    background: colors.card,
                    padding: '8px 8px 8px 16px',
                    margin: '0 16px',
                    borderRadius: replyingTo ? 0 : '8px 8px 0 0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexShrink: 0,
                    borderBottom: `1px solid ${colors.divider}`,
                }}>
                    <Paperclip size={18} color={colors.textMuted} aria-hidden="true" />
                    <span style={{ flexGrow: 1, color: colors.text, fontSize: '14px', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {attachment.name} <span style={{ color: colors.textMuted }}>({attachment.type})</span>
                        {attachment.canSwitch && (
                            <span style={{ color: colors.textMuted, marginLeft: '6px' }}>
                                {attachment.compressed
                                    ? `· ${formatBytes(attachment.originalSize)} → ${formatBytes(attachment.size)}`
                                    : `· Orijinal kalite, ${formatBytes(attachment.size)}`}
                            </span>
                        )}
                    </span>
                    {attachment.canSwitch && setAttachmentOriginal && (() => {
                        const tooBig = attachment.compressed && attachment.originalSize > MAX_UPLOAD;
                        return (
                            <button
                                type="button"
                                className="sz-attach-quality"
                                disabled={isUploading || tooBig}
                                onClick={() => setAttachmentOriginal(attachment.compressed)}
                                title={tooBig ? 'Orijinal dosya 10 MB sınırını aşıyor' : attachment.compressed
                                    ? 'Resmi küçültmeden, olduğu gibi gönder'
                                    : 'Resmi küçült: daha az veri, ekranda aynı görünüm'}
                            >
                                {isUploading ? 'Yükleniyor…' : attachment.compressed ? 'Orijinal kalitede gönder' : 'Sıkıştır'}
                            </button>
                        );
                    })()}
                    <button
                        type="button"
                        onClick={() => setAttachment(null)}
                        aria-label="Eki kaldır"
                        title="Eki kaldır"
                        className="sz-header-btn danger"
                        style={{ width: '28px', height: '28px' }}
                    ><X size={16} aria-hidden="true" /></button>
                </div>
            )}

            {/* Chat Input */}
            <div style={{
                padding: '0 16px',
                position: 'relative',
                flexShrink: 0,
            }}>
                {/* @Mention Autocomplete Popup */}
                {mentionSuggestions.length > 0 && (
                    <div style={{
                        position: 'absolute',
                        bottom: 'calc(100% + 8px)',
                        left: '16px',
                        right: '16px',
                        background: colors?.card || '#2f3136',
                        border: `1px solid ${colors?.border || 'rgba(255,255,255,0.1)'}`,
                        borderRadius: '8px',
                        overflow: 'hidden',
                        zIndex: 100,
                        boxShadow: '0 -4px 20px rgba(0,0,0,0.4)',
                    }}>
                        <div style={{ padding: '6px 12px', fontSize: '11px', color: colors?.textMuted || '#72767d', fontWeight: 'bold', textTransform: 'uppercase', borderBottom: `1px solid ${colors?.border || 'rgba(255,255,255,0.06)'}` }}>Üyeler</div>
                        {mentionSuggestions.map(member => (
                            <div
                                key={member.username}
                                onClick={() => {
                                    const lastAt = inputText.lastIndexOf('@');
                                    const newText = inputText.slice(0, lastAt) + `@${member.username} `;
                                    setInputText(newText);
                                    setMentionSuggestions([]);
                                    setMentionQuery(null);
                                }}
                                style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: colors?.text || '#fff', transition: 'background 0.1s' }}
                                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                            >
                                <div style={{ width: '24px', height: '24px', borderRadius: '50%', background: member.avatar_color || '#7B61FF', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px', fontWeight: 'bold', color: '#fff' }}>
                                    {member.username.slice(0, 2).toUpperCase()}
                                </div>
                                <span style={{ fontWeight: '500' }}>{member.display_name || member.username}</span>
                                <span style={{ fontSize: '11px', color: colors?.textMuted || '#72767d' }}>@{member.username}</span>
                            </div>
                        ))}
                    </div>
                )}
                <div className="chat-input-wrapper" style={{ opacity: canSendMessages ? 1 : 0.6, borderRadius: (replyingTo || attachment) ? '0 0 8px 8px' : undefined }}>
                    <input type="file" ref={fileInputRef} onChange={handleFileSelect} style={{ display: 'none' }} disabled={!canAttachFiles} />
                    {canAttachFiles && (
                        <button
                            type="button"
                            disabled={isUploading}
                            onClick={() => { if (!isUploading && canAttachFiles) fileInputRef.current?.click() }}
                            style={{
                                background: 'none', border: 'none', font: 'inherit',
                                cursor: 'pointer',
                                marginRight: '10px',
                                color: isUploading ? colors.warning : colors.textSecondary,
                                transition: 'color 0.15s',
                                display: 'flex',
                                alignItems: 'center',
                                padding: '2px',
                                borderRadius: '4px',
                            }}
                            onMouseEnter={e => { e.currentTarget.style.color = colors.text; }}
                            onMouseLeave={e => { e.currentTarget.style.color = isUploading ? colors.warning : colors.textSecondary; }}
                            title="Dosya Yükle"
                            aria-label={isUploading ? 'Yükleniyor' : 'Dosya Yükle'}
                        >
                            {isUploading ? <LoaderCircle size={22} aria-hidden="true" style={{ animation: 'spin 1s linear infinite' }} /> : <CirclePlus size={22} aria-hidden="true" />}
                        </button>
                    )}
                    <input
                        className="chat-input"
                        type="text"
                        disabled={!canSendMessages}
                        placeholder={canSendMessages ? (selectedDM ? `@${selectedDM.display_name || selectedDM.username} kullanıcısına mesaj gönder` : `#${selectedChannel?.name || ''} kanalına mesaj gönder`) : 'Bu kanala mesaj gönderme yetkin yok'}
                        value={inputText}
                        onChange={(e) => {
                            let val = e.target.value;
                            // Auto-replace emoji shortcuts when a space is typed after them
                            if (val.endsWith(' ')) {
                                val = replaceEmojiShortcuts(val);
                            }
                            setInputText(val);
                            handleTyping?.({ target: { value: val } }); // channel or DM typing indicator
                            // @mention autocomplete detection
                            const lastAt = val.lastIndexOf('@');
                            if (lastAt !== -1 && lastAt === val.length - 1) {
                                setMentionQuery('');
                                setMentionSuggestions(onlineMembers.filter(m => m.username !== currentUser.username));
                            } else if (lastAt !== -1) {
                                const query = val.slice(lastAt + 1).split(' ')[0];
                                if (!query.includes(' ')) {
                                    setMentionQuery(query);
                                    setMentionSuggestions(
                                        onlineMembers.filter(m =>
                                            m.username !== currentUser.username &&
                                            m.username.toLowerCase().startsWith(query.toLowerCase())
                                        )
                                    );
                                } else {
                                    setMentionSuggestions([]);
                                    setMentionQuery(null);
                                }
                            } else {
                                setMentionSuggestions([]);
                                setMentionQuery(null);
                            }
                        }}

                        onKeyDown={e => {
                            if (e.key === 'Escape') {
                                setMentionSuggestions([]);
                                setMentionQuery(null);
                                setShowEmojiPicker(false);
                                if (replyingTo) setReplyingTo(null);
                            }
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                if (mentionSuggestions.length > 0) {
                                    const member = mentionSuggestions[0];
                                    const lastAt = inputText.lastIndexOf('@');
                                    const newText = inputText.slice(0, lastAt) + `@${member.username} `;
                                    setInputText(newText);
                                    setMentionSuggestions([]);
                                    setMentionQuery(null);
                                    return;
                                }
                                if (inputText.trim() || attachment) {
                                    if (selectedDM) onSendDM();
                                    else {
                                        if (onSendMessage(inputText, replyingTo?.id, mySlowmode) !== false) {
                                            setReplyingTo(null);
                                            setSlowmodeNow(Date.now());
                                        }
                                    }
                                }
                            }
                        }}
                        style={{ color: colors?.text || '#fff' }}
                        ref={inputRef}
                    />

                    {/* Emoji Picker Button */}
                    <div ref={emojiPickerRef} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <button
                            type="button"
                            onClick={() => setShowEmojiPicker(p => !p)}
                            title="Emoji"
                            aria-label="Emoji"
                            aria-expanded={showEmojiPicker}
                            style={{
                                background: 'none', border: 'none', padding: 0, font: 'inherit',
                                cursor: 'pointer',
                                marginLeft: '8px',
                                color: showEmojiPicker ? colors.text : colors.textSecondary,
                                transition: 'color 0.15s',
                                userSelect: 'none',
                                display: 'flex',
                            }}
                            onMouseEnter={e => { e.currentTarget.style.color = colors.text; }}
                            onMouseLeave={e => { e.currentTarget.style.color = showEmojiPicker ? colors.text : colors.textSecondary; }}
                        ><Smile size={22} aria-hidden="true" /></button>

                        {showEmojiPicker && (
                            <div style={{
                                position: 'absolute',
                                bottom: '44px',
                                right: '0',
                                zIndex: 9999,
                                boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
                                borderRadius: '12px',
                                overflow: 'hidden',
                            }}>
                                <EmojiPicker
                                    onEmojiClick={(emojiData) => {
                                        const emoji = emojiData.emoji;
                                        const el = inputRef.current;
                                        if (el) {
                                            const start = el.selectionStart ?? inputText.length;
                                            const end = el.selectionEnd ?? inputText.length;
                                            const newText = inputText.slice(0, start) + emoji + inputText.slice(end);
                                            setInputText(newText);
                                            // Restore focus and move cursor after emoji
                                            setTimeout(() => {
                                                el.focus();
                                                const pos = start + emoji.length;
                                                el.setSelectionRange(pos, pos);
                                            }, 0);
                                        } else {
                                            setInputText(prev => prev + emoji);
                                        }
                                        setShowEmojiPicker(false);
                                    }}
                                    theme={colors?.background?.startsWith('#f') ? 'light' : 'dark'}
                                    searchPlaceholder="Emoji ara..."
                                    height={380}
                                    width={320}
                                />
                            </div>
                        )}
                    </div>
                </div>
                {/* "X yazıyor…" sits in a fixed strip under the box so the layout doesn't jump */}
                <div aria-live="polite" style={{ height: '24px', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: colors.textSecondary, paddingLeft: '2px', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                    {typingText && (
                        <>
                            <span style={{ display: 'flex', alignItems: 'center', color: colors.text }} aria-hidden="true">
                                <span className="typing-dot" />
                                <span className="typing-dot" />
                                <span className="typing-dot" />
                            </span>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{typingText}</span>
                        </>
                    )}
                    {channelSlowmode > 0 && (
                        <span
                            className={`sz-slowmode${slowmodeLeft ? ' is-waiting' : ''}`}
                            title={slowmodeExempt
                                ? `Yavaş mod: ${formatWait(channelSlowmode)}. Senin için geçerli değil.`
                                : `Yavaş mod açık: her ${formatWait(channelSlowmode)} bir mesaj gönderebilirsin.`}
                        >
                            <Timer size={14} aria-hidden="true" />
                            {slowmodeLeft ? formatWait(slowmodeLeft) : slowmodeExempt ? 'Yavaş mod (muafsın)' : 'Yavaş mod'}
                        </span>
                    )}
                </div>
            </div>

            {/* Edit History Modal */}
            {editHistoryModal && (
                <>
                    <div
                        onClick={() => setEditHistoryModal(null)}
                        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 30000 }}
                    />
                    <div style={{
                        position: 'fixed',
                        top: '50%', left: '50%',
                        transform: 'translate(-50%, -50%)',
                        background: colors?.card || '#1e1f22',
                        border: `1px solid ${colors?.border || 'rgba(255,255,255,0.1)'}`,
                        borderRadius: '12px',
                        padding: '0',
                        zIndex: 30001,
                        width: '480px',
                        maxWidth: '90vw',
                        maxHeight: '70vh',
                        display: 'flex',
                        flexDirection: 'column',
                        boxShadow: '0 16px 48px rgba(0,0,0,0.7)',
                    }}>
                        {/* Header */}
                        <div style={{ padding: '16px 20px', borderBottom: `1px solid ${colors?.border || 'rgba(255,255,255,0.08)'}`, display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <History size={18} color={colors.textMuted} aria-hidden="true" />
                            <span style={{ fontWeight: 700, color: colors?.text || '#fff', fontSize: '15px' }}>Düzenleme Geçmişi</span>
                            <button
                                onClick={() => setEditHistoryModal(null)}
                                style={{ marginLeft: 'auto', background: 'none', border: 'none', color: colors?.textMuted || '#888', cursor: 'pointer', fontSize: '20px', lineHeight: 1 }}
                            >×</button>
                        </div>
                        {/* Body */}
                        <div style={{ overflowY: 'auto', padding: '12px 20px', flex: 1 }}>
                            {editHistoryModal.loading && (
                                <div style={{ color: colors?.textMuted || '#888', textAlign: 'center', padding: '20px' }}>Yükleniyor...</div>
                            )}
                            {!editHistoryModal.loading && editHistoryModal.edits.length === 0 && (
                                <div style={{ color: colors?.textMuted || '#888', textAlign: 'center', padding: '20px', fontSize: '13px' }}>Düzenleme geçmişi bulunamadı.<br /><span style={{ fontSize: '11px', opacity: 0.6 }}>(Eski düzenlemeler geçmişe kaydedilmemiş olabilir)</span></div>
                            )}
                            {editHistoryModal.edits.map((edit, idx) => (
                                <div key={idx} style={{ marginBottom: '12px', padding: '10px 14px', borderRadius: '8px', background: 'rgba(0,0,0,0.2)', border: `1px solid ${colors?.border || 'rgba(255,255,255,0.05)'}`, position: 'relative' }}>
                                    <div style={{ fontSize: '10px', color: colors?.textMuted || '#666', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <span style={{ background: idx === 0 ? '#7B61FF' : 'rgba(255,255,255,0.08)', color: idx === 0 ? '#fff' : (colors?.textMuted || '#aaa'), padding: '1px 7px', borderRadius: '10px', fontWeight: 600, fontSize: '10px' }}>
                                            {idx === 0 ? 'Orijinal' : `Düzenleme ${idx}`}
                                        </span>
                                        <span>{formatFull(edit.edited_at)}</span>
                                    </div>
                                    <div style={{ fontSize: '13px', color: colors?.text || '#ddd', lineHeight: 1.5, wordBreak: 'break-word' }}>{edit.content}</div>
                                </div>
                            ))}
                        </div>
                    </div>
                </>
            )}

            {/* User Profile Card Modal Overlay */}
            {selectedUserForProfile && (
                <ProfileCard
                    user={selectedUserForProfile.user}
                    rect={selectedUserForProfile.rect}
                    colors={colors}
                    serverRoles={serverRoles}
                    currentUser={currentUser}
                    selectedServer={selectedServer}
                    authToken={authToken}
                    onRoleToggled={onRoleToggled}
                    onOpenDM={selectedDM ? undefined : onOpenDM}
                    onEditProfile={onEditProfile}
                    onClose={() => setSelectedUserForProfile(null)}
                />
            )}

            {/* Image viewer: opens inside the app (window.open used to replace the app with the image) */}
            {lightbox && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={lightbox.name}
                    className="sz-lightbox"
                    onClick={() => setLightbox(null)}
                >
                    <img src={lightbox.url} alt={lightbox.name} onClick={e => e.stopPropagation()} />
                    <div className="sz-lightbox-bar" onClick={e => e.stopPropagation()}>
                        <a href={lightbox.url} target="_blank" rel="noreferrer">Tarayıcıda aç</a>
                        <button type="button" onClick={() => setLightbox(null)} aria-label="Kapat"><X size={20} aria-hidden="true" /></button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ChatArea;
