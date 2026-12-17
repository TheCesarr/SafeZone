from fastapi import APIRouter
from models import ChannelCreate, ChannelRename, ChannelDelete, ChannelPermissions
from database import get_db_connection
from utils import log_event, check_permission, create_audit_log, PERM_MANAGE_CHANNELS, safe_error
from state import broadcast_lobby_update, enforce_room_access
import uuid
import sqlite3

router = APIRouter(prefix="/channel", tags=["channel"])

@router.post("/create")
async def create_channel(data: ChannelCreate):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # 2. Check permission (MANAGE_CHANNELS)
        if not check_permission(user['id'], data.server_id, PERM_MANAGE_CHANNELS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Kanalları Yönet)"}
        
        # 3. Create Channel
        channel_id = str(uuid.uuid4())
        category_id = getattr(data, 'category_id', None)
        c.execute("INSERT INTO channels (id, server_id, name, type, category_id) VALUES (?, ?, ?, ?, ?)",
                 (channel_id, data.server_id, data.channel_name, data.channel_type, category_id))
        
        conn.commit()
        conn.close()
        
        log_event("CHANNEL", f"Channel created: {data.channel_name} ({channel_id}) in server {data.server_id}")
        create_audit_log(data.server_id, user['id'], "CHANNEL_CREATE", "CHANNEL", channel_id, data.channel_name)
        
        # Broadcast lobby update to all server members
        await broadcast_lobby_update()
        
        return {"status": "success", "channel_id": channel_id}
        
    except Exception as e:
        import traceback
        traceback.print_exc()
        return safe_error(e)

# Slow mode steps offered in the channel settings (seconds, 0 = off, at most 6 hours)
SLOWMODE_CHOICES = {0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600}


@router.post("/rename")
async def rename_channel(data: ChannelRename):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # 2. Get channel's server and check ownership
        c.execute("SELECT server_id FROM channels WHERE id = ?", (data.channel_id,))
        channel = c.fetchone()
        if not channel:
            conn.close()
            return {"status": "error", "message": "Channel not found"}

        # Check Permission (MANAGE_CHANNELS)
        if not check_permission(user['id'], channel['server_id'], PERM_MANAGE_CHANNELS):
             conn.close()
             return {"status": "error", "message": "Yetkiniz yok! (Kanalları Yönet)"}
        
        new_name = (data.new_name or '').strip()[:100]
        if not new_name:
            conn.close()
            return {"status": "error", "message": "Kanal adı boş olamaz."}
        c.execute("UPDATE channels SET name = ? WHERE id = ?", (new_name, data.channel_id))
        if data.topic is not None:
            c.execute("UPDATE channels SET topic = ? WHERE id = ?", (data.topic.strip()[:1024], data.channel_id))
        if data.slowmode is not None:
            if data.slowmode not in SLOWMODE_CHOICES:
                conn.close()
                return {"status": "error", "message": "Geçersiz yavaş mod süresi."}
            c.execute("UPDATE channels SET slowmode = ? WHERE id = ?", (data.slowmode, data.channel_id))
        conn.commit()
        conn.close()
        
        create_audit_log(channel['server_id'], user['id'], "CHANNEL_RENAME", "CHANNEL", data.channel_id, new_name)
        await broadcast_lobby_update()  # name/topic change reaches every member's list
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/delete")
async def delete_channel(data: ChannelDelete):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user: conn.close(); return {"status":"error", "message":"Invalid token"}
        
        c.execute("SELECT server_id, name FROM channels WHERE id = ?", (data.channel_id,))
        channel = c.fetchone()
        if not channel: conn.close(); return {"status":"error", "message":"Channel not found"}
        
        if not check_permission(user['id'], channel['server_id'], PERM_MANAGE_CHANNELS):
            conn.close(); return {"status":"error", "message":"Yetkiniz yok! (Kanalları Yönet)"}
            
        c.execute("DELETE FROM channel_messages WHERE channel_id = ?", (data.channel_id,))
        c.execute("DELETE FROM notification_settings WHERE target_type = 'channel' AND target_id = ?", (data.channel_id,))
        c.execute("DELETE FROM channels WHERE id = ?", (data.channel_id,))
        conn.commit()
        conn.close()
        
        create_audit_log(channel['server_id'], user['id'], "CHANNEL_DELETE", "CHANNEL", data.channel_id, channel['name'])
        # Empty its text/voice room, then refresh everyone's lists
        await enforce_room_access(channel['server_id'], deleted_channel_ids=[data.channel_id])
        return {"status":"success"}
    except Exception as e:
        return safe_error(e, "delete_channel")

