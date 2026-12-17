import React, { useState, useRef, useEffect } from 'react';
import { getPalettes, getPaletteName, getTheme } from '../utils/themes';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';
import { useNotificationContext } from '../contexts/NotificationContext';
import { useAuthContext } from '../contexts/AuthContext';
import AccountSettings from './AccountSettings';
import AboutSettings from './AboutSettings';
import {
    Bell, Camera, Check, CircleCheck, Headphones, Info, Keyboard, LogOut, Mic, MicOff, Monitor, Moon,
    Palette, Shield, Sun, TriangleAlert, User, X,
} from 'lucide-react';

const MAX_DISPLAY_NAME = 32;            // same limit as the server
const MAX_AVATAR_BYTES = 10 * 1024 * 1024;
const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const COLOR_PRESETS = ['#7b61ff', '#4f6bed', '#eb459e', '#ed4245', '#f0b232', '#23a55a', '#1abc9c', '#3498db', '#607d8b'];

const NAV = [
    {
        title: 'Kullanıcı Ayarları', items: [
            { id: 'profile', label: 'Profilim', icon: User, desc: 'Diğerlerinin seni nasıl gördüğü.' },
            { id: 'account', label: 'Hesap ve Güvenlik', icon: Shield, desc: 'Açık oturumların ve hesabın.' },
        ],
    },
    {
        title: 'Uygulama Ayarları', items: [
            { id: 'voice', label: 'Ses', icon: Mic, desc: 'Mikrofon, hoparlör ve ses işleme.' },
            { id: 'notifications', label: 'Bildirimler', icon: Bell, desc: 'Bu cihazdaki sesler ve bildirimler.' },
            { id: 'appearance', label: 'Görünüm', icon: Palette, desc: 'Tema rengi ve aydınlık/karanlık mod.' },
            { id: 'keybinds', label: 'Tuş Atamaları', icon: Keyboard, desc: 'Mikrofon ve ses için kısayollar.' },
            // Only in the desktop app (tray and start-with-Windows live in the Electron main process)
            ...(typeof window !== 'undefined' && window.SAFEZONE_API?.getDesktopSettings
                ? [{ id: 'windows', label: 'Windows Ayarları', icon: Monitor, desc: 'Sistem tepsisi ve açılışta başlatma.' }]
                : []),
            { id: 'about', label: 'Hakkında', icon: Info, desc: 'Sürüm, sürüm notları ve bağlantılar.' },
        ],
    },
];
const TABS = NAV.flatMap(g => g.items);

