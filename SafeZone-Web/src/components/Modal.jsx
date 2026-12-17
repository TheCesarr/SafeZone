import React, { useEffect } from 'react';
import { X } from 'lucide-react';

const Modal = ({ title, onClose, children, width = '400px', colors, zIndex = 10000 }) => {

    // Handle Escape Key
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose]);

    // Flat dialog on the chat background colour
    const safeBg = colors?.background || 'var(--sz-background)';
    const textColor = colors?.text || 'white';
    
    return (
        <div
            onClick={onClose}
            style={{
                position: 'fixed',
                top: 0, left: 0, right: 0, bottom: 0,
                backgroundColor: 'rgba(0,0,0,0.7)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex,
                animation: 'fadeIn 0.2s ease-out'
            }}
        >
            <div
                className="glass-modal animate-scale-in"
                onClick={(e) => e.stopPropagation()}
                style={{
                    width: width,
                    padding: '24px',
                    color: textColor,
                    backgroundColor: safeBg,
                    border: `1px solid ${colors?.divider || 'rgba(255,255,255,0.06)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px'
                }}
            >
                {title && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 700 }}>{title}</h2>
                        <button
                            onClick={onClose}
                            className="interactive-button"
                            aria-label="Kapat"
                            style={{ background: 'transparent', border: 'none', color: colors?.textMuted || '#aaa', padding: '4px', display: 'flex', borderRadius: '4px' }}
                        >
                            <X size={22} aria-hidden="true" />
                        </button>
                    </div>
                )}

                {children}
            </div>
        </div>
    );
};

export default Modal;