@router.post("/permissions")
async def set_channel_permissions(data: ChannelPermissions):
    """
    Lock/unlock a channel. When locked, only members with one of `role_ids`
    (plus owner, SysAdmin, ADMINISTRATOR and MANAGE_CHANNELS) can see and join it.
    """
    try:
        conn = get_db_connection()
        c = conn.cursor()

        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        c.execute("SELECT server_id, name FROM channels WHERE id = ?", (data.channel_id,))
        channel = c.fetchone()
        if not channel:
            conn.close()
            return {"status": "error", "message": "Channel not found"}
        server_id = channel['server_id']

        if not check_permission(user['id'], server_id, PERM_MANAGE_CHANNELS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Kanalları Yönet)"}

        # Only roles of this same server may be attached
        role_ids = sorted(set(data.role_ids)) if data.is_private else []
        if role_ids:
            placeholders = ",".join("?" * len(role_ids))
            c.execute(f"SELECT id FROM roles WHERE server_id = ? AND id IN ({placeholders})", (server_id, *role_ids))
            valid = {row['id'] for row in c.fetchall()}
            if valid != set(role_ids):
                conn.close()
                return {"status": "error", "message": "Geçersiz rol seçimi."}

        c.execute("UPDATE channels SET is_private = ? WHERE id = ?", (1 if data.is_private else 0, data.channel_id))
        c.execute("DELETE FROM channel_role_access WHERE channel_id = ?", (data.channel_id,))
        c.executemany("INSERT INTO channel_role_access (channel_id, role_id) VALUES (?, ?)",
                      [(data.channel_id, rid) for rid in role_ids])
        conn.commit()
        conn.close()

        detail = f"locked, roles={role_ids}" if data.is_private else "unlocked"
        log_event("CHANNEL", f"Permissions for {channel['name']} ({data.channel_id}): {detail}")
        create_audit_log(server_id, user['id'], "CHANNEL_PERMISSIONS", "CHANNEL", data.channel_id, detail)

        # Kick anyone now unauthorised out of the open room, then refresh everyone's channel list
        await enforce_room_access(server_id)
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "set_channel_permissions")

# --- FAZ 4: CATEGORY MANAGEMENT ---

@router.post("/category/create")
async def create_category(data: dict):
    """Create a channel category."""
    try:
        token = data.get('token')
        server_id = data.get('server_id')
        name = data.get('name')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_CHANNELS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        # Get next position
        c.execute("SELECT MAX(position) as max_pos FROM categories WHERE server_id = ?", (server_id,))
        row = c.fetchone()
        new_pos = (row['max_pos'] or 0) + 1
        
        cat_id = str(uuid.uuid4())
        c.execute("INSERT INTO categories (id, server_id, name, position) VALUES (?, ?, ?, ?)",
                  (cat_id, server_id, name, new_pos))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "CATEGORY_CREATE", "CATEGORY", cat_id, name)
        await broadcast_lobby_update()
        
        return {"status": "success", "category_id": cat_id, "position": new_pos}
    except Exception as e:
        return safe_error(e)

@router.post("/category/rename")
async def rename_category(data: dict):
    """Rename a category."""
    try:
        token = data.get('token')
        category_id = data.get('category_id')
        new_name = data.get('name')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        c.execute("SELECT server_id FROM categories WHERE id = ?", (category_id,))
        cat = c.fetchone()
        if not cat:
            conn.close()
            return {"status": "error", "message": "Category not found"}
        
        if not check_permission(user['id'], cat['server_id'], PERM_MANAGE_CHANNELS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        c.execute("UPDATE categories SET name = ? WHERE id = ?", (new_name, category_id))
        conn.commit()
        conn.close()
        
        await broadcast_lobby_update()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/category/delete")
async def delete_category(data: dict):
    """Delete a category (channels move to uncategorized)."""
    try:
        token = data.get('token')
        category_id = data.get('category_id')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        c.execute("SELECT server_id FROM categories WHERE id = ?", (category_id,))
        cat = c.fetchone()
        if not cat:
            conn.close()
            return {"status": "error", "message": "Category not found"}
        
        if not check_permission(user['id'], cat['server_id'], PERM_MANAGE_CHANNELS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        # Move channels to uncategorized
        c.execute("UPDATE channels SET category_id = NULL WHERE category_id = ?", (category_id,))
        c.execute("DELETE FROM categories WHERE id = ?", (category_id,))
        conn.commit()
        conn.close()
        
        await broadcast_lobby_update()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/reorder")
async def reorder_channels(data: dict):
    """Reorder channels and categories. Expects {token, server_id, channels: [{id, position, category_id}]}"""
    try:
        token = data.get('token')
        server_id = data.get('server_id')
        channels = data.get('channels', [])
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_CHANNELS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        for ch in channels:
            c.execute("UPDATE channels SET position = ?, category_id = ? WHERE id = ? AND server_id = ?",
                      (ch.get('position', 0), ch.get('category_id'), ch['id'], server_id))
        
        conn.commit()
        conn.close()
        
        await broadcast_lobby_update()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)
