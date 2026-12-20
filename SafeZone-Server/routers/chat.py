from fastapi import APIRouter, WebSocket, WebSocketDisconnect, UploadFile, File, Form, Query
from database import get_db_connection, DB_NAME
from utils import log_event, check_permission, create_audit_log, PERM_MANAGE_MESSAGES, PERM_MANAGE_CHANNELS, PERM_VIEW_CHANNELS, PERM_SEND_MESSAGES, PERM_ATTACH_FILES, PERM_MENTION_EVERYONE, check_channel_membership, check_channel_access, check_server_membership, validate_upload, ALLOWED_CHAT_EXTS, safe_error, get_session, touch_session
from routers.moderation import blocked_by_word_filter, WORD_FILTER_MESSAGE
from state import lobby, rooms, VoiceRoom, broadcast_room_update, broadcast_user_list, notify_channel_message, cache_user_status, update_cached_status, remove_cached_user
import sqlite3
import json
import uuid
import os
import re
import urllib.request
import datetime
import asyncio
import time

router = APIRouter(tags=["chat"])

# --- Helper ---
async def broadcast(room, message: str):
    for conn in room.active_connections:
        try:
            await conn['ws'].send_text(message)
        except:
            pass # Handle disconnected clients

# --- HTTP Endpoints ---

@router.get("/channel/{channel_id}/voice-log")
async def get_voice_log(channel_id: str, token: str, limit: int = 50):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        # 2. Authorization: must have VIEW_CHANNELS permission in that server
        c.execute("SELECT server_id FROM channels WHERE id = ?", (channel_id,))
        channel = c.fetchone()
        if not channel or not check_channel_access(user['id'], channel_id):
            conn.close()
            return {"status": "error", "message": "Odayı görüntüleme yetkiniz yok."}
        
        # 3. Fetch logs
        c.execute(
            "SELECT user_id, action, timestamp FROM voice_logs WHERE channel_id = ? ORDER BY timestamp DESC LIMIT ?",
            (channel_id, min(limit, 200))
        )
        rows = c.fetchall()
        conn.close()
        return {"status": "success", "logs": [dict(r) for r in rows]}
    except Exception as e:
        return {"status": "error", "message": "Sunucu hatası"}

@router.get("/channel/{channel_id}/messages")
async def get_channel_messages(channel_id: str, token: str, before: int = None, limit: int = 100, before_id: int = None):
    # The client paginates with ?before_id=..., older code used ?before=...: accept both
    before = before or before_id
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        # 2. Authorization: must have VIEW_CHANNELS permission in that server
        c.execute("SELECT server_id FROM channels WHERE id = ?", (channel_id,))
        channel = c.fetchone()
        if not channel or not check_channel_access(user['id'], channel_id):
            conn.close()
            return {"status": "error", "message": "Odayı görüntüleme yetkiniz yok."}
        
        # 3. Get Messages (with pagination)
        if before:
            c.execute('''
                SELECT cm.id, cm.content, cm.timestamp, cm.attachment_url, cm.attachment_type, 
                       cm.attachment_name, cm.edited_at, cm.reply_to_id, cm.is_pinned, u.username as sender
                FROM channel_messages cm
                JOIN users u ON cm.sender_id = u.id
                WHERE cm.channel_id = ? AND cm.id < ?
                ORDER BY cm.timestamp DESC, cm.id DESC
                LIMIT ?
            ''', (channel_id, before, min(limit, 100)))
        else:
            c.execute('''
                SELECT cm.id, cm.content, cm.timestamp, cm.attachment_url, cm.attachment_type, 
                       cm.attachment_name, cm.edited_at, cm.reply_to_id, cm.is_pinned, u.username as sender
                FROM channel_messages cm
                JOIN users u ON cm.sender_id = u.id
                WHERE cm.channel_id = ?
                ORDER BY cm.timestamp DESC, cm.id DESC
                LIMIT ?
            ''', (channel_id, min(limit, 100)))
        
        rows = c.fetchall()
        msg_ids = [row['id'] for row in rows]
        
        # 3. Fetch reactions for these messages
        reactions_map = {}
        if msg_ids:
            placeholders = ','.join(['?'] * len(msg_ids))
            c.execute(f'''
                SELECT mr.message_id, mr.emoji, u.username
                FROM message_reactions mr
                JOIN users u ON mr.user_id = u.id
                WHERE mr.message_id IN ({placeholders})
            ''', msg_ids)
            for r in c.fetchall():
                mid = r['message_id']
                if mid not in reactions_map:
                    reactions_map[mid] = {}
                emoji = r['emoji']
                if emoji not in reactions_map[mid]:
                    reactions_map[mid][emoji] = []
                reactions_map[mid][emoji].append(r['username'])
        
        # 4. Fetch reply-to info
        reply_ids = [row['reply_to_id'] for row in rows if row['reply_to_id']]
        reply_map = {}
        if reply_ids:
            placeholders = ','.join(['?'] * len(reply_ids))
            c.execute(f'''
                SELECT cm.id, cm.content, u.username as sender
                FROM channel_messages cm
                JOIN users u ON cm.sender_id = u.id
                WHERE cm.id IN ({placeholders})
            ''', reply_ids)
            for r in c.fetchall():
                reply_map[r['id']] = {"id": r['id'], "sender": r['sender'], "text": r['content'][:100]}
        
        messages = []
        for row in rows:
            msg = {
                "id": row['id'],
                "sender": row['sender'],
                "text": row['content'],
                "timestamp": row['timestamp'],
                "attachment_url": row['attachment_url'],
                "attachment_type": row['attachment_type'],
                "attachment_name": row['attachment_name'],
                "edited_at": row['edited_at'],
                "is_pinned": bool(row['is_pinned']),
                "reactions": reactions_map.get(row['id'], {}),
                "reply_to": reply_map.get(row['reply_to_id'])
            }
            messages.append(msg)
        
        messages.reverse()  # Back to chronological order
            
        conn.close()
        return {"status": "success", "messages": messages}
    except Exception as e:
        return safe_error(e)

