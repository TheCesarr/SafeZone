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
            } else {
                setAuthError(data.message);
            }
        } catch (err) {
            setAuthError('Sunucu bağlantı hatası!');
            console.error(err);
        }
    }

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

    const handleResetPassword = async (email, pin, newPassword) => {
        setAuthError(null);
        try {
            const res = await fetch(getUrl('/auth/reset'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    email,
                    recovery_pin: pin,
                    new_password: newPassword
                })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setAuthError(null);
                toast.success(data.message);
                setAuthMode('login'); // Switch back to login
            } else {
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
        handleLogout,
        signOutLocally,
        updateUser
    };
}
