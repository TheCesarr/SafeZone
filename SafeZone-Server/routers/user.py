from fastapi import APIRouter, UploadFile, File, Form
from database import get_db_connection
from utils import validate_upload, ALLOWED_IMAGE_EXTS, safe_error, check_server_membership, check_channel_access, check_permission, PERM_MENTION_EVERYONE
from models import NotificationSetting
import uuid
import os
import sqlite3
from state import broadcast_room_update, invalidate_cached_user
import re
import json

MAX_DISPLAY_NAME = 32
HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")

router = APIRouter(prefix="/user", tags=["user"])

# Ensure uploads directory
os.makedirs("uploads", exist_ok=True)

@router.post("/profile/update")
async def update_profile(data: dict):
    try:
        token = data.get('token')
        new_display_name = data.get('display_name')
        new_color = data.get('avatar_color')
        
        if not token:
            return {"status": "error", "message": "Token required"}
            
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # 2. Validate, then update fields.
        # The colour ends up in other people's CSS, so only a plain #rrggbb is accepted:
        # anything else (e.g. url(...)) could make every viewer fetch an outside address.
        if new_display_name is not None:
            new_display_name = " ".join(str(new_display_name).split())
            if not new_display_name or len(new_display_name) > MAX_DISPLAY_NAME:
                conn.close()
                return {"status": "error", "message": f"Görünen isim 1-{MAX_DISPLAY_NAME} karakter olmalı."}
        if new_color is not None and not HEX_COLOR.fullmatch(str(new_color)):
            conn.close()
            return {"status": "error", "message": "Geçersiz renk."}

        if new_display_name:
            c.execute("UPDATE users SET display_name = ? WHERE id = ?", (new_display_name, user['id']))
            
        if new_color:
            c.execute("UPDATE users SET avatar_color = ? WHERE id = ?", (new_color.lower(), user['id']))

        # Back to the coloured initials (there was no way to drop an uploaded picture)
        if data.get('remove_avatar') is True:
            c.execute("UPDATE users SET avatar_url = NULL WHERE id = ?", (user['id'],))
            
        conn.commit()
        
        # 3. Fetch updated user to return
        c.execute("SELECT username, display_name, avatar_color, avatar_url FROM users WHERE id = ?", (user['id'],))
        updated_user = c.fetchone()
        conn.close()
        
        invalidate_cached_user()  # display data changed
        await broadcast_room_update()
        
        return {
            "status": "success", 
            "user": {
                "username": updated_user['username'],
                "display_name": updated_user['display_name'],
                "avatar_color": updated_user['avatar_color'] or '#7b61ff',
                "avatar_url": updated_user['avatar_url']
            }
        }
    except Exception as e:
        return safe_error(e)

@router.post("/profile/avatar")
async def upload_avatar(token: str = Form(...), file: UploadFile = File(...)):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id, username FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # 2. Read content + validate (size, extension, magic bytes)
        content = await file.read()
        is_valid, err_msg = validate_upload(content, file.filename, ALLOWED_IMAGE_EXTS)
        if not is_valid:
            conn.close()
            return {"status": "error", "message": err_msg}

        # 3. Save File
        ext = file.filename.rsplit('.', 1)[-1].lower()
        filename = f"{user['id']}_{uuid.uuid4().hex[:8]}.{ext}"
        filepath = os.path.join("uploads", filename)
        
        with open(filepath, "wb") as f:
            f.write(content)
            
        # 3. Update DB
        avatar_url = f"/uploads/{filename}"
        c.execute("UPDATE users SET avatar_url = ? WHERE id = ?", (avatar_url, user['id']))
        conn.commit()
        
        c.execute("SELECT avatar_url FROM users WHERE id = ?", (user['id'],))
        updated_user = c.fetchone()
        conn.close()
        invalidate_cached_user()  # online lists show the new picture
        await broadcast_room_update()

        return {"status": "success", "avatar_url": updated_user['avatar_url']}
        
    except Exception as e:
        return safe_error(e)

