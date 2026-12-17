import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { ShieldCheck } from 'lucide-react';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';

const post = (path, body) => fetch(getUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
}).then(r => r.json());

/** QR code drawn locally as SVG (the secret never goes to a QR web service). */
const QrSvg = ({ text, size = 176 }) => {
    const path = useMemo(() => {
        try {
            const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
            let d = '';
            for (let y = 0; y < modules.size; y += 1) {
                for (let x = 0; x < modules.size; x += 1) {
                    if (modules.get(y, x)) d += `M${x + 2} ${y + 2}h1v1h-1z`;
                }
            }
            return { d, n: modules.size + 4 };
        } catch {
            return null;
        }
    }, [text]);
    if (!path) return null;
    return (
        <svg className="sz-2fa-qr" width={size} height={size} viewBox={`0 0 ${path.n} ${path.n}`} role="img" aria-label="Doğrulama uygulamasıyla taranacak QR kod" shapeRendering="crispEdges">
            <rect width={path.n} height={path.n} fill="#fff" />
            <path d={path.d} fill="#000" />
        </svg>
    );
};

const BackupCodes = ({ codes, onDone }) => {
    const copy = () => navigator.clipboard?.writeText(codes.join('\n'))
        .then(() => toast.success('Yedek kodlar kopyalandı.'))
        .catch(() => toast.error('Kopyalanamadı.'));
    return (
        <div className="sz-account-card sz-2fa-box">
            <strong>Yedek kodlarını sakla</strong>
            <p className="sz-set-hint" style={{ margin: '4px 0 12px' }}>
                Telefonunu kaybedersen bu kodlarla giriş yapabilirsin. Her kod bir kez kullanılır.
                Bu kodlar bir daha gösterilmeyecek: şifre yöneticine ya da güvenli bir yere kaydet.
            </p>
            <ol className="sz-2fa-codes">
                {codes.map(c => <li key={c}><code>{c}</code></li>)}
            </ol>
            <div className="sz-pw-actions">
                <button type="button" className="sz-btn" onClick={copy}>Kopyala</button>
                <button type="button" className="sz-btn is-primary" onClick={onDone}>Kaydettim</button>
            </div>
        </div>
    );
};

