import React, { useState, useRef, useEffect } from 'react';
import { getTheme, getPalettes, getPaletteName } from '../utils/themes';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';

const SettingsPanelInner = ({
    onClose,
    authState,
    onProfileUpdate,
    theme,
    setTheme,
    colors,
    onLogout,
    inputDevices,
    outputDevices,
    selectedInputId,
    setSelectedInputId,
    selectedOutputId,
    setSelectedOutputId,
    audioSettings,
    setAudioSettings,
    // Keybind props
    keybinds = {},
    setKeybind,
    clearKeybind,
    isPTTMode = false,
    setIsPTTMode,
    getFriendlyName
}) => {
    const [activeTab, setActiveTab] = useState('profile');
    const [capturingKeybind, setCapturingKeybind] = useState(null); // 'ptt' | 'mute' | 'deafen' | null
    // Whether the desktop app can watch the PTT key while another window (a game) is focused
    const [globalPttAvailable, setGlobalPttAvailable] = useState(false);
    useEffect(() => {
        window.SAFEZONE_API?.isGlobalPttAvailable?.().then(ok => setGlobalPttAvailable(!!ok)).catch(() => {});
    }, []);

    // Escape closes the panel like every other dialog. While a keybind is being
    // captured, Escape is left alone so it can be bound / cancel the capture.
    useEffect(() => {
        const onKey = (e) => {
            if (e.key === 'Escape' && !capturingKeybind) onClose?.();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [capturingKeybind, onClose]);

    // Profile Edit State
    const [editDisplayName, setEditDisplayName] = useState(authState.user?.display_name || "");
    const [editAvatarColor, setEditAvatarColor] = useState(authState.user?.avatar_color || "#5865F2");
    const [avatarPreview, setAvatarPreview] = useState(null); // Local preview after upload
    const fileInputRef = useRef(null);

    // Mic Test State
    const [isTestingMic, setIsTestingMic] = useState(false);
    const [micVolume, setMicVolume] = useState(0);
    const audioContextRef = useRef(null);
    const analyserRef = useRef(null);
    const sourceRef = useRef(null);
    const rafRef = useRef(null);
    const testAudioRef = useRef(null); // For loopback playback

    const startMicTest = async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: selectedInputId && selectedInputId !== 'default' ? { exact: selectedInputId } : undefined,
                    echoCancellation: audioSettings?.echoCancellation ?? true,
                    noiseSuppression: audioSettings?.noiseSuppression ?? true,
                    autoGainControl: audioSettings?.autoGainControl ?? true
                },
                video: false
            });

            // 1. Playback Loopback (Hear yourself)
            if (testAudioRef.current) {
                testAudioRef.current.srcObject = stream;
                if (selectedOutputId && selectedOutputId !== 'default' && testAudioRef.current.setSinkId) {
                    await testAudioRef.current.setSinkId(selectedOutputId);
                }
                await testAudioRef.current.play();
            }

            // 2. Visualizer (Volume Meter)
            const audioContext = new (window.AudioContext || window.webkitAudioContext)();
            audioContextRef.current = audioContext;
            const analyser = audioContext.createAnalyser();
            analyser.fftSize = 256;
            analyserRef.current = analyser;

            const source = audioContext.createMediaStreamSource(stream);
            sourceRef.current = source;
            source.connect(analyser);
            // Don't connect source to destination here to avoid double audio if using <audio> element, 
            // OR connect here and don't use <audio>. 
            // Using <audio> allows setSinkId easily. So we DON'T connect source->destination in AudioContext.

            const bufferLength = analyser.frequencyBinCount;
            const dataArray = new Uint8Array(bufferLength);

            const updateVolume = () => {
                if (!analyserRef.current) return;
                analyser.getByteFrequencyData(dataArray);
                const avg = dataArray.reduce((a, b) => a + b) / bufferLength;
                // Normalize 0-255 to 0-100 roughly
                setMicVolume(Math.min(100, (avg / 128) * 100));
                rafRef.current = requestAnimationFrame(updateVolume);
            };
            updateVolume();
            setIsTestingMic(true);

        } catch (e) {
            console.error("Mic Test Error:", e);
            toast.error("Mikrofon testi başlatılamadı: " + e.message);
        }
    };

    const stopMicTest = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);

        if (testAudioRef.current) {
            testAudioRef.current.pause();
            if (testAudioRef.current.srcObject) {
                testAudioRef.current.srcObject.getTracks().forEach(t => t.stop());
                testAudioRef.current.srcObject = null;
            }
        }

        if (sourceRef.current) sourceRef.current.disconnect();
        if (audioContextRef.current) audioContextRef.current.close();

        audioContextRef.current = null;
        analyserRef.current = null;
        sourceRef.current = null;
        setIsTestingMic(false);
        setMicVolume(0);
    };

    // Cleanup on unmount or close
    React.useEffect(() => {
        return () => stopMicTest();
    }, []);

    const handleAvatarUpload = async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        // Show instant local preview
        const localUrl = URL.createObjectURL(file);
        setAvatarPreview(localUrl);

        const formData = new FormData();
        formData.append('token', authState.token);
        formData.append('file', file);

        try {
            const res = await fetch(getUrl('/user/profile/avatar'), {
                method: 'POST',
                body: formData
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Avatar güncellendi ✓');
                // Update global authState so every component sees the new avatar immediately
                if (onProfileUpdate) onProfileUpdate({ avatar_url: data.avatar_url });
            } else {
                toast.error('Hata: ' + data.message);
                setAvatarPreview(null); // Revert preview on error
            }
        } catch (err) {
            console.error(err);
            toast.error('Yükleme hatası');
            setAvatarPreview(null);
        }
    }

    // Theme
    const palettes = getPalettes();

    const handleSaveProfile = async () => {
        try {
            const res = await fetch(getUrl('/user/profile/update'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    token: authState.token,
                    display_name: editDisplayName,
                    avatar_color: editAvatarColor
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Profil güncellendi ✓');
                // Push changes to global authState immediately - no reload needed
                if (onProfileUpdate) onProfileUpdate({
                    display_name: editDisplayName,
                    avatar_color: editAvatarColor
                });
            } else {
                toast.error('Hata: ' + (data.message || 'Bilinmeyen hata'));
            }
        } catch (e) { console.error(e); toast.error('Hata'); }
    }

    return (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: colors.background, zIndex: 20000, display: 'flex' }}>
            {/* SIDEBAR */}
            <div style={{ width: '250px', background: colors.sidebar, padding: '60px 20px 20px', display: 'flex', flexDirection: 'column' }}>
                <div style={{ fontSize: '12px', fontWeight: 'bold', color: colors?.textMuted || '#aaa', marginBottom: '10px', paddingLeft: '10px' }}>KULLANICI AYARLARI</div>
                {['profile', 'voice', 'appearance', 'keybinds'].map(tab => (
                    <div
                        key={tab}
                        onClick={() => setActiveTab(tab)}
                        style={{
                            padding: '6px 10px',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            marginBottom: '2px',
                            background: activeTab === tab ? (colors?.cardHover || 'rgba(255,255,255,0.06)') : 'transparent',
                            color: activeTab === tab ? (colors?.text || '#fff') : (colors?.textMuted || '#b9bbbe')
                        }}
                    >
                        {tab === 'profile' ? 'Profilim' : tab === 'voice' ? 'Ses ve Görüntü' : tab === 'appearance' ? 'Görünüm' : 'Tuş Atamaları'}
                    </div>
                ))}

                <div style={{ height: '1px', background: 'rgba(255,255,255,0.1)', margin: '10px 0' }}></div>

                <div onClick={onLogout} style={{ padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', color: '#f04747' }}>
                    Çıkış Yap
                </div>
            </div>

            {/* CONTENT */}
            <div style={{ flex: 1, padding: '60px 40px', overflowY: 'auto' }}>
                <div style={{ maxWidth: '600px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                        <h2 style={{ color: colors?.text || '#fff' }}>{activeTab === 'profile' ? 'Profilim' : activeTab === 'voice' ? 'Ses Ayarları' : activeTab === 'keybinds' ? 'Tuş Atamaları' : 'Görünüm'}</h2>
                        <button onClick={onClose} style={{ padding: '8px 16px', background: 'transparent', border: `1px solid ${colors?.text || '#fff'}`, color: colors?.text || '#fff', borderRadius: '50%', width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>X</button>
                    </div>

                    {activeTab === 'profile' && (
                        <div>
                            <div style={{ background: colors.card, padding: '20px', borderRadius: '8px', display: 'flex', gap: '20px' }}>
                                <div style={{ position: 'relative', width: '80px', height: '80px' }}>
                                    <div
                                        onClick={() => fileInputRef.current?.click()}
                                        style={{
                                            width: '100%', height: '100%', borderRadius: '50%',
                                            background: (avatarPreview || authState.user?.avatar_url)
                                                ? `url(${avatarPreview || getUrl(authState.user.avatar_url)}) center/cover`
                                                : editAvatarColor,
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: '32px', color: '#fff', cursor: 'pointer', overflow: 'hidden',
                                            border: '2px solid rgba(255,255,255,0.2)'
                                        }}
                                    >
                                        {!(avatarPreview || authState.user?.avatar_url) && (authState.user?.display_name || authState.user?.username || '').slice(0, 2).toUpperCase()}
                                        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: 'rgba(0,0,0,0.6)', fontSize: '10px', textAlign: 'center', padding: '2px' }}>DEĞİŞTİR</div>
                                    </div>
                                    <input type="file" ref={fileInputRef} onChange={handleAvatarUpload} style={{ display: 'none' }} accept="image/*" />
                                </div>
                                <div style={{ flex: 1 }}>
                                    <h3 style={{ marginBottom: '5px', color: colors?.text || '#fff' }}>{authState.user?.username}</h3>
                                    <div style={{ marginBottom: '15px' }}>
                                        <label style={{ display: 'block', fontSize: '12px', color: colors?.textMuted || '#bbb', marginBottom: '5px' }}>GÖRÜNEN İSİM</label>
                                        <input type="text" value={editDisplayName} onChange={e => setEditDisplayName(e.target.value)} style={{ background: colors?.background || 'rgba(0,0,0,0.2)', border: `1px solid ${colors?.border || 'rgba(255,255,255,0.1)'}`, padding: '10px', color: colors?.text || '#fff', width: '100%', boxSizing: 'border-box', borderRadius: '4px' }} />
                                    </div>
                                    <div style={{ marginBottom: '15px' }}>
                                        <label style={{ display: 'block', fontSize: '12px', color: colors?.textMuted || '#bbb', marginBottom: '5px' }}>AVATAR RENGİ</label>
                                        <input type="color" value={editAvatarColor} onChange={e => setEditAvatarColor(e.target.value)} style={{ borderRadius: '4px', height: '40px', width: '60px', border: 'none', cursor: 'pointer' }} />
                                    </div>
                                    <button onClick={handleSaveProfile} style={{ padding: '10px 20px', background: colors.accent, color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Değişiklikleri Kaydet</button>
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'appearance' && (
                        <div>
                            <div style={{ marginBottom: '20px' }}>
                                <h3>Tema Rengi</h3>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', marginTop: '10px' }}>
                                    {palettes.map(p => (
                                        <button
                                            key={p}
                                            type="button"
                                            aria-pressed={theme.palette === p}
                                            onClick={() => setTheme(prev => ({ ...prev, palette: p }))}
                                            style={{
                                                padding: '15px',
                                                font: 'inherit',
                                                background: theme.palette === p ? colors.accent : colors.card,
                                                // Selected text must stay readable on the accent colour in both themes
                                                color: theme.palette === p ? '#fff' : (colors?.text || '#fff'),
                                                border: theme.palette === p ? '2px solid #fff' : '2px solid transparent',
                                                borderRadius: '8px',
                                                cursor: 'pointer',
                                                textAlign: 'center'
                                            }}
                                        >
                                            {getPaletteName(p)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <h3 style={{ color: colors?.text || '#fff' }}>Tema Modu</h3>
                                <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                                    <button onClick={() => setTheme(prev => ({ ...prev, mode: 'dark' }))} style={{ flex: 1, padding: '15px', background: theme.mode === 'dark' ? colors.accent : colors.card, border: 'none', borderRadius: '8px', color: theme.mode === 'dark' ? '#fff' : (colors?.text || '#fff'), cursor: 'pointer' }}>Karanlık</button>
                                    <button onClick={() => setTheme(prev => ({ ...prev, mode: 'light' }))} style={{ flex: 1, padding: '15px', background: theme.mode === 'light' ? colors.accent : colors.card, border: 'none', borderRadius: '8px', color: theme.mode === 'light' ? '#fff' : (colors?.text || '#fff'), cursor: 'pointer' }}>Aydınlık</button>
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'voice' && (
                        <div>
                            <div style={{ marginBottom: 20 }}>
                                <label style={{ display: 'block', marginBottom: 10 }}>Giriş Aygıtı</label>
                                <select value={selectedInputId} onChange={e => setSelectedInputId(e.target.value)} style={{ width: '100%', padding: 10, background: colors.card, color: colors.text, border: 'none', borderRadius: 4 }}>
                                    {inputDevices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${d.deviceId}`}</option>)}
                                </select>
                            </div>
                            <div>
                                <label style={{ display: 'block', marginBottom: 10 }}>Çıkış Aygıtı</label>
                                <select value={selectedOutputId} onChange={e => setSelectedOutputId(e.target.value)} style={{ width: '100%', padding: 10, background: colors.card, color: colors.text, border: 'none', borderRadius: 4 }}>
                                    {outputDevices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || `Speaker ${d.deviceId}`}</option>)}
                                </select>
                            </div>

                            <div style={{ marginTop: 20 }}>
                                <h4 style={{ marginBottom: 10, color: colors.text }}>Ses İşleme</h4>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                    <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', gap: 10, color: colors.text }}>
                                        <input
                                            type="checkbox"
                                            checked={audioSettings?.noiseSuppression}
                                            onChange={e => setAudioSettings(p => ({ ...p, noiseSuppression: e.target.checked }))}
                                            style={{ width: 16, height: 16 }}
                                        />
                                        Gürültü Engelleme (Noise Suppression)
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', gap: 10, color: colors.text }}>
                                        <input
                                            type="checkbox"
                                            checked={audioSettings?.echoCancellation}
                                            onChange={e => setAudioSettings(p => ({ ...p, echoCancellation: e.target.checked }))}
                                            style={{ width: 16, height: 16 }}
                                        />
                                        Eko İptali (Echo Cancellation)
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', gap: 10, color: colors.text }}>
                                        <input
                                            type="checkbox"
                                            checked={audioSettings?.autoGainControl}
                                            onChange={e => setAudioSettings(p => ({ ...p, autoGainControl: e.target.checked }))}
                                            style={{ width: 16, height: 16 }}
                                        />
                                        Otomatik Ses Dengeleme (AGC)
                                    </label>
                                </div>
                            </div>

                            <div style={{ marginTop: 20, paddingTop: 20, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                                <h4 style={{ marginBottom: 10, color: colors.text }}>Mikrofon Testi</h4>
                                <p style={{ fontSize: 12, color: colors.textMuted, marginBottom: 10 }}>
                                    Sesinizi duymak için testi başlatın. (Yankı yapabilir, kulaklık önerilir)
                                </p>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <button
                                        onClick={isTestingMic ? stopMicTest : startMicTest}
                                        style={{
                                            padding: '8px 16px',
                                            background: isTestingMic ? '#f04747' : colors.accent,
                                            color: '#fff',
                                            border: 'none',
                                            borderRadius: 4,
                                            cursor: 'pointer',
                                            minWidth: '100px'
                                        }}
                                    >
                                        {isTestingMic ? "Durdur" : "Test Et"}
                                    </button>
                                    <div style={{ flex: 1, height: 10, background: '#222', borderRadius: 5, overflow: 'hidden' }}>
                                        <div style={{
                                            width: `${micVolume}%`,
                                            height: '100%',
                                            background: '#3ba55c',
                                            transition: 'width 0.1s ease'
                                        }} />
                                    </div>
                                </div>
                                {/* Hidden Audio for Loopback */}
                                <audio ref={testAudioRef} style={{ display: 'none' }} />
                            </div>
                        </div>
                    )}

                    {/* ===== TUŞ ATAMALAR TAB ===== */}
                    {activeTab === 'keybinds' && (
                        <div onKeyDown={(e) => {
                            if (!capturingKeybind) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setKeybind?.(capturingKeybind, e.code);
                            setCapturingKeybind(null);
                        }} tabIndex={-1} style={{ outline: 'none' }}>

                            {/* PTT Mode Toggle */}
                            <div style={{ background: colors.card, padding: '20px', borderRadius: '8px', marginBottom: '16px' }}>
                                <div style={{ fontWeight: 'bold', color: colors.text, marginBottom: '8px' }}>Mikrofon Modu</div>
                                <div style={{ display: 'flex', gap: '12px' }}>
                                    {[{ id: false, label: '🎙️ Ses Aktivitesi (VAD)' }, { id: true, label: '🖱️ Bas-Konuş (PTT)' }].map(opt => (
                                        <button key={String(opt.id)} onClick={() => setIsPTTMode?.(opt.id)} style={{
                                            flex: 1, padding: '12px', borderRadius: '8px', cursor: 'pointer',
                                            border: `2px solid ${isPTTMode === opt.id ? colors.accent : 'rgba(255,255,255,0.1)'}`,
                                            background: isPTTMode === opt.id ? `${colors.accent}22` : 'transparent',
                                            color: isPTTMode === opt.id ? colors.accent : colors.textMuted,
                                            fontWeight: isPTTMode === opt.id ? 'bold' : 'normal',
                                            transition: 'all 0.2s ease'
                                        }}>{opt.label}</button>
                                    ))}
                                </div>
                                {isPTTMode && (
                                    <div style={{ marginTop: '10px', fontSize: '12px', color: !keybinds.ptt ? '#FAA61A' : colors.textMuted }}>
                                        {!keybinds.ptt
                                            ? '⚠️ Bas-konuş tuşu atanmadı. Tuş atanana kadar mikrofon ses aktivitesiyle çalışır.'
                                            : globalPttAvailable
                                                ? '✅ Tuş, oyun veya başka bir pencere öndeyken de çalışır.'
                                                : 'ℹ️ Tuş yalnızca SafeZone penceresi öndeyken çalışır.'}
                                    </div>
                                )}
                            </div>

                            {/* Keybind Rows */}
                            {[
                                { action: 'ptt', label: 'Bas-Konuş Tuşu', icon: '🎙️', hidden: !isPTTMode },
                                { action: 'mute', label: 'Mikrofon Aç/Kapat', icon: '🔇', hidden: false },
                                { action: 'deafen', label: 'Sesi Kapat (Sağırlaştır)', icon: '🎧', hidden: false },
                            ].filter(r => !r.hidden).map(row => (
                                <div key={row.action} style={{ background: colors.card, padding: '16px 20px', borderRadius: '8px', marginBottom: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                        <span style={{ fontSize: '18px' }}>{row.icon}</span>
                                        <span style={{ color: colors.text, fontWeight: '500' }}>{row.label}</span>
                                    </div>
                                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                        <div
                                            onClick={() => setCapturingKeybind(capturingKeybind === row.action ? null : row.action)}
                                            style={{
                                                minWidth: '120px', padding: '8px 14px', borderRadius: '6px', textAlign: 'center',
                                                background: capturingKeybind === row.action ? `${colors.accent}33` : 'rgba(0,0,0,0.25)',
                                                border: `2px solid ${capturingKeybind === row.action ? colors.accent : 'rgba(255,255,255,0.15)'}`,
                                                color: capturingKeybind === row.action ? colors.accent : (keybinds[row.action] ? colors.text : colors.textMuted),
                                                cursor: 'pointer', fontSize: '13px', fontWeight: '600',
                                                animation: capturingKeybind === row.action ? 'noisePulse 1s ease infinite' : 'none',
                                                transition: 'all 0.2s ease',
                                            }}
                                        >
                                            {capturingKeybind === row.action ? '🔴 Tuşa Bas...' : (getFriendlyName?.(keybinds[row.action]) || 'Atanmamış')}
                                        </div>
                                        {keybinds[row.action] && (
                                            <button onClick={() => clearKeybind?.(row.action)} style={{ background: 'rgba(237,66,69,0.15)', border: '1px solid rgba(237,66,69,0.4)', color: '#ed4245', borderRadius: '6px', padding: '8px 10px', cursor: 'pointer', fontSize: '12px' }}>✕</button>
                                        )}
                                    </div>
                                </div>
                            ))}

                            {capturingKeybind && (
                                <div style={{ textAlign: 'center', color: colors.textMuted, fontSize: '12px', marginTop: '8px' }}>
                                    Atamak istediğin tuşa bas. İptal için <strong onClick={() => setCapturingKeybind(null)} style={{ cursor: 'pointer', color: colors.accent }}>tıkla</strong>.
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>

            <div style={{ marginTop: 'auto', padding: '20px', textAlign: 'center', color: '#72767d', fontSize: '12px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                SafeZone v{__APP_VERSION__}
            </div>
        </div>
    );
};

// Mount the panel only while it is open: keeps hook order stable and
// re-reads the user's current profile values every time it opens.
const SettingsPanel = (props) => (props.show ? <SettingsPanelInner {...props} /> : null);

export default SettingsPanel;
