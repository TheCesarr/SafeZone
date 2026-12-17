// Time helpers for the chat log.
//
// The server stores timestamps as UTC without a zone ("2026-12-17 10:05:00",
// SQLite CURRENT_TIMESTAMP / utcnow). `new Date()` would read that as *local*
// time, so mark zone-less values as UTC before parsing.
const NAIVE_TS = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

export const parseTs = (ts) => {
    if (!ts) return null;
    if (ts instanceof Date) return ts;
    const s = String(ts);
    const d = new Date(NAIVE_TS.test(s) ? s.replace(' ', 'T') + 'Z' : s);
    return isNaN(d) ? null : d;
};

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Local calendar day, for grouping and date separators. */
export const dayKey = (ts) => {
    const d = parseTs(ts);
    return d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : '';
};

/** "17 Aralık 2026" */
export const formatDay = (ts) => {
    const d = parseTs(ts);
    return d ? d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
};

/** "14:05" */
export const formatTime = (ts) => {
    const d = parseTs(ts);
    return d ? d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '';
};

/** Next to an author's name: "Bugün 14:05", "Dün 09:12" or "15.12.2026 14:05". */
export const formatStamp = (ts) => {
    const d = parseTs(ts);
    if (!d) return '';
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(d, now)) return `Bugün ${formatTime(d)}`;
    if (sameDay(d, yesterday)) return `Dün ${formatTime(d)}`;
    return `${d.toLocaleDateString('tr-TR')} ${formatTime(d)}`;
};

/** Tooltip: "17 Aralık 2026 Perşembe 14:05" */
export const formatFull = (ts) => {
    const d = parseTs(ts);
    return d ? d.toLocaleString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
};
