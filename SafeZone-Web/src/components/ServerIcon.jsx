import React from 'react';
import { BellOff, Users } from 'lucide-react';
import { getUrl } from '../utils/api';
import RailItem from './RailItem';
import { serverInitials as initials } from '../utils/serverLayout';


const ServerIcon = ({ server, selected, onClick, onContextMenu, onKeyDown, hasUnread, mentionCount = 0, muted = false }) => {
    const icon = server.icon_url || server.icon;
    const memberCount = server.member_count ?? null;
    const label = [
        server.name,
        mentionCount > 0 ? `${mentionCount} bahsetme` : null,
        hasUnread && !mentionCount ? 'okunmamış mesaj' : null,
        muted ? 'sessizde' : null,
    ].filter(Boolean).join(', ');

    return (
        <RailItem
            label={label}
            active={selected}
            unread={hasUnread}
            image={icon ? getUrl(icon) : null}
            onClick={onClick}
            onContextMenu={onContextMenu}
            onKeyDown={onKeyDown}
            railId={`s:${server.id}`}
            tooltip={(
                <>
                    <div className="sz-rail-tooltip-title">{server.name}</div>
                    {memberCount !== null && (
                        <div className="sz-rail-tooltip-sub"><Users size={12} aria-hidden="true" /> {memberCount} üye</div>
                    )}
                </>
            )}
            badge={mentionCount > 0 && (
                <span className="sz-rail-badge" aria-hidden="true">{mentionCount > 99 ? '99+' : mentionCount}</span>
            )}
            topBadge={muted && (
                <span className="sz-rail-muted" aria-hidden="true"><BellOff size={11} /></span>
            )}
        >
            <span className="sz-rail-initials">{initials(server.name)}</span>
        </RailItem>
    );
};

export default ServerIcon;
