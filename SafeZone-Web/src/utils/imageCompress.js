// Shrinks images before they are uploaded to a chat, so both the sender and every reader
// download less. Photos become a 2560 px JPEG at 85% (no visible difference on a screen),
// screenshots keep every pixel (lossless WebP at full size, ~4x smaller than PNG), GIFs and
// small files are left alone. Re-encoding
// also drops the EXIF block: the photo's location and camera details no longer leave the device.

export const MAX_EDGE = 2560;          // photos: longest side after resizing, in pixels
export const SKIP_BELOW = 1024 * 1024; // photos: smaller files are sent as they are (unless oversized)
export const LOSSLESS_MAX_EDGE = 4096;         // screenshots are only shrunk beyond this: text stays sharp
export const LOSSLESS_SKIP_BELOW = 256 * 1024; // lossless costs no quality, so smaller PNGs are worth it too
export const PHOTO_QUALITY = 0.85;
export const MAX_UPLOAD = 10 * 1024 * 1024; // the server's limit (utils.MAX_UPLOAD_SIZE)
export const LOSSLESS_LIMIT = 2 * 1024 * 1024; // a "screenshot" this big after lossless WebP is really a photo

const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

/** Width and height scaled so the longest side is at most maxEdge. */
export function fitWithin(width, height, maxEdge = MAX_EDGE) {
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * What to do with an image: null to send it unchanged, or the size and format to encode it in.
 * JPEG photos stay JPEG; PNG/WebP (screenshots, images with transparency) become lossless WebP.
 */
export function planCompression({ type, size, width, height }) {
    if (!EXT[type]) return null; // GIF (animation), HEIC and anything else: untouched
    const photo = type === 'image/jpeg';
    const target = fitWithin(width, height, photo ? MAX_EDGE : LOSSLESS_MAX_EDGE);
    const resized = target.width !== width || target.height !== height;
    if (size < (photo ? SKIP_BELOW : LOSSLESS_SKIP_BELOW) && !resized) return null;
    if (photo) return { ...target, type: 'image/jpeg', quality: PHOTO_QUALITY };
    return { ...target, type: 'image/webp', quality: 1 }; // quality 1 = lossless WebP in Chromium (pixel-exact)
}

/** "foto.PNG" + image/webp -> "foto.webp" (the server picks the file type from the name). */
export function renameForType(name, type) {
    const ext = EXT[type];
    const base = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
    return `${base || 'resim'}.${ext}`;
}

/** 3_456_789 -> "3,3 MB", 420_000 -> "410 KB" */
export function formatBytes(bytes) {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function encode(canvas, type, quality) {
    return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

/**
 * Returns { file, compressed, originalSize, size }. Never throws: an image the browser
 * cannot decode, or one that would not get smaller, is returned as it was.
 */
export async function compressImage(file) {
    const unchanged = { file, compressed: false, originalSize: file.size, size: file.size };
    if (!EXT[file.type]) return unchanged;
    let bitmap;
    try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); // phone photos keep their rotation
        const plan = planCompression({ type: file.type, size: file.size, width: bitmap.width, height: bitmap.height });
        if (!plan) return unchanged;

        const canvas = document.createElement('canvas');
        canvas.width = plan.width;
        canvas.height = plan.height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, plan.width, plan.height);

        const type = plan.type;
        let blob = await encode(canvas, type, plan.quality);
        // A photo saved as PNG stays large even losslessly: lossy WebP keeps any transparency
        if (blob && plan.quality === 1 && blob.size > LOSSLESS_LIMIT) {
            blob = await encode(canvas, 'image/webp', PHOTO_QUALITY);
        }
        canvas.width = canvas.height = 0; // free the pixels now, not at the next GC
        if (!blob || blob.type !== type || blob.size >= file.size) return unchanged;

        const out = new File([blob], renameForType(file.name, type), { type, lastModified: file.lastModified });
        return { file: out, compressed: true, originalSize: file.size, size: out.size };
    } catch {
        return unchanged;
    } finally {
        bitmap?.close?.();
    }
}
