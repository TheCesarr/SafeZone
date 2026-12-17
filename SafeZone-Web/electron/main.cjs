const { app, BrowserWindow, desktopCapturer, session, ipcMain, Notification, shell, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { autoUpdater } = require('electron-updater');
const globalPtt = require('./globalPtt.cjs');

// ── Build Config ──────────────────────────────────────────────────────────────
let buildConfig = { type: 'client' };
try {
    buildConfig = require('./build_config.cjs');
    console.log(`[Electron] Build Type: ${buildConfig.type}`);
} catch (e) {
    console.error("[Electron] Could not load build_config.cjs, defaulting to client.", e);
}

// ── Server Config (dynamic — edit server-config.json, no rebuild needed) ─────
const SERVER_CONFIG_PATHS = [
    // Packaged app: next to the .exe / app resources
    path.join(process.resourcesPath || '', 'server-config.json'),
    // Development: same folder as main.cjs
    path.join(__dirname, 'server-config.json'),
];

let serverHost = '31.57.156.201';  // fallback if file is missing
let serverPort = 8000;
let useHttps = false;

for (const configPath of SERVER_CONFIG_PATHS) {
    try {
        if (fs.existsSync(configPath)) {
            const raw = fs.readFileSync(configPath, 'utf-8');
            const cfg = JSON.parse(raw);
            if (cfg.serverHost) serverHost = cfg.serverHost;
            if (cfg.serverPort) serverPort = cfg.serverPort;
            if (cfg.useHttps !== undefined) useHttps = cfg.useHttps;
            console.log(`[Electron] Server config loaded from: ${configPath}`);
            break;
        }
    } catch (e) {
        console.warn(`[Electron] Could not read ${configPath}:`, e.message);
    }
}

const SERVER_BASE = `${serverHost}:${serverPort}`;
const SERVER_HTTP = `${useHttps ? 'https' : 'http'}://${SERVER_BASE}`;
console.log(`[Electron] Using server: ${SERVER_HTTP} (useHttps=${useHttps})`);

// ── Chromium Flags ────────────────────────────────────────────────────────────
app.commandLine.appendSwitch('ignore-certificate-errors');
app.commandLine.appendSwitch('allow-insecure-localhost', 'true');
// Only needed for HTTP — HTTPS origins are already secure
if (!useHttps) {
    app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', SERVER_HTTP);
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.disableHardwareAcceleration();

// Forcefully accept all certificates (Critical for WSS connection)
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
    event.preventDefault();
    callback(true);
});

// ── AutoUpdater Handlers ──────────────────────────────────────────────────────
const log = require('electron-log');
autoUpdater.logger = log;
autoUpdater.logger.transports.file.level = 'info';

autoUpdater.channel = buildConfig.type === 'admin' ? 'admin' : 'latest';
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

autoUpdater.on('update-available', (info) => {
    console.log('[AutoUpdater] Update available:', info.version);
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send('update-available', info));
});
autoUpdater.on('update-downloaded', (info) => {
    console.log('[AutoUpdater] Update downloaded:', info.version);
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send('update-downloaded', info));
});
autoUpdater.on('download-progress', (progressObj) => {
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send('update-progress', progressObj));
});
autoUpdater.on('error', (err) => {
    console.error('[AutoUpdater] Error:', err);
});

ipcMain.handle('install-update', () => {
    autoUpdater.quitAndInstall();
});
ipcMain.handle('check-for-updates', () => {
    if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify();
});

// ── IPC Handlers ──────────────────────────────────────────────────────────────
ipcMain.handle('get-build-type', () => buildConfig.type);

// Global push-to-talk: works while a game or another app is in front
globalPtt.init((channel) => {
    BrowserWindow.getAllWindows().forEach(w => {
        if (!w.isDestroyed()) w.webContents.send(channel);
    });
});
ipcMain.handle('ptt-set-key', (event, domCode) => globalPtt.setKey(domCode));
ipcMain.handle('ptt-is-available', () => globalPtt.isAvailable());

// Expose server address to renderer (so api.js can use it without hardcoding)
ipcMain.handle('get-server-url', () => SERVER_BASE);
// Expose full config so renderer can pick the right protocol
ipcMain.handle('get-server-config', () => ({ host: serverHost, port: serverPort, useHttps }));

// Push Notifications (only when window isn't focused). The renderer plays its own
// sound (and respects the user's sound setting), so the OS notification is silent.
// Clicking it brings the window back and opens the channel / DM it came from.
const liveNotifications = new Set(); // keep a reference, or GC drops the click handler
ipcMain.on('notify', (event, { title, body, target }) => {
    const windows = BrowserWindow.getAllWindows();
    const isFocused = windows.some(w => w.isFocused());
    if (isFocused || !Notification.isSupported()) return;
    const n = new Notification({ title: String(title || '').slice(0, 200), body: String(body || '').slice(0, 300), silent: true });
    liveNotifications.add(n);
    n.on('close', () => liveNotifications.delete(n));
    n.on('click', () => {
        liveNotifications.delete(n);
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
        }
        if (target && !event.sender.isDestroyed()) event.sender.send('notification-click', target);
    });
    n.show();
});

// Screen Sources for picker UI
ipcMain.handle('get-sources', async () => {
    try {
        const sources = await desktopCapturer.getSources({
            types: ['screen', 'window'],
            thumbnailSize: { width: 320, height: 180 }
        });
        return sources.map(s => ({
            id: s.id,
            name: s.name,
            thumbnail: s.thumbnail.toDataURL()
        }));
    } catch (e) {
        console.error('[Electron] getSources error:', e);
        return [];
    }
});