/** Settings → Hesap ve Güvenlik → İki Adımlı Doğrulama */
const TwoFactorSettings = ({ authState }) => {
    const token = authState.token;
    const [status, setStatus] = useState(null);      // { enabled, backup_codes_left }
    const [setup, setSetup] = useState(null);        // { secret, uri } while turning on
    const [mode, setMode] = useState(null);          // null | 'disable' | 'regen'
    const [code, setCode] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [newCodes, setNewCodes] = useState(null);  // backup codes to show once

    const load = useCallback(async () => {
        try {
            const res = await fetch(`${getUrl('/auth/2fa/status')}?token=${encodeURIComponent(token)}`);
            const data = await res.json();
            if (data.status === 'success') setStatus(data);
        } catch { /* section stays in its loading state */ }
    }, [token]);

    useEffect(() => { load(); }, [load]);

    const reset = () => { setSetup(null); setMode(null); setCode(''); setPassword(''); setError(''); };

    const start = async () => {
        setBusy(true); setError('');
        const data = await post('/auth/2fa/setup', { token }).catch(() => ({ message: 'Sunucuya ulaşılamadı.' }));
        setBusy(false);
        if (data.status === 'success') setSetup({ secret: data.secret, uri: data.uri });
        else toast.error(data.message || 'Kurulum başlatılamadı.');
    };

    const enable = async (e) => {
        e.preventDefault();
        if (!code.trim()) return setError('Uygulamadaki 6 haneli kodu gir.');
        setBusy(true); setError('');
        const data = await post('/auth/2fa/enable', { token, code: code.trim() }).catch(() => ({ message: 'Sunucuya ulaşılamadı.' }));
        setBusy(false);
        if (data.status === 'success') {
            reset();
            setNewCodes(data.backup_codes);
            toast.success('İki adımlı doğrulama açıldı.');
            load();
        } else setError(data.message || 'Kod doğrulanamadı.');
    };

    const disable = async (e) => {
        e.preventDefault();
        if (!password || !code.trim()) return setError('Şifreni ve doğrulama kodunu gir.');
        setBusy(true); setError('');
        const data = await post('/auth/2fa/disable', { token, password, code: code.trim() }).catch(() => ({ message: 'Sunucuya ulaşılamadı.' }));
        setBusy(false);
        if (data.status === 'success') { reset(); toast.success('İki adımlı doğrulama kapatıldı.'); load(); }
        else setError(data.message || 'Kapatılamadı.');
    };

    const regenerate = async (e) => {
        e.preventDefault();
        if (!code.trim()) return setError('Uygulamadaki kodu gir.');
        setBusy(true); setError('');
        const data = await post('/auth/2fa/backup-codes', { token, code: code.trim() }).catch(() => ({ message: 'Sunucuya ulaşılamadı.' }));
        setBusy(false);
        if (data.status === 'success') { reset(); setNewCodes(data.backup_codes); load(); }
        else setError(data.message || 'Yeni kodlar oluşturulamadı.');
    };

    const codeField = (label = 'Doğrulama Kodu') => (
        <div className="sz-pw-field">
            <label htmlFor="twofa-code" className="sz-set-label">{label}</label>
            <input
                id="twofa-code"
                className={`sz-input${error ? ' is-invalid' : ''}`}
                autoComplete="one-time-code"
                inputMode="text"
                maxLength={9}
                value={code}
                onChange={e => setCode(e.target.value)}
                placeholder="123456"
                autoFocus={mode !== 'disable'}
            />
        </div>
    );

    return (
        <section className="sz-set-section">
            <h3 className="sz-set-label">İki Adımlı Doğrulama</h3>

            {newCodes ? (
                <BackupCodes codes={newCodes} onDone={() => setNewCodes(null)} />
            ) : status === null ? (
                <div className="sz-set-hint">Yükleniyor…</div>
            ) : setup ? (
                <form className="sz-account-card sz-2fa-box" onSubmit={enable} noValidate>
                    <ol className="sz-2fa-steps">
                        <li>Telefonuna bir doğrulama uygulaması kur (Google Authenticator, Microsoft Authenticator, Aegis, 2FAS…).</li>
                        <li>Uygulamada yeni hesap ekle ve bu QR kodu tarat.</li>
                        <li>Uygulamanın gösterdiği 6 haneli kodu aşağıya yaz.</li>
                    </ol>
                    <div className="sz-2fa-setup">
                        <QrSvg text={setup.uri} />
                        <div className="sz-2fa-secret">
                            <span className="sz-set-hint" style={{ margin: 0 }}>Tarayamıyor musun? Bu anahtarı elle gir:</span>
                            <code>{setup.secret.match(/.{1,4}/g).join(' ')}</code>
                            <button type="button" className="sz-link-btn" onClick={() => navigator.clipboard?.writeText(setup.secret).then(() => toast.success('Anahtar kopyalandı.'))}>Anahtarı kopyala</button>
                        </div>
                    </div>
                    {codeField()}
                    {error && <p className="sz-set-error" role="alert">{error}</p>}
                    <div className="sz-pw-actions">
                        <button type="button" className="sz-link-btn" onClick={reset}>Vazgeç</button>
                        <button type="submit" className="sz-btn is-primary" disabled={busy}>{busy ? 'Doğrulanıyor…' : 'Etkinleştir'}</button>
                    </div>
                </form>
            ) : !status.enabled ? (
                <div className="sz-account-card sz-pw-closed">
                    <span className="sz-set-hint" style={{ margin: 0 }}>
                        Girişte şifrene ek olarak telefonundaki doğrulama uygulamasının ürettiği kodu ister.
                        Şifren ele geçse bile hesabın güvende kalır.
                    </span>
                    <button type="button" className="sz-btn is-primary" onClick={start} disabled={busy}>Aç</button>
                </div>
            ) : mode ? (
                <form className="sz-account-card sz-2fa-box" onSubmit={mode === 'disable' ? disable : regenerate} noValidate>
                    <strong>{mode === 'disable' ? 'İki adımlı doğrulamayı kapat' : 'Yeni yedek kodlar oluştur'}</strong>
                    <p className="sz-set-hint" style={{ margin: '4px 0 10px' }}>
                        {mode === 'disable'
                            ? 'Kapatırsan girişte yalnızca şifren sorulur.'
                            : 'Eski yedek kodların çalışmayı bırakır.'}
                    </p>
                    {mode === 'disable' && (
                        <div className="sz-pw-field">
                            <label htmlFor="twofa-password" className="sz-set-label">Şifre</label>
                            <input id="twofa-password" type="password" className="sz-input" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} autoFocus />
                        </div>
                    )}
                    {codeField(mode === 'disable' ? 'Doğrulama Kodu veya Yedek Kod' : 'Doğrulama Kodu')}
                    {error && <p className="sz-set-error" role="alert">{error}</p>}
                    <div className="sz-pw-actions">
                        <button type="button" className="sz-link-btn" onClick={reset}>Vazgeç</button>
                        <button type="submit" className={`sz-btn ${mode === 'disable' ? 'is-danger' : 'is-primary'}`} disabled={busy}>
                            {busy ? 'Bekle…' : mode === 'disable' ? 'Kapat' : 'Oluştur'}
                        </button>
                    </div>
                </form>
            ) : (
                <div className="sz-account-card sz-2fa-on">
                    <div className="sz-2fa-on-head">
                        <ShieldCheck size={22} aria-hidden="true" />
                        <div>
                            <strong>Açık</strong>
                            <span className="sz-set-hint" style={{ display: 'block', margin: 0 }}>
                                Kalan yedek kod: {status.backup_codes_left}
                                {status.backup_codes_left <= 3 ? ' · Yakında yenilerini oluştur.' : ''}
                            </span>
                        </div>
                    </div>
                    <div className="sz-pw-actions">
                        <button type="button" className="sz-btn" onClick={() => setMode('regen')}>Yeni Yedek Kodlar</button>
                        <button type="button" className="sz-btn is-outline-danger" onClick={() => setMode('disable')}>Kapat</button>
                    </div>
                </div>
            )}
        </section>
    );
};

export default TwoFactorSettings;
