/**
 * globalPtt.cjs — system-wide push-to-talk for the Electron main process.
 *
 * Why not Electron's globalShortcut: it only reports key *presses* (no release,
 * so "hold to talk" is impossible) and it swallows the key, so the game in the
 * foreground would stop receiving it. uiohook-napi listens to the OS keyboard
 * hook without consuming keys and reports both keydown and keyup.
 *
 * If uiohook-napi is not installed or fails to load, isAvailable() is false and
 * the renderer keeps its window-focused PTT as before.
 */

let uIOhook = null;
let UiohookKey = null;
try {
    ({ uIOhook, UiohookKey } = require('uiohook-napi'));
} catch (e) {
    console.warn('[GlobalPTT] uiohook-napi not available, PTT only works while the window is focused.', e.message);
}

// DOM KeyboardEvent.code (what the settings panel records) -> uiohook key name
function domCodeToUiohookName(code) {
    if (!code) return null;
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);            // KeyV -> V
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);          // Digit1 -> 1
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;      // F1..F24
    if (/^Numpad[0-9]$/.test(code)) return code;                  // Numpad0..9
    const map = {
        Space: 'Space', Tab: 'Tab', CapsLock: 'CapsLock', Backquote: 'Backquote',
        Enter: 'Enter', Backspace: 'Backspace', Escape: 'Escape',
        ShiftLeft: 'Shift', ShiftRight: 'ShiftRight',
        ControlLeft: 'Ctrl', ControlRight: 'CtrlRight',
        AltLeft: 'Alt', AltRight: 'AltRight',
        MetaLeft: 'Meta', MetaRight: 'MetaRight',
        ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
        Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
        Minus: 'Minus', Equal: 'Equal', BracketLeft: 'BracketLeft', BracketRight: 'BracketRight',
        Backslash: 'Backslash', Semicolon: 'Semicolon', Quote: 'Quote',
        Comma: 'Comma', Period: 'Period', Slash: 'Slash',
        NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract', NumpadMultiply: 'NumpadMultiply',
        NumpadDivide: 'NumpadDivide', NumpadDecimal: 'NumpadDecimal', NumpadEnter: 'NumpadEnter',
    };
    return map[code] || null;
}

let hookStarted = false;
let targetKeycode = null;   // uiohook keycode we are watching, or null
let isDown = false;         // suppress OS auto-repeat: report each press once
let send = () => {};        // (channel) => void, set by init()

function onKeyDown(e) {
    if (targetKeycode === null || e.keycode !== targetKeycode || isDown) return;
    isDown = true;
    send('ptt-down');
}

function onKeyUp(e) {
    if (targetKeycode === null || e.keycode !== targetKeycode || !isDown) return;
    isDown = false;
    send('ptt-up');
}

function startHook() {
    if (hookStarted || !uIOhook) return;
    uIOhook.on('keydown', onKeyDown);
    uIOhook.on('keyup', onKeyUp);
    uIOhook.start();
    hookStarted = true;
}

function stopHook() {
    if (!hookStarted) return;
    uIOhook.off('keydown', onKeyDown);
    uIOhook.off('keyup', onKeyUp);
    uIOhook.stop();
    hookStarted = false;
}

module.exports = {
    isAvailable: () => !!uIOhook,

    /** @param {(channel: string) => void} sender delivers events to the renderer */
    init(sender) {
        send = sender;
    },

    /**
     * Watch a key (DOM code) or stop watching (null). The hook only runs while a
     * key is set, i.e. while the user is in a voice channel in PTT mode.
     * Returns true when the key is handled globally.
     */
    setKey(domCode) {
        if (isDown) { isDown = false; send('ptt-up'); }   // never leave the mic open on a key change
        if (!uIOhook || !domCode) {
            targetKeycode = null;
            stopHook();
            return false;
        }
        const name = domCodeToUiohookName(domCode);
        const keycode = name != null ? UiohookKey[name] : undefined;
        if (keycode === undefined) {
            targetKeycode = null;
            stopHook();
            return false;
        }
        targetKeycode = keycode;
        startHook();
        return true;
    },

    shutdown() {
        targetKeycode = null;
        stopHook();
    },
};
