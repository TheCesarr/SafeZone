import React from 'react';
import { CircleCheck, CircleX, TriangleAlert, Info, X } from 'lucide-react';

const ICONS = {
    success: CircleCheck,
    error: CircleX,
    warning: TriangleAlert,
    info: Info,
};

const COLORS = {
    success: '#23a55a',
    error: '#f23f43',
    warning: '#f0b232',
    info: 'var(--sz-accent)',
};

const ToastContainer = ({ toasts, onRemove }) => {
    if (!toasts || toasts.length === 0) return null;

    return (
        <div style={{
            position: 'fixed',
            top: '20px',
            right: '20px',
            zIndex: 99999,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            pointerEvents: 'none',
        }}>
            {toasts.map(toast => (
                <div
                    key={toast.id}
                    style={{
                        pointerEvents: 'auto',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        padding: '12px 16px',
                        minWidth: '280px',
                        maxWidth: '420px',
                        background: 'var(--sz-panel)',
                        border: '1px solid var(--sz-divider)',
                        borderRadius: '8px',
                        boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                        color: 'var(--sz-text)',
                        fontSize: '14px',
                        animation: toast.exiting ? 'toastOut 0.3s ease-in forwards' : 'toastIn 0.35s cubic-bezier(0.21, 1.02, 0.73, 1) forwards',
                    }}
                >
                    {(() => {
                        const Icon = ICONS[toast.type] || ICONS.info;
                        return <Icon size={20} color={COLORS[toast.type] || COLORS.info} aria-hidden="true" />;
                    })()}
                    <span style={{ flex: 1, lineHeight: '1.4', wordBreak: 'break-word' }}>
                        {toast.message}
                    </span>
                    <button
                        type="button"
                        aria-label="Kapat"
                        onClick={() => onRemove(toast.id)}
                        style={{
                            cursor: 'pointer',
                            opacity: 0.6,
                            flexShrink: 0,
                            transition: 'opacity 0.15s',
                            padding: '2px',
                            display: 'flex',
                            background: 'transparent',
                            border: 'none',
                            color: 'inherit',
                        }}
                        onMouseEnter={e => e.currentTarget.style.opacity = 1}
                        onMouseLeave={e => e.currentTarget.style.opacity = 0.6}
                    >
                        <X size={16} aria-hidden="true" />
                    </button>
                </div>
            ))}
        </div>
    );
};

export default ToastContainer;
