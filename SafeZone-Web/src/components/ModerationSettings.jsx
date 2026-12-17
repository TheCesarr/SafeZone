import React, { useCallback, useEffect, useState } from 'react';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';

const parseDate = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z') : null);
const fmt = (s) => parseDate(s)?.toLocaleString('tr-TR') || '';

/**
 * Server settings → Şikayetler: open and closed reports of this server (needs MANAGE_MESSAGES).
 */
export const ReportsSettings = ({ server, authToken, colors }) => {
    const [view, setView] = useState('open'); // 'open' | 'closed'
    const [reports, setReports] = useState(null);
    const [busy, setBusy] = useState(null); // report id being handled

    const muted = colors.textMuted;
    const text = colors.text;
    const border = colors.border || 'rgba(255,255,255,0.1)';
    const accent = colors.accent || '#7B61FF';

    const load = useCallback(async () => {
        setReports(null);
        try {
            const res = await fetch(getUrl(`/server/${server.id}/reports?token=${authToken}&status=${view}`));
            const data = await res.json();
            if (data.status === 'success') setReports(data.reports);
            else { setReports([]); toast.error(data.message || 'Şikayetler yüklenemedi.'); }
        } catch { setReports([]); toast.error('Şikayetler yüklenemedi.'); }
    }, [server.id, authToken, view]);

    useEffect(() => { load(); }, [load]);

    const resolve = async (report, status) => {
        setBusy(report.id);
        try {
            const res = await fetch(getUrl(`/report/${report.id}/resolve`), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken, status }),
            });
            const data = await res.json();
            if (data.status === 'success') {
                setReports(prev => prev.filter(r => r.id !== report.id));
                toast.success(status === 'resolved' ? 'Şikayet çözüldü olarak kapatıldı.' : 'Şikayet yoksayıldı.');
            } else toast.error(data.message || 'İşlem başarısız.');
        } catch { toast.error('Bağlantı hatası.'); }
        setBusy(null);
    };

    const deleteMessage = async (report) => {
        if (!window.confirm('Bu mesaj kanaldan silinsin mi? Bu işlem geri alınamaz.')) return;
        setBusy(report.id);
        try {
            const res = await fetch(getUrl('/message/delete'), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken, message_id: report.message_id }),
            });
            const data = await res.json();
            if (data.status === 'success') {
                setReports(prev => prev.map(r => (r.message_id === report.message_id ? { ...r, message_exists: false } : r)));
                toast.success('Mesaj silindi.');
            } else toast.error(data.message || 'Mesaj silinemedi.');
        } catch { toast.error('Bağlantı hatası.'); }
        setBusy(null);
    };

    const btn = (primary) => ({
        padding: '6px 12px', borderRadius: '4px', fontSize: '13px', cursor: 'pointer',
        border: primary ? 'none' : `1px solid ${border}`, background: primary ? accent : 'transparent', color: primary ? '#fff' : text,
    });
    const tab = (active) => ({
        padding: '6px 12px', borderRadius: '4px', border: 'none', font: 'inherit', fontSize: '14px', cursor: 'pointer',
        background: active ? 'rgba(127,127,127,0.18)' : 'transparent', color: active ? text : muted,
    });

    return (
        <div>
            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '8px' }}>Şikayetler</h2>
            <p style={{ color: muted, marginBottom: '16px', fontSize: '14px' }}>
                Üyelerin bildirdiği mesajlar. Mesaj sonradan silinse bile şikayet edildiği andaki hali burada kalır.
                Kapatılan şikayetler {90} gün sonra silinir.
            </p>
            <div role="tablist" aria-label="Şikayet durumu" style={{ display: 'flex', gap: '6px', marginBottom: '16px' }}>
                <button type="button" role="tab" aria-selected={view === 'open'} style={tab(view === 'open')} onClick={() => setView('open')}>Açık</button>
                <button type="button" role="tab" aria-selected={view === 'closed'} style={tab(view === 'closed')} onClick={() => setView('closed')}>Kapatılmış</button>
            </div>

            {reports === null ? (
                <div style={{ color: muted }}>Yükleniyor…</div>
            ) : reports.length === 0 ? (
                <div style={{ color: muted, padding: '30px 0', textAlign: 'center' }}>
                    {view === 'open' ? 'Bekleyen şikayet yok.' : 'Kapatılmış şikayet yok.'}
                </div>
            ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {reports.map(r => (
                        <li key={r.id} style={{ border: `1px solid ${border}`, borderRadius: '8px', padding: '12px 14px' }}>
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                                <strong style={{ color: '#f0b232' }}>{r.reason_label}</strong>
                                <span style={{ color: muted, fontSize: '13px' }}>
                                    {r.channel_name ? `#${r.channel_name}` : 'silinmiş kanal'} · {fmt(r.created_at)}
                                </span>
                            </div>
                            <div style={{ fontSize: '13px', color: muted, marginTop: '4px' }}>
                                Şikayet edilen: <span style={{ color: text }}>{r.reported_name || r.reported_username || 'Silinmiş kullanıcı'}</span>
                                {' · '}Bildiren: <span style={{ color: text }}>{r.reporter_name || r.reporter_username || 'Silinmiş kullanıcı'}</span>
                            </div>
                            <blockquote style={{ margin: '10px 0 0', padding: '8px 12px', borderLeft: `3px solid ${border}`, background: 'rgba(127,127,127,0.08)', borderRadius: '4px', fontSize: '14px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                                {r.message_excerpt || <em style={{ color: muted }}>Boş mesaj</em>}
                            </blockquote>
                            {!r.message_exists && <div style={{ fontSize: '12px', color: muted, marginTop: '6px' }}>Mesaj artık kanalda yok.</div>}
                            {r.details && <div style={{ fontSize: '13px', marginTop: '8px' }}><span style={{ color: muted }}>Açıklama:</span> {r.details}</div>}

                            {view === 'open' ? (
                                <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
                                    <button type="button" disabled={busy === r.id} style={btn(true)} onClick={() => resolve(r, 'resolved')}>Çözüldü</button>
                                    <button type="button" disabled={busy === r.id} style={btn(false)} onClick={() => resolve(r, 'dismissed')}>Yoksay</button>
                                    {r.message_exists && (
                                        <button type="button" disabled={busy === r.id} style={{ ...btn(false), color: '#f23f43', borderColor: 'rgba(242,63,67,0.5)' }} onClick={() => deleteMessage(r)}>Mesajı Sil</button>
                                    )}
                                </div>
                            ) : (
                                <div style={{ fontSize: '12px', color: muted, marginTop: '10px' }}>
                                    {r.status === 'resolved' ? 'Çözüldü' : 'Yoksayıldı'}
                                    {r.handled_by_name || r.handled_by_username ? ` · ${r.handled_by_name || r.handled_by_username}` : ''}
                                    {r.handled_at ? ` · ${fmt(r.handled_at)}` : ''}
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};

/**
 * Server settings → Kelime Filtresi: words that block a message (needs MANAGE_SERVER).
 */
export const WordFilterSettings = ({ server, authToken, colors }) => {
    const [draft, setDraft] = useState(null); // textarea text, one word per line
    const [saved, setSaved] = useState('');
    const [saving, setSaving] = useState(false);

    const muted = colors.textMuted;
    const text = colors.text;
    const border = colors.border || 'rgba(255,255,255,0.1)';
    const accent = colors.accent || '#7B61FF';

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await fetch(getUrl(`/server/${server.id}/word-filter?token=${authToken}`));
                const data = await res.json();
                if (!alive) return;
                if (data.status === 'success') {
                    const t = data.words.join('\n');
                    setDraft(t); setSaved(t);
                } else { setDraft(''); toast.error(data.message || 'Filtre yüklenemedi.'); }
            } catch { if (alive) { setDraft(''); toast.error('Filtre yüklenemedi.'); } }
        })();
        return () => { alive = false; };
    }, [server.id, authToken]);

    const save = async () => {
        setSaving(true);
        try {
            const words = draft.split('\n').map(w => w.trim()).filter(Boolean);
            const res = await fetch(getUrl(`/server/${server.id}/word-filter`), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken, words }),
            });
            const data = await res.json();
            if (data.status === 'success') {
                const t = data.words.join('\n');
                setDraft(t); setSaved(t);
                toast.success(data.words.length ? `Kelime filtresi kaydedildi (${data.words.length} kelime).` : 'Kelime filtresi kapatıldı.');
            } else toast.error(data.message || 'Kaydedilemedi.');
        } catch { toast.error('Bağlantı hatası.'); }
        setSaving(false);
    };

    const count = draft ? draft.split('\n').filter(w => w.trim()).length : 0;

    return (
        <div>
            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '8px' }}>Kelime Filtresi</h2>
            <p style={{ color: muted, marginBottom: '16px', fontSize: '14px', lineHeight: 1.5 }}>
                Bu kelimelerden birini içeren mesajlar gönderilmez; yazan kişiye mesajının filtreye takıldığı söylenir.
                Her satıra bir kelime ya da ifade yaz. Büyük/küçük harf ve İ/ı farkı önemsizdir.
                Kelimenin sonuna <code>*</code> koyarsan onunla başlayan kelimeler de engellenir (ör. <code>reklam*</code>).
                Mesajları yönetebilenler filtreden etkilenmez.
            </p>
            {draft === null ? (
                <div style={{ color: muted }}>Yükleniyor…</div>
            ) : (
                <>
                    <label htmlFor="word-filter" style={{ display: 'block', color: muted, fontSize: '12px', fontWeight: 'bold', marginBottom: '8px' }}>
                        ENGELLENEN KELİMELER ({count}/300)
                    </label>
                    <textarea
                        id="word-filter"
                        value={draft}
                        onChange={e => setDraft(e.target.value)}
                        rows={12}
                        spellCheck={false}
                        placeholder={'örnek\nreklam*\nkötü bir söz'}
                        style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '6px', border: `1px solid ${border}`, background: colors.sidebar || 'rgba(0,0,0,0.2)', color: text, resize: 'vertical', fontFamily: '"JetBrains Mono", Consolas, monospace', fontSize: '13px', lineHeight: 1.6 }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
                        {draft !== saved && (
                            <button type="button" onClick={() => setDraft(saved)} style={{ padding: '8px 14px', background: 'transparent', border: 'none', color: text, cursor: 'pointer' }}>Sıfırla</button>
                        )}
                        <button
                            type="button"
                            onClick={save}
                            disabled={saving || draft === saved}
                            style={{ padding: '8px 16px', background: accent, color: '#fff', border: 'none', borderRadius: '4px', cursor: saving ? 'wait' : 'pointer', opacity: saving || draft === saved ? 0.6 : 1 }}
                        >
                            {saving ? 'Kaydediliyor…' : 'Kaydet'}
                        </button>
                    </div>
                </>
            )}
        </div>
    );
};
