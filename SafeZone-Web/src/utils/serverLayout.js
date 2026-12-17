// Server rail layout: the user's own order of servers, with folders.
//
// Saved form (server-side, /user/server-layout):
//   ["<server id>", { id: "f-…", name: "Oyun", color: "#7b61ff", servers: ["<id>", …] }, …]
// Working form (entries):
//   [{ type: 'server', id }, { type: 'folder', id, name, color, servers: [id, …] }, …]

// First entry is the default: SafeZone violet
export const FOLDER_COLORS = ['#7b61ff', '#4f6bed', '#eb459e', '#ed4245', '#f0b232', '#23a55a', '#1abc9c', '#3498db', '#607d8b'];
export const FOLDER_COLOR_NAMES = ['SafeZone moru', 'Çivit', 'Pembe', 'Kırmızı', 'Sarı', 'Yeşil', 'Turkuaz', 'Mavi', 'Gri'];

// "Test Sunucusu" -> "TS", "safezone" -> "SA"
export const serverInitials = (name = '') => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toLocaleUpperCase('tr');
    return name.slice(0, 2).toLocaleUpperCase('tr');
};

export const newFolderId = () => `f-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Saved layout + the servers I'm in → entries. Unknown ids drop out; new servers go last (join order). */
export function mergeLayout(layout, serverIds) {
    const known = new Set(serverIds);
    const used = new Set();
    const out = [];
    for (const item of Array.isArray(layout) ? layout : []) {
        if (typeof item === 'string') {
            if (known.has(item) && !used.has(item)) { used.add(item); out.push({ type: 'server', id: item }); }
        } else if (item && Array.isArray(item.servers)) {
            const servers = item.servers.filter(id => known.has(id) && !used.has(id));
            servers.forEach(id => used.add(id));
            if (servers.length) out.push({ type: 'folder', id: item.id, name: item.name || '', color: item.color || null, servers });
        }
    }
    for (const id of serverIds) if (!used.has(id)) out.push({ type: 'server', id });
    return out;
}

export const toLayout = (entries) =>
    entries.map(e => (e.type === 'server' ? e.id : { id: e.id, name: e.name || '', color: e.color || null, servers: e.servers }));

/** Folder that holds this server, if any. */
export const folderOf = (entries, serverId) => entries.find(e => e.type === 'folder' && e.servers.includes(serverId)) || null;

// Take a server out of wherever it is; folders left empty disappear.
const withoutServer = (entries, sid) => entries
    .map(e => (e.type === 'folder' ? { ...e, servers: e.servers.filter(x => x !== sid) } : e))
    .filter(e => (e.type === 'folder' ? e.servers.length > 0 : e.id !== sid));

const topIndex = (entries, ref) => entries.findIndex(e => e.type === ref.kind && e.id === ref.id);

/**
 * Apply a drag & drop.
 *  drag: { kind: 'server' | 'folder', id }
 *  drop: { pos: 'before' | 'after' | 'merge' | 'into', ref: { kind, id, folderId? } }
 *    before/after: next to ref (inside ref's folder when ref.folderId is set)
 *    merge: server onto a top-level server → new folder with both
 *    into: server onto a folder → appended to it
 */
export function applyDrop(entries, drag, drop, makeId = newFolderId) {
    const { pos, ref } = drop;
    if (!ref || (drag.kind === ref.kind && drag.id === ref.id)) return entries;

    if (drag.kind === 'folder') {
        // Folders only move between top-level entries
        const target = ref.folderId ? { kind: 'folder', id: ref.folderId } : ref;
        if (target.kind === 'folder' && target.id === drag.id) return entries;
        const folder = entries.find(e => e.type === 'folder' && e.id === drag.id);
        if (!folder) return entries;
        const rest = entries.filter(e => e !== folder);
        let i = topIndex(rest, target);
        if (i === -1) return entries;
        if (pos === 'after' || pos === 'into' || pos === 'merge') i += 1;
        return [...rest.slice(0, i), folder, ...rest.slice(i)];
    }

    const sid = drag.id;
    if (pos === 'into' && ref.kind === 'folder') {
        const rest = withoutServer(entries, sid);
        return rest.map(e => (e.type === 'folder' && e.id === ref.id ? { ...e, servers: [...e.servers, sid] } : e));
    }

    if (ref.folderId) {
        // Next to a server inside a folder (merge inside a folder just means "after it")
        const rest = withoutServer(entries, sid);
        return rest.map(e => {
            if (e.type !== 'folder' || e.id !== ref.folderId) return e;
            let i = e.servers.indexOf(ref.id);
            if (i === -1) return e;
            if (pos !== 'before') i += 1;
            return { ...e, servers: [...e.servers.slice(0, i), sid, ...e.servers.slice(i)] };
        });
    }

    if (pos === 'merge' && ref.kind === 'server') {
        const rest = withoutServer(entries, sid);
        const i = topIndex(rest, ref);
        if (i === -1) return entries;
        const folder = { type: 'folder', id: makeId(), name: '', color: null, servers: [ref.id, sid] };
        return [...rest.slice(0, i), folder, ...rest.slice(i + 1)];
    }

    const rest = withoutServer(entries, sid);
    let i = topIndex(rest, ref);
    if (i === -1) return entries;
    if (pos !== 'before') i += 1;
    return [...rest.slice(0, i), { type: 'server', id: sid }, ...rest.slice(i)];
}

/**
 * Keyboard move (Alt+↑ / Alt+↓). Inside a folder a server moves within it and
 * steps out at either end; at the top level entries swap places (folders aren't entered).
 */
export function moveByStep(entries, item, dir) {
    if (item.kind === 'server') {
        const folder = folderOf(entries, item.id);
        if (folder) {
            const i = folder.servers.indexOf(item.id);
            const j = i + dir;
            if (j >= 0 && j < folder.servers.length) {
                const servers = [...folder.servers];
                [servers[i], servers[j]] = [servers[j], servers[i]];
                return entries.map(e => (e === folder ? { ...folder, servers } : e));
            }
            // Step out of the folder, next to it
            return applyDrop(entries, item, { pos: dir < 0 ? 'before' : 'after', ref: { kind: 'folder', id: folder.id } });
        }
    }
    const i = topIndex(entries, item);
    const j = i + dir;
    if (i === -1 || j < 0 || j >= entries.length) return entries;
    const next = [...entries];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
}

export const updateFolder = (entries, folderId, patch) =>
    entries.map(e => (e.type === 'folder' && e.id === folderId ? { ...e, ...patch } : e));

/** Remove the folder, leaving its servers in its place. */
export const dissolveFolder = (entries, folderId) =>
    entries.flatMap(e => (e.type === 'folder' && e.id === folderId ? e.servers.map(id => ({ type: 'server', id })) : [e]));
