// Unit tests for small helpers. Run with: npm test  (Node's built-in test runner, no extra packages)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extractInviteCode, inviteLink, SITE_URL } from '../src/utils/links.js';
import { SPOILER_SPLIT, hideSpoilers } from '../src/utils/spoiler.js';
import { PERMISSIONS, hasPermission } from '../src/utils/permissions.js';

const require = createRequire(import.meta.url);
const { parseDeepLink, deepLinkFromArgs } = require('../electron/deeplink.cjs');

test('davet linki doğru adrese, kod # işaretinden sonra', () => {
    assert.equal(inviteLink('7F8F04'), `${SITE_URL}/davet/#7F8F04`);
});

test('yapıştırılan her biçimden davet kodu çıkar', () => {
    assert.equal(extractInviteCode('7f8f04'), '7F8F04');
    assert.equal(extractInviteCode('  AB12CD34 '), 'AB12CD34');
    assert.equal(extractInviteCode('https://thecesarr.github.io/SafeZone/davet/#ab12cd'), 'AB12CD');
    assert.equal(extractInviteCode('https://example.com/davet/?kod=AB12CD'), 'AB12CD');
    assert.equal(extractInviteCode('safezone://davet/AB12CD'), 'AB12CD');
});

test('kod bulunamazsa girdi olduğu gibi döner (sunucu "geçersiz kod" der)', () => {
    assert.equal(extractInviteCode('merhaba dünya'), 'merhaba dünya');
    assert.equal(extractInviteCode('https://example.com/'), 'https://example.com/');
    assert.equal(extractInviteCode(''), '');
});

test('safezone:// linkleri yalnızca geçerli davetlerde kabul edilir', () => {
    assert.deepEqual(parseDeepLink('safezone://davet/ab12cd'), { type: 'invite', code: 'AB12CD' });
    assert.deepEqual(parseDeepLink('safezone://invite/AB12CD34/'), { type: 'invite', code: 'AB12CD34' });
    assert.equal(parseDeepLink('safezone://davet/'), null);
    assert.equal(parseDeepLink('safezone://davet/<script>'), null);
    assert.equal(parseDeepLink('safezone://ayarlar/AB12CD'), null);
    assert.equal(parseDeepLink('https://davet/AB12CD'), null);
    assert.equal(parseDeepLink('bozuk'), null);
});

test('Windows komut satırından deep link bulunur', () => {
    assert.deepEqual(deepLinkFromArgs(['SafeZone.exe', '--hidden', 'safezone://davet/AB12CD']), { type: 'invite', code: 'AB12CD' });
    assert.equal(deepLinkFromArgs(['SafeZone.exe', '--hidden']), null);
});

test('spoiler: ||metin|| ayrıştırılır, tek satırla sınırlı', () => {
    assert.deepEqual('a ||gizli|| b'.split(SPOILER_SPLIT), ['a ', 'gizli', ' b']);
    assert.deepEqual('||bir|| ve ||iki||'.split(SPOILER_SPLIT), ['', 'bir', ' ve ', 'iki', '']);
    assert.deepEqual('a || b'.split(SPOILER_SPLIT), ['a || b']);
    assert.deepEqual('||||'.split(SPOILER_SPLIT), ['||||']);
    assert.deepEqual('||satır\nsonu||'.split(SPOILER_SPLIT), ['||satır\nsonu||']);
});

test('bildirim ve önizlemelerde spoiler gizlenir', () => {
    assert.equal(hideSpoilers('film sonunda ||kahraman ölüyor||!'), 'film sonunda ▒▒▒▒!');
    assert.equal(hideSpoilers('link: ||https://x.y/z||'), 'link: ▒▒▒▒');
    assert.equal(hideSpoilers('düz metin'), 'düz metin');
    assert.equal(hideSpoilers(undefined), undefined);
});

test('yetki bitleri: yönetici her şeyi yapabilir, diğerleri yalnızca kendi bitini', () => {
    assert.equal(hasPermission(PERMISSIONS.SEND_MESSAGES, PERMISSIONS.SEND_MESSAGES), true);
    assert.equal(hasPermission(PERMISSIONS.SEND_MESSAGES, PERMISSIONS.MANAGE_MESSAGES), false);
    assert.equal(hasPermission(PERMISSIONS.ADMINISTRATOR, PERMISSIONS.MANAGE_MESSAGES), true);
    assert.equal(hasPermission(undefined, PERMISSIONS.SEND_MESSAGES), false);
});

test('Opus DTX yalnızca opus satırına bir kez eklenir', async () => {
    const { withOpusDtx } = await import('../src/utils/rtcTuning.js');
    const sdp = 'v=0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\na=rtpmap:96 VP8/90000\r\na=fmtp:96 x=1\r\n';
    const out = withOpusDtx({ type: 'offer', sdp });
    assert.equal(out.type, 'offer');
    assert.match(out.sdp, /a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1\r\n/);
    assert.match(out.sdp, /a=fmtp:96 x=1\r\n/);
    assert.equal(withOpusDtx(out).sdp, out.sdp); // idempotent
    assert.equal(withOpusDtx(null), null);
    const noOpus = { type: 'answer', sdp: 'v=0\r\na=rtpmap:96 VP8/90000\r\n' };
    assert.equal(withOpusDtx(noOpus), noOpus);
});

test('resim sıkıştırma planı: fotoğraf küçülür, ekran görüntüsü kayıpsız kalır', async () => {
    const { planCompression, fitWithin, renameForType, formatBytes } = await import('../src/utils/imageCompress.js');
    const MB = 1024 * 1024;
    // Phone photo: 2560 px JPEG at 85%
    assert.deepEqual(planCompression({ type: 'image/jpeg', size: 4 * MB, width: 4032, height: 3024 }),
        { width: 2560, height: 1920, type: 'image/jpeg', quality: 0.85 });
    // Small photo within the limit: untouched; small but huge in pixels: resized
    assert.equal(planCompression({ type: 'image/jpeg', size: 600 * 1024, width: 1920, height: 1080 }), null);
    assert.equal(planCompression({ type: 'image/jpeg', size: 900 * 1024, width: 6000, height: 1000 }).width, 2560);
    // Screenshot: same size, lossless WebP; tiny PNG untouched; beyond 4096 px shrunk
    assert.deepEqual(planCompression({ type: 'image/png', size: 800 * 1024, width: 2880, height: 1800 }),
        { width: 2880, height: 1800, type: 'image/webp', quality: 1 });
    assert.equal(planCompression({ type: 'image/png', size: 100 * 1024, width: 800, height: 600 }), null);
    assert.equal(planCompression({ type: 'image/png', size: 3 * MB, width: 5120, height: 2880 }).width, 4096);
    // GIF and unknown types are never touched
    assert.equal(planCompression({ type: 'image/gif', size: 8 * MB, width: 4000, height: 4000 }), null);
    assert.equal(planCompression({ type: 'image/heic', size: 8 * MB, width: 4000, height: 3000 }), null);

    assert.deepEqual(fitWithin(3024, 4032), { width: 1920, height: 2560 }); // portrait
    assert.equal(renameForType('Ekran Görüntüsü.PNG', 'image/webp'), 'Ekran Görüntüsü.webp');
    assert.equal(renameForType('IMG_1.JPEG', 'image/jpeg'), 'IMG_1.jpg');
    assert.equal(renameForType('adsiz', 'image/webp'), 'adsiz.webp');
    assert.equal(formatBytes(3.4 * MB), '3,4 MB');
    assert.equal(formatBytes(420 * 1024), '420 KB');
});
