import React, { useState, useRef, useEffect } from 'react';
import { getUrl } from '../utils/api';
import { getUserVolume } from '../utils/userVolumes';
import toast from '../utils/toast';
import {
    HeadphoneOff, Headphones, Maximize, Mic, MicOff, Minimize, MonitorOff, MonitorUp,
    PhoneOff, UserPlus, Video, VideoOff, Volume2, X,
} from 'lucide-react';

// Memoised video element: parent re-renders don't reset srcObject (no flicker)
const StableVideo = React.memo(({ stream, muted = false, className }) => {
    const videoRef = useRef(null);
    useEffect(() => {
        if (videoRef.current && stream) videoRef.current.srcObject = stream;
    }, [stream]);
    return <video ref={videoRef} autoPlay playsInline muted={muted} className={className} />;
});

// Grid columns for N tiles
const columnsFor = (n) => (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4);

const ControlButton = ({ label, onClick, active = false, danger = false, off = false, disabled = false, children }) => (
    <button
        type="button"
        className={`sz-vc-btn${active ? ' is-active' : ''}${danger ? ' is-danger' : ''}${off ? ' is-off' : ''}`}
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-pressed={danger ? undefined : (active || off)}
        title={label}
    >
        {children}
    </button>
);

const VoiceRoom = ({
    selectedChannel,
    channelName,
    connectedUsers = [],
    voiceStates = {},
    speakingUsers = new Set(),
    remoteScreenStreams = {},
    remoteCameraStreams = {},
    localCameraStream = null,
    isCameraOn = false,
    onToggleCamera,
    isScreenSharing,
    screenStreamRef,
    remoteAudioRefs,
    serverMembers = [],
    screenSources = [],          // [{ id, name, thumbnail }] while the picker is open
    startScreenShareWithSource,  // (sourceId) => void
    onCancelScreenPicker,
    // Connection and own controls
    isConnected = true,
    myUsername,
    isMuted = false,
    isDeafened = false,
    canSpeak = true,             // false: listener (no SPEAK permission), mic stays off
    onToggleMute,
    onToggleDeafen,
    onScreenShare,
    stopScreenShare,
    onDisconnect,
    onJoin,
    previewUsers = [],           // usernames in the room while not connected
    inviteCode,
    onVolumeChange,              // (userId, 0..2) => void
    onToggleUserMute,            // (userId) => void
}) => {
    const [focusedStreamId, setFocusedStreamId] = useState(null);
    const [menu, setMenu] = useState(null); // { x, y, userId }
    const [volume, setVolume] = useState(1);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const menuRef = useRef(null);
    const stageRef = useRef(null);

    // Focus my own screen when I start sharing; drop focus from streams that ended
    useEffect(() => {
        if (isScreenSharing) setFocusedStreamId('local');
        else setFocusedStreamId(prev => (prev === 'local' ? null : prev));
    }, [isScreenSharing]);
    // A remote stream counts as live until its owner says they stopped sharing
    // (the track itself can linger after the share ends, frozen on the last frame).
    const liveRemote = Object.keys(remoteScreenStreams || {}).filter(id => voiceStates[id]?.isScreenSharing !== false);
    const liveKey = liveRemote.join('|');
    useEffect(() => {
        if (focusedStreamId && focusedStreamId !== 'local' && !liveKey.split('|').includes(focusedStreamId)) setFocusedStreamId(null);
    }, [liveKey, focusedStreamId]);

    // Close the menu on outside click / Escape
    useEffect(() => {
        if (!menu) return;
        const onDown = (e) => { if (!menuRef.current?.contains(e.target)) setMenu(null); };
        const onKey = (e) => { if (e.key === 'Escape') setMenu(null); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
    }, [menu]);

    useEffect(() => {
        const onFs = () => setIsFullscreen(document.fullscreenElement === stageRef.current && !!stageRef.current);
        document.addEventListener('fullscreenchange', onFs);
        return () => document.removeEventListener('fullscreenchange', onFs);
    }, []);

    const getUser = (id) => serverMembers.find(m => m.uuid === id || m.username === id) || { username: id || '?' };
    const nameOf = (id) => { const u = getUser(id); return u.display_name || u.username; };
    const isMe = (id) => !!myUsername && id === myUsername;
    const stateOf = (id) => (isMe(id) ? { isMuted, isDeafened, isScreenSharing, isCameraOn } : (voiceStates[id] || {}));
    // Camera picture for a tile: mine from the local stream, others' only while they say it's on
    const cameraOf = (id) => (isMe(id)
        ? (isCameraOn ? localCameraStream : null)
        : (voiceStates[id]?.isCameraOn ? remoteCameraStreams?.[id] || null : null));

    const openMenu = (e, userId) => {
        if (isMe(userId)) return; // nothing to adjust about yourself here
        e.preventDefault();
        setVolume(getUserVolume(userId));
        setMenu({ x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 180), userId });
    };

    const toggleFullscreen = () => {
        if (document.fullscreenElement) document.exitFullscreen?.();
        else stageRef.current?.requestFullscreen?.();
    };

    const users = (Array.isArray(connectedUsers) ? connectedUsers : []).filter(u => u?.uuid);
    const streams = [
        ...(isScreenSharing && screenStreamRef?.current ? ['local'] : []),
        ...liveRemote,
    ];
    const focused = focusedStreamId && streams.includes(focusedStreamId)
        && (focusedStreamId === 'local' ? screenStreamRef?.current : remoteScreenStreams?.[focusedStreamId]);

    // ── Tiles ──────────────────────────────────────────────
    const participantTile = (u, small = false) => {
        const id = u.uuid;
        const member = getUser(id);
        const st = stateOf(id);
        const speaking = speakingUsers?.has(id) && !st.isMuted;
        const name = nameOf(id);
        const cam = cameraOf(id);
        return (
            <div
                key={`u-${id}`}
                className={`sz-vtile${speaking ? ' is-speaking' : ''}${small ? ' is-small' : ''}${cam ? ' has-camera' : ''}${cam && isMe(id) ? ' is-mirrored' : ''}`}
                style={{ '--tile-color': member.avatar_color || 'var(--sz-accent)' }}
                onContextMenu={(e) => openMenu(e, id)}
                role="group"
                aria-label={`${name}${isMe(id) ? ' (sen)' : ''}${speaking ? ', konuşuyor' : ''}${cam ? ', kamerası açık' : ''}${st.isMuted ? ', mikrofonu kapalı' : ''}${st.isDeafened ? ', sesi kapalı' : ''}`}
            >
                {cam ? (
                    <StableVideo stream={cam} muted className="sz-vtile-video sz-vtile-camera" />
                ) : (
                    <div className="sz-vtile-avatar" style={{ background: member.avatar_color || 'var(--sz-accent)' }}>
                        {member.avatar_url
                            ? <img src={getUrl(member.avatar_url)} alt="" />
                            : (name || '?').slice(0, 2).toLocaleUpperCase('tr')}
                    </div>
                )}
                {st.isScreenSharing && <span className="sz-live-badge sz-vtile-live">CANLI</span>}
                <div className="sz-vtile-name">
                    {(st.isMuted || st.isDeafened) && (
                        <span className="sz-vtile-flags" aria-hidden="true">
                            {st.isMuted && <MicOff size={14} />}
                            {st.isDeafened && <HeadphoneOff size={14} />}
                        </span>
                    )}
                    <span>{name}{isMe(id) ? ' (sen)' : ''}</span>
                </div>
            </div>
        );
    };

    const streamTile = (id, small = false) => {
        const local = id === 'local';
        const owner = local ? myUsername : id;
        const label = local ? 'Ekranın' : `${nameOf(owner)} ekranı`;
        return (
            <div
                key={`s-${id}`}
                className={`sz-vtile is-stream${small ? ' is-small' : ''}${focusedStreamId === id ? ' is-focused' : ''}`}
                role="button"
                tabIndex={0}
                aria-label={focusedStreamId === id ? `${label}, izleniyor` : `${label}. İzlemek için tıkla`}
                onClick={() => setFocusedStreamId(id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFocusedStreamId(id); } }}
                onContextMenu={local ? undefined : (e) => openMenu(e, id)}
            >
                {local && <StableVideo stream={screenStreamRef.current} muted className="sz-vtile-video" />}
                {!local && (
                    <div className="sz-vtile-stream-cover">
                        <MonitorUp size={small ? 20 : 32} aria-hidden="true" />
                        {!small && <span className="sz-vtile-watch">Yayını İzle</span>}
                    </div>
                )}
                <span className="sz-live-badge sz-vtile-live">CANLI</span>
                <div className="sz-vtile-name"><span>{label}</span></div>
            </div>
        );
    };

    // ── Not connected: who's here and a join button ───────
    if (!isConnected) {
        return (
            <div className="sz-voice-room">
                <div className="sz-voice-join">
                    <div className="sz-voice-join-icon"><Volume2 size={36} aria-hidden="true" /></div>
                    <h2>{channelName || selectedChannel?.name}</h2>
                    {previewUsers.length > 0 ? (
                        <>
                            <div className="sz-voice-join-avatars" aria-hidden="true">
                                {previewUsers.slice(0, 6).map(id => {
                                    const m = getUser(id);
                                    return (
                                        <span key={id} style={{ background: m.avatar_color || 'var(--sz-accent)' }}>
                                            {m.avatar_url ? <img src={getUrl(m.avatar_url)} alt="" /> : nameOf(id).slice(0, 2).toLocaleUpperCase('tr')}
                                        </span>
                                    );
                                })}
                            </div>
                            <p>{previewUsers.slice(0, 3).map(nameOf).join(', ')}{previewUsers.length > 3 ? ` ve ${previewUsers.length - 3} kişi daha` : ''} şu an kanalda.</p>
                        </>
                    ) : (
                        <p>Şu an kanalda kimse yok.</p>
                    )}
                    <button type="button" className="sz-voice-join-btn" onClick={onJoin}>Ses Kanalına Katıl</button>
                </div>
            </div>
        );
    }

    // ── Connected ─────────────────────────────────────────
    const gridItems = [...streams.map(id => streamTile(id)), ...users.map(u => participantTile(u))];
    const alone = users.length <= 1 && streams.length === 0;

    return (
        <div className="sz-voice-room">
            {/* Screen picker (Electron) */}
            {screenSources.length > 0 && (
                <div className="sz-screen-picker" role="dialog" aria-modal="true" aria-label="Paylaşılacak ekranı seç">
                    <div className="sz-screen-picker-inner">
                        <div className="sz-screen-picker-head">
                            <h2><MonitorUp size={22} aria-hidden="true" /> Paylaşılacak Ekranı Seç</h2>
                            <button type="button" className="sz-screen-picker-close" onClick={onCancelScreenPicker} aria-label="İptal">
                                <X size={18} aria-hidden="true" />
                            </button>
                        </div>
                        <div className="sz-screen-picker-grid">
                            {screenSources.map(src => (
                                <button key={src.id} type="button" className="sz-screen-source" onClick={() => startScreenShareWithSource?.(src.id)}>
                                    <img src={src.thumbnail} alt="" />
                                    <span>{src.name}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {focused ? (
                <>
                    <div ref={stageRef} className="sz-voice-stage" onContextMenu={focusedStreamId !== 'local' ? (e) => openMenu(e, focusedStreamId) : undefined}>
                        <StableVideo
                            stream={focused}
                            muted={focusedStreamId === 'local'}
                            className="sz-voice-stage-video"
                        />
                        <div className="sz-voice-stage-label">
                            <span className="sz-live-badge">CANLI</span>
                            {focusedStreamId === 'local' ? 'Ekranın' : `${nameOf(focusedStreamId)} ekranı`}
                        </div>
                        <div className="sz-voice-stage-actions">
                            <button type="button" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'} title={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}>
                                {isFullscreen ? <Minimize size={18} aria-hidden="true" /> : <Maximize size={18} aria-hidden="true" />}
                            </button>
                            <button type="button" onClick={() => setFocusedStreamId(null)} aria-label="Yayını küçült" title="Yayını küçült">
                                <X size={18} aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                    <div className="sz-voice-strip" aria-label="Katılımcılar">
                        {streams.filter(id => id !== focusedStreamId).map(id => streamTile(id, true))}
                        {users.map(u => participantTile(u, true))}
                    </div>
                </>
            ) : (
                <div className="sz-voice-grid-wrap">
                    <div className="sz-voice-grid" style={{ '--cols': columnsFor(gridItems.length) }} aria-label="Katılımcılar">
                        {gridItems}
                    </div>
                    {alone && (
                        <div className="sz-voice-alone">
                            <span>Burada şimdilik yalnızsın.</span>
                            {inviteCode && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        Promise.resolve(navigator.clipboard?.writeText(inviteCode))
                                            .then(() => toast.success('Davet kodu kopyalandı.'))
                                            .catch(() => toast.error('Kopyalanamadı.'));
                                    }}
                                    title="Davet kodunu kopyala"
                                >
                                    <UserPlus size={16} aria-hidden="true" /> Davet kodunu kopyala: <strong>{inviteCode}</strong>
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* Control bar */}
            <div className="sz-vc-bar" role="toolbar" aria-label="Ses kontrolleri">
                {/* Deafened also silences the mic, so it shows as off (clicking it turns both back on) */}
                <ControlButton label={!canSpeak ? 'Konuşma iznin yok' : ((isMuted || isDeafened) ? 'Mikrofonu Aç' : 'Mikrofonu Kapat')} off={isMuted || isDeafened} disabled={!canSpeak} onClick={onToggleMute}>
                    {(isMuted || isDeafened) ? <MicOff size={22} aria-hidden="true" /> : <Mic size={22} aria-hidden="true" />}
                </ControlButton>
                <ControlButton label={isDeafened ? 'Sesi Aç' : 'Sesi Kapat'} off={isDeafened} onClick={onToggleDeafen}>
                    {isDeafened ? <HeadphoneOff size={22} aria-hidden="true" /> : <Headphones size={22} aria-hidden="true" />}
                </ControlButton>
                {onToggleCamera && (
                    <ControlButton label={isCameraOn ? 'Kamerayı Kapat' : 'Kamerayı Aç'} active={isCameraOn} onClick={onToggleCamera}>
                        {isCameraOn ? <Video size={22} aria-hidden="true" /> : <VideoOff size={22} aria-hidden="true" />}
                    </ControlButton>
                )}
                <ControlButton
                    label={isScreenSharing ? 'Ekran Paylaşımını Durdur' : 'Ekranını Paylaş'}
                    active={isScreenSharing}
                    onClick={isScreenSharing ? stopScreenShare : onScreenShare}
                >
                    {isScreenSharing ? <MonitorOff size={22} aria-hidden="true" /> : <MonitorUp size={22} aria-hidden="true" />}
                </ControlButton>
                <ControlButton label="Bağlantıyı Kes" danger onClick={onDisconnect}>
                    <PhoneOff size={22} aria-hidden="true" />
                </ControlButton>
            </div>

            {/* Per-user menu */}
            {menu && (
                <div ref={menuRef} className="sz-vc-menu" role="menu" aria-label={`${nameOf(menu.userId)} ayarları`} style={{ left: menu.x, top: menu.y }}>
                    <div className="sz-vc-menu-title">{nameOf(menu.userId)}</div>
                    {focusedStreamId === menu.userId && (
                        <button type="button" role="menuitem" className="sz-vc-menu-item is-danger" onClick={() => { setFocusedStreamId(null); setMenu(null); }}>
                            Yayını İzlemeyi Bırak
                        </button>
                    )}
                    <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={!!remoteAudioRefs?.current?.[menu.userId]?.[0]?.muted}
                        className="sz-vc-menu-item"
                        onClick={() => { onToggleUserMute?.(menu.userId); setMenu(null); }}
                    >
                        {remoteAudioRefs?.current?.[menu.userId]?.[0]?.muted ? 'Sesini Aç' : 'Sessize Al'}
                    </button>
                    <label className="sz-vc-menu-volume">
                        <span>Kullanıcı Sesi <strong>{Math.round(volume * 100)}%</strong></span>
                        <input
                            type="range"
                            min="0" max="200" step="1"
                            value={Math.round(volume * 100)}
                            onChange={(e) => { const v = e.target.value / 100; setVolume(v); onVolumeChange?.(menu.userId, v); }}
                        />
                    </label>
                </div>
            )}
        </div>
    );
};

export default VoiceRoom;