@router.post("/status")
async def update_status(data: dict):
    """Update user online status (online, idle, dnd, offline)."""
    try:
        token = data.get('token')
        new_status = data.get('status', 'online')
        
        if new_status not in ['online', 'idle', 'dnd', 'offline']:
            return {"status": "error", "message": "Invalid status"}
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        c.execute("UPDATE users SET status = ? WHERE id = ?", (new_status, user['id']))
        conn.commit()
        conn.close()
        invalidate_cached_user()
        await broadcast_room_update()
        
        return {"status": "success", "user_status": new_status}
    except Exception as e:
        return safe_error(e)

@router.get("/profile/{username}")
async def get_user_profile(username: str, token: str):
    """Get a user's public profile."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        if not c.fetchone():
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        c.execute("""
            SELECT username, display_name, discriminator, avatar_color, avatar_url, status
            FROM users WHERE username = ?
        """, (username,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "User not found"}
        
        profile = dict(user)
        
        # Get mutual servers
        c.execute("""
            SELECT s.id, s.name, s.icon_url 
            FROM servers s
            JOIN members m1 ON s.id = m1.server_id
            JOIN members m2 ON s.id = m2.server_id
            JOIN users u1 ON m1.user_id = u1.id AND u1.id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))
            JOIN users u2 ON m2.user_id = u2.id AND u2.username = ?
        """, (token, username))
        profile['mutual_servers'] = [dict(row) for row in c.fetchall()]
        
        conn.close()
        return {"status": "success", "profile": profile}
    except Exception as e:
        return safe_error(e)

@router.post("/avatar")
async def upload_avatar(token: str = Form(...), file: UploadFile = File(...)):
    from utils import validate_upload, ALLOWED_IMAGE_EXTS
    import os
    import time
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id, username FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Geçersiz token"}
            
        validated_file = await validate_upload(file, ALLOWED_IMAGE_EXTS)
        
        upload_dir = "uploads/avatars"
        os.makedirs(upload_dir, exist_ok=True)
        
        ext = validated_file.filename.split('.')[-1]
        filename = f"avatar_{user['id']}_{int(time.time())}.{ext}"
        filepath = os.path.join(upload_dir, filename)
        
        with open(filepath, "wb") as buffer:
            buffer.write(await validated_file.read())
            
        avatar_url = f"/uploads/avatars/{filename}"
        
        c.execute("UPDATE users SET avatar_url = ? WHERE id = ?", (avatar_url, user['id']))
        conn.commit()
        conn.close()
        
        invalidate_cached_user()  # display data changed
        await broadcast_room_update()
        
        return {"status": "success", "avatar_url": avatar_url}
        
    except Exception as e:
        return safe_error(e)

from typing import Optional
from pydantic import BaseModel
class StatusUpdateParam(BaseModel):
    token: str
    preferred_status: str
    custom_status: Optional[str] = None  # null = no custom status (str-only rejected it with 422)

@router.put("/status")
async def update_status(data: StatusUpdateParam):
    try:
        if data.preferred_status not in ['online', 'idle', 'dnd', 'invisible']:
            return {"status": "error", "message": "Geçersiz durum"}
            
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Geçersiz token"}
            
        custom = (data.custom_status or '').strip()[:128] or None
        # Invisible: show offline right away (the lobby socket does the same)
        live_status = 'offline' if data.preferred_status == 'invisible' else data.preferred_status
        c.execute("UPDATE users SET preferred_status = ?, custom_status = ?, status = ? WHERE id = ?",
                 (data.preferred_status, custom, live_status, user['id']))
        conn.commit()
        conn.close()
        
        invalidate_cached_user()  # display data changed
        await broadcast_room_update()
        
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)


# --- NOTIFICATION SETTINGS (per user, synced across devices) ---

@router.get("/notification-settings")
async def get_notification_settings(token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT target_type, target_id, level, muted_until FROM notification_settings WHERE user_id = ?", (user['id'],))
        settings = [dict(r) for r in c.fetchall()]
        conn.close()
        return {"status": "success", "settings": settings}
    except Exception as e:
        return safe_error(e, "get_notification_settings")


@router.post("/notification-settings")
async def set_notification_setting(data: NotificationSetting):
    """Set level/mute for one server or channel. level=None and muted_until=None clears it (inherit)."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        allowed = (check_server_membership(user['id'], data.target_id) if data.target_type == 'server'
                   else check_channel_access(user['id'], data.target_id))
        if not allowed:
            conn.close()
            return {"status": "error", "message": "Erişim yok."}
        if data.muted_until is not None and data.muted_until < 0:
            conn.close()
            return {"status": "error", "message": "Geçersiz süre."}

        if data.level is None and data.muted_until is None:
            c.execute("DELETE FROM notification_settings WHERE user_id = ? AND target_type = ? AND target_id = ?",
                      (user['id'], data.target_type, data.target_id))
        else:
            c.execute("""INSERT INTO notification_settings (user_id, target_type, target_id, level, muted_until)
                         VALUES (?, ?, ?, ?, ?)
                         ON CONFLICT(user_id, target_type, target_id)
                         DO UPDATE SET level = excluded.level, muted_until = excluded.muted_until""",
                      (user['id'], data.target_type, data.target_id, data.level, data.muted_until))
        conn.commit()
        conn.close()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "set_notification_setting")



