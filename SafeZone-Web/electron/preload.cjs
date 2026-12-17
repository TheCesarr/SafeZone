const { contextBridge, ipcRenderer } = require('electron');

// ── Event Buffer ──────────────────────────────────────────────────────────────
// Update events can fire before the React component mounts.
// We buffer them here and replay immediately when a listener registers.
const _updateBuffer = {};

function bufferAndListen(channel) {
    ipcRenderer.on(channel, (event, data) => {
        _updateBuffer[channel] = data; // Store latest event data
    });
}
bufferAndListen('update-available');
bufferAndListen('update-downloaded');
bufferAndListen('update-progress');

function onBuffered(channel, cb) {
    // Replay buffered event if it already arrived
    if (_updateBuffer[channel] !== undefined) {
        cb(_updateBuffer[channel]);
    }
    // Also listen for future events
    ipcRenderer.on(channel, (event, data) => cb(data));
}

// Expose API to renderer. With contextIsolation the page only ever sees these functions,
// never ipcRenderer or anything else from this (preload) world.
contextBridge.exposeInMainWorld('SAFEZONE_API', {
    getBuildType: () => ipcRenderer.invoke('get-build-type'),
    // Global push-to-talk (system-wide key hook in the main process).
    // setGlobalPttKey resolves to true when the key is watched globally.
    isGlobalPttAvailable: () => ipcRenderer.invoke('ptt-is-available'),
    setGlobalPttKey: (code) => ipcRenderer.invoke('ptt-set-key', code || null),
    onPttDown: (cb) => { const h = () => cb(); ipcRenderer.on('ptt-down', h); return () => ipcRenderer.removeListener('ptt-down', h); },
    onPttUp: (cb) => { const h = () => cb(); ipcRenderer.on('ptt-up', h); return () => ipcRenderer.removeListener('ptt-up', h); },
    notify: (title, body, target) => ipcRenderer.send('notify', { title, body, target }),
    // Called with { serverId, channelId } or { dm: username } when a notification is clicked
    onNotificationClick: (cb) => {
        const handler = (_e, target) => cb(target);
        ipcRenderer.on('notification-click', handler);
        return () => ipcRenderer.removeListener('notification-click', handler);
    },
    // Screen Share: get list of screens/windows with thumbnails
    getSources: () => ipcRenderer.invoke('get-sources'),
    // Dynamic server config — reads from server-config.json via main process (no rebuild needed)
    getServerUrl: () => ipcRenderer.invoke('get-server-url'),
    getServerConfig: () => ipcRenderer.invoke('get-server-config'),

    // AutoUpdater — buffered so events fired before React mounts are not lost
    onUpdateAvailable: (cb) => onBuffered('update-available', cb),
    onUpdateDownloaded: (cb) => onBuffered('update-downloaded', cb),
    onUpdateProgress: (cb) => onBuffered('update-progress', cb),
    installUpdate: () => ipcRenderer.invoke('install-update'),
    checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),

    // Tray / start with Windows: { closeToTray, openAtLogin, startMinimized, canAutoStart }
    getDesktopSettings: () => ipcRenderer.invoke('desktop-settings-get'),
    setDesktopSettings: (patch) => ipcRenderer.invoke('desktop-settings-set', patch),

    // safezone://davet/KOD links. cb gets { type: 'invite', code }; a link that arrived
    // before the page was ready is delivered first. Returns an unsubscribe function.
    onDeepLink: (cb) => {
        const handler = (_e, link) => { ipcRenderer.send('deep-link-done'); cb(link); };
        ipcRenderer.on('deep-link', handler);
        ipcRenderer.invoke('deep-link-take').then(link => { if (link) cb(link); }).catch(() => {});
        return () => ipcRenderer.removeListener('deep-link', handler);
    },
});
