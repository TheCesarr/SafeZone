import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getUrl } from '../utils/api';
import { mergeLayout, toLayout } from '../utils/serverLayout';
import toast from '../utils/toast';

const SAVE_DELAY_MS = 400;

/**
 * The user's server rail order + folders, saved on the server so it follows them
 * across devices. Changes show at once and are saved shortly after (batched).
 */
export const useServerLayout = (token, servers) => {
    const [layout, setLayout] = useState([]);
    const saveTimer = useRef(null);
    const pending = useRef(null);

    useEffect(() => {
        if (!token) { setLayout([]); return; }
        let cancelled = false;
        fetch(`${getUrl('/user/server-layout')}?token=${encodeURIComponent(token)}`)
            .then(r => r.json())
            .then(d => { if (!cancelled && d.status === 'success') setLayout(d.layout || []); })
            .catch(() => { /* offline: join order */ });
        return () => { cancelled = true; };
    }, [token]);

    const flush = useCallback(() => {
        clearTimeout(saveTimer.current);
        const body = pending.current;
        pending.current = null;
        if (!body || !token) return;
        fetch(getUrl('/user/server-layout'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, layout: body }),
        })
            .then(r => r.json())
            .then(d => { if (d.status !== 'success') throw new Error(d.message); })
            .catch(() => toast.error('Sunucu sıralaması kaydedilemedi.'));
    }, [token]);

    // Save what's pending when leaving
    useEffect(() => () => flush(), [flush]);

    const serverIds = useMemo(() => servers.map(s => s.id), [servers]);
    const entries = useMemo(() => mergeLayout(layout, serverIds), [layout, serverIds]);

    const commit = useCallback((nextEntries) => {
        const next = toLayout(nextEntries);
        setLayout(next);
        pending.current = next;
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(flush, SAVE_DELAY_MS);
    }, [flush]);

    return { entries, commit };
};
