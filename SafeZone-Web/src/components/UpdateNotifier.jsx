import React, { useState, useEffect } from 'react';
import { Download } from 'lucide-react';
import { RELEASES_URL } from '../utils/links';

// electron-updater hands over the GitHub release notes as HTML (or a list of them).
// Only their text is shown; DOMParser does not run scripts.
function notesToText(notes) {
    const html = Array.isArray(notes) ? notes.map(n => n?.note || '').join('\n') : String(notes || '');
    if (!html.trim()) return '';
    const text = new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
    return text.replace(/\s+/g, ' ').trim();
}

const UpdateNotifier = ({ colors }) => {
    const [updateStatus, setUpdateStatus] = useState(null); // 'available', 'downloading', 'downloaded'
    const [version, setVersion] = useState('');
    const [progress, setProgress] = useState(0);
    const [notes, setNotes] = useState('');

    useEffect(() => {
        if (!window.SAFEZONE_API) return;

        window.SAFEZONE_API.onUpdateAvailable((info) => {
            setVersion(info?.version || 'Yeni Sürüm');
            setNotes(notesToText(info?.releaseNotes));
            setUpdateStatus('available');
        });

        window.SAFEZONE_API.onUpdateProgress((prog) => {
            setUpdateStatus('downloading');
            setProgress(Math.round(prog.percent));
        });

        window.SAFEZONE_API.onUpdateDownloaded((info) => {
            setVersion(info?.version || 'Yeni Sürüm');
            if (info?.releaseNotes) setNotes(notesToText(info.releaseNotes));
            setUpdateStatus('downloaded');
        });
    }, []);

    if (!updateStatus) return null;

    return (
        <div style={{
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            background: colors.card,
            padding: '20px',
            borderRadius: '8px',
            boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
            zIndex: 9999,
            width: '320px',
            border: `1px solid ${colors.accent}40`,
            fontFamily: 'inherit'
        }}>
            <h3 style={{ margin: '0 0 10px 0', fontSize: '16px', color: colors.text, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Download size={18} color={colors.accent} aria-hidden="true" />
                {updateStatus === 'available' && 'Güncelleme Bulundu'}
                {updateStatus === 'downloading' && 'Güncelleme İndiriliyor'}
                {updateStatus === 'downloaded' && 'Güncelleme Hazır!'}
            </h3>

            {notes && (
                <div style={{ margin: '0 0 12px', fontSize: '13px', color: colors.text, lineHeight: 1.5 }}>
                    <strong style={{ display: 'block', marginBottom: 4 }}>Neler yeni?</strong>
                    {notes.length > 220 ? `${notes.slice(0, 220)}…` : notes}{' '}
                    <a href={`${RELEASES_URL}/tag/v${encodeURIComponent(version)}`} target="_blank" rel="noopener noreferrer" style={{ color: colors.accent }}>Tüm notlar</a>
                </div>
            )}

            {updateStatus === 'available' && (
                <p style={{ margin: 0, fontSize: '14px', color: '#b9bbbe' }}>
                    v{version} indiriliyor. Arka planda hazırlanıyor, indirme sırasında uygulamayı kullanmaya devam edebilirsiniz.
                </p>
            )}

            {updateStatus === 'downloading' && (
                <div>
                    <p style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#b9bbbe' }}>
                        v{version} indiriliyor...
                    </p>
                    <div style={{ width: '100%', height: '6px', background: '#333', borderRadius: '3px', overflow: 'hidden' }}>
                        <div style={{ width: `${progress}%`, height: '100%', background: colors.accent, transition: 'width 0.2s' }} />
                    </div>
                    <p style={{ margin: '8px 0 0 0', fontSize: '12px', color: colors.accent, textAlign: 'right', fontWeight: 'bold' }}>
                        %{progress}
                    </p>
                </div>
            )}

            {updateStatus === 'downloaded' && (
                <div>
                    <p style={{ margin: '0 0 15px 0', fontSize: '14px', color: '#b9bbbe' }}>
                        v{version} kuruluma hazır. SafeZone'un güncellenmesi için uygulamayı yeniden başlatın.
                    </p>
                    <button
                        onClick={() => window.SAFEZONE_API.installUpdate()}
                        style={{
                            width: '100%',
                            padding: '12px',
                            background: colors.accent,
                            color: '#fff',
                            border: 'none',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            fontWeight: 'bold',
                            transition: 'opacity 0.2s'
                        }}
                        onMouseOver={(e) => e.target.style.opacity = 0.8}
                        onMouseOut={(e) => e.target.style.opacity = 1}
                    >
                        Güncelle ve Yeniden Başlat
                    </button>
                </div>
            )}
        </div>
    );
};

export default UpdateNotifier;
