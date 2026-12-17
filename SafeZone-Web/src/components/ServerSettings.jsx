import React, { useState, useEffect, useRef } from 'react';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';
import { Trash2, X } from 'lucide-react';
import { PERMISSIONS as PERM, hasPermission } from '../utils/permissions';
import { ReportsSettings, WordFilterSettings } from './ModerationSettings';

// Audit log action -> readable Turkish label
const AUDIT_LABELS = {
    KICK: 'üyeyi attı', BAN: 'üyeyi yasakladı', UNBAN: 'yasağı kaldırdı',
    SERVER_UPDATE: 'sunucu ayarlarını değiştirdi', SERVER_ICON: 'sunucu simgesini değiştirdi',
    MESSAGE_DELETE: 'bir mesajı sildi', MESSAGE_PIN: 'bir mesajı sabitledi', MESSAGE_UNPIN: 'bir mesajın sabitlemesini kaldırdı',
    CHANNEL_PERMISSIONS: 'kanal erişimini değiştirdi', CATEGORY_CREATE: 'kategori oluşturdu',
    ROLE_CREATE: 'rol oluşturdu', ROLE_UPDATE: 'rolü düzenledi', ROLE_DELETE: 'rolü sildi',
    ROLE_ASSIGN: 'bir üyeye rol verdi', ROLE_UNASSIGN: 'bir üyeden rol aldı',
    CHANNEL_CREATE: 'kanal oluşturdu', CHANNEL_RENAME: 'kanalı düzenledi', CHANNEL_DELETE: 'kanalı sildi',
    WORD_FILTER_UPDATE: 'kelime filtresini değiştirdi', REPORT_RESOLVE: 'bir şikayeti çözdü', REPORT_DISMISS: 'bir şikayeti yoksaydı',
};

const PERMISSIONS = [
    { value: 1, label: "Kanalları Görüntüle", desc: "Kanalları ve o kanallardaki mesajları görebilme." },
    { value: 2, label: "Kanalları Yönet", desc: "Yeni kanal oluşturma, kanalları düzenleme veya silme." },
    { value: 4, label: "Rolleri Yönet", desc: "Yeni rol oluşturma, silme ve üyelere rol atama." },
    { value: 8, label: "Sunucuyu Yönet", desc: "Sunucu ayarlarını açabilme, sunucu adını değiştirme." },
    { value: 16, label: "Üyeleri At", desc: "Bir üyeyi sunucudan atabilme." },
    { value: 32, label: "Üyeleri Yasakla", desc: "Bir üyeyi sunucudan uzaklaştırma (Ban)." },
    { value: 64, label: "Mesaj Gönder", desc: "Metin kanallarına mesaj yazabilme." },
    { value: 128, label: "Mesajları Yönet", desc: "Başkalarının mesajlarını silebilme." },
    { value: 256, label: "Dosya Ekle", desc: "Sohbete fotoğraf, video veya dosya yükleyebilme." },
    { value: 512, label: "@everyone Etiketleme", desc: "Herkese bildirim gönderebilme." },
    { value: 1024, label: "Sese Bağlan", desc: "Ses kanallarına girebilme." },
    { value: 2048, label: "Konuş", desc: "Ses kanallarında mikrofon açabilme ve ekran paylaşabilme." },
    { value: 4096, label: "Üyeleri Sustur", desc: "Başka üyelerin mikrofonunu (Server-Mute) kapatabilme." },
    { value: 8192, label: "Üyeleri Sağırlaştır", desc: "Başka üyelerin duymasını (Server-Deafen) engelleyebilme." },
    { value: 16384, label: "Üyeleri Taşı", desc: "Üyeleri veya kendilerini farklı kanala taşıyabilme." },
    { value: 32768, label: "Yönetici (Administrator)", desc: "Diğer tüm kısıtlamaları ezer. Bu yetkiye sahip rol her şeyi yapabilir.", color: "#ed4245" }
];

