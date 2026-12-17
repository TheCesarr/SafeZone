import { createContext, useContext, useState, useEffect } from 'react';
import { useAuth } from '../hooks/useAuth';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
    const auth = useAuth();

    // Build type (client vs admin)
    const [buildType, setBuildType] = useState('client');
    const [adminView, setAdminView] = useState(true);

    useEffect(() => {
        if (window.SAFEZONE_API) {
            window.SAFEZONE_API.getBuildType().then(t => setBuildType(t));
        }
    }, []);

    // Admin builds no longer auto-login with an embedded secret: sysadmins sign in
    // with their own account, and the server checks is_sysadmin on every admin call.

    const value = {
        ...auth,
        buildType,
        adminView,
        setAdminView,
    };

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuthContext = () => {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error('useAuthContext must be used inside <AuthProvider>');
    return ctx;
};

export default AuthContext;
