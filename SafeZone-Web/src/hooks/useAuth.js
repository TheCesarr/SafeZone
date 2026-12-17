import { useState, useEffect } from 'react';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';

export const useAuth = () => {
    // State — initialize SYNCHRONOUSLY from localStorage to avoid login flash
    const storedToken = localStorage.getItem('safezone_token');
    const [authState, setAuthState] = useState({ token: storedToken, user: null });
    const [authMode, setAuthMode] = useState('login'); // login | register | reset
    // e.g. "this session was ended from another device", set right before the reload
    const [authError, setAuthError] = useState(() => {
        const reason = sessionStorage.getItem('safezone_signout_reason');
        sessionStorage.removeItem('safezone_signout_reason');
        return reason;
    });
    const [isLoading, setIsLoading] = useState(true); // Show loading spinner while verifying

    // Verify stored token on mount (background — UI already knows a token exists)
    useEffect(() => {
        const checkToken = async () => {
            const storedToken = localStorage.getItem('safezone_token');
            if (storedToken) {
                try {
                    const res = await fetch(getUrl('/auth/verify', 'http'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ token: storedToken })
                    });
                    const data = await res.json();
                    if (data.status === 'success') {
                        setAuthState({
                            token: storedToken,
                            user: {
                                id: data.id,
                                username: data.username,
                                display_name: data.display_name,
                                discriminator: data.discriminator,
                                email: data.email,
                                is_sysadmin: data.is_sysadmin,
                                avatar_url: data.avatar_url || null,
                                avatar_color: data.avatar_color || '#7B61FF',
                                // what the user picked (online/idle/dnd/invisible), shown in the footer
                                status: data.preferred_status || data.user_status || 'online',
                                custom_status: data.custom_status || ''
                            }
                        });
                    } else {
                        // Token explicitly rejected by server — clear it and show login screen
                        localStorage.removeItem('safezone_token');
                        setAuthState({ token: null, user: null });
                    }
                } catch (e) {
                    // Network error (server temporarily unreachable) — keep the token, 
                    // log user in with stored token so they don't lose their session
                    console.warn("Verify network error — keeping stored token:", e.message);
                    // Keep authState.token as-is (already set from storedToken above)
                    // User will get proper user info once WebSocket connects
                }
            }
            setIsLoading(false); // Always called, regardless of success/error
        }
        checkToken();
    }, []);


    // Two-factor login: after a correct password the server hands out a short-lived ticket
    // and the login screen asks for the authenticator (or backup) code.
    const [twoFactorTicket, setTwoFactorTicket] = useState(null);
    // Password reset on an account with 2FA also needs a code
    const [resetNeeds2FA, setResetNeeds2FA] = useState(false);

    const applyLogin = (data) => {
        localStorage.setItem('safezone_token', data.token);
        setAuthState({
            token: data.token,
            user: {
                id: data.id,
                username: data.username,
                display_name: data.display_name,
                discriminator: data.discriminator,
                email: data.email,
                is_sysadmin: data.is_sysadmin,
                avatar_url: data.avatar_url || null,
                avatar_color: data.avatar_color || '#7B61FF',
                // what the user picked (online/idle/dnd/invisible), shown in the footer
                status: data.preferred_status || data.user_status || 'online',
                custom_status: data.custom_status || ''
            }
        });
    };

    const handleLogin = async (email, password) => {
        setAuthError(null);
        try {
            const res = await fetch(getUrl('/auth/login', 'http'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
            });
            const data = await res.json();
            if (data.status === 'success') {
                applyLogin(data);
            } else if (data.status === '2fa_required' && data.ticket) {
                setTwoFactorTicket(data.ticket);
            } else {
                setAuthError(data.message);
            }
        } catch (err) {
            setAuthError('Sunucu bağlantı hatası!');
            console.error(err);
        }
    }

    const handleLogin2FA = async (code) => {
        if (!twoFactorTicket) return;
        setAuthError(null);
        try {
            const res = await fetch(getUrl('/auth/login/2fa', 'http'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ticket: twoFactorTicket, code })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setTwoFactorTicket(null);
                applyLogin(data);
            } else {
                if (data.code === '2fa_expired') setTwoFactorTicket(null);
                setAuthError(data.message || 'Doğrulama başarısız.');
            }
        } catch (err) {
            setAuthError('Sunucu bağlantı hatası!');
            console.error(err);
        }
    }

    const cancelTwoFactor = () => { setTwoFactorTicket(null); setAuthError(null); };

    const handleRegister = async (username, email, password, displayName, pin) => {
        setAuthError(null);
        try {
            const res = await fetch(getUrl('/auth/register'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username,
                    email,
                    password,
                    display_name: displayName,
                    recovery_pin: pin
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                localStorage.setItem('safezone_token', data.token);
                setAuthState({
                    token: data.token,
                    user: {
                        id: data.id,
                        username: data.username,
                        display_name: data.display_name,
                        discriminator: data.discriminator,
                        email: data.email,
                        is_sysadmin: false // Default false
                    }
                });
            } else {
                setAuthError(data.message);
            }
        } catch (err) {
            setAuthError('Kayıt hatası!');
            console.error(err);
        }
    }

    // Reset by e-mailed code: offered only when the server has e-mail set up
    const [recoveryOptions, setRecoveryOptions] = useState({ email: false });
    const [resetCodeSent, setResetCodeSent] = useState(false);
    useEffect(() => {
        if (authMode !== 'reset') return;
        fetch(getUrl('/auth/recovery-options'))
            .then(r => r.json())
            .then(d => { if (d.status === 'success') setRecoveryOptions({ email: !!d.email }); })
            .catch(() => {});
    }, [authMode]);

    const handleForgot = async (email) => {
        setAuthError(null);
        if (!email.trim()) { setAuthError('E-posta adresini yaz.'); return; }
        try {
            const res = await fetch(getUrl('/auth/forgot'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: email.trim() })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setResetCodeSent(true);
                toast.success(data.message);
            } else {
                setAuthError(data.message);
            }
        } catch (err) {
            setAuthError('Sunucu bağlantı hatası!');
            console.error(err);
        }
    }

    const handleResetWithEmail = async (email, code, newPassword, totpCode) => {
        setAuthError(null);
        try {
            const res = await fetch(getUrl('/auth/reset-email'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: email.trim(), code, new_password: newPassword, ...(totpCode ? { totp_code: totpCode } : {}) })
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success(data.message);
                setResetCodeSent(false);
                setResetNeeds2FA(false);
                setAuthMode('login');
            } else {
                if (data.code === '2fa_required') setResetNeeds2FA(true);
                setAuthError(data.message);
            }
        } catch (err) {
            setAuthError('Sıfırlama hatası!');
            console.error(err);
        }
    }

    const handleResetPassword = async (email, pin, newPassword, totpCode) => {
        setAuthError(null);
        try {
            const res = await fetch(getUrl('/auth/reset'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    email,
                    recovery_pin: pin,
                    new_password: newPassword,
                    ...(totpCode ? { totp_code: totpCode } : {})
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setAuthError(null);
                toast.success(data.message);
                setResetNeeds2FA(false);
                setAuthMode('login'); // Switch back to login
            } else {
                if (data.code === '2fa_required') setResetNeeds2FA(true);
                setAuthError(data.message);
            }
        } catch (err) {
            setAuthError('Sıfırlama hatası!');
            console.error(err);
        }
    }

    // Forget the token on this device and restart. `reason` is shown on the login screen.
    const signOutLocally = (reason) => {
        localStorage.removeItem('safezone_token');
        if (reason) sessionStorage.setItem('safezone_signout_reason', reason);
        setAuthState({ token: null, user: null });
        window.location.reload(); // Cleanest restart
    };

    const handleLogout = async () => {
        // End the session on the server too, so the token stops working everywhere
        const token = localStorage.getItem('safezone_token');
        if (token) {
            try {
                await fetch(getUrl('/auth/logout', 'http'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token }),
                    keepalive: true,
                });
            } catch { /* offline: the session will still expire on its own */ }
        }
        signOutLocally();
    }

    // Merge partial user fields into authState without reload
    // Used by SettingsPanel after avatar/profile changes
    const updateUser = (fields) => {
        setAuthState(prev => ({
            ...prev,
            user: { ...prev.user, ...fields }
        }));
    };

    return {
        authState,
        authMode, setAuthMode,
        authError, setAuthError,
        isLoading,
        handleLogin,
        handleRegister,
        handleResetPassword,
        twoFactorTicket, handleLogin2FA, cancelTwoFactor,
        resetNeeds2FA,
        recoveryOptions, resetCodeSent, setResetCodeSent, handleForgot, handleResetWithEmail,
        handleLogout,
        signOutLocally,
        updateUser
    };
}
