import { createContext, useContext, useState, useEffect, useMemo } from 'react';
import { useToast } from '../hooks/useToast';
import { useUnread } from '../hooks/useUnread';
import { useAuthContext } from './AuthContext';
import { useKeybinds } from '../hooks/useKeybinds';
import { getTheme, DEFAULT_PALETTE } from '../utils/themes';

const AUDIO_KEY = 'safezone_audio';

const UIContext = createContext(null);

export const UIProvider = ({ children }) => {
    // Toast
    const { toasts, showToast, removeToast } = useToast();

    // Unread tracking (starting state comes from the server once logged in)
    const { authState } = useAuthContext();
    const unread = useUnread(authState?.token);

    // Keybinds
    const { keybinds, setKeybind, clearKeybind, isPTTMode, setIsPTTMode, getFriendlyName } = useKeybinds();

    // Theme
    const [theme, setTheme] = useState(() => {
        const saved = localStorage.getItem('safezone_theme');
        if (saved) {
            try {
                const t = JSON.parse(saved);
                // v2: the new neutral palette became the default. Move everyone to it once
                // (the old palettes stay selectable under Ayarlar > Görünüm).
                if (!t.v) return { palette: DEFAULT_PALETTE, mode: t.mode || 'dark', v: 2 };
                return t;
            } catch { /* corrupt value: fall through to the default */ }
        }
        return { palette: DEFAULT_PALETTE, mode: 'dark', v: 2 };
    });

    const colors = useMemo(() => getTheme(theme.palette, theme.mode), [theme]);

    // Remember the choice (it used to be lost on every restart)
    useEffect(() => {
        localStorage.setItem('safezone_theme', JSON.stringify({ ...theme, v: 2 }));
    }, [theme]);

    // Theme colours as CSS variables, so index.css classes follow the theme too
    useEffect(() => {
        const root = document.documentElement.style;
        for (const key of ['rail', 'sidebar', 'panel', 'background', 'card', 'cardHover', 'active', 'input',
            'accent', 'accentHover', 'text', 'textSecondary', 'textMuted', 'border', 'divider', 'success', 'error', 'warning']) {
            root.setProperty(`--sz-${key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`, colors[key]);
        }
        // Floating surfaces (menus, tooltips, popovers) sit darkest in dark mode, white in light mode
        root.setProperty('--sz-floating', colors.mode === 'dark' ? '#111214' : '#ffffff');
        document.documentElement.style.colorScheme = colors.mode;
        document.body.style.backgroundColor = colors.background;
        document.body.style.color = colors.text;
    }, [colors]);

    // Command Palette
    const [showCommandPalette, setShowCommandPalette] = useState(false);

    useEffect(() => {
        const handler = (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
                e.preventDefault();
                setShowCommandPalette(p => !p);
            }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, []);

    // Audio Devices
    const [inputDevices, setInputDevices] = useState([]);
    const [outputDevices, setOutputDevices] = useState([]);
    // Device choice and audio processing are kept per device (they used to reset on every start)
    const savedAudio = useState(() => {
        try { return JSON.parse(localStorage.getItem(AUDIO_KEY)) || {}; } catch { return {}; }
    })[0];
    const [selectedInputId, setSelectedInputId] = useState(savedAudio.inputId || 'default');
    const [selectedOutputId, setSelectedOutputId] = useState(savedAudio.outputId || 'default');
    const [audioSettings, setAudioSettings] = useState({
        noiseSuppression: savedAudio.noiseSuppression ?? true,
        echoCancellation: savedAudio.echoCancellation ?? true,
        autoGainControl: savedAudio.autoGainControl ?? true,
    });
    useEffect(() => {
        try {
            localStorage.setItem(AUDIO_KEY, JSON.stringify({ ...audioSettings, inputId: selectedInputId, outputId: selectedOutputId }));
        } catch { /* storage full or blocked: keep working with the in-memory values */ }
    }, [audioSettings, selectedInputId, selectedOutputId]);

    useEffect(() => {
        const getDevices = async () => {
            try {
                const devices = await navigator.mediaDevices.enumerateDevices();
                const inputs = devices.filter(d => d.kind === 'audioinput');
                const outputs = devices.filter(d => d.kind === 'audiooutput');
                setInputDevices(inputs);
                setOutputDevices(outputs);
                // A saved device that is no longer there falls back to the default (or the first one)
                const pick = (list) => (cur) => {
                    if (list.length === 0 || list.some(d => d.deviceId === cur)) return cur;
                    return list.some(d => d.deviceId === 'default') ? 'default' : list[0].deviceId;
                };
                setSelectedInputId(pick(inputs));
                setSelectedOutputId(pick(outputs));
            } catch (e) { console.error('Device enumeration error:', e); }
        };
        getDevices();
        navigator.mediaDevices.addEventListener('devicechange', getDevices);
        return () => navigator.mediaDevices.removeEventListener('devicechange', getDevices);
    }, []);

    const value = {
        // Toast
        toasts, showToast, removeToast,
        // Unread
        unread,
        // Keybinds
        keybinds, setKeybind, clearKeybind, isPTTMode, setIsPTTMode, getFriendlyName,
        // Theme
        theme, setTheme, colors,
        // Command Palette
        showCommandPalette, setShowCommandPalette,
        // Devices
        inputDevices, outputDevices,
        selectedInputId, setSelectedInputId,
        selectedOutputId, setSelectedOutputId,
        audioSettings, setAudioSettings,
    };

    return <UIContext.Provider value={value}>{children}</UIContext.Provider>;
};

export const useUIContext = () => {
    const ctx = useContext(UIContext);
    if (!ctx) throw new Error('useUIContext must be used inside <UIProvider>');
    return ctx;
};

export default UIContext;
