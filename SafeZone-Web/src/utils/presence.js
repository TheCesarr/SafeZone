export const STATUS_LABELS = {
    online: 'Çevrim İçi',
    idle: 'Boşta',
    dnd: 'Rahatsız Etmeyin',
    offline: 'Çevrim Dışı',
};

export const STATUS_COLORS = {
    online: 'var(--sz-success, #23a55a)',
    idle: '#f0b232',
    dnd: 'var(--sz-error, #f23f43)',
    offline: '#80848e',
};

// Invisible users look offline to everyone else.
export const normalizeStatus = (status) => (STATUS_COLORS[status] ? status : (status === 'invisible' ? 'offline' : 'online'));
