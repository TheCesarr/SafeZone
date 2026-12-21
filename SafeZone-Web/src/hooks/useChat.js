import { useState, useRef, useEffect } from 'react';
import { getUrl, getWsTicket } from '../utils/api';
import toast from '../utils/toast';
import { compressImage } from '../utils/imageCompress';

const PAGE_SIZE = 50;

// v2: Added connectToChannel and message handling
export const useChat = (authState, uuid, chatWs, roomWs, onIncomingMessage) => {
    // Socket handler is created per channel connection: always call the latest callback
    const onIncomingRef = useRef(onIncomingMessage);
    onIncomingRef.current = onIncomingMessage;
    const currentUsername = authState.user?.username || '';
    // Ref so WebSocket handlers (created once) always see the current name
    const usernameRef = useRef(currentUsername);
    usernameRef.current = currentUsername;

    const [messages, setMessages] = useState([]);
    const [inputText, setInputText] = useState("");
    const [attachment, setAttachment] = useState(null);
    const [isUploading, setIsUploading] = useState(false);
    const lastTypingTimeRef = useRef(0);
    const [typingUsers, setTypingUsers] = useState(new Set());
    const [messageContextMenu, setMessageContextMenu] = useState(null);
    const [editingMessageId, setEditingMessageId] = useState(null);
    const [editText, setEditText] = useState("");
    const typingTimeouts = useRef({});

    const [replyingTo, setReplyingTo] = useState(null);
    // Slow mode: time (ms) until this user may send again in the current channel
    const [slowmodeUntil, setSlowmodeUntil] = useState(0);
    const [activeEmojiPickerId, setActiveEmojiPickerId] = useState(null);
    const [emojiPickerPosition, setEmojiPickerPosition] = useState(null);

    // Close context menu when clicking outside it
    useEffect(() => {
        const handler = (e) => {
            if (!e.target.closest('.message-context-menu')) {
                setMessageContextMenu(null);
            }
        };
        document.addEventListener('click', handler);
        return () => document.removeEventListener('click', handler);
    }, []);



    // Infinite scroll state
    const [hasMore, setHasMore] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const currentChannelId = useRef(null);

    // Last messages of recently opened channels: going back to one shows it at once while
    // the fresh copy loads, instead of an empty list for a moment.
    const messageCache = useRef(new Map());
    useEffect(() => {
        const id = currentChannelId.current;
        if (!id || !messages.length) return;
        const cache = messageCache.current;
        cache.delete(id); // re-insert: most recently used last
        cache.set(id, messages.slice(-PAGE_SIZE));
        while (cache.size > 20) cache.delete(cache.keys().next().value);
    }, [messages]);

    // --- CONNECTION ---
    const connectToChannel = async (channel) => {
        if (!channel || channel.type === 'voice') return;

        // Never show the previous channel's messages: the cached copy of this one, or nothing
        setMessages(messageCache.current.get(channel.id) || []);
        setSlowmodeUntil(0);
        currentChannelId.current = channel.id;

        if (chatWs.current) chatWs.current.close();
        const userId = authState.user?.username || uuid.current;
        // Get short-lived ticket instead of sending persistent token in URL
        const ticket = await getWsTicket(authState.token);
        // Switched channel while waiting: that newer call opens its own socket
        if (currentChannelId.current !== channel.id) return;
        if (chatWs.current) chatWs.current.close();
        // history=0: the history comes from fetchChannelMessages (HTTP, paged), not twice
        const wsUrl = getUrl(`/ws/room/${channel.id}/${userId}?token=${encodeURIComponent(ticket)}&history=0`, 'ws');
        chatWs.current = new WebSocket(wsUrl);

        const connectedChannelId = channel.id; // capture at connection time
        chatWs.current.onmessage = (event) => {
            const msg = JSON.parse(event.data);
            // Discard events from a previous channel's WS if we've moved on
            if (currentChannelId.current !== connectedChannelId) return;
            handleIncomingMessage(msg);
        };
    }


    const handleIncomingMessage = (msg) => {
        if (msg.type === 'chat') {
            if (msg.sender !== usernameRef.current) {
                // Sound / desktop notification decided by NotificationContext (settings, focus, mentions)
                onIncomingRef.current?.(msg);
            }
            setMessages(prev => [...prev, {
                id: msg.id,
                sender: msg.sender,
                text: msg.text,
                content: msg.text,
                attachment_url: msg.attachment_url,
                attachment_type: msg.attachment_type,
                attachment_name: msg.attachment_name,
                timestamp: msg.timestamp || new Date().toISOString(),
                reply_to: msg.reply_to || null,
                reactions: msg.reactions || {},
                _new: true // flag for animation
            }]);
        } else if (msg.type === 'history') {
            const msgs = msg.messages || [];
            setMessages(msgs);
            setHasMore(msgs.length >= PAGE_SIZE);
        } else if (msg.type === 'typing') {
            // The server echoes typing events back to the sender; don't show "you are typing"
            if (msg.sender === usernameRef.current) return;
            setTypingUsers(prev => {
                const newSet = new Set(prev);
                newSet.add(msg.sender);
                if (typingTimeouts.current[msg.sender]) clearTimeout(typingTimeouts.current[msg.sender]);
                typingTimeouts.current[msg.sender] = setTimeout(() => {
                    setTypingUsers(current => { const u = new Set(current); u.delete(msg.sender); return u; });
                    delete typingTimeouts.current[msg.sender];
                }, 3000);
                return newSet;
            });
        } else if (msg.type === 'message_deleted') {
            setMessages(prev => prev.filter(m => m.id !== msg.message_id));
        } else if (msg.type === 'message_react') {
            setMessages(prev => prev.map(m => {
                if (m.id === msg.message_id) {
                    return { ...m, reactions: msg.reactions };
                }
                return m;
            }));
        } else if (msg.type === 'message_edited') {
            setMessages(prev => prev.map(m =>
                m.id === msg.message_id
                    ? { ...m, content: msg.content, text: msg.content, edited_at: msg.edited_at || new Date().toISOString() }
                    : m
            ));
        } else if (msg.type === 'error') {
            if (msg.code === 'slowmode') setSlowmodeUntil(Date.now() + (Number(msg.retry_after) || 1) * 1000);
            // The message was not sent: give the text back unless something new was typed
            if ((msg.code === 'slowmode' || msg.code === 'word_filter') && msg.text) setInputText(cur => (cur ? cur : msg.text));
            if (msg.message) toast.error(msg.message);
        } else if (msg.type === 'message_pinned' || msg.type === 'message_unpinned') {
            const isPinned = msg.type === 'message_pinned';
            setMessages(prev => prev.map(m =>
                m.id === msg.message_id ? { ...m, is_pinned: isPinned } : m
            ));
        }

    }

    const fetchChannelMessages = async (channelId) => {
        if (!authState.token) return;
        currentChannelId.current = channelId;
        try {
            const res = await fetch(`${getUrl(`/channel/${channelId}/messages`)}?token=${authState.token}&limit=${PAGE_SIZE}`);
            const data = await res.json();
            if (currentChannelId.current !== channelId) return; // switched away meanwhile
            if (data.status === 'success') {
                setMessages(data.messages);
                setHasMore(data.messages.length >= PAGE_SIZE);
            }
        } catch (e) { console.error(e); }
    }

    // Infinite scroll: load older messages
    // A ref, not the isLoadingMore state: scroll events arrive in bursts, faster than a re-render,
    // and each one used to request the same older page again
    const loadingMoreRef = useRef(false);
    const loadMoreMessages = async () => {
        const channelId = currentChannelId.current;
        if (!channelId || loadingMoreRef.current || !hasMore) return;
        loadingMoreRef.current = true;
        setIsLoadingMore(true);
        try {
            const firstMsg = messages[0];
            const beforeId = firstMsg?.id;
            const url = `${getUrl(`/channel/${channelId}/messages`)}?token=${authState.token}&limit=${PAGE_SIZE}${beforeId ? `&before_id=${beforeId}` : ''}`;
            const res = await fetch(url);
            const data = await res.json();
            if (currentChannelId.current !== channelId) return; // switched away meanwhile
            if (data.status === 'success' && data.messages.length > 0) {
                setMessages(prev => {
                    const have = new Set(prev.map(m => m.id));
                    return [...data.messages.filter(m => !have.has(m.id)), ...prev];
                });
                setHasMore(data.messages.length >= PAGE_SIZE);
            } else {
                setHasMore(false);
            }
        } catch (e) { console.error(e); }
        finally { loadingMoreRef.current = false; setIsLoadingMore(false); }
    }

    // --- ACTIONS ---
    // The file last picked, kept so its preview can switch between compressed and original
    const pickedFile = useRef(null);
    const uploadGen = useRef(0);
    const uploadAttachment = async (file, original) => {
        const gen = ++uploadGen.current; // a newer pick or switch wins over a slower upload
        setIsUploading(true);
        try {
            const prepared = original ? null : await compressImage(file);
            const sending = prepared?.file || file;
            const formData = new FormData();
            formData.append('token', authState.token);
            formData.append('file', sending);
            const res = await fetch(getUrl('/chat/upload'), { method: 'POST', body: formData });
            const data = await res.json();
            if (gen !== uploadGen.current) return;
            if (data.status === 'success') {
                setAttachment({
                    ...data,
                    originalSize: file.size,
                    size: sending.size,
                    compressed: !!prepared?.compressed,
                    // Only images that got smaller offer the switch back to the original
                    canSwitch: !!prepared?.compressed || original,
                });
            } else {
                toast.error("Yükleme başarısız: " + data.message);
            }
        } catch (err) {
            console.error(err);
            if (gen === uploadGen.current) toast.error("Dosya yükleme hatası!");
        } finally {
            if (gen === uploadGen.current) setIsUploading(false);
        }
    };

    const handleFileSelect = async (e) => {
        const file = e.target.files[0];
        e.target.value = ''; // picking the same file again still fires onChange
        if (!file) return;
        pickedFile.current = file;
        await uploadAttachment(file, false);
    }

    // Removing (or sending) the attachment also drops an upload still on its way
    const clearAttachment = () => {
        uploadGen.current++;
        pickedFile.current = null;
        setIsUploading(false);
        setAttachment(null);
    };

    /** Re-upload the picked image in original quality (true) or compressed again (false). */
    const setAttachmentOriginal = async (original) => {
        if (!pickedFile.current) return;
        await uploadAttachment(pickedFile.current, original);
    };

    const handleTyping = (e) => {
        setInputText(e.target.value);
        const now = Date.now();
        if (now - lastTypingTimeRef.current > 2000) {
            const msg = { type: 'typing', sender: authState.user.username };
            if (chatWs.current?.readyState === WebSocket.OPEN) chatWs.current.send(JSON.stringify(msg));
            else if (roomWs.current?.readyState === WebSocket.OPEN) roomWs.current.send(JSON.stringify(msg));
            lastTypingTimeRef.current = now;
        }
    }

    // slowmode: the channel's wait in seconds for this user (0 when off or the user is exempt)
    const sendChatMessage = (text = inputText, replyToId = null, slowmode = 0) => {
        if (!text && !attachment) return false;
        if (slowmode > 0) {
            const left = Math.ceil((slowmodeUntil - Date.now()) / 1000);
            if (left > 0) {
                toast.error(`Yavaş mod açık: ${left} saniye sonra tekrar yazabilirsin.`);
                return false;
            }
            setSlowmodeUntil(Date.now() + slowmode * 1000);
        }

        const msg = {
            type: 'chat',
            text: text,
            sender: authState.user.username,
            uuid: authState.user?.username || uuid.current,
            attachment_url: attachment?.url,
            attachment_type: attachment?.type,
            attachment_name: attachment?.name,
            reply_to_id: replyToId
        }

        if (chatWs.current && chatWs.current.readyState === WebSocket.OPEN) {
            chatWs.current.send(JSON.stringify(msg))
        } else if (roomWs.current && roomWs.current.readyState === WebSocket.OPEN) {
            roomWs.current.send(JSON.stringify(msg))
        }

        setInputText("");
        clearAttachment();
        return true;
    }

    // --- EDIT / DELETE ---
    const handleMessageContextMenu = (e, msg) => {
        e.preventDefault();
        setMessageContextMenu({ x: e.pageX, y: e.pageY, msg, currentUser: authState.user });
    }

    const handleDeleteMessage = async (msg) => {
        const msgToDelete = msg || messageContextMenu?.msg;
        if (!msgToDelete) return;
        const msgId = msgToDelete.id;
        try {
            await fetch(getUrl('/message/delete'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, message_id: msgId })
            });
            setMessages(prev => prev.filter(m => m.id !== msgId));
            setMessageContextMenu(null);
        } catch (e) { console.error(e); }
    }

    const startEditing = (msg) => {
        const msgToEdit = msg || messageContextMenu?.msg;
        if (!msgToEdit) return;
        setEditingMessageId(msgToEdit.id);
        setEditText(msgToEdit.content || msgToEdit.text || "");
        setMessageContextMenu(null);
    }

    const submitEdit = async () => {
        try {
            const res = await fetch(getUrl('/message/edit'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, message_id: editingMessageId, content: editText })
            });
            const data = await res.json().catch(() => ({}));
            if (data.status && data.status !== 'success') {
                // Keep the editor open so the text isn't lost
                toast.error(data.message || 'Mesaj düzenlenemedi.');
                return;
            }
            setMessages(prev => prev.map(m => m.id === editingMessageId ? { ...m, content: editText, text: editText } : m));
            setEditingMessageId(null);
        } catch (e) { console.error(e); toast.error('Bağlantı hatası.'); }
    }

    return {
        messages, setMessages,
        inputText, setInputText,
        attachment, setAttachment: (v) => (v ? setAttachment(v) : clearAttachment()),
        isUploading,
        typingUsers,
        messageContextMenu, setMessageContextMenu,
        editingMessageId, setEditingMessageId,
        editText, setEditText,
        replyingTo, setReplyingTo,
        activeEmojiPickerId, setActiveEmojiPickerId,
        emojiPickerPosition, setEmojiPickerPosition,

        // Infinite scroll
        hasMore,
        isLoadingMore,
        loadMoreMessages,

        // Channel tracking (single source of truth)
        currentChannelId,

        connectToChannel,
        fetchChannelMessages,
        handleIncomingMessage,

        handleFileSelect,
        setAttachmentOriginal,
        handleTyping,
        sendChatMessage,
        slowmodeUntil,
        handleDeleteMessage,
        handleMessageContextMenu,
        startEditing,
        submitEdit
    };
}