# --- READ STATES (unread badges that survive reloads) ---------------------------
# A row holds the newest message id the user has seen in a channel or DM. With no row
# yet, the baseline is "everything up to now is read", so turning this on doesn't flood
# everyone with old unread badges.

_EVERYONE_RE = re.compile(r'@(everyone|here)\b')
UNREAD_SCAN_LIMIT = 500  # newest unread messages looked at for @mentions per channel


def _token_user(c, token):
    c.execute("SELECT id, username FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
    return c.fetchone()


def _mentions(text, username):
    """Whole-word, case-insensitive @username (same rule as the client's mentionsUser)."""
    return bool(re.search(r'(^|[^\w])@' + re.escape(username) + r'(?![\wğüşöçıİĞÜŞÖÇ])', text or '', re.IGNORECASE))


@router.get("/read-states")
async def get_read_states(token: str):
    """Unread count + mention count per accessible text channel, and DM partners with unread messages."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        me = _token_user(c, token)
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        uid, uname = me['id'], me['username']

        c.execute("SELECT target, last_read_id FROM read_states WHERE user_id = ?", (uid,))
        states = {r['target']: r['last_read_id'] for r in c.fetchall()}
        new_rows = []

        # Channels
        c.execute("""SELECT ch.id, ch.server_id FROM channels ch
                     JOIN members m ON m.server_id = ch.server_id AND m.user_id = ?
                     JOIN servers s ON s.id = ch.server_id AND s.deleted_at IS NULL
                     WHERE ch.type = 'text'""", (uid,))
        channels = {}
        everyone_ok = {}  # (sender_id, server_id) -> may use @everyone
        for ch in c.fetchall():
            cid, sid = ch['id'], ch['server_id']
            key = f"ch:{cid}"
            if key not in states:
                c.execute("SELECT COALESCE(MAX(id), 0) AS m FROM channel_messages WHERE channel_id = ?", (cid,))
                new_rows.append((uid, key, c.fetchone()['m']))
                continue
            last = states[key]
            c.execute("SELECT COUNT(*) AS n FROM channel_messages WHERE channel_id = ? AND id > ? AND sender_id != ?", (cid, last, uid))
            count = c.fetchone()['n']
            if not count or not check_channel_access(uid, cid):
                continue
            c.execute("""SELECT cm.content, cm.sender_id, r.sender_id AS reply_sender
                         FROM channel_messages cm LEFT JOIN channel_messages r ON r.id = cm.reply_to_id
                         WHERE cm.channel_id = ? AND cm.id > ? AND cm.sender_id != ?
                         ORDER BY cm.id DESC LIMIT ?""", (cid, last, uid, UNREAD_SCAN_LIMIT))
            mentions = 0
            for m in c.fetchall():
                hit = m['reply_sender'] == uid or _mentions(m['content'], uname)
                if not hit and _EVERYONE_RE.search(m['content'] or ''):
                    k = (m['sender_id'], sid)
                    if k not in everyone_ok:
                        everyone_ok[k] = check_permission(m['sender_id'], sid, PERM_MENTION_EVERYONE)
                    hit = everyone_ok[k]
                mentions += 1 if hit else 0
            channels[cid] = {"count": count, "mentions": mentions}

        # DMs
        c.execute("""SELECT u.id, u.username, MAX(m.id) AS last_id FROM messages m
                     JOIN users u ON u.id = m.sender_id
                     WHERE m.receiver_id = ? GROUP BY u.id""", (uid,))
        dms = []
        for row in c.fetchall():
            key = f"dm:{row['id']}"
            if key not in states:
                new_rows.append((uid, key, row['last_id']))
            elif row['last_id'] > states[key]:
                dms.append(row['username'])

        if new_rows:
            c.executemany("INSERT OR IGNORE INTO read_states (user_id, target, last_read_id) VALUES (?, ?, ?)", new_rows)
            conn.commit()
        conn.close()
        return {"status": "success", "channels": channels, "dms": dms}
    except Exception as e:
        return safe_error(e, "get_read_states")


class ReadAck(BaseModel):
    token: str
    channel_id: str | None = None
    dm: str | None = None           # partner username
    message_id: int | None = None   # newest message seen; default: the newest that exists


@router.post("/read-states/ack")
async def ack_read_state(data: ReadAck):
    """Mark a channel or DM as read up to message_id (never moves backwards)."""
    try:
        if bool(data.channel_id) == bool(data.dm):
            return {"status": "error", "message": "channel_id veya dm gerekli"}
        conn = get_db_connection()
        c = conn.cursor()
        me = _token_user(c, data.token)
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        uid = me['id']

        if data.channel_id:
            if not check_channel_access(uid, data.channel_id):
                conn.close()
                return {"status": "error", "message": "Erişim yok"}
            key = f"ch:{data.channel_id}"
            c.execute("SELECT COALESCE(MAX(id), 0) AS m FROM channel_messages WHERE channel_id = ?", (data.channel_id,))
        else:
            c.execute("SELECT id FROM users WHERE username = ?", (data.dm,))
            partner = c.fetchone()
            if not partner:
                conn.close()
                return {"status": "error", "message": "Kullanıcı bulunamadı"}
            key = f"dm:{partner['id']}"
            c.execute("""SELECT COALESCE(MAX(id), 0) AS m FROM messages
                         WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)""",
                      (partner['id'], uid, uid, partner['id']))
        newest = c.fetchone()['m']
        upto = min(data.message_id, newest) if data.message_id else newest
        c.execute("""INSERT INTO read_states (user_id, target, last_read_id) VALUES (?, ?, ?)
                     ON CONFLICT(user_id, target) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)""",
                  (uid, key, upto))
        conn.commit()
        c.execute("SELECT last_read_id FROM read_states WHERE user_id = ? AND target = ?", (uid, key))
        stored = c.fetchone()['last_read_id']
        conn.close()
        return {"status": "success", "last_read_id": stored}
    except Exception as e:
        return safe_error(e, "ack_read_state")



# --- SERVER RAIL LAYOUT (order + folders, per user) ----------------------------
# layout: list of server ids and folders, top to bottom:
#   ["<server id>", {"id": "f-…", "name": "Oyun", "color": "#5865f2", "servers": ["<id>", …]}, …]
# Servers missing from it are shown after it by join date (the client merges).

MAX_LAYOUT_ITEMS = 300
MAX_FOLDER_NAME = 32
_HEX = re.compile(r"#[0-9a-fA-F]{6}")
_FOLDER_ID = re.compile(r"[A-Za-z0-9_-]{1,40}")


def _clean_layout(raw, allowed: set):
    """Keep only well-formed entries for servers the user is in; each server once."""
    if not isinstance(raw, list):
        return None
    seen, out = set(), []

    def take(sid):
        if isinstance(sid, str) and sid in allowed and sid not in seen:
            seen.add(sid)
            return True
        return False

    for item in raw[:MAX_LAYOUT_ITEMS]:
        if isinstance(item, str):
            if take(item):
                out.append(item)
        elif isinstance(item, dict) and isinstance(item.get("servers"), list):
            fid = item.get("id")
            if not isinstance(fid, str) or not _FOLDER_ID.fullmatch(fid):
                continue
            servers = [x for x in item["servers"][:MAX_LAYOUT_ITEMS] if take(x)]
            if not servers:
                continue
            name = item.get("name")
            name = " ".join(name.split())[:MAX_FOLDER_NAME] if isinstance(name, str) else ""
            color = item.get("color") if isinstance(item.get("color"), str) and _HEX.fullmatch(item["color"]) else None
            out.append({"id": fid, "name": name, "color": color, "servers": servers})
    return out


def _member_server_ids(c, uid):
    c.execute("""SELECT s.id FROM servers s JOIN members m ON m.server_id = s.id
                 WHERE m.user_id = ? AND s.deleted_at IS NULL""", (uid,))
    return {r['id'] for r in c.fetchall()}


@router.get("/server-layout")
async def get_server_layout(token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        me = _token_user(c, token)
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT layout FROM server_layouts WHERE user_id = ?", (me['id'],))
        row = c.fetchone()
        layout = []
        if row:
            try:
                layout = _clean_layout(json.loads(row['layout']), _member_server_ids(c, me['id'])) or []
            except ValueError:
                layout = []
        conn.close()
        return {"status": "success", "layout": layout}
    except Exception as e:
        return safe_error(e, "get_server_layout")


class LayoutSave(BaseModel):
    token: str
    layout: list


@router.post("/server-layout")
async def save_server_layout(data: LayoutSave):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        me = _token_user(c, data.token)
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        layout = _clean_layout(data.layout, _member_server_ids(c, me['id']))
        if layout is None:
            conn.close()
            return {"status": "error", "message": "Geçersiz düzen"}
        c.execute("""INSERT INTO server_layouts (user_id, layout) VALUES (?, ?)
                     ON CONFLICT(user_id) DO UPDATE SET layout = excluded.layout""",
                  (me['id'], json.dumps(layout, ensure_ascii=False)))
        conn.commit()
        conn.close()
        return {"status": "success", "layout": layout}
    except Exception as e:
        return safe_error(e, "save_server_layout")


# ── User Blocking ──────────────────────────────────────────────────────────────

@router.post("/block")
async def block_user(data: dict):
    """Block a user — they can no longer DM you and you can no longer DM them."""
    try:
        token = data.get('token')
        target_username = data.get('username')
        if not token or not target_username:
            return {"status": "error", "message": "Missing fields"}

        conn = get_db_connection()
        c = conn.cursor()

        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        me = c.fetchone()
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        c.execute("SELECT id FROM users WHERE username = ?", (target_username,))
        target = c.fetchone()
        if not target:
            conn.close()
            return {"status": "error", "message": "User not found"}

        if me['id'] == target['id']:
            conn.close()
            return {"status": "error", "message": "Cannot block yourself"}

        c.execute(
            "INSERT OR IGNORE INTO block_list (blocker_id, blocked_id) VALUES (?, ?)",
            (me['id'], target['id'])
        )
        conn.commit()
        conn.close()
        return {"status": "success", "message": f"{target_username} engellendi."}
    except Exception as e:
        return safe_error(e)


@router.post("/unblock")
async def unblock_user(data: dict):
    """Remove a block."""
    try:
        token = data.get('token')
        target_username = data.get('username')
        if not token or not target_username:
            return {"status": "error", "message": "Missing fields"}

        conn = get_db_connection()
        c = conn.cursor()

        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        me = c.fetchone()
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        c.execute("SELECT id FROM users WHERE username = ?", (target_username,))
        target = c.fetchone()
        if not target:
            conn.close()
            return {"status": "error", "message": "User not found"}

        c.execute(
            "DELETE FROM block_list WHERE blocker_id = ? AND blocked_id = ?",
            (me['id'], target['id'])
        )
        conn.commit()
        conn.close()
        return {"status": "success", "message": f"{target_username} engellemesi kaldırıldı."}
    except Exception as e:
        return safe_error(e)


@router.post("/blocked")
async def get_blocked_list(data: dict):
    """Return the list of users the caller has blocked."""
    try:
        token = data.get('token')
        if not token:
            return {"status": "error", "message": "Missing token"}

        conn = get_db_connection()
        c = conn.cursor()

        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        me = c.fetchone()
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        c.execute("""
            SELECT u.username, u.display_name, u.discriminator, u.avatar_url, u.avatar_color
            FROM block_list bl
            JOIN users u ON bl.blocked_id = u.id
            WHERE bl.blocker_id = ?
        """, (me['id'],))
        blocked = [dict(row) for row in c.fetchall()]
        conn.close()
        return {"status": "success", "blocked": blocked}
    except Exception as e:
        return safe_error(e)

