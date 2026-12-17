import React, { useState, useEffect } from 'react';
import { getUrl } from '../utils/api';
import toast from '../utils/toast';
import { Trash2, X } from 'lucide-react';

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

const ServerSettings = ({ server, onClose, authState, colors, onRolesChanged }) => {
    const [activeTab, setActiveTab] = useState('overview'); // 'overview', 'roles'
    // Server Edit State
    const [serverName, setServerName] = useState(server.name);

    // Roles State
    const [roles, setRoles] = useState([]);
    const [selectedRole, setSelectedRole] = useState(null);
    const [editRoleName, setEditRoleName] = useState("");
    const [editRoleColor, setEditRoleColor] = useState("#99AAB5");
    const [editPermissions, setEditPermissions] = useState(0);

    useEffect(() => {
        if (activeTab === 'roles') {
            fetchRoles();
        }
        // fetchRoles is re-created each render; tab and server are what should trigger a reload
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, server.id]);

    // --- OVERVIEW ACTIONS ---
    const handleSaveOverview = async () => {
        if (!serverName.trim()) return toast.error("Sunucu adı boş olamaz!");

        try {
            const response = await fetch(getUrl(`/server/${server.id}/settings`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authState.token, name: serverName })
            });

            const data = await response.json();

            if (data.status === 'success') {
                toast.success("Sunucu ayarları güncellendi!");
                // Reload to refresh data (simplest approach for now)
                setTimeout(() => window.location.reload(), 1000);
            } else {
                toast.error(data.message || "Güncelleme başarısız.");
            }
        } catch (error) {
            console.error(error);
            toast.error("Bir hata oluştu.");
        }
    };

    // --- ROLES ACTIONS ---
    const fetchRoles = async (targetRoleId = null) => {
        try {
            const res = await fetch(getUrl(`/server/${server.id}/roles`));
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
            await fetch(getUrl(`/server/${server.id}/roles/${selectedRole.id}?token=${authState.token}`), { method: 'DELETE' });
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
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: bgColor, zIndex: 2000, display: 'flex', color: textColor }}>
            {/* LEFT SIDEBAR */}
            <div style={{ width: '280px', backgroundColor: sidebarColor, display: 'flex', flexDirection: 'column' }}>
                <div style={{ padding: '20px', fontSize: '12px', fontWeight: 'bold', color: mutedColor, userSelect: 'none' }}>
                    {server.name.toUpperCase()}
                </div>
                <div
                    onClick={() => setActiveTab('overview')}
                    style={{ padding: '6px 20px', margin: '0 10px', borderRadius: '4px', cursor: 'pointer', backgroundColor: activeTab === 'overview' ? 'rgba(0,0,0,0.2)' : 'transparent', color: activeTab === 'overview' ? textColor : mutedColor }}
                >
                    Genel Görünüm
                </div>
                <div
                    onClick={() => setActiveTab('roles')}
                    style={{ padding: '6px 20px', margin: '2px 10px', borderRadius: '4px', cursor: 'pointer', backgroundColor: activeTab === 'roles' ? 'rgba(0,0,0,0.2)' : 'transparent', color: activeTab === 'roles' ? textColor : mutedColor }}
                >
                    Roller
                </div>

                <div style={{ marginTop: 'auto', padding: '20px' }}>
                    <div style={{ height: '1px', backgroundColor: borderColor, marginBottom: '10px' }}></div>
                    <div
                        onClick={onClose}
                        style={{ padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', color: mutedColor, display: 'flex', alignItems: 'center', gap: '5px' }}
                        className="interactive-button"
                    >
                        <span>⬅️</span> Geri Dön
                    </div>
                </div>
            </div>

            {/* RIGHT CONTENT */}
            <div style={{ flex: 1, backgroundColor: bgColor, display: 'flex', flexDirection: 'column' }}>
                <div style={{ padding: '60px 40px', maxWidth: '800px', width: '100%', height: '100%', overflowY: 'auto' }}>

                    {/* OVERVIEW TAB */}
                    {activeTab === 'overview' && (
                        <div>
                            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '20px' }}>Sunucu Genel Görünümü</h2>

                            <div style={{ display: 'flex', gap: '40px' }}>
                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', color: mutedColor, fontSize: '12px', fontWeight: 'bold', marginBottom: '8px' }}>SUNUCU ADI</label>
                                    <input
                                        value={serverName}
                                        onChange={(e) => setServerName(e.target.value)}
                                        style={{ width: '100%', padding: '10px', backgroundColor: cardColor, border: `1px solid ${borderColor}`, color: textColor, borderRadius: '4px', outline: 'none' }}
                                    />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                                    <div style={{ width: '100px', height: '100px', borderRadius: '50%', backgroundColor: colors.accent, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '40px', color: '#fff' }}>
                                        {server.name.slice(0, 2).toUpperCase()}
                                    </div>
                                    <div style={{ fontSize: '12px', color: mutedColor }}>Görsel Yükle (Yakında)</div>
                                </div>
                            </div>

                            <button onClick={handleSaveOverview} style={{ marginTop: '40px', padding: '10px 20px', backgroundColor: '#3ba55c', color: '#fff', border: 'none', borderRadius: '3px', fontWeight: 'bold', cursor: 'pointer' }}>Değişiklikleri Kaydet</button>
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
                                        <div onClick={handleCreateRole} style={{ cursor: 'pointer', fontSize: '16px', color: mutedColor }}>+</div>
                                    </div>
                                    <div style={{ flex: 1, overflowY: 'auto', padding: '10px' }}>
                                        {roles.map(role => (
                                            <div
                                                key={role.id}
                                                onClick={() => selectRole(role)}
                                                style={{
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
                                            </div>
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
                                                        onChange={(e) => setEditRoleName(e.target.value)}
                                                        style={{ width: '100%', padding: '10px', backgroundColor: cardColor, border: `1px solid ${borderColor}`, color: textColor, borderRadius: '4px', outline: 'none', boxSizing: 'border-box' }}
                                                    />
                                                </div>
                                                <div style={{ marginBottom: '20px' }}>
                                                    <label style={{ display: 'block', color: mutedColor, fontSize: '12px', fontWeight: 'bold', marginBottom: '8px' }}>ROL RENGI</label>
                                                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                                                        <input type="color" value={editRoleColor} onChange={(e) => setEditRoleColor(e.target.value)} style={{ width: '50px', height: '40px', border: 'none', padding: 0, backgroundColor: 'transparent', cursor: 'pointer' }} />
                                                        <input value={editRoleColor} onChange={(e) => setEditRoleColor(e.target.value)} style={{ padding: '10px', backgroundColor: cardColor, border: `1px solid ${borderColor}`, color: textColor, borderRadius: '4px', outline: 'none' }} />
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
                                                                    <div
                                                                        onClick={() => togglePermission(perm.value)}
                                                                        style={{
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
                                                                    </div>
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
