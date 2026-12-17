import React, { useState } from 'react';
import { useAuthContext } from './contexts/AuthContext';
import { useUIContext } from './contexts/UIContext';
import AppLayout from './AppLayout';
import { PRIVACY_URL, TERMS_URL } from './utils/links';

/**
 * AppRoot — decides what to render based on auth state:
 *   1. Login screen (not authenticated)
 *   2. Main app layout (authenticated)
 */
const AppRoot = () => {
    const {
        authState, authMode, setAuthMode, authError,
        handleLogin, handleRegister, handleResetPassword,
        twoFactorTicket, handleLogin2FA, cancelTwoFactor, resetNeeds2FA,
        recoveryOptions, resetCodeSent, setResetCodeSent, handleForgot, handleResetWithEmail,
    } = useAuthContext();
    const [resetMethodChoice, setResetMethodChoice] = useState('email');
    const resetMethod = recoveryOptions?.email ? resetMethodChoice : 'pin';

    const { colors } = useUIContext();

    const [authInput, setAuthInput] = useState({
        email: '', username: '', password: '', display_name: '', recovery_pin: '', totp_code: '', reset_code: ''
    });
    const [twoFactorCode, setTwoFactorCode] = useState('');

    const handleAuthSubmit = () => {
        if (authMode === 'login') handleLogin(authInput.email, authInput.password);
        else if (authMode === 'register') handleRegister(authInput.username, authInput.email, authInput.password, authInput.display_name, authInput.recovery_pin);
        else if (authMode === 'reset' && resetMethod === 'email') {
            if (!resetCodeSent) handleForgot(authInput.email);
            else handleResetWithEmail(authInput.email, authInput.reset_code.replace(/\D/g, ''), authInput.password, authInput.totp_code.trim() || undefined);
        }
        else if (authMode === 'reset') handleResetPassword(authInput.email, authInput.recovery_pin, authInput.password, authInput.totp_code.trim() || undefined);
    };

    const fieldStyle = { width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' };
    const labelStyle = { display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 };
    // Local background (no image from a third-party site on the login screen)
    const screenBackground = 'radial-gradient(900px 600px at 15% 10%, rgba(123,97,255,0.45), transparent 70%), '
        + 'radial-gradient(700px 500px at 90% 80%, rgba(69,227,255,0.18), transparent 70%), #0b0a12';

    // 1. Login screen
    if (!authState.token) {
        return (
            <div style={{ background: screenBackground, height: '100vh', width: '100vw', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: '"Inter", sans-serif' }}>
                <div style={{ width: '480px', padding: '32px', background: colors.card, borderRadius: '5px', zIndex: 1, boxShadow: '0 8px 32px rgba(0,0,0,0.4)' }}>
                    <h2 style={{ color: colors.text, marginBottom: '20px', textAlign: 'center', fontSize: '28px' }}>SafeZone</h2>
                    <h3 style={{ color: '#b9bbbe', marginBottom: '20px', textAlign: 'center', fontSize: '18px' }}>
                        {authMode === 'login' ? 'Giriş Yap' : authMode === 'register' ? 'Hesap Oluştur' : 'Şifre Sıfırla'}
                    </h3>

                    {authError && <div role="alert" style={{ color: '#ed4245', marginBottom: 15, padding: '10px', background: 'rgba(237,66,69,0.1)', borderRadius: '3px', border: '1px solid #ed4245' }}>{authError}</div>}

                    {twoFactorTicket ? (
                        <form onSubmit={e => { e.preventDefault(); if (twoFactorCode.trim()) handleLogin2FA(twoFactorCode.trim()); }}>
                            <p style={{ color: '#dcddde', fontSize: 14, lineHeight: 1.5, margin: '0 0 16px' }}>
                                Bu hesapta iki adımlı doğrulama açık. Doğrulama uygulamandaki 6 haneli kodu gir.
                                Telefonuna ulaşamıyorsan yedek kodlarından birini kullanabilirsin.
                            </p>
                            <label htmlFor="login-2fa" style={labelStyle}>DOĞRULAMA KODU</label>
                            <input
                                id="login-2fa"
                                autoFocus
                                inputMode="text"
                                autoComplete="one-time-code"
                                maxLength={9}
                                placeholder="123456 veya yedek kod"
                                value={twoFactorCode}
                                onChange={e => setTwoFactorCode(e.target.value)}
                                style={{ ...fieldStyle, fontSize: 20, letterSpacing: '0.2em', textAlign: 'center', boxSizing: 'border-box' }}
                            />
                            <button type="submit" disabled={!twoFactorCode.trim()} style={{ width: '100%', padding: 10, background: colors.accent, color: '#fff', border: 'none', borderRadius: 3, fontWeight: 'bold', cursor: 'pointer', marginTop: '16px', opacity: twoFactorCode.trim() ? 1 : 0.6 }}>
                                Doğrula
                            </button>
                            <div style={{ marginTop: 16, textAlign: 'center' }}>
                                <button type="button" onClick={() => { setTwoFactorCode(''); cancelTwoFactor(); }} style={{ background: 'none', border: 'none', color: colors.accent, cursor: 'pointer', fontSize: 14 }}>Girişe geri dön</button>
                            </div>
                        </form>
                    ) : (<>

                    {authMode === 'reset' && (
                        <>
                            {recoveryOptions?.email && (
                                <div role="tablist" aria-label="Sıfırlama yöntemi" style={{ display: 'flex', gap: 6, marginBottom: 16, padding: 4, background: '#202225', borderRadius: 6 }}>
                                    {[['email', 'E-posta ile'], ['pin', 'Kurtarma PIN\'i ile']].map(([key, label]) => (
                                        <button key={key} type="button" role="tab" aria-selected={resetMethod === key}
                                            onClick={() => { setResetMethodChoice(key); setResetCodeSent(false); }}
                                            style={{ flex: 1, padding: '7px 10px', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 600, fontSize: 13, background: resetMethod === key ? colors.accent : 'transparent', color: resetMethod === key ? '#fff' : '#b9bbbe' }}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>E-POSTA</label>
                                <input type="email" value={authInput.email} disabled={resetMethod === 'email' && resetCodeSent} onChange={e => setAuthInput({ ...authInput, email: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            {resetMethod === 'email' && !resetCodeSent && (
                                <p style={{ color: '#b9bbbe', fontSize: 13, margin: '0 0 6px' }}>Bu adrese 8 haneli bir sıfırlama kodu göndereceğiz.</p>
                            )}
                            {resetMethod === 'email' && resetCodeSent && (
                                <div style={{ marginBottom: 15 }}>
                                    <label htmlFor="reset-code" style={labelStyle}>E-POSTADAKİ KOD <span style={{ fontWeight: 'normal' }}>· <button type="button" onClick={() => setResetCodeSent(false)} style={{ background: 'none', border: 'none', padding: 0, color: colors.accent, cursor: 'pointer', font: 'inherit' }}>tekrar gönder</button></span></label>
                                    <input id="reset-code" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={9} placeholder="1234 5678" value={authInput.reset_code} onChange={e => setAuthInput({ ...authInput, reset_code: e.target.value })} style={{ ...fieldStyle, letterSpacing: '0.15em' }} />
                                </div>
                            )}
                            {resetMethod === 'pin' && (<>
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>KURTARMA PIN (4 Haneli)</label>
                                <input type="text" maxLength="4" value={authInput.recovery_pin} onChange={e => setAuthInput({ ...authInput, recovery_pin: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            </>)}
                            {(resetMethod === 'pin' || resetCodeSent) && (
                            <div style={{ marginBottom: 20 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>YENİ ŞİFRE <span style={{ fontWeight: 'normal', textTransform: 'none' }}>· en az 8 karakter</span></label>
                                <input type="password" value={authInput.password} onChange={e => setAuthInput({ ...authInput, password: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            )}
                            {resetNeeds2FA && (resetMethod === 'pin' || resetCodeSent) && (
                                <div style={{ marginBottom: 20 }}>
                                    <label htmlFor="reset-2fa" style={labelStyle}>DOĞRULAMA KODU <span style={{ fontWeight: 'normal' }}>· uygulamadaki kod ya da yedek kod</span></label>
                                    <input id="reset-2fa" autoFocus autoComplete="one-time-code" maxLength={9} value={authInput.totp_code} onChange={e => setAuthInput({ ...authInput, totp_code: e.target.value })} style={fieldStyle} />
                                </div>
                            )}
                        </>
                    )}

                    {authMode === 'login' && (
                        <>
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>E-POSTA</label>
                                <input type="email" value={authInput.email} onChange={e => setAuthInput({ ...authInput, email: e.target.value })} onKeyDown={e => e.key === 'Enter' && handleAuthSubmit()} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            <div style={{ marginBottom: 20 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>ŞİFRE</label>
                                <input type="password" value={authInput.password} onChange={e => setAuthInput({ ...authInput, password: e.target.value })} onKeyDown={e => e.key === 'Enter' && handleAuthSubmit()} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                        </>
                    )}

                    {authMode === 'register' && (
                        <>
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>E-POSTA (*)</label>
                                <input type="email" value={authInput.email} onChange={e => setAuthInput({ ...authInput, email: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>KULLANICI ADI (*) <span style={{ fontWeight: 'normal', textTransform: 'none' }}>· harf, rakam, _ (2-32)</span></label>
                                <input type="text" value={authInput.username} onChange={e => setAuthInput({ ...authInput, username: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>GÖRÜNEN İSİM</label>
                                <input type="text" value={authInput.display_name} onChange={e => setAuthInput({ ...authInput, display_name: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            <div style={{ marginBottom: 15 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>ŞİFRE (*) <span style={{ fontWeight: 'normal', textTransform: 'none' }}>· en az 8 karakter</span></label>
                                <input type="password" value={authInput.password} onChange={e => setAuthInput({ ...authInput, password: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                            <div style={{ marginBottom: 20 }}>
                                <label style={{ display: 'block', color: '#b9bbbe', fontSize: 12, fontWeight: 'bold', marginBottom: 5 }}>KURTARMA PIN (4 Haneli - Şifre Sıfırlama İçin)</label>
                                <input type="text" maxLength="4" value={authInput.recovery_pin} onChange={e => setAuthInput({ ...authInput, recovery_pin: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 3, border: '1px solid #202225', background: '#202225', color: '#fff' }} />
                            </div>
                        </>
                    )}

                    <button onClick={handleAuthSubmit} style={{ width: '100%', padding: 10, background: colors.accent, color: '#fff', border: 'none', borderRadius: 3, fontWeight: 'bold', cursor: 'pointer', marginTop: '10px' }}>
                        {authMode === 'login' ? 'Giriş Yap' : authMode === 'register' ? 'Kayıt Ol' : resetMethod === 'email' && !resetCodeSent ? 'Kod Gönder' : 'Şifreyi Sıfırla'}
                    </button>

                    {authMode === 'register' && (
                        <p style={{ margin: '12px 0 0', fontSize: 12, lineHeight: 1.5, color: '#b9bbbe' }}>
                            Kayıt olarak <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" style={{ color: colors.accent }}>Kullanım Koşulları</a>'nı
                            kabul etmiş olursun. Verilerinin nasıl işlendiğini <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" style={{ color: colors.accent }}>Gizlilik Politikası</a>'nda okuyabilirsin.
                        </p>
                    )}

                    <div style={{ marginTop: 20, fontSize: 14, color: '#72767d', textAlign: 'center' }}>
                        {authMode === 'login' ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                <span>Hesabın yok mu? <span onClick={() => setAuthMode('register')} style={{ color: colors.accent, cursor: 'pointer', fontWeight: 'bold' }}>Kaydol</span></span>
                                <span onClick={() => setAuthMode('reset')} style={{ fontSize: 12, color: colors.accent, cursor: 'pointer' }}>Şifremi Unuttum</span>
                            </div>
                        ) : authMode === 'register' ? (
                            <>Zaten hesabın var mı? <span onClick={() => setAuthMode('login')} style={{ color: colors.accent, cursor: 'pointer', fontWeight: 'bold' }}>Giriş Yap</span></>
                        ) : (
                            <>Hatırladın mı? <span onClick={() => setAuthMode('login')} style={{ color: colors.accent, cursor: 'pointer', fontWeight: 'bold' }}>Giriş Yap</span></>
                        )}
                    </div>
                    </>)}
                </div>
            </div>
        );
    }

    // 2. Main app
    return <AppLayout />;
};

export default AppRoot;