const ServerSettings = ({ server, onClose, authState, colors, onRolesChanged, onServerUpdated }) => {
    const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'roles' | 'bans' | 'audit'
    // Server Edit State
    const [serverName, setServerName] = useState(server.name);
    const [saving, setSaving] = useState(false);
    const [iconUrl, setIconUrl] = useState(server.icon_url || null);
    const iconInput = useRef(null);
    const myPerms = server.my_permissions;
    const canBan = hasPermission(myPerms, PERM.BAN_MEMBERS);
    const canAudit = hasPermission(myPerms, PERM.MANAGE_SERVER);
    const canRoles = hasPermission(myPerms, PERM.MANAGE_ROLES);
    const canReports = hasPermission(myPerms, PERM.MANAGE_MESSAGES);

    // Bans / audit log
    const [bans, setBans] = useState(null);
    const [auditLog, setAuditLog] = useState(null);

    // The "ESC" hint in the corner should actually work
    useEffect(() => {
        const onKey = (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (document.querySelector('[role="dialog"]:not(.sz-server-settings)')) return; // a modal on top handles it
            onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    // Roles State
    const [roles, setRoles] = useState([]);
    const [selectedRole, setSelectedRole] = useState(null);
    const [editRoleName, setEditRoleName] = useState("");
    const [editRoleColor, setEditRoleColor] = useState("#99AAB5");
    const [editPermissions, setEditPermissions] = useState(0);

    useEffect(() => {
        if (activeTab === 'roles') {
            fetchRoles();
        } else if (activeTab === 'bans') {
            fetchBans();
        } else if (activeTab === 'audit') {
            fetchAuditLog();
        }
        // fetchRoles is re-created each render; tab and server are what should trigger a reload
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, server.id]);

    // --- OVERVIEW ACTIONS ---
    const handleSaveOverview = async () => {
        const name = serverName.trim();
        if (!name) return toast.error("Sunucu adı boş olamaz!");
        setSaving(true);
        try {
            const response = await fetch(getUrl(`/server/${server.id}/settings`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, name })
            });

            const data = await response.json();

            if (data.status === 'success') {
                toast.success("Sunucu ayarları güncellendi!");
                setServerName(name);
                onServerUpdated?.(); // refresh the rail / header without reloading the app
            } else {
                toast.error(data.message || "Güncelleme başarısız.");
            }
        } catch (error) {
            console.error(error);
            toast.error("Bir hata oluştu.");
        } finally {
            setSaving(false);
        }
    };

    const handleIconPick = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!file.type.startsWith('image/')) return toast.error('Lütfen bir resim dosyası seç.');
        if (file.size > 5 * 1024 * 1024) return toast.error('Resim en fazla 5 MB olabilir.');
        const form = new FormData();
        form.append('token', authState.token);
        form.append('file', file);
        try {
            const res = await fetch(getUrl(`/server/${server.id}/icon`), { method: 'POST', body: form });
            const data = await res.json();
            if (data.status === 'success') {
                setIconUrl(data.icon_url);
                toast.success('Sunucu simgesi güncellendi.');
                onServerUpdated?.();
            } else toast.error(data.message || 'Simge yüklenemedi.');
        } catch { toast.error('Simge yüklenemedi.'); }
    };

    const handleIconRemove = async () => {
        try {
            const res = await fetch(getUrl(`/server/${server.id}/settings`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, remove_icon: true })
            });
            const data = await res.json();
            if (data.status === 'success') { setIconUrl(null); onServerUpdated?.(); }
            else toast.error(data.message || 'Simge kaldırılamadı.');
        } catch { toast.error('Simge kaldırılamadı.'); }
    };

    // --- BANS / AUDIT ---
    const fetchBans = async () => {
        try {
            const res = await fetch(getUrl(`/server/${server.id}/bans?token=${authState.token}`));
            const data = await res.json();
            if (data.status === 'success') setBans(data.bans);
            else { setBans([]); toast.error(data.message); }
        } catch { setBans([]); }
    };

    const handleUnban = async (ban) => {
        const name = ban.display_name || ban.username;
        if (!window.confirm(`${name} kullanıcısının yasağı kaldırılsın mı? Davet koduyla tekrar katılabilir.`)) return;
        try {
            const res = await fetch(getUrl(`/server/${server.id}/unban`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, user_id: ban.user_id })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setBans(prev => prev.filter(b => b.user_id !== ban.user_id));
                toast.success(`${name} kullanıcısının yasağı kaldırıldı.`);
            } else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const fetchAuditLog = async () => {
        try {
            const res = await fetch(getUrl(`/server/${server.id}/audit-log?token=${authState.token}&limit=100`));
            const data = await res.json();
            if (data.status === 'success') setAuditLog(data.logs);
            else { setAuditLog([]); toast.error(data.message); }
        } catch { setAuditLog([]); }
    };

    // --- ROLES ACTIONS ---
    const fetchRoles = async (targetRoleId = null) => {
        try {
            const res = await fetch(getUrl(`/server/${server.id}/roles?token=${encodeURIComponent(authState.token)}`));
            const data = await res.json();
            if (data.status === 'success') {
                const sorted = data.roles.sort((a, b) => b.position - a.position);
                setRoles(sorted);
                if (targetRoleId) {
                    const target = sorted.find(r => r.id === targetRoleId);
                    if (target) selectRole(target);
                } else if (!selectedRole && sorted.length > 0) {
                    selectRole(sorted[0]);
                }
            }
        } catch (e) { console.error(e); }
    };

    const selectRole = (role) => {
        setSelectedRole(role);
        setEditRoleName(role.name);
        setEditRoleColor(role.color);
        setEditPermissions(role.permissions);
    };

    const handleCreateRole = async () => {
        try {
            const res = await fetch(getUrl(`/server/${server.id}/roles`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, name: "yeni rol", color: "#99AAB5", permissions: 0 })
            });
            const data = await res.json();
            if (data.status === 'success') {
                fetchRoles(data.role ? data.role.id : null);
                onRolesChanged && onRolesChanged(); // ✅ sync globally
            }
            else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const handleSaveRole = async () => {
        if (!selectedRole) return;
        try {
            const res = await fetch(getUrl(`/server/${server.id}/roles/${selectedRole.id}`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, name: editRoleName, color: editRoleColor, permissions: editPermissions, position: selectedRole.position })
            });
            const data = await res.json();
            if (data.status === 'success') {
                setRoles(prev => prev.map(r => r.id === selectedRole.id ? { ...r, name: editRoleName, color: editRoleColor } : r));
                toast.success("Rol kaydedildi!");
                onRolesChanged && onRolesChanged(); // ✅ sync globally
            } else toast.error(data.message);
        } catch (e) { toast.error(e.message); }
    };

    const handleDeleteRole = async () => {
        if (!selectedRole || !confirm(`"${selectedRole.name}" rolünü silmek istediğine emin misin?`)) return;
        try {
            const res = await fetch(getUrl(`/server/${server.id}/roles/${selectedRole.id}?token=${authState.token}`), { method: 'DELETE' });
            const data = await res.json();
            if (data.status !== 'success') return toast.error(data.message || 'Rol silinemedi.');
            toast.success('Rol silindi.');
            setSelectedRole(null);
            fetchRoles();
            onRolesChanged && onRolesChanged(); // ✅ sync globally
        } catch (e) { toast.error(e.message); }
    };

    const togglePermission = (permValue) => {
        setEditPermissions(prev => {
            if ((prev & permValue) === permValue) {
                return prev & ~permValue;
            } else {
                return prev | permValue;
            }
        });
    };

    const bgColor = colors.background;
    const sidebarColor = colors.sidebar;
    const cardColor = colors.card;
    const textColor = colors.text;
    const mutedColor = colors.textMuted;
    const borderColor = colors.border || 'rgba(255,255,255,0.1)';

    return (
        <div className="sz-server-settings" role="dialog" aria-modal="true" aria-label={`${server.name} sunucu ayarları`} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: bgColor, zIndex: 2000, display: 'flex', color: textColor }}>
            {/* LEFT SIDEBAR */}
            <div style={{ width: '280px', backgroundColor: sidebarColor, display: 'flex', flexDirection: 'column' }}>
                <div style={{ padding: '20px', fontSize: '12px', fontWeight: 'bold', color: mutedColor, userSelect: 'none' }}>
                    {server.name.toUpperCase()}
                </div>
                <div role="tablist" aria-orientation="vertical" aria-label="Sunucu ayarları">
                    {[
                        ['overview', 'Genel Görünüm', true],
                        ['roles', 'Roller', canRoles],
                        ['bans', 'Yasaklar', canBan],
                        ['audit', 'Denetim Kaydı', canAudit],
                        ['reports', 'Şikayetler', canReports],
                        ['wordfilter', 'Kelime Filtresi', canAudit],
                    ].filter(([, , show]) => show).map(([id, label]) => (
                        <button
                            key={id}
                            type="button"
                            role="tab"
                            aria-selected={activeTab === id}
                            onClick={() => setActiveTab(id)}
                            style={{ display: 'block', width: 'calc(100% - 20px)', textAlign: 'left', border: 'none', font: 'inherit', padding: '6px 20px', margin: '2px 10px', borderRadius: '4px', cursor: 'pointer', backgroundColor: activeTab === id ? 'rgba(0,0,0,0.2)' : 'transparent', color: activeTab === id ? textColor : mutedColor }}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                <div style={{ marginTop: 'auto', padding: '20px' }}>
                    <div style={{ height: '1px', backgroundColor: borderColor, marginBottom: '10px' }}></div>
                    <button
                        type="button"
                        onClick={onClose}
                        style={{ width: '100%', border: 'none', background: 'transparent', font: 'inherit', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', color: mutedColor, display: 'flex', alignItems: 'center', gap: '5px' }}
                        className="interactive-button"
                    >
                        <span aria-hidden="true">⬅️</span> Geri Dön
                    </button>
                </div>
            </div>

            {/* RIGHT CONTENT */}
            <div style={{ flex: 1, minWidth: 0, backgroundColor: bgColor, display: 'flex', flexDirection: 'column' }}>
                <div style={{ padding: '60px 40px', maxWidth: '800px', width: '100%', height: '100%', overflowY: 'auto', boxSizing: 'border-box' }}>

                    {/* OVERVIEW TAB */}
                    {activeTab === 'overview' && (
                        <div>
                            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '20px' }}>Sunucu Genel Görünümü</h2>

                            <div style={{ display: 'flex', gap: '40px' }}>
                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', color: mutedColor, fontSize: '12px', fontWeight: 'bold', marginBottom: '8px' }}>SUNUCU ADI</label>
                                    <input
                                        value={serverName}
                                        maxLength={64}
                                        aria-label="Sunucu adı"
                                        onKeyDown={(e) => { if (e.key === 'Enter') handleSaveOverview(); }}
                                        onChange={(e) => setServerName(e.target.value)}
                                        style={{ width: '100%', padding: '10px', backgroundColor: cardColor, border: `1px solid ${borderColor}`, color: textColor, borderRadius: '4px', outline: 'none' }}
                                    />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                                    <button
                                        type="button"
                                        onClick={() => iconInput.current?.click()}
                                        aria-label="Sunucu simgesi yükle"
                                        title="Simge yükle"
                                        style={{ width: '100px', height: '100px', borderRadius: '50%', border: 'none', padding: 0, cursor: 'pointer', backgroundColor: colors.accent, backgroundImage: iconUrl ? `url(${getUrl(iconUrl)})` : 'none', backgroundSize: 'cover', backgroundPosition: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '40px', color: '#fff' }}
                                    >
                                        {!iconUrl && serverName.trim().slice(0, 2).toUpperCase()}
                                    </button>
                                    <input ref={iconInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={handleIconPick} />
                                    <button type="button" onClick={() => iconInput.current?.click()} style={{ background: 'none', border: 'none', color: colors.accent, fontSize: '12px', cursor: 'pointer', padding: 0 }}>Görsel Yükle</button>
                                    {iconUrl && (
                                        <button type="button" onClick={handleIconRemove} style={{ background: 'none', border: 'none', color: mutedColor, fontSize: '12px', cursor: 'pointer', padding: 0 }}>Kaldır</button>
                                    )}
                                </div>
                            </div>

                            <button onClick={handleSaveOverview} disabled={saving || !serverName.trim() || serverName.trim() === server.name} style={{ marginTop: '40px', padding: '10px 20px', backgroundColor: '#3ba55c', color: '#fff', border: 'none', borderRadius: '3px', fontWeight: 'bold', cursor: 'pointer', opacity: (saving || !serverName.trim() || serverName.trim() === server.name) ? 0.5 : 1 }}>{saving ? 'Kaydediliyor…' : 'Değişiklikleri Kaydet'}</button>
                        </div>
                    )}

                    {/* ROLES TAB */}
                    {activeTab === 'roles' && (
                        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '20px' }}>Roller</h2>
                            <p style={{ color: mutedColor, marginBottom: '20px', fontSize: '14px' }}>Üyelerini gruplamak ve izin atamak için rolleri kullan.</p>

                            <div style={{ flex: 1, display: 'flex', border: `1px solid ${borderColor}`, borderRadius: '4px', overflow: 'hidden' }}>
                                {/* Role List */}
                                <div style={{ width: '200px', backgroundColor: sidebarColor, borderRight: `1px solid ${borderColor}`, display: 'flex', flexDirection: 'column' }}>
                                    <div style={{ padding: '10px', borderBottom: `1px solid ${borderColor}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span style={{ fontSize: '12px', fontWeight: 'bold', color: mutedColor }}>ROLLER</span>
                                        <button type="button" onClick={handleCreateRole} aria-label="Rol oluştur" title="Rol oluştur" style={{ cursor: 'pointer', fontSize: '16px', color: mutedColor, background: 'none', border: 'none', padding: '0 4px' }}>+</button>
                                    </div>
                                    <div style={{ flex: 1, overflowY: 'auto', padding: '10px' }}>
                                        {roles.map(role => (
                                            <button
                                                type="button"
                                                key={role.id}
                                                aria-pressed={selectedRole?.id === role.id}
                                                onClick={() => selectRole(role)}
                                                style={{
                                                    width: '100%', border: 'none', font: 'inherit', textAlign: 'left',
                                                    padding: '8px',
                                                    marginBottom: '2px',
                                                    borderRadius: '4px',
                                                    cursor: 'pointer',
                                                    backgroundColor: selectedRole?.id === role.id ? 'rgba(0,0,0,0.2)' : 'transparent',
                                                    color: selectedRole?.id === role.id ? textColor : mutedColor,
                                                    display: 'flex', alignItems: 'center', gap: '8px'
                                                }}
                                            >
                                                <div style={{ width: '12px', height: '12px', borderRadius: '50%', backgroundColor: role.color }}></div>
                                                {role.name}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {/* Role Edit */}
                                <div style={{ flex: 1, backgroundColor: bgColor, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                                    {selectedRole ? (
                                        <>
                                            {/* Scrollable top section */}
                                            <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
                                                <div style={{ marginBottom: '20px' }}>
                                                    <label style={{ display: 'block', color: mutedColor, fontSize: '12px', fontWeight: 'bold', marginBottom: '8px' }}>ROL ADI</label>
                                                    <input
                                                        value={editRoleName}
                                                        maxLength={32}
                                                        aria-label="Rol adı"
                                                        onChange={(e) => setEditRoleName(e.target.value)}
                                                        style={{ width: '100%', padding: '10px', backgroundColor: cardColor, border: `1px solid ${borderColor}`, color: textColor, borderRadius: '4px', outline: 'none', boxSizing: 'border-box' }}
                                                    />
                                                </div>
                                                <div style={{ marginBottom: '20px' }}>
                                                    <label style={{ display: 'block', color: mutedColor, fontSize: '12px', fontWeight: 'bold', marginBottom: '8px' }}>ROL RENGI</label>
                                                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                                                        <input type="color" value={editRoleColor} onChange={(e) => setEditRoleColor(e.target.value)} style={{ width: '50px', height: '40px', border: 'none', padding: 0, backgroundColor: 'transparent', cursor: 'pointer' }} />
                                                        <input value={editRoleColor} aria-label="Rol rengi (hex)" maxLength={7} onChange={(e) => setEditRoleColor(e.target.value)} style={{ padding: '10px', backgroundColor: cardColor, border: `1px solid ${borderColor}`, color: textColor, borderRadius: '4px', outline: 'none' }} />
                                                    </div>
                                                </div>

                                                {/* PERMISSIONS TOGGLES */}
                                                <div style={{ marginBottom: '10px' }}>
                                                    <label style={{ display: 'block', color: mutedColor, fontSize: '12px', fontWeight: 'bold', marginBottom: '15px' }}>YETKILER</label>
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                                                        {PERMISSIONS.map(perm => {
                                                            const isChecked = (editPermissions & perm.value) === perm.value;
                                                            return (
                                                                <div key={perm.value} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: '15px', borderBottom: `1px solid ${borderColor}` }}>
                                                                    <div>
                                                                        <div style={{ fontSize: '15px', fontWeight: 'bold', color: perm.color || textColor, marginBottom: '4px' }}>{perm.label}</div>
                                                                        <div style={{ fontSize: '12px', color: mutedColor }}>{perm.desc}</div>
                                                                    </div>
                                                                    <button
                                                                        type="button"
                                                                        role="switch"
                                                                        aria-checked={isChecked}
                                                                        aria-label={perm.label}
                                                                        onClick={() => togglePermission(perm.value)}
                                                                        style={{
                                                                            border: 'none', padding: 0,
                                                                            width: '40px', height: '20px', borderRadius: '10px',
                                                                            backgroundColor: isChecked ? '#3ba55c' : '#72767d',
                                                                            position: 'relative', cursor: 'pointer', transition: 'background-color 0.2s',
                                                                            flexShrink: 0, marginLeft: '16px'
                                                                        }}
                                                                    >
                                                                        <div style={{
                                                                            width: '16px', height: '16px', borderRadius: '50%', backgroundColor: '#fff',
                                                                            position: 'absolute', top: '2px', left: isChecked ? '22px' : '2px',
                                                                            transition: 'left 0.2s'
                                                                        }}></div>
                                                                    </button>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Sticky action buttons at bottom */}
                                            <div style={{ borderTop: `2px solid ${borderColor}`, padding: '16px 20px', display: 'flex', gap: '10px', backgroundColor: sidebarColor, flexShrink: 0 }}>
                                                <button
                                                    onClick={handleSaveRole}
                                                    style={{ padding: '10px 24px', backgroundColor: '#23a55a', color: '#fff', border: 'none', borderRadius: '4px', fontWeight: 600, cursor: 'pointer', fontSize: '14px' }}
                                                >
                                                    Değişiklikleri Kaydet
                                                </button>
                                                <button
                                                    onClick={handleDeleteRole}
                                                    style={{ padding: '10px 24px', backgroundColor: 'transparent', color: '#ed4245', border: '1px solid #ed4245', borderRadius: '3px', fontWeight: 'bold', cursor: 'pointer', fontSize: '14px' }}
                                                >
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><Trash2 size={15} aria-hidden="true" /> Rolü Sil</span>
                                                </button>
                                            </div>
                                        </>
                                    ) : (
                                        <div style={{ padding: '20px', color: mutedColor }}>Düzenlemek için bir rol seç.</div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* BANS TAB */}
                    {activeTab === 'bans' && (
                        <div>
                            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '8px' }}>Yasaklar</h2>
                            <p style={{ color: mutedColor, marginBottom: '20px', fontSize: '14px' }}>Yasaklanan üyeler davet koduyla tekrar katılamaz. Yasağı kaldırırsan yeniden katılabilirler.</p>
                            {bans === null ? (
                                <div style={{ color: mutedColor }}>Yükleniyor…</div>
                            ) : bans.length === 0 ? (
                                <div style={{ color: mutedColor, padding: '30px 0', textAlign: 'center' }}>Yasaklı kimse yok.</div>
                            ) : (
                                <ul style={{ listStyle: 'none', margin: 0, padding: 0, border: `1px solid ${borderColor}`, borderRadius: '6px' }}>
                                    {bans.map((b, i) => (
                                        <li key={b.user_id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 14px', borderTop: i ? `1px solid ${borderColor}` : 'none' }}>
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                <div style={{ fontWeight: 600 }}>{b.display_name || b.username} <span style={{ color: mutedColor, fontWeight: 400 }}>@{b.username}</span></div>
                                                <div style={{ fontSize: '12px', color: mutedColor }}>
                                                    {b.reason ? `Sebep: ${b.reason}` : 'Sebep belirtilmedi'}
                                                    {b.banned_at ? ` · ${new Date(b.banned_at.replace(' ', 'T') + 'Z').toLocaleString('tr-TR')}` : ''}
                                                </div>
                                            </div>
                                            <button type="button" onClick={() => handleUnban(b)} style={{ padding: '6px 12px', borderRadius: '4px', border: `1px solid ${borderColor}`, background: 'transparent', color: textColor, cursor: 'pointer' }}>Yasağı Kaldır</button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}

                    {activeTab === 'reports' && <ReportsSettings server={server} authToken={authState.token} colors={colors} />}
                    {activeTab === 'wordfilter' && <WordFilterSettings server={server} authToken={authState.token} colors={colors} />}

                    {/* AUDIT LOG TAB */}
                    {activeTab === 'audit' && (
                        <div>
                            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '8px' }}>Denetim Kaydı</h2>
                            <p style={{ color: mutedColor, marginBottom: '20px', fontSize: '14px' }}>Sunucuda yapılan yönetim işlemlerinin son 100 kaydı.</p>
                            {auditLog === null ? (
                                <div style={{ color: mutedColor }}>Yükleniyor…</div>
                            ) : auditLog.length === 0 ? (
                                <div style={{ color: mutedColor, padding: '30px 0', textAlign: 'center' }}>Henüz kayıt yok.</div>
                            ) : (
                                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                                    {auditLog.map(l => (
                                        <li key={l.id} style={{ padding: '8px 0', borderBottom: `1px solid ${borderColor}`, fontSize: '14px' }}>
                                            <strong>{l.display_name || l.username}</strong>{' '}
                                            {AUDIT_LABELS[l.action] || l.action.toLowerCase()}
                                            {l.details ? <span style={{ color: mutedColor }}> · {l.details}</span> : null}
                                            <div style={{ fontSize: '12px', color: mutedColor }}>{l.created_at ? new Date(l.created_at.replace(' ', 'T') + 'Z').toLocaleString('tr-TR') : ''}</div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}

                </div>

                {/* ESC to close hint */}
                <div style={{ position: 'absolute', top: '20px', right: '40px', display: 'flex', flexDirection: 'column', alignItems: 'center', opacity: 0.5 }}>
                    <div onClick={onClose} role="button" aria-label="Kapat" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') onClose(); }} style={{ width: '36px', height: '36px', boxSizing: 'border-box', borderRadius: '50%', border: `2px solid ${mutedColor}`, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: mutedColor }}><X size={18} aria-hidden="true" /></div>
                    <div style={{ fontSize: '12px', fontWeight: 'bold', marginTop: '5px', color: textColor }}>ESC</div>
                </div>
            </div>
        </div>
    );
};

export default ServerSettings;