# --- SEARCH ---
@router.get("/channel/{channel_id}/messages/search")
async def search_channel_messages(channel_id: str, token: str, q: str, limit: int = 30):
    try:
        if not q or len(q.strip()) < 2:
            return {"status": "error", "message": "Arama terimi en az 2 karakter olmalı"}
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT server_id FROM channels WHERE id = ?", (channel_id,))
        channel = c.fetchone()
        if not channel or not check_channel_access(user['id'], channel_id):
            conn.close()
            return {"status": "error", "message": "Erişim reddedildi"}
        c.execute('''
            SELECT cm.id, cm.content, cm.timestamp, cm.attachment_url, cm.attachment_type,
                   cm.attachment_name, cm.edited_at, cm.reply_to_id, cm.is_pinned, u.username as sender
            FROM channel_messages cm
            JOIN users u ON cm.sender_id = u.id
            WHERE cm.channel_id = ? AND cm.content LIKE ?
            ORDER BY cm.timestamp DESC, cm.id DESC
            LIMIT ?
        ''', (channel_id, f'%{q.strip()}%', min(limit, 50)))
        rows = c.fetchall()
        conn.close()
        results = [{
            "id": r['id'], "sender": r['sender'], "text": r['content'],
            "timestamp": r['timestamp'], "is_pinned": bool(r['is_pinned']),
            "attachment_url": r['attachment_url'], "attachment_type": r['attachment_type']
        } for r in rows]
        return {"status": "success", "results": results, "query": q}
    except Exception as e:
        return safe_error(e)