// ── App protocol ──────────────────────────────────────────────────────────────
// The packaged app is served from app://safezone instead of file://: a real origin lets
// web security (same-origin policy, CORS) stay on, and file:// pages get extra rights
// to local files that the app never needs. The server allows this origin.
const APP_ORIGIN = 'app://safezone';
const DIST_DIR = path.join(__dirname, '../dist');
protocol.registerSchemesAsPrivileged([{
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

function registerAppProtocol() {
    protocol.handle('app', (request) => {
        const url = new URL(request.url);
        if (url.host !== 'safezone') return new Response('Not found', { status: 404 });
        if (url.pathname === '/__migrate') {
            return new Response('<!doctype html><title>SafeZone</title>', { headers: { 'content-type': 'text/html' } });
        }
        const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
        const file = path.normalize(path.join(DIST_DIR, rel));
        // Never serve anything outside dist/ (e.g. app://safezone/../../secret)
        if (file !== DIST_DIR && !file.startsWith(DIST_DIR + path.sep)) return new Response('Not found', { status: 404 });
        return net.fetch(pathToFileURL(file).toString());
    });
}

// Earlier versions ran from file://, so their localStorage (session, theme, key binds,
// folders...) belongs to that origin. Copy it once to app://safezone so nobody has to log
// in again or lose settings after updating. Keys already set on the new origin win.
async function migrateFileStorage() {
    const mark = path.join(app.getPath('userData'), 'storage-migrated-v1');
    if (fs.existsSync(mark)) return;
    const blank = path.join(app.getPath('userData'), 'storage-migrate.html');
    const hidden = { show: false, webPreferences: { contextIsolation: true, sandbox: true } };
    try {
        fs.writeFileSync(blank, '<!doctype html><title>SafeZone</title>');
        const reader = new BrowserWindow(hidden);
        await reader.loadFile(blank);
        const raw = await reader.webContents.executeJavaScript(
            'JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])))');
        reader.destroy();
        const entries = JSON.parse(raw || '{}');
        if (Object.keys(entries).length > 0) {
            const writer = new BrowserWindow(hidden);
            await writer.loadURL(`${APP_ORIGIN}/__migrate`);
            await writer.webContents.executeJavaScript(
                `(() => { const d = ${JSON.stringify(entries)}; for (const [k, v] of Object.entries(d)) { if (localStorage.getItem(k) === null) localStorage.setItem(k, v); } return true; })()`);
            writer.destroy();
        }
        fs.writeFileSync(mark, new Date().toISOString());
        console.log(`[Electron] Moved ${Object.keys(entries).length} saved settings to ${APP_ORIGIN}`);
    } catch (e) {
        console.warn('[Electron] Settings migration failed (will try again next start):', e.message);
    } finally {
        try { fs.unlinkSync(blank); } catch { /* already gone */ }
    }
}

// ── Window ────────────────────────────────────────────────────────────────────
async function createWindow() {
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,   // the page can't reach the preload's Electron objects
            sandbox: true,
            preload: path.join(__dirname, 'preload.cjs'),
            webSecurity: true         // same-origin policy and CORS stay on
        },
        title: `SafeZone ${buildConfig.type === 'admin' ? 'Admin' : 'Client'}`,
        backgroundColor: '#121212',
        show: false,
        autoHideMenuBar: true
    });

    const isPackaged = app.isPackaged;

    if (isPackaged) {
        await migrateFileStorage();
        win.loadURL(`${APP_ORIGIN}/index.html`);
        console.log('[Electron] Loaded production build');
    } else {
        const devUrl = 'http://localhost:5173';
        console.log(`[Electron] Loading Development URL: ${devUrl}`);
        win.loadURL(devUrl);
    }

    win.once('ready-to-show', () => {
        win.show();
        if (isPackaged) {
            autoUpdater.checkForUpdatesAndNotify();
        }
    });

    win.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
        console.error(`[Electron] Failed to load: ${errorDescription} (${errorCode})`);
        if (errorCode === -102 || errorCode === -118) {
            setTimeout(() => isPackaged ? win.loadURL(`${APP_ORIGIN}/index.html`) : win.loadURL('http://localhost:5173'), 1000);
        }
    });

    win.setMenuBarVisibility(false);

    // Links and window.open never open a new Electron window or replace the app:
    // http(s) goes to the system browser, anything else is dropped.
    const openOutside = (url) => {
        if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    };
    win.webContents.setWindowOpenHandler(({ url }) => {
        openOutside(url);
        return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
        // Reloads of the app itself are fine; leaving it is not
        const sameApp = isPackaged ? url.startsWith(`${APP_ORIGIN}/`) : url.startsWith('http://localhost:5173');
        if (!sameApp) {
            event.preventDefault();
            openOutside(url);
        }
    });

    win.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
        desktopCapturer.getSources({ types: ['screen', 'window'] }).then((sources) => {
            const sourceId = request.frame.url.split('chromeMediaSourceId=')[1];
            const selectedSource = sources.find(source => source.id === sourceId);
            callback({ video: selectedSource || sources[0], audio: 'loopback' });
        }).catch((err) => {
            console.error(err);
        });
    });
}

// ── Single Instance Lock & Startup ────────────────────────────────────────────
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', (event, commandLine, workingDirectory) => {
        // Someone tried to run a second instance, focus our window instead.
        const mainWindow = BrowserWindow.getAllWindows()[0];
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.whenReady().then(() => {
        registerAppProtocol();
        return createWindow();
    });
}

app.on('will-quit', () => {
    globalPtt.shutdown();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
