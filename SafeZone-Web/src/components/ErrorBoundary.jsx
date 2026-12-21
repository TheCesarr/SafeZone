import { Component } from 'react';
import { reportError } from '../utils/errorReport';

// A failed lazy chunk (usually: the app was updated while it was open) is fixed by a reload.
const isChunkError = (err) => /dynamically imported module|Loading chunk|Failed to fetch/i.test(String(err?.message || err));

/**
 * Catches render errors so one broken component no longer blanks the whole app.
 *  - Without onClose: full-screen fallback with a reload button (wraps the whole app).
 *  - With onClose: a small card over a panel (settings, server settings) that can be closed
 *    or retried while the rest of the app keeps working.
 */
export default class ErrorBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error, info) {
        console.error('[SafeZone] Arayüz hatası:', error, info?.componentStack);
        if (!isChunkError(error)) reportError('arayuz', error, info?.componentStack || '');
    }

    retry = () => this.setState({ error: null });

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;

        const chunk = isChunkError(error);
        const detail = String(error?.message || error);

        if (this.props.onClose) {
            return (
                <div className="sz-crash-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="sz-crash-panel-title">
                    <div className="sz-crash-card">
                        <h2 id="sz-crash-panel-title">{this.props.title || 'Bu panel açılamadı'}</h2>
                        <p>{chunk
                            ? 'Uygulama güncellenmiş olabilir. Yeniden yükleyince düzelir.'
                            : 'Beklenmedik bir hata oldu. Uygulamanın geri kalanı çalışmaya devam ediyor.'}</p>
                        <details><summary>Hata ayrıntısı</summary><code>{detail}</code></details>
                        <div className="sz-crash-actions">
                            {chunk
                                ? <button type="button" className="sz-btn is-primary" onClick={() => window.location.reload()}>Yeniden Yükle</button>
                                : <button type="button" className="sz-btn is-primary" onClick={this.retry}>Tekrar Dene</button>}
                            <button type="button" className="sz-btn" onClick={() => { this.retry(); this.props.onClose(); }}>Kapat</button>
                        </div>
                    </div>
                </div>
            );
        }

        return (
            <div className="sz-crash-screen" role="alert">
                <div className="sz-crash-card">
                    <h1>Bir şeyler ters gitti</h1>
                    <p>{chunk
                        ? 'Uygulama güncellenmiş olabilir. Yeniden yükleyince düzelir.'
                        : 'SafeZone beklenmedik bir hatayla karşılaştı. Yeniden yüklemek genelde sorunu çözer; oturumun açık kalır.'}</p>
                    <details><summary>Hata ayrıntısı</summary><code>{detail}</code></details>
                    <div className="sz-crash-actions">
                        <button type="button" className="sz-btn is-primary" onClick={() => window.location.reload()}>Yeniden Yükle</button>
                    </div>
                </div>
            </div>
        );
    }
}