/** Accessible on/off switch row */
const ToggleRow = ({ label, description, checked, onChange, disabled = false }) => (
    <label className={`sz-set-row${disabled ? ' is-disabled' : ''}`}>
        <span>
            <span className="sz-set-row-label">{label}</span>
            {description && <span className="sz-set-row-desc">{description}</span>}
        </span>
        <span className="sz-switch">
            <input type="checkbox" role="switch" checked={!!checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
            <span aria-hidden="true" />
        </span>
    </label>
);

const Section = ({ title, hint, children }) => (
    <section className="sz-set-section">
        {title && <h3 className="sz-set-label">{title}</h3>}
        {children}
        {hint && <p className="sz-set-hint">{hint}</p>}
    </section>
);

const initialsOf = (name) => (name || '?').trim().slice(0, 2).toLocaleUpperCase('tr');

const SettingsPanelInner = ({
    onClose,
    authState,
    onProfileUpdate,
    theme,
    setTheme,
    colors,
    onLogout,
    inputDevices = [],
    outputDevices = [],
    selectedInputId,
    setSelectedInputId,
    selectedOutputId,
    setSelectedOutputId,
    audioSettings,
    setAudioSettings,
    keybinds = {},
    setKeybind,
    clearKeybind,
    isPTTMode = false,
    setIsPTTMode,
    getFriendlyName,
    initialTab = 'profile',
}) => {
    const [activeTab, setActiveTab] = useState(TABS.some(t => t.id === initialTab) ? initialTab : 'profile');
    const notifications = useNotificationContext();
    const { signOutLocally } = useAuthContext();
    const user = authState.user || {};

    // ── Profile draft ────────────────────────────────────
    const savedName = user.display_name || user.username || '';
    const savedColor = (user.avatar_color || '#7b61ff').toLowerCase();
    const [editDisplayName, setEditDisplayName] = useState(savedName);
    const [editAvatarColor, setEditAvatarColor] = useState(savedColor);
    const [saving, setSaving] = useState(false);
    const [nudge, setNudge] = useState(0); // bumps to shake the unsaved-changes bar
    const [avatarPreview, setAvatarPreview] = useState(null);
    const [uploading, setUploading] = useState(false);
    const fileInputRef = useRef(null);

    const trimmedName = editDisplayName.replace(/\s+/g, ' ').trim();
    const nameError = !trimmedName ? 'Görünen isim boş olamaz.' : trimmedName.length > MAX_DISPLAY_NAME ? `En fazla ${MAX_DISPLAY_NAME} karakter.` : null;
    const dirty = trimmedName !== savedName || editAvatarColor.toLowerCase() !== savedColor;

    const resetProfile = () => { setEditDisplayName(savedName); setEditAvatarColor(savedColor); };

    // Closing with unsaved profile changes shakes the bar instead (Escape or ✕)
    const requestClose = () => {
        if (dirty) { setActiveTab('profile'); setNudge(n => n + 1); return; }
        onClose?.();
    };

    // ── Keybind capture ──────────────────────────────────
    const [capturingKeybind, setCapturingKeybind] = useState(null); // 'ptt' | 'mute' | 'deafen' | null
    const [globalPttAvailable, setGlobalPttAvailable] = useState(false);
    useEffect(() => {
        window.SAFEZONE_API?.isGlobalPttAvailable?.().then(ok => setGlobalPttAvailable(!!ok)).catch(() => {});
    }, []);

    // ── Desktop (tray / start with Windows) ──────────────
    const [desktop, setDesktop] = useState(null);
    useEffect(() => {
        window.SAFEZONE_API?.getDesktopSettings?.().then(setDesktop).catch(() => {});
    }, []);
    const updateDesktop = (patch) => {
        setDesktop(d => (d ? { ...d, ...patch } : d));
        window.SAFEZONE_API.setDesktopSettings(patch).then(setDesktop).catch(() => toast.error('Ayar kaydedilemedi.'));
    };
    useEffect(() => {
        if (!capturingKeybind) return;
        // Capture phase on window: runs before the app's own shortcut listeners,
        // so pressing the current mute key here doesn't also mute you.
        const onKey = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.code === 'Escape') { setCapturingKeybind(null); return; }
            setKeybind?.(capturingKeybind, e.code);
            setCapturingKeybind(null);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [capturingKeybind, setKeybind]);

    // Escape closes the panel like every other dialog (not while capturing a key,
    // and not when a dialog opened on top of the panel handles its own Escape).
    const requestCloseRef = useRef(requestClose);
    requestCloseRef.current = requestClose;
    useEffect(() => {
        const onKey = (e) => {
            if (e.key === 'Escape' && !capturingKeybind && !document.querySelector('.glass-modal')) requestCloseRef.current();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [capturingKeybind]);

    // Leave keybind capture when switching tabs
    useEffect(() => { setCapturingKeybind(null); }, [activeTab]);

    // ── Mic test ─────────────────────────────────────────
    const [isTestingMic, setIsTestingMic] = useState(false);
    const [micVolume, setMicVolume] = useState(0);
    const audioContextRef = useRef(null);
    const analyserRef = useRef(null);
    const sourceRef = useRef(null);
    const rafRef = useRef(null);
    const testAudioRef = useRef(null); // loopback playback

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
            if (testAudioRef.current) {
                testAudioRef.current.srcObject = stream;
                if (selectedOutputId && selectedOutputId !== 'default' && testAudioRef.current.setSinkId) {
                    await testAudioRef.current.setSinkId(selectedOutputId);
                }
                await testAudioRef.current.play();
            }
            const audioContext = new (window.AudioContext || window.webkitAudioContext)();
            audioContextRef.current = audioContext;
            const analyser = audioContext.createAnalyser();
            analyser.fftSize = 256;
            analyserRef.current = analyser;
            const source = audioContext.createMediaStreamSource(stream);
            sourceRef.current = source;
            source.connect(analyser); // meter only; playback goes through <audio> so setSinkId works
            const data = new Uint8Array(analyser.frequencyBinCount);
            const tick = () => {
                if (!analyserRef.current) return;
                analyser.getByteFrequencyData(data);
                const avg = data.reduce((a, b) => a + b) / data.length;
                setMicVolume(Math.min(100, (avg / 128) * 100));
                rafRef.current = requestAnimationFrame(tick);
            };
            tick();
            setIsTestingMic(true);
        } catch (e) {
            console.error('Mic Test Error:', e);
            toast.error(e?.name === 'NotAllowedError' ? 'Mikrofon izni verilmedi.' : 'Mikrofon testi başlatılamadı.');
        }
    };

    const stopMicTest = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        if (testAudioRef.current) {
            testAudioRef.current.pause();
            testAudioRef.current.srcObject?.getTracks().forEach(t => t.stop());
            testAudioRef.current.srcObject = null;
        }
        sourceRef.current?.disconnect();
        audioContextRef.current?.close();
        audioContextRef.current = null;
        analyserRef.current = null;
        sourceRef.current = null;
        setIsTestingMic(false);
        setMicVolume(0);
    };
    const stopMicTestRef = useRef(stopMicTest);
    stopMicTestRef.current = stopMicTest;
    useEffect(() => () => stopMicTestRef.current(), []);
    useEffect(() => { if (activeTab !== 'voice') stopMicTestRef.current(); }, [activeTab]);

    // ── Profile actions ──────────────────────────────────
    const handleAvatarUpload = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // picking the same file again should still fire
        if (!file) return;
        if (!AVATAR_TYPES.includes(file.type)) { toast.error('PNG, JPG, GIF veya WEBP bir görsel seç.'); return; }
        if (file.size > MAX_AVATAR_BYTES) { toast.error('Görsel en fazla 10 MB olabilir.'); return; }

        const localUrl = URL.createObjectURL(file);
        setAvatarPreview(localUrl);
        setUploading(true);
        const formData = new FormData();
        formData.append('token', authState.token);
        formData.append('file', file);
        try {
            const res = await fetch(getUrl('/user/profile/avatar'), { method: 'POST', body: formData });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Avatar güncellendi.');
                onProfileUpdate?.({ avatar_url: data.avatar_url });
            } else {
                toast.error(data.message || 'Avatar yüklenemedi.');
                setAvatarPreview(null);
            }
        } catch (err) {
            console.error(err);
            toast.error('Avatar yüklenemedi.');
            setAvatarPreview(null);
        } finally {
            setUploading(false);
        }
    };

    const handleRemoveAvatar = async () => {
        if (uploading) return;
        setUploading(true);
        try {
            const res = await fetch(getUrl('/user/profile/update'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, remove_avatar: true })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setAvatarPreview(null);
                onProfileUpdate?.({ avatar_url: null });
                toast.success('Avatar kaldırıldı.');
            } else {
                toast.error(data.message || 'Avatar kaldırılamadı.');
            }
        } catch (e) {
            console.error(e);
            toast.error('Avatar kaldırılamadı.');
        } finally {
            setUploading(false);
        }
    };

    const handleSaveProfile = async () => {
        if (nameError || saving) return;
        setSaving(true);
        try {
            const res = await fetch(getUrl('/user/profile/update'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, display_name: trimmedName, avatar_color: editAvatarColor.toLowerCase() })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Profil güncellendi.');
                const next = { display_name: data.user?.display_name ?? trimmedName, avatar_color: data.user?.avatar_color ?? editAvatarColor };
                onProfileUpdate?.(next);
                setEditDisplayName(next.display_name);
                setEditAvatarColor(next.avatar_color.toLowerCase());
            } else {
                toast.error(data.message || 'Profil kaydedilemedi.');
            }
        } catch (e) {
            console.error(e);
            toast.error('Profil kaydedilemedi.');
        } finally {
            setSaving(false);
        }
    };

    const palettes = getPalettes();
    const tab = TABS.find(t => t.id === activeTab);
    const avatarSrc = avatarPreview || (user.avatar_url ? getUrl(user.avatar_url) : null);
    const previewName = trimmedName || user.username;

    return (
        <div className="sz-settings" role="dialog" aria-modal="true" aria-label="Kullanıcı Ayarları">
            {/* Side menu */}
            <div className="sz-settings-side">
                <nav className="sz-settings-nav" aria-label="Ayar bölümleri">
                    {NAV.map(group => (
                        <div key={group.title} className="sz-settings-group">
                            <div className="sz-settings-group-title">{group.title}</div>
                            {group.items.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`sz-settings-tab${activeTab === item.id ? ' is-active' : ''}`}
                                    aria-current={activeTab === item.id ? 'page' : undefined}
                                    onClick={() => setActiveTab(item.id)}
                                >
                                    {React.createElement(item.icon, { size: 18, 'aria-hidden': true })}
                                    <span>{item.label}</span>
                                    {item.id === 'profile' && dirty && <span className="sz-settings-dot" aria-label="kaydedilmemiş değişiklik" />}
                                </button>
                            ))}
                        </div>
                    ))}
                    <div className="sz-settings-sep" />
                    <button type="button" className="sz-settings-tab is-danger" onClick={onLogout}>
                        <LogOut size={18} aria-hidden="true" />
                        <span>Çıkış Yap</span>
                    </button>
                    <div className="sz-settings-sep" />
                    <div className="sz-settings-version">SafeZone v{__APP_VERSION__}</div>
                </nav>
            </div>

            {/* Content */}
            <div className="sz-settings-main">
                <div className="sz-settings-content">
                    <header className="sz-settings-head">
                        <h2>{tab.label}</h2>
                        <p>{tab.desc}</p>
                    </header>

                    {activeTab === 'profile' && (
                        <div className="sz-profile-editor">
                            <div className="sz-profile-form">
                                <Section title="Görünen İsim" hint={nameError ? undefined : 'Sohbetlerde ve üye listesinde bu isim görünür.'}>
                                    <div className="sz-input-wrap">
                                        <input
                                            className={`sz-input${nameError ? ' is-invalid' : ''}`}
                                            type="text"
                                            value={editDisplayName}
                                            maxLength={MAX_DISPLAY_NAME + 8}
                                            onChange={e => setEditDisplayName(e.target.value)}
                                            onKeyDown={e => { if (e.key === 'Enter' && dirty) handleSaveProfile(); }}
                                            aria-invalid={!!nameError}
                                            aria-describedby={nameError ? 'sz-name-err' : undefined}
                                            aria-label="Görünen isim"
                                        />
                                        <span className={`sz-input-count${trimmedName.length > MAX_DISPLAY_NAME ? ' is-over' : ''}`}>{trimmedName.length}/{MAX_DISPLAY_NAME}</span>
                                    </div>
                                    {nameError && <p id="sz-name-err" className="sz-set-error" role="alert">{nameError}</p>}
                                </Section>

                                <Section title="Avatar" hint="PNG, JPG, GIF veya WEBP · en fazla 10 MB. Yüklediğin avatar hemen kaydedilir.">
                                    <button type="button" className="sz-btn" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                                        <Camera size={16} aria-hidden="true" /> {uploading ? 'Yükleniyor…' : 'Avatarı Değiştir'}
                                    </button>
                                    {avatarSrc && (
                                        <button type="button" className="sz-btn" onClick={handleRemoveAvatar} disabled={uploading} style={{ marginLeft: 8 }}>
                                            Kaldır
                                        </button>
                                    )}
                                    <input type="file" ref={fileInputRef} onChange={handleAvatarUpload} hidden accept={AVATAR_TYPES.join(',')} />
                                </Section>

                                <Section title="Avatar Rengi" hint={avatarSrc ? 'Avatar görselin yoksa bu renk kullanılır; ayrıca profil kartının şeridine yansır.' : 'Avatarının arka plan rengi.'}>
                                    <div className="sz-swatches" role="radiogroup" aria-label="Avatar rengi">
                                        {COLOR_PRESETS.map(c => (
                                            <button
                                                key={c}
                                                type="button"
                                                role="radio"
                                                aria-checked={editAvatarColor.toLowerCase() === c}
                                                aria-label={c}
                                                className="sz-swatch"
                                                style={{ background: c }}
                                                onClick={() => setEditAvatarColor(c)}
                                            >
                                                {editAvatarColor.toLowerCase() === c && <Check size={16} aria-hidden="true" />}
                                            </button>
                                        ))}
                                        <label className={`sz-swatch is-custom${COLOR_PRESETS.includes(editAvatarColor.toLowerCase()) ? '' : ' is-selected'}`} title="Özel renk" style={COLOR_PRESETS.includes(editAvatarColor.toLowerCase()) ? undefined : { background: editAvatarColor }}>
                                            <Palette size={16} aria-hidden="true" />
                                            <input type="color" value={editAvatarColor} onChange={e => setEditAvatarColor(e.target.value)} aria-label="Özel renk seç" />
                                        </label>
                                    </div>
                                </Section>
                            </div>

                            {/* Live preview, styled like the profile card */}
                            <div className="sz-profile-preview" aria-label="Önizleme">
                                <div className="sz-set-label">Önizleme</div>
                                <div className="sz-preview-card">
                                    <div className="sz-preview-banner" style={{ background: `color-mix(in srgb, ${editAvatarColor} 70%, #000)` }} />
                                    <div className="sz-preview-avatar" style={{ background: editAvatarColor }}>
                                        {avatarSrc ? <img src={avatarSrc} alt="" /> : initialsOf(previewName)}
                                    </div>
                                    <div className="sz-preview-body">
                                        <div className="sz-preview-name">{previewName}</div>
                                        <div className="sz-preview-tag">{user.username}#{user.discriminator || '0001'}</div>
                                        {user.custom_status && <div className="sz-preview-status">{user.custom_status}</div>}
                                        <div className="sz-preview-divider" />
                                        <div className="sz-preview-msg">
                                            <span className="sz-preview-msg-avatar" style={{ background: editAvatarColor }}>
                                                {avatarSrc ? <img src={avatarSrc} alt="" /> : initialsOf(previewName)}
                                            </span>
                                            <span>
                                                <span className="sz-preview-msg-name">{previewName}</span>
                                                <span className="sz-preview-msg-text">Merhaba! 👋</span>
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'account' && (
                        <AccountSettings authState={authState} colors={colors} signOutLocally={signOutLocally} />
                    )}

                    {activeTab === 'notifications' && (
                        <div className="sz-set-narrow">
                            <p className="sz-set-hint" style={{ marginTop: 0 }}>
                                Bu ayarlar sadece bu cihaz için geçerli. Bir sunucuyu veya kanalı sessize almak ya da
                                sadece @bahsetmelerde bildirim almak için ona sağ tıkla.
                            </p>
                            <ToggleRow label="Bildirim sesleri" description="Yeni mesaj ve @bahsetme sesleri."
                                checked={notifications.device.sounds} onChange={v => notifications.updateDevicePrefs({ sounds: v })} />
                            <ToggleRow label="Masaüstü bildirimleri" description="Pencere arka plandayken sistem bildirimi göster. Bildirime tıklayınca ilgili kanal açılır."
                                checked={notifications.device.desktop} onChange={v => notifications.updateDevicePrefs({ desktop: v })} />
                            <ToggleRow label="Özel mesaj bildirimleri" description="Özel mesajlar için ses ve bildirim."
                                checked={notifications.device.dms} onChange={v => notifications.updateDevicePrefs({ dms: v })} />
                        </div>
                    )}

                    {activeTab === 'windows' && (
                        <div className="sz-set-narrow">
                            {!desktop ? <p className="sz-set-hint" role="status">Yükleniyor…</p> : (
                                <>
                                    <ToggleRow label="Kapatınca sistem tepsisine küçült"
                                        description="Pencereyi kapatınca SafeZone arka planda çalışmaya devam eder, sesli görüşme kesilmez. Tamamen kapatmak için tepsideki simgeye sağ tıklayıp Çıkış de."
                                        checked={desktop.closeToTray} onChange={v => updateDesktop({ closeToTray: v })} />
                                    <ToggleRow label="Windows açılınca başlat"
                                        description={desktop.canAutoStart ? 'Bilgisayarı açtığında SafeZone kendiliğinden başlar.' : 'Yalnızca kurulu uygulamada kullanılabilir.'}
                                        checked={desktop.openAtLogin} disabled={!desktop.canAutoStart} onChange={v => updateDesktop({ openAtLogin: v })} />
                                    <ToggleRow label="Küçültülmüş başlat"
                                        description="Windows ile açılınca pencere göstermeden sistem tepsisinde başlar."
                                        checked={desktop.startMinimized} disabled={!desktop.canAutoStart || !desktop.openAtLogin} onChange={v => updateDesktop({ startMinimized: v })} />
                                </>
                            )}
                        </div>
                    )}

                    {activeTab === 'about' && <AboutSettings />}

                    {activeTab === 'appearance' && (
                        <div>
                            <Section title="Mod">
                                <div className="sz-mode-grid" role="radiogroup" aria-label="Tema modu">
                                    {[{ id: 'dark', label: 'Karanlık', icon: Moon }, { id: 'light', label: 'Aydınlık', icon: Sun }].map(m => {
                                        const c = getTheme(theme.palette, m.id);
                                        return (
                                            <button key={m.id} type="button" role="radio" aria-checked={theme.mode === m.id}
                                                className={`sz-theme-card${theme.mode === m.id ? ' is-selected' : ''}`}
                                                onClick={() => setTheme(prev => ({ ...prev, mode: m.id }))}>
                                                <span className="sz-theme-mini" style={{ background: c.background }} aria-hidden="true">
                                                    <span style={{ background: c.rail }} />
                                                    <span style={{ background: c.sidebar }} />
                                                    <span className="sz-theme-mini-chat">
                                                        <i style={{ background: c.textMuted }} />
                                                        <i style={{ background: c.textMuted, width: '60%' }} />
                                                        <i style={{ background: c.accent, width: '40%' }} />
                                                    </span>
                                                </span>
                                                <span className="sz-theme-card-label">
                                                    {React.createElement(m.icon, { size: 16, 'aria-hidden': true })} {m.label}
                                                    {theme.mode === m.id && <CircleCheck size={16} className="sz-theme-check" aria-hidden="true" />}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </Section>
                            <Section title="Tema Rengi">
                                <div className="sz-palette-grid" role="radiogroup" aria-label="Tema rengi">
                                    {palettes.map(p => {
                                        const c = getTheme(p, theme.mode);
                                        const selected = theme.palette === p;
                                        return (
                                            <button key={p} type="button" role="radio" aria-checked={selected}
                                                className={`sz-palette${selected ? ' is-selected' : ''}`}
                                                onClick={() => setTheme(prev => ({ ...prev, palette: p }))}>
                                                <span className="sz-palette-dots" aria-hidden="true">
                                                    <span style={{ background: c.accent }} />
                                                    <span style={{ background: c.sidebar }} />
                                                    <span style={{ background: c.rail }} />
                                                </span>
                                                <span className="sz-palette-name">{getPaletteName(p)}</span>
                                                {selected && <CircleCheck size={16} className="sz-theme-check" aria-hidden="true" />}
                                            </button>
                                        );
                                    })}
                                </div>
                            </Section>
                        </div>
                    )}

                    {activeTab === 'voice' && (
                        <div>
                            <div className="sz-device-grid">
                                <Section title="Giriş Aygıtı">
                                    <select className="sz-input" value={selectedInputId} onChange={e => setSelectedInputId(e.target.value)} aria-label="Giriş aygıtı">
                                        {inputDevices.length === 0 && <option value="default">Varsayılan</option>}
                                        {inputDevices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Mikrofon'}</option>)}
                                    </select>
                                </Section>
                                <Section title="Çıkış Aygıtı">
                                    <select className="sz-input" value={selectedOutputId} onChange={e => setSelectedOutputId(e.target.value)} aria-label="Çıkış aygıtı">
                                        {outputDevices.length === 0 && <option value="default">Varsayılan</option>}
                                        {outputDevices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Hoparlör'}</option>)}
                                    </select>
                                </Section>
                            </div>

                            <Section title="Mikrofon Testi" hint="Testi başlatınca kendi sesini duyarsın. Yankı yapabilir, kulaklık öneririz.">
                                <div className="sz-mic-test">
                                    <button type="button" className={`sz-btn${isTestingMic ? ' is-danger' : ' is-primary'}`} onClick={isTestingMic ? stopMicTest : startMicTest}>
                                        {isTestingMic ? 'Testi Durdur' : 'Test Et'}
                                    </button>
                                    <div className="sz-mic-meter" role="meter" aria-label="Mikrofon seviyesi" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(micVolume)}>
                                        <div style={{ width: `${micVolume}%` }} />
                                    </div>
                                </div>
                                <audio ref={testAudioRef} hidden />
                            </Section>

                            <Section title="Ses İşleme">
                                <ToggleRow label="Gürültü engelleme" description="Klavye, fan gibi arka plan seslerini azaltır."
                                    checked={audioSettings?.noiseSuppression} onChange={v => setAudioSettings(p => ({ ...p, noiseSuppression: v }))} />
                                <ToggleRow label="Eko iptali" description="Hoparlörden gelen sesin mikrofona geri dönmesini engeller."
                                    checked={audioSettings?.echoCancellation} onChange={v => setAudioSettings(p => ({ ...p, echoCancellation: v }))} />
                                <ToggleRow label="Otomatik ses dengeleme" description="Sesin çok kısık ya da çok yüksek gitmesini önler."
                                    checked={audioSettings?.autoGainControl} onChange={v => setAudioSettings(p => ({ ...p, autoGainControl: v }))} />
                                <p className="sz-set-hint">Ses kanalındayken de hemen uygulanır.</p>
                            </Section>
                        </div>
                    )}

                    {activeTab === 'keybinds' && (
                        <div>
                            <Section title="Mikrofon Modu">
                                <div className="sz-mode-grid" role="radiogroup" aria-label="Mikrofon modu">
                                    {[{ id: false, label: 'Ses Aktivitesi', desc: 'Konuşunca mikrofon açılır.', icon: Mic }, { id: true, label: 'Bas-Konuş', desc: 'Tuşa basılıyken mikrofon açılır.', icon: Keyboard }].map(opt => (
                                        <button key={String(opt.id)} type="button" role="radio" aria-checked={isPTTMode === opt.id}
                                            className={`sz-option${isPTTMode === opt.id ? ' is-selected' : ''}`}
                                            onClick={() => setIsPTTMode?.(opt.id)}>
                                            {React.createElement(opt.icon, { size: 20, 'aria-hidden': true })}
                                            <span>
                                                <span className="sz-option-label">{opt.label}</span>
                                                <span className="sz-option-desc">{opt.desc}</span>
                                            </span>
                                        </button>
                                    ))}
                                </div>
                                {isPTTMode && (
                                    <p className={`sz-set-note${!keybinds.ptt ? ' is-warning' : ''}`}>
                                        {!keybinds.ptt
                                            ? <><TriangleAlert size={14} aria-hidden="true" /> Bas-konuş tuşu atanmadı. Tuş atanana kadar mikrofon ses aktivitesiyle çalışır.</>
                                            : globalPttAvailable
                                                ? <><CircleCheck size={14} className="is-ok" aria-hidden="true" /> Tuş, oyun veya başka bir pencere öndeyken de çalışır.</>
                                                : <><Info size={14} aria-hidden="true" /> Tuş yalnızca SafeZone penceresi öndeyken çalışır.</>}
                                    </p>
                                )}
                            </Section>

                            <Section title="Kısayollar" hint={capturingKeybind ? 'Atamak istediğin tuşa bas. Vazgeçmek için Esc.' : 'Değiştirmek için tuş kutusuna tıkla.'}>
                                <div className="sz-keybinds">
                                    {[
                                        { action: 'ptt', label: 'Bas-Konuş', icon: Mic, hidden: !isPTTMode },
                                        { action: 'mute', label: 'Mikrofonu Aç/Kapat', icon: MicOff },
                                        { action: 'deafen', label: 'Sesi Aç/Kapat', icon: Headphones },
                                    ].filter(r => !r.hidden).map(row => {
                                        const capturing = capturingKeybind === row.action;
                                        const bound = keybinds[row.action] ? (getFriendlyName?.(keybinds[row.action]) || keybinds[row.action]) : null;
                                        return (
                                            <div key={row.action} className="sz-keybind">
                                                {React.createElement(row.icon, { size: 18, 'aria-hidden': true })}
                                                <span className="sz-keybind-label">{row.label}</span>
                                                <button
                                                    type="button"
                                                    className={`sz-kbd${capturing ? ' is-capturing' : ''}${bound ? '' : ' is-empty'}`}
                                                    onClick={() => setCapturingKeybind(capturing ? null : row.action)}
                                                    aria-label={capturing ? `${row.label}: bir tuşa bas` : `${row.label}: ${bound || 'atanmamış'}. Değiştir`}
                                                >
                                                    {capturing ? 'Bir tuşa bas…' : (bound || 'Atanmamış')}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="sz-icon-btn"
                                                    onClick={() => clearKeybind?.(row.action)}
                                                    aria-label={`${row.label} atamasını kaldır`}
                                                    title="Atamayı kaldır"
                                                    style={{ visibility: keybinds[row.action] ? 'visible' : 'hidden' }}
                                                >
                                                    <X size={16} aria-hidden="true" />
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            </Section>
                        </div>
                    )}
                </div>

                <div className="sz-settings-close">
                    <button type="button" onClick={requestClose} aria-label="Ayarları kapat (Esc)">
                        <X size={18} aria-hidden="true" />
                    </button>
                    <span aria-hidden="true">ESC</span>
                </div>

                {/* Unsaved profile changes */}
                {activeTab === 'profile' && dirty && (
                    <div key={nudge} className={`sz-save-bar${nudge ? ' is-nudged' : ''}`} role="region" aria-label="Kaydedilmemiş değişiklikler">
                        <span>Dikkat, kaydedilmemiş değişikliklerin var!</span>
                        <button type="button" className="sz-link-btn" onClick={resetProfile}>Sıfırla</button>
                        <button type="button" className="sz-btn is-success" onClick={handleSaveProfile} disabled={!!nameError || saving}>
                            {saving ? 'Kaydediliyor…' : 'Değişiklikleri Kaydet'}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

// Mount the panel only while it is open: keeps hook order stable and
// re-reads the user's current profile values every time it opens.
const SettingsPanel = (props) => (props.show ? <SettingsPanelInner {...props} /> : null);

export default SettingsPanel;
