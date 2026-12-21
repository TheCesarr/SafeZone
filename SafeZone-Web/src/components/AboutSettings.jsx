import React, { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import toast from '../utils/toast';
import { SITE_URL, RELEASES_URL, PRIVACY_URL, TERMS_URL, RELEASE_API } from '../utils/links';
import { errorReportsEnabled, loadErrorReportPref, setErrorReportsEnabled } from '../utils/errorReport';

/**
 * Release notes are plain Markdown from GitHub. They are shown as text (never as HTML):
 * "## " lines become headings, "- " / "* " lines list items, everything else paragraphs.
 */
export function ReleaseNotes({ text }) {
    const blocks = [];
    let list = null;
    String(text || '').replace(/\r/g, '').split('\n').forEach((raw) => {
        const line = raw.trim();
        const item = line.match(/^[-*]\s+(.*)$/);
        if (item) {
            if (!list) { list = []; blocks.push({ type: 'list', items: list }); }
            list.push(item[1].replace(/\*\*(.+?)\*\*/g, '$1'));
            return;
        }
        list = null;
        if (!line) return;
        const head = line.match(/^#{1,6}\s+(.*)$/);
        blocks.push(head ? { type: 'head', text: head[1] } : { type: 'p', text: line.replace(/\*\*(.+?)\*\*/g, '$1') });
    });
    return (
        <div className="sz-notes">
            {blocks.map((b, i) => {
                if (b.type === 'list') return <ul key={i}>{b.items.map((t, j) => <li key={j}>{t}</li>)}</ul>;
                if (b.type === 'head') return <h4 key={i}>{b.text}</h4>;
                return <p key={i}>{b.text}</p>;
            })}
        </div>
    );
}

const LINKS = [
    { href: SITE_URL, label: 'Web sitesi' },
    { href: RELEASES_URL, label: 'Tüm sürümler' },
    { href: PRIVACY_URL, label: 'Gizlilik Politikası' },
    { href: TERMS_URL, label: 'Kullanım Koşulları' },
];

const AboutSettings = () => {
    const version = __APP_VERSION__;
    const [notes, setNotes] = useState({ state: 'loading', text: '' });
    const canCheck = !!window.SAFEZONE_API?.checkForUpdates;
    const [reports, setReports] = useState(errorReportsEnabled());
    useEffect(() => { loadErrorReportPref().then(setReports); }, []);
    const toggleReports = (on) => {
        setReports(on);
        setErrorReportsEnabled(on).catch(() => toast.error('Ayar kaydedilemedi.'));
    };

    useEffect(() => {
        let alive = true;
        fetch(RELEASE_API(version), { headers: { Accept: 'application/vnd.github+json' } })
            .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
            .then(rel => { if (alive) setNotes({ state: 'ok', text: rel.body || '' }); })
            .catch(() => { if (alive) setNotes({ state: 'error', text: '' }); });
        return () => { alive = false; };
    }, [version]);

    const checkUpdates = () => {
        window.SAFEZONE_API.checkForUpdates();
        toast.info('Güncellemeler denetleniyor. Yeni sürüm varsa sağ altta görünecek.');
    };

    return (
        <div className="sz-set-narrow">
            <div className="sz-about-head">
                <img src="icon.png" alt="" width="56" height="56" />
                <div>
                    <div className="sz-about-name">SafeZone</div>
                    <div className="sz-about-version">Sürüm {version}</div>
                </div>
                {canCheck && (
                    <button type="button" className="sz-btn" onClick={checkUpdates} style={{ marginLeft: 'auto' }}>
                        <RefreshCw size={16} aria-hidden="true" /> Güncellemeleri Denetle
                    </button>
                )}
            </div>

            <section className="sz-set-section">
                <h3 className="sz-set-label">Bu sürümde neler var</h3>
                {notes.state === 'loading' && <p className="sz-set-hint" role="status">Sürüm notları yükleniyor…</p>}
                {notes.state === 'error' && <p className="sz-set-hint">Sürüm notlarına şu an ulaşılamadı.</p>}
                {notes.state === 'ok' && (notes.text.trim()
                    ? <ReleaseNotes text={notes.text} />
                    : <p className="sz-set-hint">Bu sürüm için not yazılmamış.</p>)}
            </section>

            <section className="sz-set-section">
                <h3 className="sz-set-label">Hata raporları</h3>
                <label className="sz-set-row">
                    <span>
                        <span className="sz-set-row-label">Hata raporlarını gönder</span>
                        <span className="sz-set-row-desc">
                            Uygulama çökerse ya da bir hata olursa, ne bozulduğu (hata mesajı, sürüm, işletim sistemi)
                            SafeZone sunucusuna gönderilir. Mesajların ve kişisel bilgilerin gönderilmez.
                        </span>
                    </span>
                    <span className="sz-switch">
                        <input type="checkbox" role="switch" checked={reports} onChange={e => toggleReports(e.target.checked)} />
                        <span aria-hidden="true" />
                    </span>
                </label>
            </section>

            <section className="sz-set-section">
                <h3 className="sz-set-label">Bağlantılar</h3>
                <div className="sz-about-links">
                    {LINKS.map(l => (
                        <a key={l.href} className="sz-btn" href={l.href} target="_blank" rel="noopener noreferrer">
                            {l.label} <ExternalLink size={14} aria-hidden="true" />
                        </a>
                    ))}
                </div>
            </section>
        </div>
    );
};

export default AboutSettings;
