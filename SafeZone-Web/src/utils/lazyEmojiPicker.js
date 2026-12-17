// emoji-picker-react is ~480 KB of source: load it on demand instead of at startup.
// The same promise is shared, so preloading and rendering never fetch it twice.
let pickerPromise = null;

export const loadEmojiPicker = () => {
    if (!pickerPromise) {
        pickerPromise = import('emoji-picker-react').catch((err) => {
            pickerPromise = null; // allow a retry (e.g. after a failed fetch)
            throw err;
        });
    }
    return pickerPromise;
};

// Warm it up once the app is idle, so the first click on an emoji button is instant.
export const preloadEmojiPickerWhenIdle = () => {
    const run = () => { loadEmojiPicker().catch(() => {}); };
    if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 5000 });
    else setTimeout(run, 3000);
};