# --- PIN / UNPIN ---
@router.post("/message/{message_id}/pin")
async def pin_message(message_id: int, token: str, channel_id: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg:
            conn.close()
            return {"status": "error", "message": "Mesaj bulunamadı"}
        c.execute("SELECT server_id FROM channels WHERE id = ?", (msg['channel_id'],))
        ch = c.fetchone()
        if not ch or not check_channel_access(user['id'], msg['channel_id'], PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok"}
        c.execute("UPDATE channel_messages SET is_pinned = 1 WHERE id = ?", (message_id,))
        conn.commit()
        conn.close()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/message/{message_id}/unpin")
async def unpin_message(message_id: int, token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg:
            conn.close()
            return {"status": "error", "message": "Mesaj bulunamadı"}
        c.execute("SELECT server_id FROM channels WHERE id = ?", (msg['channel_id'],))
        ch = c.fetchone()
        if not ch or not check_channel_access(user['id'], msg['channel_id'], PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok"}
        c.execute("UPDATE channel_messages SET is_pinned = 0 WHERE id = ?", (message_id,))
        conn.commit()
        conn.close()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.get("/channel/{channel_id}/pins")
async def get_pinned_messages(channel_id: str, token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT server_id FROM channels WHERE id = ?", (channel_id,))
        ch = c.fetchone()
        if not ch or not check_channel_access(user['id'], channel_id):
            conn.close()
            return {"status": "error", "message": "Erişim reddedildi"}
        c.execute('''
            SELECT cm.id, cm.content, cm.timestamp, cm.attachment_url, cm.attachment_type, u.username as sender
            FROM channel_messages cm JOIN users u ON cm.sender_id = u.id
            WHERE cm.channel_id = ? AND cm.is_pinned = 1
            ORDER BY cm.timestamp DESC, cm.id DESC
        ''', (channel_id,))
        rows = c.fetchall()
        conn.close()
        return {"status": "success", "pins": [dict(r) for r in rows]}
    except Exception as e:
        return safe_error(e)

# --- REACTIONS ---
@router.post("/message/{message_id}/react")
async def add_reaction(message_id: int, token: str, emoji: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg or not check_channel_access(user['id'], msg['channel_id']):
            conn.close()
            return {"status": "error", "message": "Erişim yok."}
        try:
            c.execute("INSERT INTO message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)",
                     (message_id, user['id'], emoji))
            conn.commit()
        except Exception:
            pass  # Already reacted (UNIQUE constraint)
        conn.close()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.delete("/message/{message_id}/react")
async def remove_reaction(message_id: int, token: str, emoji: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg or not check_channel_access(user['id'], msg['channel_id']):
            conn.close()
            return {"status": "error", "message": "Erişim yok."}
        c.execute("DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?",
                 (message_id, user['id'], emoji))
        conn.commit()
        conn.close()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

# (Duplicate /channel/{channel_id}/messages route removed — already defined above at line 56)

@router.post("/chat/upload")
async def chat_upload(token: str = Form(...), file: UploadFile = File(...)):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # 2. Read content + validate (size, extension, magic bytes)
        content = await file.read()
        is_valid, err_msg = validate_upload(content, file.filename, ALLOWED_CHAT_EXTS)
        if not is_valid:
            conn.close() # Close connection before returning
            return {"status": "error", "message": err_msg}

        # 3. Save File
        ext = file.filename.rsplit('.', 1)[-1].lower()
        filename = f"chat_{user['id']}_{uuid.uuid4().hex[:8]}.{ext}"
        filepath = os.path.join("uploads", filename)
        with open(filepath, "wb") as f:
            f.write(content)
            
        url = f"/uploads/{filename}"
        
        # Determine type
        ftype = 'file'
        if ext in ['jpg', 'jpeg', 'png', 'gif', 'webp']:
            ftype = 'image'
        elif ext in ['mp4', 'webm', 'mov']:
            ftype = 'video'
            
        conn.close()
        return {
            "status": "success", 
            "url": url, 
            "type": ftype, 
            "name": file.filename
        }
    except Exception as e:
        return safe_error(e)

@router.post("/message/edit")
async def edit_message(data: dict):
    try:
        token = data.get('token')
        message_id = data.get('message_id')
        new_content = data.get('content')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id, is_sysadmin FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user: 
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # Verify ownership or SysAdmin
        c.execute("SELECT sender_id, content FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()

        is_owner = msg and msg['sender_id'] == user['id']
        is_sysadmin = user['is_sysadmin']

        if not msg or (not is_owner and not is_sysadmin):
            conn.close()
            return {"status": "error", "message": "Unauthorized"}

        c.execute("SELECT ch.server_id FROM channel_messages cm JOIN channels ch ON ch.id = cm.channel_id WHERE cm.id = ?", (message_id,))
        srv = c.fetchone()
        if srv and blocked_by_word_filter(c, srv['server_id'], user['id'], new_content or ''):
            conn.close()
            return {"status": "error", "message": "Düzenlemen bu sunucunun kelime filtresine takıldı ve kaydedilmedi."}

        # --- Save old content to edit history BEFORE updating ---
        try:
            c.execute(
                "CREATE TABLE IF NOT EXISTS message_edits (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL, content TEXT NOT NULL, edited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(message_id) REFERENCES channel_messages(id) ON DELETE CASCADE)"
            )
            c.execute(
                "INSERT INTO message_edits (message_id, content) VALUES (?, ?)",
                (message_id, msg['content'])
            )
        except Exception:
            pass  # Table might already exist

        c.execute("UPDATE channel_messages SET content = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ?", 
                 (new_content, message_id))
        # Also need channel_id for broadcast
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        ch_row = c.fetchone()
        conn.commit()
        conn.close()

        # Broadcast edit to all clients in the channel room
        if ch_row:
            channel_id_str = str(ch_row['channel_id'])
            from state import rooms
            import asyncio, json
            if channel_id_str in rooms:
                asyncio.create_task(broadcast(rooms[channel_id_str], json.dumps({
                    "type": "message_edited",
                    "message_id": message_id,
                    "content": new_content,
                    "edited_at": datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None).isoformat()
                })))

        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.get("/message/{message_id}/edits")
async def get_message_edits(message_id: int, token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg or not check_channel_access(user['id'], msg['channel_id']):
            conn.close()
            return {"status": "error", "message": "Erişim yok."}
        # Check table exists
        try:
            c.execute(
                "SELECT content, edited_at FROM message_edits WHERE message_id = ? ORDER BY edited_at ASC",
                (message_id,)
            )
            rows = c.fetchall()
        except Exception:
            rows = []
        conn.close()
        return {"status": "success", "edits": [{"content": r['content'], "edited_at": r['edited_at']} for r in rows]}
    except Exception as e:
        return safe_error(e)

@router.post("/message/delete")
async def delete_message(data: dict):
    try:
        token = data.get('token')
        message_id = data.get('message_id')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user: return {"status": "error"}
            
        # Get the message details
        c.execute("SELECT sender_id, channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg:
            conn.close()
            return {"status": "error", "message": "Message not found"}
        
        # Check: either message owner OR has MANAGE_MESSAGES permission
        is_owner = msg['sender_id'] == user['id']
        
        if not is_owner:
            # Get server_id from channel
            c.execute("SELECT server_id FROM channels WHERE id = ?", (msg['channel_id'],))
            channel = c.fetchone()
            if not channel or not check_channel_access(user['id'], msg['channel_id'], PERM_MANAGE_MESSAGES):
                conn.close()
                return {"status": "error", "message": "Yetkiniz yok!"}
            
        c.execute("DELETE FROM channel_messages WHERE id = ?", (message_id,))
        conn.commit()
        conn.close()
        
        # Broadcast Deletion
        from state import rooms
        channel_id_str = str(msg['channel_id'])
        
        # LOGGING
        log_event("DEBUG", f"Attempting to broadcast delete for channel {channel_id_str}. Active rooms: {list(rooms.keys())}")
        
        if channel_id_str in rooms:
            import json
            deletion_event = json.dumps({
                "type": "message_deleted",
                "message_id": message_id,
                "channel_id": channel_id_str
            })
            log_event("DEBUG", f"Broadcasting deletion to {len(rooms[channel_id_str].active_connections)} clients")
            for connection in rooms[channel_id_str].active_connections:
                try:
                    await connection['ws'].send_text(deletion_event)
                except Exception as e:
                    log_event("ERROR", f"Failed to send delete event: {e}")
        
        # For Text Channels, we don't have a "Room" object in memory usually unless we have a specific websocket for it.
        # SafeZone seems to use `lobby` for global updates, OR `room_endpoint` for specific rooms.
        # If the user is in a textual channel, are they connected to a websocket?
        # `useChat` connects to `chatWs`. Let's check `useChat` implementation.
        # `useChat` connects to `/ws/room/${channelId}/${uuid}`.
        # So yes, they are in `rooms`.
        
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/utils/link-preview")
async def link_preview(data: dict):
    url = data.get('url')
    if not url: return {"status": "error"}
    
    try:
        # --- SSRF Protection: Block private/internal IPs and non-HTTP schemes ---
        from urllib.parse import urlparse
        import ipaddress
        import socket

        parsed = urlparse(url)
        if parsed.scheme not in ('http', 'https'):
            return {"status": "error", "message": "Only HTTP(S) URLs are allowed."}
        
        hostname = parsed.hostname
        if not hostname:
            return {"status": "error", "message": "Invalid URL"}

        # Resolve hostname to IP and check if it's a private/reserved address
        try:
            resolved_ip = socket.getaddrinfo(hostname, None, socket.AF_INET)[0][4][0]
            ip_obj = ipaddress.ip_address(resolved_ip)
            if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_reserved or ip_obj.is_link_local:
                return {"status": "error", "message": "Access to internal addresses is not allowed."}
        except (socket.gaierror, ValueError):
            return {"status": "error", "message": "Could not resolve hostname."}
        # --- End SSRF Protection ---

        # Simple regex-based scraper (No external deps)
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; SafeZone/1.0)'})
        with urllib.request.urlopen(req, timeout=5) as response:
            content_type = response.headers.get('Content-Type', '')
            if 'text/html' not in content_type:
                return {"status": "error", "message": "Not HTML"}
                
            html = response.read(512_000).decode('utf-8', errors='ignore')  # Max 512KB
            
            title_match = re.search(r'<title>(.*?)</title>', html, re.IGNORECASE | re.DOTALL)
            title = title_match.group(1).strip() if title_match else url
            
            # OpenGraph Image
            og_image = re.search(r'<meta\s+property=["\']og:image["\']\s+content=["\'](.*?)["\']', html, re.IGNORECASE)
            image = og_image.group(1) if og_image else None
            
            # Description
            desc_match = re.search(r'<meta\s+property=["\']og:description["\']\s+content=["\'](.*?)["\']', html, re.IGNORECASE)
            description = desc_match.group(1) if desc_match else ""
            
            return {
                "status": "success",
                "title": title,
                "image": image,
                "description": description[:200], # Limit length
                "url": url
            }
    except Exception as e:
        return safe_error(e)

# --- FAZ 3: CHAT ENRICHMENT ENDPOINTS ---

@router.post("/message/react")
async def react_to_message(data: dict):
    """Add or toggle a reaction on a message."""
    try:
        token = data.get('token')
        message_id = data.get('message_id')
        emoji = data.get('emoji')
        
        if not emoji or not message_id:
            return {"status": "error", "message": "Missing data"}
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        # Authorization: must be member of the message's channel's server
        # Fetch channel_id from message
        c.execute("SELECT channel_id FROM channel_messages WHERE id = ?", (message_id,))
        msg_row = c.fetchone()
        conn.close()
        if not msg_row:
            return {"status": "error", "message": "Mesaj bulunamadı"}
        if not check_channel_membership(user['id'], msg_row['channel_id']):
            return {"status": "error", "message": "Erişim reddedildi."}
        conn = get_db_connection()
        c = conn.cursor()
        # Toggle: if already reacted, remove; otherwise add
        c.execute("SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?",
                  (message_id, user['id'], emoji))
        existing = c.fetchone()
        
        if existing:
            c.execute("DELETE FROM message_reactions WHERE id = ?", (existing['id'],))
            action = "removed"
        else:
            c.execute("INSERT INTO message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)",
                      (message_id, user['id'], emoji))
            action = "added"
        
        conn.commit()
        
        # Get updated reactions for this message
        c.execute('''
            SELECT mr.emoji, u.username 
            FROM message_reactions mr 
            JOIN users u ON mr.user_id = u.id 
            WHERE mr.message_id = ?
        ''', (message_id,))
        
        reactions = {}
        for r in c.fetchall():
            if r['emoji'] not in reactions:
                reactions[r['emoji']] = []
            reactions[r['emoji']].append(r['username'])
        
        conn.close()
        
        # Broadcast reaction to room
        channel_id_str = str(msg_row['channel_id'])
        if channel_id_str in rooms:
            asyncio.create_task(broadcast(rooms[channel_id_str], json.dumps({
                "type": "message_react",
                "message_id": message_id,
                "reactions": reactions
            })))

        return {"status": "success", "action": action, "reactions": reactions, "message_id": message_id}
    except Exception as e:
        return safe_error(e)

@router.post("/message/pin")
async def pin_message(data: dict):
    """Pin or unpin a message."""
    try:
        token = data.get('token')
        message_id = data.get('message_id')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # Get message + channel
        c.execute("SELECT channel_id, is_pinned FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg:
            conn.close()
            return {"status": "error", "message": "Message not found"}
        
        # Permission check: MANAGE_MESSAGES
        c.execute("SELECT server_id FROM channels WHERE id = ?", (msg['channel_id'],))
        channel = c.fetchone()
        if channel and not check_channel_access(user['id'], msg['channel_id'], PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        # Toggle pin
        new_pin = 0 if msg['is_pinned'] else 1
        c.execute("UPDATE channel_messages SET is_pinned = ? WHERE id = ?", (new_pin, message_id))
        conn.commit()
        conn.close()
        
        action = "MESSAGE_PIN" if new_pin else "MESSAGE_UNPIN"
        if channel:
            create_audit_log(channel['server_id'], user['id'], action, "MESSAGE", str(message_id))

        # Broadcast pin/unpin to all clients in the channel room
        channel_id_str = str(msg['channel_id'])
        from state import rooms
        import asyncio, json
        if channel_id_str in rooms:
            asyncio.create_task(broadcast(rooms[channel_id_str], json.dumps({
                "type": "message_pinned" if new_pin else "message_unpinned",
                "message_id": message_id,
                "channel_id": channel_id_str
            })))
        
        return {"status": "success", "is_pinned": bool(new_pin)}
    except Exception as e:
        return safe_error(e)

@router.post("/message/{message_id}/pin")
async def pin_message_by_id(message_id: int, token: str, channel_id: str = None):
    """Pin a message by ID (token + channel_id as query params)."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id, is_pinned FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg:
            conn.close()
            return {"status": "error", "message": "Message not found"}
        c.execute("SELECT server_id FROM channels WHERE id = ?", (msg['channel_id'],))
        channel = c.fetchone()
        if channel and not check_channel_access(user['id'], msg['channel_id'], PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        c.execute("UPDATE channel_messages SET is_pinned = 1 WHERE id = ?", (message_id,))
        conn.commit()
        conn.close()
        if channel:
            create_audit_log(channel['server_id'], user['id'], "MESSAGE_PIN", "MESSAGE", str(message_id))
        # Broadcast
        channel_id_str = str(msg['channel_id'])
        from state import rooms
        import asyncio, json
        if channel_id_str in rooms:
            asyncio.create_task(broadcast(rooms[channel_id_str], json.dumps({
                "type": "message_pinned",
                "message_id": message_id,
                "channel_id": channel_id_str
            })))
        return {"status": "success", "is_pinned": True}
    except Exception as e:
        return safe_error(e)

@router.post("/message/{message_id}/unpin")
async def unpin_message_by_id(message_id: int, token: str):
    """Unpin a message by ID (token as query param)."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT channel_id, is_pinned FROM channel_messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg:
            conn.close()
            return {"status": "error", "message": "Message not found"}
        c.execute("SELECT server_id FROM channels WHERE id = ?", (msg['channel_id'],))
        channel = c.fetchone()
        if channel and not check_channel_access(user['id'], msg['channel_id'], PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        c.execute("UPDATE channel_messages SET is_pinned = 0 WHERE id = ?", (message_id,))
        conn.commit()
        conn.close()
        if channel:
            create_audit_log(channel['server_id'], user['id'], "MESSAGE_UNPIN", "MESSAGE", str(message_id))
        # Broadcast
        channel_id_str = str(msg['channel_id'])
        from state import rooms
        import asyncio, json
        if channel_id_str in rooms:
            asyncio.create_task(broadcast(rooms[channel_id_str], json.dumps({
                "type": "message_unpinned",
                "message_id": message_id,
                "channel_id": channel_id_str
            })))
        return {"status": "success", "is_pinned": False}
    except Exception as e:
        return safe_error(e)

@router.get("/channel/{channel_id}/pins")
async def get_pinned_messages(channel_id: str, token: str):
    """Get all pinned messages in a channel."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        # Authorization: must have VIEW_CHANNELS permission in that server
        c.execute("SELECT server_id FROM channels WHERE id = ?", (channel_id,))
        channel = c.fetchone()
        if not channel or not check_channel_access(user['id'], channel_id):
            conn.close()
            return {"status": "error", "message": "Odayı görüntüleme yetkiniz yok."}
        
        c.execute('''
            SELECT cm.id, cm.content, cm.timestamp, u.username as sender
            FROM channel_messages cm
            JOIN users u ON cm.sender_id = u.id
            WHERE cm.channel_id = ? AND cm.is_pinned = 1
            ORDER BY cm.timestamp DESC, cm.id DESC
        ''', (channel_id,))
        
        pins = [dict(row) for row in c.fetchall()]
        conn.close()
        
        return {"status": "success", "pins": pins}
    except Exception as e:
        return safe_error(e)

@router.get("/channel/{channel_id}/search")
async def search_messages(channel_id: str, token: str, q: str, limit: int = 25):
    """Search messages in a channel."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        # Authorization: must have VIEW_CHANNELS permission in that server
        c.execute("SELECT server_id FROM channels WHERE id = ?", (channel_id,))
        channel = c.fetchone()
        if not channel or not check_channel_access(user['id'], channel_id):
            conn.close()
            return {"status": "error", "message": "Odayı görüntüleme yetkiniz yok."}
        
        if not q or len(q) < 2:
            conn.close()
            return {"status": "error", "message": "Arama en az 2 karakter olmalı"}
        
        c.execute('''
            SELECT cm.id, cm.content, cm.timestamp, u.username as sender
            FROM channel_messages cm
            JOIN users u ON cm.sender_id = u.id
            WHERE cm.channel_id = ? AND cm.content LIKE ?
            ORDER BY cm.timestamp DESC, cm.id DESC
            LIMIT ?
        ''', (channel_id, f'%{q}%', min(limit, 50)))
        
        results = [dict(row) for row in c.fetchall()]
        conn.close()
        
        return {"status": "success", "results": results, "count": len(results)}
    except Exception as e:
        return safe_error(e)

# --- WebSockets ---

def _log_voice(room_id: str, room_name: str, username: str, action: str):
    """
    Append a join/leave row to voice_logs. Skipped when the channel no longer exists
    (deleted while people were inside). The connection is always closed: a failed
    INSERT used to leave its transaction open and lock the database for seconds.
    """
    vconn = None
    try:
        vconn = get_db_connection()
        vconn.execute(
            "INSERT INTO voice_logs (channel_id, channel_name, user_id, action) "
            "SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM channels WHERE id = ?)",
            (room_id, room_name, username, action, room_id)
        )
        vconn.commit()
    except Exception as ve:
        log_event("WARN", f"Voice log {action} failed: {ve}")
    finally:
        if vconn is not None:
            vconn.close()


async def _reject(websocket: WebSocket, code: int):
    """
    Close with an application code the client can read. Closing before accept()
    turns into a bare HTTP 403 and the browser only sees 1006, so it can't tell
    "session ended" (stop, log out) from "network blip" (reconnect).
    """
    try:
        await websocket.accept()
        await websocket.close(code=code)
    except Exception:
        pass


def _ws_authenticate(token: str, user_id: str):
    """
    Who is opening this socket: a single-use WS ticket (preferred; the session token
    then never appears in a URL) or, for older clients, the session token itself.
    Returns (user row with id/username, session id) when it matches the claimed
    user_id, otherwise None.
    """
    from routers.auth import validate_ws_ticket
    if not token:
        return None
    hit = validate_ws_ticket(token)
    if hit:
        username, session_id = hit
    else:
        session = get_session(token)
        if not session:
            return None
        touch_session(token)  # app start / reconnect keeps the session alive
        session_id = session['id']
        username = None
    conn = get_db_connection()
    try:
        if username is None:
            row = conn.execute("SELECT id, username FROM users WHERE id = ?", (session['user_id'],)).fetchone()
        else:
            row = conn.execute("SELECT id, username FROM users WHERE username = ?", (username,)).fetchone()
    finally:
        conn.close()
    if not row or row['username'] != user_id:
        return None
    return row, session_id


@router.websocket("/ws/lobby/{user_id}")
async def lobby_endpoint(websocket: WebSocket, user_id: str, token: str = Query(default=None)):
    # --- AUTH: WS ticket (or session token) before accepting ---
    auth = _ws_authenticate(token, user_id)
    if not auth:
        await _reject(websocket, 4001)  # Unauthorized: client stops reconnecting
        log_event("SECURITY", f"WS Lobby rejected: claimed user_id={user_id}")
        return
    # Auth passed — accept connection
    await websocket.accept()
    _db_user, session_id = auth

    # One socket per device: a second device no longer kicks the first one out
    lobby.add(user_id, websocket, session_id)
    log_event("LOBBY", f"Lobby connection: {user_id}. Online users: {len(lobby.online_usernames())}")

    # APPLY PREFERRED STATUS + POPULATE CACHE
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT preferred_status FROM users WHERE username = ?", (user_id,))
        pref = c.fetchone()
        if pref:
            pref_status = pref['preferred_status']
            # If invisible, keep them 'offline' in DB so they don't appear online to others
            if pref_status == 'invisible':
                new_status = 'offline'
            else:
                new_status = pref_status
            c.execute("UPDATE users SET status = ? WHERE username = ?", (new_status, user_id))
            conn.commit()
        conn.close()
        # Populate in-memory cache from DB (one-time per connect)
        cache_user_status(user_id)
    except Exception as e:
        log_event("ERROR", f"Status update error: {e}")
    
    await broadcast_room_update()
    
    try:
        while True:
            data = await websocket.receive_text()
            try:
                msg = json.loads(data)
                
                if msg.get('type') == 'ping':
                    await websocket.send_text(json.dumps({
                        "type": "pong",
                        "timestamp": msg.get("timestamp")
                    }))
                    
                elif msg.get('type') == 'status_update':
                    new_status = msg.get('status')
                    if new_status in ['online', 'idle', 'dnd', 'invisible']:
                        target_status = 'offline' if new_status == 'invisible' else new_status
                        # Update DB
                        conn = get_db_connection()
                        c = conn.cursor()
                        c.execute("UPDATE users SET status = ?, preferred_status = ? WHERE username = ?", 
                                 (target_status, new_status, user_id))
                        conn.commit()
                        conn.close()
                        # Update in-memory cache (no DB query on next broadcast)
                        update_cached_status(user_id, target_status, new_status)
                        
                        # Broadcast update (debounced)
                        await broadcast_room_update()
                        
            except Exception as e:
                log_event("ERROR", f"Lobby msg error: {e}")
    except WebSocketDisconnect:
        if lobby.remove(user_id, websocket) > 0:
            return  # still connected on another device: stay online

        # SET OFFLINE (last device gone)
        try:
            conn = get_db_connection()
            c = conn.cursor()
            c.execute("UPDATE users SET status = 'offline' WHERE username = ?", (user_id,))
            conn.commit()
            conn.close()
        except: pass
        remove_cached_user(user_id)

        await broadcast_room_update()


@router.websocket("/ws/room/{room_id}/{user_id}")
async def room_endpoint(websocket: WebSocket, room_id: str, user_id: str, token: str = Query(default=None)):
    # --- AUTH: WS ticket (or session token) before accepting ---
    auth = _ws_authenticate(token, user_id)
    if not auth:
        await _reject(websocket, 4001)  # Unauthorized
        log_event("SECURITY", f"WS Room rejected: claimed user_id={user_id}")
        return
    db_user, session_id = auth
    # Must be a member of the channel's server and, for locked channels, hold an allowed role.
    # (Previously any logged-in user who knew a channel id could read/join it.)
    if not check_channel_access(db_user['id'], room_id):
        await _reject(websocket, 4003)  # Forbidden
        log_event("SECURITY", f"WS Room rejected: {user_id} has no access to channel {room_id}")
        return
    # Auth passed — accept connection
    await websocket.accept()
    
    # 1. Check if room exists in memory
    if room_id not in rooms:
        # 2. If not, check DB (is it a valid server channel?)
        conn = sqlite3.connect(DB_NAME)
        c = conn.cursor()
        c.execute("SELECT name FROM channels WHERE id = ?", (room_id,))
        channel = c.fetchone()
        conn.close()
        
        if channel:
            # Create dynamic room
            rooms[room_id] = VoiceRoom(room_id, channel[0])
            log_event("ROOM", f"Dynamic room created: {channel[0]} ({room_id})")
        else:
            await websocket.close()
            log_event("ERROR", f"Invalid Room ID: {room_id}")
            return

    room = rooms[room_id]

    # --- GHOST SESSION CLEANUP ---
    # If this user already has a connection in this room (e.g. reconnect after crash),
    # forcibly close and remove the old one to prevent duplicate entries.
    ghost_sessions = [c for c in room.active_connections if c['user_id'] == user_id]
    for ghost in ghost_sessions:
        try:
            await ghost['ws'].close()
        except:
            pass
        room.active_connections.remove(ghost)
        log_event("CLEANUP", f"Ghost session removed for {user_id} in {room.name}")

    # Initialize with default audio state
    conn_info = {
        'ws': websocket, 
        'user_id': user_id,
        'sid': session_id,  # lets a revoked session be disconnected
        'is_muted': False,
        'is_deafened': False,
        'is_screen_sharing': False,
        'is_camera_on': False,
        'camera_stream_id': None,  # lets peers tell the camera video from the screen share
    }
    room.active_connections.append(conn_info)
    
    log_event("CONNECT", f"{user_id} --> {room.name}")

    _log_voice(room_id, room.name, user_id, 'join')
    
    await broadcast_room_update()
    await broadcast_user_list(room_id)
    
    if len(room.active_connections) > 1:
        await websocket.send_text(json.dumps({
            "type": "system",
            "action": "please_offer" 
        }))

    # --- SEND CHAT HISTORY ---
    # Current clients load history over HTTP (paged, same as scrolling up) and connect with
    # history=0, so the 50 messages aren't downloaded twice. Older clients still get them here:
    # the latest 50, oldest first (this used to send the *first* 50 of the channel).
    history_limit = 0 if websocket.query_params.get("history") == "0" else 50
    conn = get_db_connection()
    c = conn.cursor()
    c.execute('''
        SELECT * FROM (
            SELECT cm.id, cm.content, cm.timestamp, cm.attachment_url, cm.attachment_type,
                   cm.attachment_name, cm.edited_at, cm.reply_to_id, cm.is_pinned,
                   u.username as sender
            FROM channel_messages cm
            JOIN users u ON cm.sender_id = u.id
            WHERE cm.channel_id = ?
            ORDER BY cm.timestamp DESC, cm.id DESC
            LIMIT ?
        ) ORDER BY timestamp ASC, id ASC
    ''', (room_id, history_limit))
    
    rows = c.fetchall()
    msg_ids = [row['id'] for row in rows]

    # Fetch reactions
    reactions_map = {}
    if msg_ids:
        placeholders = ','.join(['?'] * len(msg_ids))
        c.execute(f'''
            SELECT mr.message_id, mr.emoji, u.username
            FROM message_reactions mr
            JOIN users u ON mr.user_id = u.id
            WHERE mr.message_id IN ({placeholders})
        ''', msg_ids)
        for r in c.fetchall():
            mid = r['message_id']
            if mid not in reactions_map:
                reactions_map[mid] = {}
            emoji = r['emoji']
            if emoji not in reactions_map[mid]:
                reactions_map[mid][emoji] = []
            reactions_map[mid][emoji].append(r['username'])

    # Fetch reply_to context
    reply_ids = [row['reply_to_id'] for row in rows if row['reply_to_id']]
    reply_map = {}
    if reply_ids:
        placeholders = ','.join(['?'] * len(reply_ids))
        c.execute(f'''
            SELECT cm.id, cm.content, u.username as sender
            FROM channel_messages cm
            JOIN users u ON cm.sender_id = u.id
            WHERE cm.id IN ({placeholders})
        ''', reply_ids)
        for r in c.fetchall():
            reply_map[r['id']] = {"id": r['id'], "sender": r['sender'], "text": r['content'][:100]}

    history_msgs = []
    for row in rows:
        history_msgs.append({
            "id": row['id'],
            "sender": row['sender'],
            "text": row['content'],
            "content": row['content'],
            "timestamp": row['timestamp'],
            "attachment_url": row['attachment_url'],
            "attachment_type": row['attachment_type'],
            "attachment_name": row['attachment_name'],
            "edited_at": row['edited_at'],
            "is_pinned": bool(row['is_pinned']),
            "reactions": reactions_map.get(row['id'], {}),
            "reply_to": reply_map.get(row['reply_to_id'])
        })
    conn.close()
    
    if history_msgs:
        await websocket.send_text(json.dumps({
            "type": "history",
            "messages": history_msgs
        }))
    # -------------------------
    
    try:
        while True:
            data_str = await websocket.receive_text()
            data = json.loads(data_str)
            
            msg_type = data.get("type")

            if msg_type == "chat":
                await _handle_chat_message(data, user_id, room_id, room, websocket)
            elif msg_type == "typing":
                await _handle_typing(data, room)
            elif msg_type == "user_state":
                await _handle_user_state(data, conn_info, room_id)
            else:
                # WebRTC signaling (ICE, Offer, Answer) — relay to peers
                await _relay_to_peers(data_str, room, websocket)
            
    except WebSocketDisconnect:
        if conn_info in room.active_connections:
            room.active_connections.remove(conn_info)
        
        log_event("DISCONNECT", f"{user_id} <-- {room.name}")

        _log_voice(room_id, room.name, user_id, 'leave')

        await broadcast_room_update()
        await broadcast_user_list(room_id)


# ── Room Sub-Handlers ────────────────────────────────────────────────────────

# Slow mode: when each member last sent a message, per channel. Kept in memory on purpose:
# deleting your own message must not reset the wait. A restart forgets it, which is harmless.
_last_message_at: dict = {}


def _slowmode_wait(channel_id: str, user_db_id: int, server_id: str, slowmode: int) -> int:
    """Seconds the member still has to wait (0 = may send now). Records the send when allowed."""
    if slowmode <= 0:
        return 0
    if check_permission(user_db_id, server_id, PERM_MANAGE_CHANNELS) or \
            check_permission(user_db_id, server_id, PERM_MANAGE_MESSAGES):
        return 0
    now = time.monotonic()
    key = (channel_id, user_db_id)
    last = _last_message_at.get(key)
    if last is not None and now - last < slowmode:
        return max(1, int(slowmode - (now - last) + 0.999))
    _last_message_at[key] = now
    if len(_last_message_at) > 50000:  # drop entries whose wait is long over
        cutoff = now - 21600
        for k in [k for k, t in _last_message_at.items() if t < cutoff]:
            _last_message_at.pop(k, None)
    return 0


async def _handle_chat_message(data: dict, user_id: str, room_id: str, room, websocket):
    """Save a chat message to DB and broadcast it to the room."""
    conn = get_db_connection()
    c = conn.cursor()
    c.execute("SELECT id, username FROM users WHERE username = ?", (user_id,))
    user_row = c.fetchone()
    full_msg = None

    if user_row:
        c.execute("SELECT server_id, COALESCE(slowmode, 0) AS slowmode FROM channels WHERE id = ?", (room_id,))
        chan = c.fetchone()
        if chan and not check_permission(user_row['id'], chan['server_id'], PERM_SEND_MESSAGES):
            conn.close()
            await websocket.send_text(json.dumps({"type": "error", "message": "Mesaj göndermek için yetkiniz yok."}))
            return

        if data.get('attachment_url'):
            if chan and not check_permission(user_row['id'], chan['server_id'], PERM_ATTACH_FILES):
                conn.close()
                await websocket.send_text(json.dumps({"type": "error", "message": "Dosya eklemek için yetkiniz yok."}))
                return

        # Word filter before slow mode, so a blocked message doesn't use up the member's turn
        if chan and blocked_by_word_filter(c, chan['server_id'], user_row['id'], data.get('text') or ''):
            conn.close()
            await websocket.send_text(json.dumps({
                "type": "error", "code": "word_filter",
                "text": (data.get('text') or '')[:4000], "message": WORD_FILTER_MESSAGE,
            }))
            return

        if chan:
            wait = _slowmode_wait(room_id, user_row['id'], chan['server_id'], int(chan['slowmode'] or 0))
            if wait:
                conn.close()
                await websocket.send_text(json.dumps({
                    "type": "error", "code": "slowmode", "retry_after": wait,
                    "text": (data.get('text') or '')[:4000],
                    "message": f"Yavaş mod açık: {wait} saniye sonra tekrar yazabilirsin.",
                }))
                return

        c.execute('''INSERT INTO channel_messages 
                    (channel_id, sender_id, content, attachment_url, attachment_type, attachment_name, reply_to_id) 
                    VALUES (?, ?, ?, ?, ?, ?, ?)''', 
                  (room_id, user_row['id'], data.get('text', ""), 
                   data.get('attachment_url'), data.get('attachment_type'), data.get('attachment_name'),
                   data.get('reply_to_id')))
        msg_id = c.lastrowid
        conn.commit()

        # @everyone / @here only count when the sender has the permission
        msg_text = data.get('text', "") or ""
        mention_everyone = bool(chan) and bool(re.search(r'@(everyone|here)\b', msg_text)) and \
            check_permission(user_row['id'], chan['server_id'], PERM_MENTION_EVERYONE)

        full_msg = {
            "type": "chat",
            "id": msg_id,
            "sender": user_row['username'],
            "text": data.get('text', ""),
            "timestamp": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
            "attachment_url": data.get('attachment_url'),
            "attachment_type": data.get('attachment_type'),
            "attachment_name": data.get('attachment_name'),
            "reply_to_id": data.get('reply_to_id'),
            "reactions": {},
            "is_pinned": False,
            "mention_everyone": mention_everyone
        }

        # Fetch reply_to context
        if data.get('reply_to_id'):
            c.execute('''
                SELECT cm.id, cm.content, u.username as sender
                FROM channel_messages cm
                JOIN users u ON cm.sender_id = u.id
                WHERE cm.id = ?
            ''', (data.get('reply_to_id'),))
            reply_row = c.fetchone()
            if reply_row:
                full_msg["reply_to"] = {
                    "id": reply_row['id'], 
                    "sender": reply_row['sender'], 
                    "text": reply_row['content'][:100]
                }

    conn.close()

    # Nothing is relayed for a sender we couldn't resolve (never re-broadcast raw input as chat)
    if not full_msg:
        return
    await broadcast(room, json.dumps(full_msg))
    # Tell members who are not in this channel (unread badges, @mentions).
    # Background task so the sender is not slowed down.
    present = {conn_info['user_id'] for conn_info in room.active_connections}
    asyncio.create_task(notify_channel_message(
        room_id, msg_id, user_row['username'], full_msg['text'],
        bool(full_msg.get('attachment_url')),
        (full_msg.get('reply_to') or {}).get('sender'), full_msg['mention_everyone'], present))


async def _handle_typing(data: dict, room):
    """Broadcast a typing indicator to the room."""
    await broadcast(room, json.dumps(data))


async def _handle_user_state(data: dict, conn_info: dict, room_id: str):
    """Update mute/deafen/screen-share/camera state and notify room."""
    conn_info['is_muted'] = data.get("is_muted", False)
    conn_info['is_deafened'] = data.get("is_deafened", False)
    conn_info['is_screen_sharing'] = data.get("is_screen_sharing", False)
    conn_info['is_camera_on'] = bool(data.get("is_camera_on", False))
    cam_id = data.get("camera_stream_id")  # lets peers tell camera video from screen share
    conn_info['camera_stream_id'] = cam_id if isinstance(cam_id, str) and 0 < len(cam_id) <= 100 else None
    await broadcast_user_list(room_id)


async def _relay_to_peers(data_str: str, room, sender_ws):
    """Relay WebRTC signaling messages (ICE, Offer, Answer) to peers."""
    for conn in room.active_connections:
        if conn['ws'] != sender_ws:
            try:
                await conn['ws'].send_text(data_str)
            except Exception:
                pass

