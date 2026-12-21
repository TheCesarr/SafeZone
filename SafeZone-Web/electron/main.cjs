const { app, BrowserWindow, desktopCapturer, session, ipcMain, Notification, shell, protocol, net, Tray, Menu, nativeImage, dialog } = require('electron');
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

// ── Server Config ────────────────────────────────────────────────────────────
// electron/server-config.json is the ONE place the server address lives (it is copied
// next to the .exe by electron-builder). Moving to a new server or a domain:
//   { "serverHost": "api.example.com", "serverPort": 443, "useHttps": true }
const SERVER_CONFIG_PATHS = [
    // Packaged app: next to the .exe / app resources
    path.join(process.resourcesPath || '', 'server-config.json'),
    // Development: same folder as main.cjs
    path.join(__dirname, 'server-config.json'),
];

let serverHost = null;
let serverPort = null;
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

if (!serverHost) {
    if (app.isPackaged) {
        // No silent fallback: a token must never go to a server the build didn't name
        dialog.showErrorBox('SafeZone', 'Sunucu ayarı (server-config.json) bulunamadı. Lütfen SafeZone\'u yeniden kur.');
        app.exit(1);
    }
    serverHost = '127.0.0.1'; // development without a config file: a local API
}
if (!serverPort) serverPort = useHttps ? 443 : 8000;

const SERVER_BASE = `${serverHost}:${serverPort}`;
const SERVER_HTTP = `${useHttps ? 'https' : 'http'}://${SERVER_BASE}`;
console.log(`[Electron] Using server: ${SERVER_HTTP} (useHttps=${useHttps})`);

// ── Chromium Flags ────────────────────────────────────────────────────────────
// Certificates are checked normally: with HTTPS the server needs a real certificate
// (install_safezone.sh gets one from Let's Encrypt). Accepting any certificate would let
// anyone on the network pose as the server and read tokens and messages.
// Only development may use a self-signed certificate on localhost.
if (!app.isPackaged) app.commandLine.appendSwitch('allow-insecure-localhost', 'true');
// Only needed for HTTP — HTTPS origins are already secure
if (!useHttps) {
    app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', SERVER_HTTP);
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.disableHardwareAcceleration();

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

// A failed check (offline, GitHub down) is logged by the 'error' handler above; don't let it
// surface as an unhandled promise rejection.
function checkForUpdates() {
    autoUpdater.checkForUpdatesAndNotify().catch(() => {});
}

ipcMain.handle('install-update', () => {
    autoUpdater.quitAndInstall();
});
ipcMain.handle('check-for-updates', () => {
    if (app.isPackaged) checkForUpdates();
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

// ── Desktop settings (tray, start with Windows) ───────────────────────────────
// Kept in userData so they survive updates. closeToTray: the ✕ button hides the window
// to the tray instead of quitting, so a voice call keeps going.
const DESKTOP_SETTINGS_FILE = path.join(app.getPath('userData'), 'desktop-settings.json');
const DESKTOP_DEFAULTS = { closeToTray: true, openAtLogin: false, startMinimized: true, errorReports: true };
let desktopSettings = { ...DESKTOP_DEFAULTS };
try {
    desktopSettings = { ...DESKTOP_DEFAULTS, ...JSON.parse(fs.readFileSync(DESKTOP_SETTINGS_FILE, 'utf-8')) };
} catch { /* first run */ }

// Start-with-Windows only makes sense for the installed app (in dev it would register electron.exe)
const canAutoStart = app.isPackaged && process.platform === 'win32';
function applyLoginItem() {
    if (!canAutoStart) return;
    app.setLoginItemSettings({
        openAtLogin: !!desktopSettings.openAtLogin,
        args: desktopSettings.startMinimized ? ['--hidden'] : [],
    });
}
ipcMain.handle('desktop-settings-get', () => ({ ...desktopSettings, canAutoStart }));
ipcMain.handle('desktop-settings-set', (event, patch) => {
    const next = { ...desktopSettings };
    for (const key of Object.keys(DESKTOP_DEFAULTS)) {
        if (patch && typeof patch[key] === 'boolean') next[key] = patch[key];
    }
    desktopSettings = next;
    try { fs.writeFileSync(DESKTOP_SETTINGS_FILE, JSON.stringify(desktopSettings, null, 2)); } catch (e) { console.warn('[Electron] Could not save desktop settings:', e.message); }
    applyLoginItem();
    return { ...desktopSettings, canAutoStart };
});

// ── Crash reports ─────────────────────────────────────────────────────────────
// The renderer reports UI errors itself (src/utils/errorReport.js). Here: errors in this
// process and crashed renderer / helper processes, which no page is left to report.
// Same endpoint, same rules: only what broke, the version and the OS, and only when
// "Hata raporlarını gönder" (Settings > About) is on.
const sentCrashes = new Set();
function reportCrash(kind, message, stack = '') {
    try {
        if (!desktopSettings.errorReports || sentCrashes.size >= 10) return;
        const key = `${kind}|${message}`;
        if (sentCrashes.has(key)) return;
        sentCrashes.add(key);
        net.fetch(`${SERVER_HTTP}/diagnostics/error`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                kind, message: String(message).slice(0, 1000), stack: String(stack || '').slice(0, 8000),
                version: app.getVersion(), platform: `${process.platform} ${process.getSystemVersion?.() || ''}`.trim(),
            }),
        }).catch(() => {});
    } catch { /* never let reporting crash the app */ }
}
process.on('uncaughtException', (err) => {
    console.error('[Electron] Uncaught exception:', err);
    if (app.isReady()) reportCrash('ana-surec', err?.message || String(err), err?.stack);
});
process.on('unhandledRejection', (reason) => {
    console.error('[Electron] Unhandled rejection:', reason);
    if (app.isReady()) reportCrash('ana-surec', reason?.message || String(reason), reason?.stack);
});
app.on('render-process-gone', (event, webContents, details) => {
    if (details.reason === 'clean-exit') return;
    reportCrash('pencere-coktu', `Pencere işlemi kapandı: ${details.reason} (çıkış kodu ${details.exitCode})`);
});
app.on('child-process-gone', (event, details) => {
    if (details.reason === 'clean-exit' || details.reason === 'killed') return;
    reportCrash('alt-surec-coktu', `${details.type}${details.name ? ` (${details.name})` : ''} işlemi kapandı: ${details.reason} (çıkış kodu ${details.exitCode})`);
});

