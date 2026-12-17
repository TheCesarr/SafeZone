import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';
import Modal from './Modal';
import TwoFactorSettings from './TwoFactorSettings';
import { Globe, KeyRound, Laptop, Smartphone } from 'lucide-react';

// "Hesap ve Güvenlik": active sessions (devices) + account deletion.

const describeDevice = (ua) => {
    if (!ua) return { icon: KeyRound, name: 'Önceki giriş', detail: 'Güncellemeden önce açılmış oturum' };
    const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android'
        : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
    if (/Electron/.test(ua)) return { icon: Laptop, name: 'SafeZone Masaüstü', detail: os };
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
        : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Tarayıcı';
    const mobile = /iPhone|iPad|Android|Mobile/.test(ua);
    return { icon: mobile ? Smartphone : Globe, name: browser, detail: os };
};

const relativeTime = (epochSeconds) => {
    const diff = Date.now() / 1000 - epochSeconds;
    if (diff < 120) return 'şimdi';
    if (diff < 3600) return `${Math.floor(diff / 60)} dakika önce`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} saat önce`;
    if (diff < 7 * 86400) return `${Math.floor(diff / 86400)} gün önce`;
    return new Date(epochSeconds * 1000).toLocaleDateString('tr-TR');
};

const post = (path, body) => fetch(getUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
}).then(r => r.json());

const AccountSettings = ({ authState, colors, signOutLocally }) => {
    const [sessions, setSessions] = useState(null);
    const [busy, setBusy] = useState(false);
    const [showDelete, setShowDelete] = useState(false);
    const [showEmail, setShowEmail] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await fetch(`${getUrl('/auth/sessions')}?token=${encodeURIComponent(authState.token)}`);
            const data = await res.json();
            if (data.status === 'success') setSessions(data.sessions);
            else toast.error(data.message || 'Oturumlar alınamadı.');
        } catch {
            toast.error('Oturumlar alınamadı.');
        }
    }, [authState.token]);

    useEffect(() => { load(); }, [load]);

    const revoke = async (session) => {
        setBusy(true);
        const data = await post('/auth/sessions/revoke', { token: authState.token, session_id: session.id }).catch(() => ({}));
        setBusy(false);
        if (data.status === 'success') { toast.success('Cihazın oturumu kapatıldı.'); load(); }
        else toast.error(data.message || 'İşlem başarısız.');
    };

    const logoutOthers = async () => {
        setBusy(true);
        const data = await post('/auth/logout-others', { token: authState.token }).catch(() => ({}));
        setBusy(false);
        if (data.status === 'success') {
            toast.success(data.count ? `${data.count} cihazın oturumu kapatıldı.` : 'Başka açık oturum yoktu.');
            load();
        } else toast.error(data.message || 'İşlem başarısız.');
    };

    const others = sessions?.filter(s => !s.current) || [];

    const user = authState.user || {};
    const email = user.email || '';
    const maskedEmail = email.includes('@')
        ? `${'*'.repeat(Math.max(3, email.indexOf('@')))}${email.slice(email.indexOf('@'))}`
        : email;

    return (
        <div className="sz-set-narrow">
            <section className="sz-set-section">
                <h3 className="sz-set-label">Hesap</h3>
                <div className="sz-account-card">
                    <div className="sz-account-field">
                        <span>Kullanıcı Adı</span>
                        <strong>{user.username}<span className="sz-account-tag">#{user.discriminator || '0001'}</span></strong>
                    </div>
                    {email && (
                        <div className="sz-account-field">
                            <span>E-posta</span>
                            <strong>
                                {showEmail ? email : maskedEmail}
                                <button type="button" className="sz-link-btn" onClick={() => setShowEmail(v => !v)}>
                                    {showEmail ? 'Gizle' : 'Göster'}
                                </button>
                            </strong>
                        </div>
                    )}
                </div>
            </section>

            <ChangePasswordSection authState={authState} onChanged={load} />

            <TwoFactorSettings authState={authState} />

            <section className="sz-set-section">
                <h3 className="sz-set-label">Oturumlar</h3>
                <p className="sz-set-hint" style={{ marginTop: 0 }}>
                    Hesabının açık olduğu cihazlar. Bir oturum 30 gün kullanılmazsa kendiliğinden kapanır.
                    Tanımadığın bir cihaz görürsen oturumunu kapat ve şifreni değiştir.
                </p>

                {!sessions ? (
                    <div className="sz-set-hint">Yükleniyor…</div>
                ) : (
                    <div className="sz-session-list">
                        {sessions.map(s => {
                            const d = describeDevice(s.user_agent);
                            return (
                                <div key={s.id} className="sz-session">
                                    <span className="sz-session-icon" aria-hidden="true">{React.createElement(d.icon, { size: 20 })}</span>
                                    <div className="sz-session-info">
                                        <div className="sz-session-name">
                                            {d.name}{d.detail ? ` · ${d.detail}` : ''}
                                            {s.current && <span className="sz-session-current">BU CİHAZ</span>}
                                        </div>
                                        <div className="sz-session-meta">
                                            {s.ip ? `${s.ip} · ` : ''}Son kullanım: {relativeTime(s.last_used_at)} · Giriş: {new Date(s.created_at * 1000).toLocaleDateString('tr-TR')}
                                        </div>
                                    </div>
                                    {!s.current && (
                                        <button type="button" className="sz-btn is-outline-danger" disabled={busy} onClick={() => revoke(s)}>
                                            Çıkış yap
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                <button type="button" className={`sz-btn${others.length ? ' is-danger' : ''}`} style={{ marginTop: '12px' }} disabled={busy || others.length === 0} onClick={logoutOthers}>
                    Diğer tüm cihazlardan çık{others.length ? ` (${others.length})` : ''}
                </button>
            </section>

            <section className="sz-set-section sz-danger-zone">
                <h3 className="sz-set-label">Hesabı Sil</h3>
                <p className="sz-set-hint" style={{ marginTop: 0 }}>
                    Hesabın ve kişisel verilerin kalıcı olarak silinir: profilin, özel mesajların, arkadaşlıkların,
                    sunucu üyeliklerin ve oturumların. Bu işlem geri alınamaz.
                </p>
                <button type="button" className="sz-btn is-danger" onClick={() => setShowDelete(true)}>
                    Hesabımı sil…
                </button>
            </section>

            {/* Portal: the settings panel creates its own stacking context, so a dialog
                rendered inside it would sit under the panel's content */}
            {showDelete && createPortal(
                <DeleteAccountModal
                    authState={authState}
                    colors={colors}
                    onClose={() => setShowDelete(false)}
                    onDeleted={() => signOutLocally('Hesabın ve kişisel verilerin silindi.')}
                />,
                document.body
            )}
        </div>
    );
};

const MIN_PASSWORD = 8; // same rule as the server (utils.password_problem)

const ChangePasswordSection = ({ authState, onChanged }) => {
    const [open, setOpen] = useState(false);
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [repeat, setRepeat] = useState('');
    const [logoutOthers, setLogoutOthers] = useState(true);
    const [errors, setErrors] = useState({}); // { current, next, repeat, form }
    const [busy, setBusy] = useState(false);
    const currentRef = useRef(null);

    useEffect(() => { if (open) currentRef.current?.focus(); }, [open]);

    const close = () => {
        setOpen(false); setCurrent(''); setNext(''); setRepeat(''); setErrors({}); setLogoutOthers(true);
    };

    const submit = async (e) => {
        e.preventDefault();
        const errs = {};
        if (!current) errs.current = 'Mevcut şifreni gir.';
        if (next.length < MIN_PASSWORD) errs.next = `Yeni şifre en az ${MIN_PASSWORD} karakter olmalı.`;
        else if (new TextEncoder().encode(next).length > 72) errs.next = 'Şifre çok uzun (en fazla 72 bayt).';
        else if (next === current) errs.next = 'Yeni şifre eskisiyle aynı olamaz.';
        if (!errs.next && repeat !== next) errs.repeat = 'Şifreler eşleşmiyor.';
        setErrors(errs);
        if (Object.keys(errs).length) return;

        setBusy(true);
        const data = await post('/auth/change-password', {
            token: authState.token, current_password: current, new_password: next, logout_others: logoutOthers,
        }).catch(() => ({ message: 'Sunucuya ulaşılamadı.' }));
        setBusy(false);
        if (data.status === 'success') {
            toast.success(data.count ? `Şifren değiştirildi. ${data.count} cihazın oturumu kapatıldı.` : 'Şifren değiştirildi.');
            close();
            onChanged?.();
        } else if (data.code === 'wrong_password') {
            setErrors({ current: data.message });
        } else if (data.code === 'weak_password' || data.code === 'same_password') {
            setErrors({ next: data.message });
        } else {
            setErrors({ form: data.message || 'Şifre değiştirilemedi.' });
        }
    };

    const field = (id, label, value, setValue, autoComplete, error, ref) => (
        <div className="sz-pw-field">
            <label htmlFor={id} className="sz-set-label">{label}</label>
            <input
                id={id}
                ref={ref}
                type="password"
                className={`sz-input${error ? ' is-invalid' : ''}`}
                value={value}
                onChange={e => setValue(e.target.value)}
                autoComplete={autoComplete}
                aria-invalid={!!error}
                aria-describedby={error ? `${id}-err` : undefined}
            />
            {error && <p id={`${id}-err`} className="sz-set-error" role="alert">{error}</p>}
        </div>
    );

    return (
        <section className="sz-set-section">
            <h3 className="sz-set-label">Şifre</h3>
            {!open ? (
                <div className="sz-account-card sz-pw-closed">
                    <span className="sz-set-hint" style={{ margin: 0 }}>Şifreni değiştirmek için mevcut şifren gerekir.</span>
                    <button type="button" className="sz-btn is-primary" onClick={() => setOpen(true)}>Şifreyi Değiştir</button>
                </div>
            ) : (
                <form className="sz-account-card sz-pw-form" onSubmit={submit} noValidate>
                    {/* Lets password managers tie the new password to the right account */}
                    <input type="text" name="username" autoComplete="username" value={authState.user?.email || authState.user?.username || ''} readOnly hidden />
                    {field('pw-current', 'Mevcut Şifre', current, setCurrent, 'current-password', errors.current, currentRef)}
                    {field('pw-new', 'Yeni Şifre', next, setNext, 'new-password', errors.next)}
                    {!errors.next && <p className="sz-set-hint" style={{ marginTop: '-6px' }}>En az {MIN_PASSWORD} karakter.</p>}
                    {field('pw-repeat', 'Yeni Şifre (Tekrar)', repeat, setRepeat, 'new-password', errors.repeat)}
                    <label className="sz-pw-check">
                        <input type="checkbox" checked={logoutOthers} onChange={e => setLogoutOthers(e.target.checked)} />
                        <span>Diğer tüm cihazlardan çıkış yap <span className="sz-set-hint" style={{ display: 'block', margin: 0 }}>Bu cihaz açık kalır.</span></span>
                    </label>
                    {errors.form && <p className="sz-set-error" role="alert">{errors.form}</p>}
                    <div className="sz-pw-actions">
                        <button type="button" className="sz-link-btn" onClick={close}>Vazgeç</button>
                        <button type="submit" className="sz-btn is-primary" disabled={busy}>{busy ? 'Kaydediliyor…' : 'Şifreyi Değiştir'}</button>
                    </div>
                </form>
            )}
        </section>
    );
};

const DeleteAccountModal = ({ authState, colors, onClose, onDeleted }) => {
    const [password, setPassword] = useState('');
    const [deleteMessages, setDeleteMessages] = useState(false);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);

    const text = colors?.text || '#fff';
    const muted = colors?.textMuted || '#b9bbbe';

    const submit = async (e) => {
        e.preventDefault();
        if (!password) return;
        setBusy(true);
        setError(null);
        const data = await post('/auth/delete-account', { token: authState.token, password, delete_messages: deleteMessages })
            .catch(() => ({ message: 'Sunucuya ulaşılamadı.' }));
        setBusy(false);
        if (data.status === 'success') onDeleted();
        else setError(data.message || 'Hesap silinemedi.');
    };

    return (
        <Modal title="Hesabını sil" onClose={onClose} colors={colors} width="440px" zIndex={30000}>
            <form onSubmit={submit}>
                <p style={{ color: text, marginTop: 0 }}>
                    <strong>{authState.user?.display_name || authState.user?.username}</strong> hesabı kalıcı olarak silinecek.
                </p>
                <label style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', cursor: 'pointer', marginBottom: '14px' }}>
                    <input type="checkbox" checked={deleteMessages} onChange={e => setDeleteMessages(e.target.checked)} style={{ marginTop: '3px', accentColor: '#ED4245' }} />
                    <span>
                        <span style={{ color: text }}>Sunuculardaki mesajlarımı da sil</span>
                        <span style={{ display: 'block', fontSize: '12px', color: muted, marginTop: '2px' }}>
                            İşaretlemezsen mesajların sohbet akışı bozulmasın diye “Silinmiş Kullanıcı” adıyla kalır.
                        </span>
                    </span>
                </label>
                <label htmlFor="delete-account-password" style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: muted, marginBottom: '6px' }}>ONAY İÇİN ŞİFREN</label>
                <input
                    id="delete-account-password"
                    type="password"
                    autoFocus
                    autoComplete="current-password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(0,0,0,0.25)', color: text }}
                />
                {error && <div role="alert" style={{ color: '#ED4245', fontSize: '13px', marginTop: '10px' }}>{error}</div>}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '20px' }}>
                    <button type="button" onClick={onClose} style={{ padding: '8px 16px', background: 'transparent', color: text, border: 'none', cursor: 'pointer' }}>Vazgeç</button>
                    <button type="submit" disabled={busy || !password} style={{ padding: '8px 16px', background: '#ED4245', color: '#fff', border: 'none', borderRadius: '4px', cursor: busy ? 'wait' : 'pointer', opacity: busy || !password ? 0.6 : 1, fontWeight: 600 }}>
                        {busy ? 'Siliniyor…' : 'Hesabımı kalıcı olarak sil'}
                    </button>
                </div>
            </form>
        </Modal>
    );
};

export default AccountSettings;
