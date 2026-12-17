import React, { useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * One entry in the server rail: a 48px button with the white bar on its left
 * (short when unread, taller on hover/focus, full height when active), a name
 * tooltip that is portalled to <body> so the rail's overflow can't clip it, and
 * an optional badge in the corner.
 */
const RailItem = ({
    label,            // accessible name, also the tooltip title
    tooltip,          // optional richer tooltip body (defaults to the label)
    active = false,
    unread = false,
    tint,             // hover / active colour (defaults to the accent)
    iconColor,        // idle icon colour
    image,            // optional picture filling the button (server icon, avatar)
    badge,            // node placed in the bottom-right corner
    topBadge,         // node placed in the top-right corner
    onClick,
    onContextMenu,
    onKeyDown,
    railId,           // data-rail-id on the button, to give focus back after a move
    expanded,         // aria-expanded (folders)
    className = '',
    style,
    children,
}) => {
    const [tip, setTip] = useState(null); // { x, y } while hovered / focused

    const showTip = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setTip({ x: r.right + 14, y: r.top + r.height / 2 });
    };
    const hideTip = () => setTip(null);
    // A drag starting on this item shouldn't leave its tooltip behind
    const onDragStartCapture = () => setTip(null);

    return (
        <div className={`sz-rail-item${active ? ' is-active' : ''}${unread ? ' is-unread' : ''} ${className}`} style={style} onDragStartCapture={onDragStartCapture}>
            <span className="sz-rail-pill" aria-hidden="true" />
            <button
                type="button"
                className={`sz-rail-btn${image ? ' has-image' : ''}`}
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => { hideTip(); onClick?.(e); }}
                onContextMenu={onContextMenu}
                onKeyDown={onKeyDown}
                data-rail-id={railId}
                aria-expanded={expanded}
                onMouseEnter={showTip}
                onMouseLeave={hideTip}
                onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) showTip(e); }}
                onBlur={hideTip}
                style={{
                    ...(tint ? { '--rail-tint': tint } : null),
                    ...(iconColor ? { '--rail-icon': iconColor } : null),
                }}
            >
                <span className="sz-rail-face">
                    {image ? <img src={image} alt="" draggable={false} /> : children}
                </span>
                {badge}
                {topBadge}
            </button>
            {tip && createPortal(
                <div className="sz-rail-tooltip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
                    {tooltip || <div className="sz-rail-tooltip-title">{label}</div>}
                </div>,
                document.body
            )}
        </div>
    );
};

export default RailItem;
