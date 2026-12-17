import React from 'react';

import { STATUS_COLORS, normalizeStatus } from '../../utils/presence';

/**
 * Presence dot with a distinct shape per status, so it can be told apart without colour:
 * online = solid, idle = crescent, dnd = bar, offline = ring.
 * `ring` is the colour of the surface behind it; it cuts the dot out of the avatar.
 */
const StatusDot = ({ status = 'online', size = 10, ring = 'var(--sz-sidebar)', style }) => {
    const s = normalizeStatus(status);
    const color = STATUS_COLORS[s];
    const border = Math.max(2, Math.round(size * 0.3));
    const outer = size + border * 2;
    return (
        <span
            aria-hidden="true"
            style={{
                position: 'absolute',
                width: outer,
                height: outer,
                boxSizing: 'border-box',
                borderRadius: '50%',
                border: `${border}px solid ${ring}`,
                background: color,
                overflow: 'hidden',
                ...style,
            }}
        >
            {s === 'idle' && (
                <span style={{ position: 'absolute', width: size * 0.62, height: size * 0.62, borderRadius: '50%', background: ring, top: -size * 0.08, left: -size * 0.08 }} />
            )}
            {s === 'dnd' && (
                <span style={{ position: 'absolute', width: size * 0.62, height: Math.max(2, size * 0.24), borderRadius: 2, background: ring, top: '50%', left: '50%', transform: 'translate(-50%, -50%)' }} />
            )}
            {s === 'offline' && (
                <span style={{ position: 'absolute', width: size * 0.45, height: size * 0.45, borderRadius: '50%', background: ring, top: '50%', left: '50%', transform: 'translate(-50%, -50%)' }} />
            )}
        </span>
    );
};

export default StatusDot;
