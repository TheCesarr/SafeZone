import React, { useState } from 'react';
import Modal from './Modal';
import { Lock, TriangleAlert } from 'lucide-react';

// Seconds between two messages per member (must match SLOWMODE_CHOICES on the server)
const SLOWMODE_OPTIONS = [
    [0, 'Kapalı'], [5, '5 saniye'], [10, '10 saniye'], [15, '15 saniye'], [30, '30 saniye'],
    [60, '1 dakika'], [120, '2 dakika'], [300, '5 dakika'], [600, '10 dakika'], [900, '15 dakika'],
    [1800, '30 dakika'], [3600, '1 saat'], [7200, '2 saat'], [21600, '6 saat'],
];

/**
 * Channel settings: rename + lock (role-restricted access).
 * A locked channel is visible only to members holding one of the selected roles.
 * Server owner, admins and members who can manage channels always see it.
 */
const ChannelSettingsModal = ({ channel, roles = [], colors, onClose, onRename, onSavePermissions }) => {
    const [name, setName] = useState(channel?.name || '');
    const [topic, setTopic] = useState(channel?.topic || '');
    const [slowmode, setSlowmode] = useState(channel?.slowmode || 0);
    const [isPrivate, setIsPrivate] = useState(!!channel?.is_private);
    const [roleIds, setRoleIds] = useState(() => new Set(channel?.allowed_role_ids || []));
    const [saving, setSaving] = useState(false);

    if (!channel) return null;

    const text = colors?.text || '#fff';
    const muted = colors?.textMuted || '#b9bbbe';
    const accent = colors?.accent || '#7B61FF';
    const fieldBg = colors?.background || 'rgba(0,0,0,0.25)';
    const border = colors?.border || 'rgba(255,255,255,0.12)';

    const toggleRole = (id) => {
        setRoleIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    const handleSave = async () => {
        if (!name.trim()) return;
        setSaving(true);
        let ok = true;
        const topicChanged = topic.trim() !== (channel.topic || '').trim();
        const slowmodeChanged = slowmode !== (channel.slowmode || 0);
        if (name.trim() !== channel.name || topicChanged || slowmodeChanged) {
            ok = await onRename(channel.id, name.trim(), topicChanged ? topic.trim() : undefined, slowmodeChanged ? slowmode : undefined);
        }
        const permsChanged = isPrivate !== !!channel.is_private ||
            (isPrivate && JSON.stringify([...roleIds].sort()) !== JSON.stringify([...(channel.allowed_role_ids || [])].sort()));
        if (ok && permsChanged) ok = await onSavePermissions(channel.id, isPrivate, [...roleIds]);
        setSaving(false);
        if (ok) onClose();
    };

    const sectionLabel = { display: 'block', fontSize: '12px', fontWeight: 700, color: muted, marginBottom: '6px', letterSpacing: '0.3px' };

    return (
        <Modal title="Kanal Ayarları" onClose={onClose} colors={colors} width="440px">
            <label style={sectionLabel} htmlFor="channel-settings-name">KANAL ADI</label>
            <input
                id="channel-settings-name"
                autoFocus
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleSave(); }}
                style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '6px', border: `1px solid ${border}`, background: fieldBg, color: text, marginBottom: '18px' }}
            />

            {channel.type === 'text' && (
                <>
                    <label style={sectionLabel} htmlFor="channel-settings-topic">KANAL KONUSU</label>
                    <textarea
                        id="channel-settings-topic"
                        value={topic}
                        maxLength={1024}
                        rows={2}
                        placeholder="Herkese bu kanalın ne için olduğunu söyle"
                        onChange={e => setTopic(e.target.value)}
                        style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '6px', border: `1px solid ${border}`, background: fieldBg, color: text, marginBottom: '18px', resize: 'vertical', font: 'inherit', fontSize: '14px' }}
                    />

                    <label style={sectionLabel} htmlFor="channel-settings-slowmode">YAVAŞ MOD</label>
                    <select
                        id="channel-settings-slowmode"
                        value={slowmode}
                        onChange={e => setSlowmode(Number(e.target.value))}
                        style={{ width: '100%', boxSizing: 'border-box', padding: '10px', borderRadius: '6px', border: `1px solid ${border}`, background: fieldBg, color: text, font: 'inherit', fontSize: '14px' }}
                    >
                        {SLOWMODE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    <div style={{ fontSize: '12px', color: muted, margin: '6px 0 18px' }}>
                        Üyeler iki mesaj arasında bu kadar bekler. Kanalları veya mesajları yönetebilenler etkilenmez.
                    </div>
                </>
            )}

            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', marginBottom: '6px' }}>
                <input
                    type="checkbox"
                    checked={isPrivate}
                    onChange={e => setIsPrivate(e.target.checked)}
                    style={{ marginTop: '3px', width: '16px', height: '16px', accentColor: accent }}
                />
                <span>
                    <span style={{ color: text, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '6px' }}><Lock size={15} aria-hidden="true" /> Kilitli kanal</span>
                    <span style={{ display: 'block', fontSize: '12px', color: muted, marginTop: '2px' }}>
                        Sadece seçilen rollere sahip üyeler bu kanalı görebilir ve katılabilir.
                        Sunucu sahibi, yöneticiler ve kanalları yönetebilenler her zaman görür.
                    </span>
                </span>
            </label>

            {isPrivate && (
                <div style={{ marginTop: '12px' }}>
                    <span style={sectionLabel}>ERİŞEBİLECEK ROLLER</span>
                    {roles.length === 0 ? (
                        <div style={{ fontSize: '13px', color: muted, padding: '10px', border: `1px dashed ${border}`, borderRadius: '6px' }}>
                            Bu sunucuda henüz rol yok. Sunucu Ayarları → Roller bölümünden rol oluşturabilirsin.
                            Rol seçmezsen kanalı sadece yöneticiler görür.
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '220px', overflowY: 'auto' }}>
                            {roles.map(role => (
                                <label key={role.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 10px', borderRadius: '6px', cursor: 'pointer', background: roleIds.has(role.id) ? `${accent}22` : 'transparent' }}>
                                    <input type="checkbox" checked={roleIds.has(role.id)} onChange={() => toggleRole(role.id)} style={{ accentColor: accent }} />
                                    <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: role.color || '#99aab5', flexShrink: 0 }} />
                                    <span style={{ color: text, fontSize: '14px' }}>{role.name}</span>
                                </label>
                            ))}
                        </div>
                    )}
                    {roles.length > 0 && roleIds.size === 0 && (
                        <div style={{ fontSize: '12px', color: '#FAA61A', marginTop: '8px' }}>
                            <TriangleAlert size={14} aria-hidden="true" style={{ marginRight: '6px' }} />Rol seçilmedi: kanalı sadece yöneticiler görebilir.
                        </div>
                    )}
                </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '20px' }}>
                <button onClick={onClose} style={{ padding: '8px 16px', background: 'transparent', color: text, border: 'none', cursor: 'pointer' }}>İptal</button>
                <button
                    onClick={handleSave}
                    disabled={saving || !name.trim()}
                    style={{ padding: '8px 16px', background: accent, color: '#fff', border: 'none', borderRadius: '4px', cursor: saving ? 'wait' : 'pointer', opacity: saving || !name.trim() ? 0.6 : 1 }}
                >
                    {saving ? 'Kaydediliyor...' : 'Kaydet'}
                </button>
            </div>
        </Modal>
    );
};

export default ChannelSettingsModal;
