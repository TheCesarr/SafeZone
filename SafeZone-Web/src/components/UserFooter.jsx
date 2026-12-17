import React, { useState } from 'react';
import { getUrl } from '../utils/api';
import { useAuthContext } from '../contexts/AuthContext';
import { AudioWaveform, Check, HeadphoneOff, Headphones, Mic, MicOff, PhoneOff, ScreenShare, ScreenShareOff, Signal, SignalHigh, SignalLow, SignalMedium } from 'lucide-react';

const ICON = { size: 20, 'aria-hidden': true };
const UserFooter = ({
    authState,
    activeVoiceChannel,
    selectedServer,
    canSpeak,
    isMuted,
    isDeafened,
    isNoiseCancelled,
    isScreenSharing,
    ping,
    onDisconnect,
    onToggleMute,
    onToggleDeafen,
    onToggleNoiseCancellation,
    onScreenShare,
    stopScreenShare,
    onStatusChange,
    colors,
    onOpenVoiceChannel = null // opens the connected voice channel (same server only)
}) => {
    const { updateUser } = useAuthContext();
    const [showStatusMenu, setShowStatusMenu] = useState(false);
    const [customStatusInput, setCustomStatusInput] = useState(authState?.user?.custom_status || '');

    // Save the picked status / custom text. The lobby socket tells everyone else;
    // updateUser keeps our own footer (dot + checked item) in step.
    const saveStatus = async (status, custom) => {
        const res = await fetch(getUrl('/user/status'), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: authState.token, preferred_status: status, custom_status: custom || null })
        });
        const data = await res.json().catch(() => ({}));
        if (data.status !== 'success') throw new Error(data.message || `HTTP ${res.status}`);
    };

    if (!authState || !authState.user) return <div style={{ padding: '10px', backgroundColor: colors?.sidebar || '#2f3136', borderTop: `1px solid ${colors?.border || 'rgba(0,0,0,0.1)'}`, color: colors?.textMuted || '#aaa', fontSize: '12px' }}>Yükleniyor...</div>;

    const currentStatus = authState.user.status || 'online';

    const STATUS_COLORS = { online: colors.success, idle: colors.warning, dnd: colors.error, invisible: '#80848e' };
    const getStatusColor = (status) => STATUS_COLORS[status] || colors.success;

    // Opening the menu starts from the saved custom text (it may have loaded after mount)
    const toggleStatusMenu = () => {
        if (!showStatusMenu) setCustomStatusInput(authState.user.custom_status || '');
        setShowStatusMenu(!showStatusMenu);
    };

    const handleStatusClick = async (status) => {
        setShowStatusMenu(false);
        const previous = currentStatus;
        updateUser({ status });                 // our own dot changes at once
        if (onStatusChange) onStatusChange(status); // live update for everyone else
        try {
            // keep the saved custom text as it is (not whatever is typed but unsaved)
            await saveStatus(status, authState.user.custom_status);
        } catch (e) {
            console.error('Status update error', e);
            updateUser({ status: previous });
            if (onStatusChange) onStatusChange(previous);
        }
    };

    const handleCustomStatusSave = async () => {
        setShowStatusMenu(false);
        const custom = customStatusInput.trim().slice(0, 128);
        try {
            await saveStatus(currentStatus, custom);
            updateUser({ custom_status: custom });
            setCustomStatusInput(custom);
        } catch (e) { console.error('Custom status update error', e); }
    };

    const bgColor = colors.panel;
    const textColor = colors.text;
    const mutedColor = colors.textSecondary;
    const borderColor = colors.divider;
    // Square icon button used for mic / headphones / voice controls
    const iconBtn = (active, danger) => ({
        background: active ? colors.cardHover : 'transparent',
        border: 'none',
        color: danger ? colors.error : mutedColor,
        width: '32px',
        height: '32px',
        borderRadius: '4px',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'pointer',
        padding: 0,
    });

    // Permission Checks are now handled by the canSpeak prop passed from useWebRTC
    

    return (
        <div style={{ padding: '0 8px', backgroundColor: bgColor, position: 'relative', flexShrink: 0 }}>

            {/* Status Menu Popover */}
            {showStatusMenu && (
                <div role="menu" aria-label="Durum" style={{
                    position: 'absolute',
                    bottom: '60px',
                    left: '8px',
                    padding: '6px',
                    zIndex: 1000,
                    width: '240px',
                    borderRadius: '8px',
                    boxShadow: '0 8px 16px rgba(0,0,0,0.24)',
                    border: `1px solid ${borderColor}`,
                    backgroundColor: colors.mode === 'dark' ? '#111214' : colors.card,
                }}>
                    <div style={{ padding: '8px', color: mutedColor, fontSize: '11px', fontWeight: 'bold', textTransform: 'uppercase' }}>Durum Ayarla</div>

                    <div style={{ padding: '4px 8px 8px 8px', borderBottom: `1px solid ${borderColor}`, marginBottom: '8px' }}>
                        <div style={{ display: 'flex', gap: '5px' }}>
                            <input
                                type="text"
                                placeholder="Özel bir durum belirle..."
                                value={customStatusInput}
                                onChange={e => setCustomStatusInput(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && handleCustomStatusSave()}
                                style={{ flex: 1, padding: '6px 8px', background: colors.rail, border: '1px solid transparent', borderRadius: '4px', color: textColor, fontSize: '13px' }}
                            />
                            <button onClick={handleCustomStatusSave} aria-label="Durumu kaydet" title="Kaydet" style={{ background: colors.accent, color: 'white', border: 'none', borderRadius: '4px', padding: '0 8px', cursor: 'pointer', display: 'flex', alignItems: 'center' }}><Check size={16} aria-hidden="true" /></button>
                        </div>
                    </div>

                    {[
                        { id: 'online', label: 'Çevrimiçi', color: STATUS_COLORS.online },
                        { id: 'idle', label: 'Boşta', color: STATUS_COLORS.idle },
                        { id: 'dnd', label: 'Rahatsız Etmeyin', color: STATUS_COLORS.dnd },
                        { id: 'invisible', label: 'Görünmez', color: STATUS_COLORS.invisible },
                    ].map(status => (
                        <div
                            key={status.id}
                            onClick={() => handleStatusClick(status.id)}
                            role="menuitemradio"
                            aria-checked={currentStatus === status.id}
                            style={{ padding: '8px 10px', display: 'flex', alignItems: 'center', gap: '12px', color: textColor, borderRadius: '4px', cursor: 'pointer' }}
                            onMouseEnter={e => { e.currentTarget.style.background = colors.accent; e.currentTarget.style.color = '#fff'; }}
                            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = textColor; }}
                        >
                            <div style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: status.color }}></div>
                            <span style={{ fontSize: '13px' }}>{status.label}</span>
                        </div>
                    ))}
                </div>
            )}

            {showStatusMenu && <div style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', zIndex: 999 }} onClick={() => setShowStatusMenu(false)}></div>}

            {/* 1. Voice connection bar */}
            {activeVoiceChannel && (() => {
                const SignalIcon = ping === null ? Signal : ping < 80 ? SignalHigh : ping < 150 ? SignalMedium : SignalLow;
                const signalColor = ping === null ? colors.success : ping < 80 ? colors.success : ping < 150 ? colors.warning : colors.error;
                const shareDisabled = !canSpeak;
                return (
                    <div className="animate-fade-in" style={{ padding: '8px 0', borderBottom: `1px solid ${borderColor}` }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span title={ping !== null ? `Gecikme: ${ping} ms` : 'Bağlı'} aria-label={ping !== null ? `Gecikme ${ping} milisaniye` : 'Bağlı'} style={{ display: 'flex', color: signalColor, flexShrink: 0, paddingLeft: '2px' }}>
                                <SignalIcon size={20} aria-hidden="true" />
                            </span>
                            <div style={{ overflow: 'hidden', minWidth: 0, flex: 1, lineHeight: 1.25 }}>
                                <div style={{ color: signalColor, fontSize: '14px', fontWeight: 600 }}>Ses Bağlandı</div>
                                {onOpenVoiceChannel ? (
                                    <button
                                        type="button"
                                        onClick={onOpenVoiceChannel}
                                        title="Ses kanalına git"
                                        className="sz-voice-channel-link"
                                        style={{ display: 'block', maxWidth: '100%', padding: 0, border: 'none', background: 'none', font: 'inherit', fontSize: '12px', color: mutedColor, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'left' }}
                                    >{activeVoiceChannel.name}{selectedServer?.name ? ` / ${selectedServer.name}` : ''}</button>
                                ) : (
                                    <div style={{ fontSize: '12px', color: mutedColor, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{activeVoiceChannel.name}</div>
                                )}
                            </div>
                            <button onClick={onDisconnect} className="interactive-icon" title="Bağlantıyı Kes" aria-label="Bağlantıyı Kes" style={iconBtn(false, true)}>
                                <PhoneOff {...ICON} />
                            </button>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (shareDisabled) return;
                                    if (isScreenSharing) stopScreenShare(); else onScreenShare();
                                }}
                                disabled={shareDisabled}
                                className={`sz-voice-wide-btn${isScreenSharing ? ' is-danger' : ''}`}
                                title={shareDisabled ? 'Yayın yetkin yok' : (isScreenSharing ? 'Paylaşımı durdur' : 'Ekranını paylaş')}
                                aria-pressed={isScreenSharing}
                            >
                                {isScreenSharing ? <ScreenShareOff size={18} aria-hidden="true" /> : <ScreenShare size={18} aria-hidden="true" />}
                                {isScreenSharing ? 'Durdur' : 'Ekran'}
                            </button>
                            <button
                                type="button"
                                onClick={onToggleNoiseCancellation}
                                className={`sz-voice-wide-btn${isNoiseCancelled ? ' is-on' : ''}`}
                                title={isNoiseCancelled ? 'Gürültü engelleme açık' : 'Gürültü engelleme kapalı'}
                                aria-pressed={isNoiseCancelled}
                            >
                                <AudioWaveform size={18} aria-hidden="true" />
                                Gürültü
                            </button>
                        </div>
                    </div>
                );
            })()}

            {/* 2. User Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', height: '52px' }}>
                {/* Avatar + name: opens the status menu */}
                <div
                    onClick={toggleStatusMenu}
                    role="button"
                    tabIndex={0}
                    aria-haspopup="menu"
                    aria-expanded={showStatusMenu}
                    aria-label="Durumunu değiştir"
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleStatusMenu(); } }}
                    style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0, padding: '4px 4px 4px 2px', marginLeft: '-2px', borderRadius: '4px', cursor: 'pointer' }}
                    onMouseEnter={e => e.currentTarget.style.background = colors.cardHover}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                <div style={{ position: 'relative', flexShrink: 0 }}>
                    <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: authState.user.avatar_color || colors.accent, color: '#fff', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', overflow: 'hidden' }}>
                        {authState.user.avatar_url ? (
                            <img src={`${getUrl(authState.user.avatar_url)}`} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : (
                            (authState.user.display_name || authState.user.username).slice(0, 2).toUpperCase()
                        )}
                    </div>
                    <div style={{
                        position: 'absolute',
                        bottom: -2,
                        right: -2,
                        width: '14px',
                        height: '14px',
                        boxSizing: 'border-box',
                        borderRadius: '50%',
                        backgroundColor: getStatusColor(currentStatus),
                        border: `3px solid ${bgColor}`, // Match footer bg
                    }}></div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, overflow: 'hidden', lineHeight: 1.25 }}>
                    <span style={{ fontSize: '14px', fontWeight: 600, color: textColor, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{authState.user.display_name || authState.user.username}</span>
                    {/* Custom status if set, otherwise the tag; latency lives in the voice bar */}
                    <span style={{ fontSize: '12px', color: mutedColor, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={authState.user.custom_status || undefined}>
                        {authState.user.custom_status || `#${authState.user.discriminator || '0001'}`}
                    </span>
                </div>
                </div>

                <div style={{ display: 'flex', gap: '0', flexShrink: 0 }}>
                    {/* Microphone */}
                    <button
                        onClick={() => {
                            if (canSpeak) onToggleMute();
                        }}
                        className="interactive-icon"
                        title={!canSpeak ? 'Konuşma Yetkiniz Yok' : ((isMuted || isDeafened) ? 'Mikrofonu Aç' : 'Mikrofonu Kapat')}
                        aria-label={(isMuted || isDeafened) ? 'Mikrofonu Aç' : 'Mikrofonu Kapat'}
                        aria-pressed={isMuted || isDeafened}
                        style={{ ...iconBtn(false, isMuted || isDeafened || !canSpeak), cursor: canSpeak ? 'pointer' : 'not-allowed' }}
                    >
                        {(isMuted || isDeafened || !canSpeak) ? <MicOff {...ICON} /> : <Mic {...ICON} />}
                    </button>

                    {/* Headphones */}
                    <button
                        onClick={onToggleDeafen}
                        className="interactive-icon"
                        title={isDeafened ? 'Sesi Aç' : 'Sesi Kapat'}
                        aria-label={isDeafened ? 'Sesi Aç' : 'Sesi Kapat'}
                        aria-pressed={isDeafened}
                        style={iconBtn(false, isDeafened)}
                    >
                        {isDeafened ? <HeadphoneOff {...ICON} /> : <Headphones {...ICON} />}
                    </button>

                </div>
            </div>
        </div>
    );
};

export default UserFooter;