// ── Deep links: safezone://davet/KOD ──────────────────────────────────────────
// The website's invite page opens these. The app only pre-fills the join dialog; the
// user still clicks "Katıl", so a link on some page can't make anyone join a server.
// Only the regular client registers the scheme (the Admin build would fight over it).
const { DEEP_LINK_SCHEME, parseDeepLink, deepLinkFromArgs } = require('./deeplink.cjs');
let pendingDeepLink = null;

function deliverDeepLink(link) {
    if (!link) return;
    pendingDeepLink = link;
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
        showWindow(win);
        win.webContents.send('deep-link', link);
    }
}
// The page asks once it is ready (the link may have arrived before it loaded)
ipcMain.handle('deep-link-take', () => { const l = pendingDeepLink; pendingDeepLink = null; return l; });
ipcMain.on('deep-link-done', () => { pendingDeepLink = null; });

if (buildConfig.type !== 'admin') {
    if (process.defaultApp) {
        // Dev: `electron .` needs the script path so Windows can relaunch it
        if (process.argv.length >= 2) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
    } else {
        app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
    }
}
app.on('open-url', (event, url) => { event.preventDefault(); deliverDeepLink(parseDeepLink(url)); }); // macOS
pendingDeepLink = deepLinkFromArgs(process.argv);

// ── Tray ──────────────────────────────────────────────────────────────────────
let tray = null;
let isQuitting = false;
let trayHintShown = false;

function showWindow(win) {
    win = win || BrowserWindow.getAllWindows()[0];
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}

function trayIconPath() {
    return app.isPackaged ? path.join(__dirname, '../dist/icon.png') : path.join(__dirname, '../public/icon.png');
}

function createTray() {
    if (tray) return;
    const image = nativeImage.createFromPath(trayIconPath());
    tray = new Tray(image.isEmpty() ? image : image.resize({ width: 16, height: 16, quality: 'best' }));
    tray.setToolTip(buildConfig.type === 'admin' ? 'SafeZone Admin' : 'SafeZone');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: "SafeZone'u Aç", click: () => showWindow() },
        { type: 'separator' },
        { label: 'Çıkış', click: () => { isQuitting = true; app.quit(); } },
    ]));
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
}

app.on('before-quit', () => { isQuitting = true; });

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
        icon: trayIconPath(),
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

    // Started with Windows (--hidden): stay in the tray until the user opens it
    const startHidden = process.argv.includes('--hidden') && desktopSettings.startMinimized;
    win.once('ready-to-show', () => {
        if (!startHidden) win.show();
        if (isPackaged) {
            checkForUpdates();
        }
    });

    win.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
        console.error(`[Electron] Failed to load: ${errorDescription} (${errorCode})`);
        if (errorCode === -102 || errorCode === -118) {
            setTimeout(() => isPackaged ? win.loadURL(`${APP_ORIGIN}/index.html`) : win.loadURL('http://localhost:5173'), 1000);
        }
    });

    win.setMenuBarVisibility(false);

    // ✕ hides to the tray (voice keeps running); "Çıkış" in the tray menu really quits
    win.on('close', (event) => {
        if (isQuitting || !desktopSettings.closeToTray || !tray) return;
        event.preventDefault();
        win.hide();
        if (!trayHintShown && Notification.isSupported()) {
            trayHintShown = true;
            new Notification({ title: 'SafeZone arka planda çalışıyor', body: 'Tamamen kapatmak için sistem tepsisindeki simgeye sağ tıklayıp Çıkış de.', silent: true }).show();
        }
    });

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
    app.on('second-instance', (event, commandLine) => {
        // A second launch (desktop shortcut, or a safezone:// link on Windows) shows our window
        const link = deepLinkFromArgs(commandLine);
        if (link) deliverDeepLink(link);
        else showWindow();
    });

    app.whenReady().then(() => {
        registerAppProtocol();
        createTray();
        applyLoginItem();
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
