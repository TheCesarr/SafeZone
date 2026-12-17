import React, { useState } from 'react';
import Modal from './Modal';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';
import { hideSpoilers } from '../utils/spoiler';

// Keys must match REPORT_REASONS in the server's routers/moderation.py
const REASONS = [
    ['spam', 'Spam veya reklam'],
    ['harassment', 'Taciz veya zorbalık'],
    ['hate', 'Nefret söylemi'],
    ['nsfw', 'Uygunsuz içerik'],
    ['scam', 'Dolandırıcılık veya kimlik avı'],
    ['other', 'Diğer'],
];

/** Report someone else's channel message to the server's moderators. */
const ReportModal = ({ message, senderName, authToken, colors, onClose }) => {
    const [reason, setReason] = useState('');
    const [details, setDetails] = useState('');
    const [sending, setSending] = useState(false);
    if (!message) return null;

    const text = colors?.text || '#fff';
    const muted = colors?.textMuted || '#b9bbbe';
    const accent = colors?.accent || '#7B61FF';
    const border = colors?.border || 'rgba(255,255,255,0.12)';
    const fieldBg = colors?.background || 'rgba(0,0,0,0.25)';
    const preview = hideSpoilers(message.text || message.content || '') || (message.attachment_name ? `[Ek dosya: ${message.attachment_name}]` : '');

    const submit = async () => {
        if (!reason || sending) return;
        setSending(true);
        try {
            const res = await fetch(getUrl('/report'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken, message_id: message.id, reason, details: details.trim() || undefined }),
            });
            const data = await res.json();
            if (data.status === 'success') {
                toast.success('Şikayetin moderatörlere iletildi. Teşekkürler.');
                onClose();
            } else {
                toast.error(data.message || 'Şikayet gönderilemedi.');
            }
        } catch {
            toast.error('Bağlantı hatası.');
        } finally {
            setSending(false);
        }
    };

    return (
        <Modal title="Mesajı Bildir" onClose={onClose} colors={colors} width="460px">
            <div style={{ fontSize: '13px', color: muted, marginBottom: '10px' }}>
                Bu mesaj sunucunun moderatörlerine gönderilir. Kimin bildirdiğini yalnızca onlar görür.
            </div>
            <blockquote style={{ margin: '0 0 16px', padding: '8px 12px', borderLeft: `3px solid ${border}`, background: fieldBg, borderRadius: '4px', fontSize: '14px', color: text, maxHeight: '96px', overflow: 'hidden', wordBreak: 'break-word' }}>
                <strong style={{ display: 'block', fontSize: '12px', color: muted, marginBottom: '2px' }}>{senderName || message.sender}</strong>
                {preview.length > 300 ? `${preview.slice(0, 300)}…` : preview}
            </blockquote>

            <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
                <legend style={{ fontSize: '12px', fontWeight: 700, color: muted, marginBottom: '6px', letterSpacing: '0.3px' }}>SEBEP</legend>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    {REASONS.map(([key, label]) => (
                        <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 10px', borderRadius: '6px', cursor: 'pointer', background: reason === key ? `${accent}22` : 'transparent', color: text, fontSize: '14px' }}>
                            <input type="radio" name="report-reason" value={key} checked={reason === key} onChange={() => setReason(key)} style={{ accentColor: accent }} />
                            {label}
                        </label>
                    ))}
                </div>
            </fieldset>

            <label htmlFor="report-details" style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: muted, margin: '14px 0 6px', letterSpacing: '0.3px' }}>AÇIKLAMA (İSTEĞE BAĞLI)</label>
            <textarea
                id="report-details"
                value={details}
                maxLength={500}
                rows={3}
                placeholder="Moderatörlerin bilmesi gereken bir şey varsa yaz"
                onChange={e => setDetails(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '6px', border: `1px solid ${border}`, background: fieldBg, color: text, resize: 'vertical', font: 'inherit', fontSize: '14px' }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '18px' }}>
                <button type="button" onClick={onClose} style={{ padding: '8px 16px', background: 'transparent', color: text, border: 'none', cursor: 'pointer' }}>İptal</button>
                <button
                    type="button"
                    onClick={submit}
                    disabled={!reason || sending}
                    style={{ padding: '8px 16px', background: '#da373c', color: '#fff', border: 'none', borderRadius: '4px', cursor: !reason || sending ? 'not-allowed' : 'pointer', opacity: !reason || sending ? 0.6 : 1 }}
                >
                    {sending ? 'Gönderiliyor…' : 'Bildir'}
                </button>
            </div>
        </Modal>
    );
};

export default ReportModal;
