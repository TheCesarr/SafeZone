from fastapi import APIRouter
from models import DMSend
from database import get_db_connection
from utils import log_event, safe_error, logger
from state import lobby
import sqlite3
import datetime
import json

router = APIRouter(tags=["friends"])

# --- Friends ---

async def _notify_friends_changed(user_id: int):
    """Tell one user (all their devices) to reload friends and pending requests."""
    conn = get_db_connection()
    row = conn.execute("SELECT username FROM users WHERE id = ?", (user_id,)).fetchone()
    conn.close()
    if row:
        await lobby.send(row['username'], json.dumps({"type": "friends_changed"}))


@router.post("/friends/add")
async def add_friend(data: dict):
    try:
        token = data.get('token')
        friend_tag = data.get('friend_tag') # username#1234
        
        if not token or not friend_tag:
            return {"status": "error", "message": "Eksik bilgi"}
            
        parts = friend_tag.split('#')
        if len(parts) != 2:
            return {"status": "error", "message": "Format: username#1234 olmalı"}
            
        f_username, f_disc = parts[0], parts[1]
        
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate me
        c.execute("SELECT id, username, discriminator FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # 2. Find friend
        # discriminator 0000 is the "Silinmiş Kullanıcı" placeholder, never a real person
        c.execute("SELECT id, username, discriminator FROM users WHERE username = ? AND discriminator = ? AND discriminator != '0000'", (f_username, f_disc))
        friend = c.fetchone()
        
        if not friend:
            conn.close()
            return {"status": "error", "message": "Kullanıcı bulunamadı!"}
            
        if friend['id'] == user['id']:
             conn.close()
             return {"status": "error", "message": "Kendini ekleyemezsin."}
             
        # 3. Check if already friends
        c.execute("SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?", (user['id'], friend['id']))
        if c.fetchone():
             conn.close()
             return {"status": "error", "message": "Zaten arkadaşsınız."}
             
        # 4. Check if request already sent
        c.execute("SELECT 1 FROM friend_requests WHERE sender_id = ? AND receiver_id = ?", (user['id'], friend['id']))
        if c.fetchone():
             conn.close()
             return {"status": "error", "message": "Zaten istek gönderdin."}

        # 5. Send Friend Request (Notify if online)
        c.execute("INSERT INTO friend_requests (sender_id, receiver_id) VALUES (?, ?)", (user['id'], friend['id']))
        conn.commit()
        conn.close()
        
        # Push notification via Lobby
        await lobby.send(friend['username'], json.dumps({
            "type": "friend_request",
            "sender": user['username'],
            "discriminator": user['discriminator'] or '0001',
        }))
        
        return {"status": "success", "message": "Arkadaşlık isteği gönderildi."}
    except Exception as e:
        return safe_error(e)

@router.post("/friends/requests")
async def get_friend_requests(data: dict):
    try:
        token = data.get('token')
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user: return {"status": "error"}
        
        # Get incoming requests
        c.execute('''
            SELECT u.username, u.discriminator
            FROM friend_requests fr
            JOIN users u ON fr.sender_id = u.id
            WHERE fr.receiver_id = ?
        ''', (user['id'],))
        
        requests = []
        for row in c.fetchall():
            requests.append({"username": row['username'], "discriminator": row['discriminator']})
            
        conn.close()
        return {"status": "success", "requests": requests}
    except Exception as e:
        return safe_error(e)

@router.post("/friends/respond")
async def respond_friend_request(data: dict):
    try:
        token = data.get('token')
        sender_username = data.get('sender_username')
        action = data.get('action') # 'accept' or 'reject'
        
        # Fallback for request_id if frontend sent that instead (as implemented in frontend hook)
        request_id = data.get('request_id')

        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        me = c.fetchone()
        
        sender = None
        if sender_username:
            c.execute("SELECT id FROM users WHERE username = ?", (sender_username,))
            sender = c.fetchone()
        elif request_id:
             # Look up sender from request id? Table doesn't have ID, it has compound key.
             # Wait, table definition: PRIMARY KEY(sender_id, receiver_id)
             # Frontend hook `respondFriendRequest` sends `request_id`.
             # Frontend `useServerData`: `serverData.friendRequests.incoming` has `.id`?
             # Let's check `useServerData.js` again? 
             # `fetchFriends` returns requests.
             # Server `get_friend_requests` returns `username` and `discriminator`. No ID.
             # Frontend `ChannelList.jsx`: `req.username`.
             # Frontend `App.jsx` fix: `req.id`?
             # Ah, `friendRequests` in `useServerData` is populated by `/friends` endpoint.
             # Let's check `/friends` endpoint (implemented below or main.py?)
             pass

        if not me: return {"status": "error", "message": "Users not found"}
        
        # If we only have username
        if sender and not request_id:
             c.execute("DELETE FROM friend_requests WHERE sender_id = ? AND receiver_id = ?", (sender['id'], me['id']))
        else:
             # Logic gap: Frontend might be sending request_id but backend expects username?
             # Just support username lookup for now as it maps 1:1
             pass

        if not sender and request_id:
            # We need to find who sent this request? 
            # If request_id isn't in DB, we can't.
            # But the table DOES NOT have a single ID column. It is composite.
            # So `request_id` from frontend must be derived or incorrect.
            # I will trust `sender_username`.
            # If frontend sends `request_id`, I should fix frontend?
            # Or I can try to find sender by... wait.
            # Retaining original logic: expects sender_username.
            pass

        if not sender: return {"status": "error", "message": "Sender not found"}

        # 1. DELETE REQUEST
        c.execute("DELETE FROM friend_requests WHERE sender_id = ? AND receiver_id = ?", (sender['id'], me['id']))
        
        if action == 'accept':
            # 2. INSERT into friends (Bidirectional)
            c.execute("INSERT OR IGNORE INTO friends (user_id, friend_id) VALUES (?, ?)", (me['id'], sender['id']))
            c.execute("INSERT OR IGNORE INTO friends (user_id, friend_id) VALUES (?, ?)", (sender['id'], me['id']))
            msg = "Arkadaşlık kabul edildi."
        else:
            msg = "İstek reddedildi."
            
        conn.commit()
        conn.close()
        # Accepted or declined: the sender's lists (friends / pending) update without a refresh
        await _notify_friends_changed(sender['id'])
        return {"status": "success", "message": msg}
    except Exception as e:
        return safe_error(e)

@router.post("/friends/remove")
async def remove_friend(data: dict):
    try:
        token = data.get('token')
        friend_username = data.get('friend_username')
        friend_id = data.get('friend_id') # Support ID if sent
        
        if not token:
            return {"status": "error", "message": "Token required"}
        
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        friend = None
        if friend_id:
            c.execute("SELECT id FROM users WHERE id = ?", (friend_id,))
            friend = c.fetchone()
        elif friend_username:
            c.execute("SELECT id FROM users WHERE username = ?", (friend_username,))
            friend = c.fetchone()
            
        if not friend:
            conn.close()
            return {"status": "error", "message": "Kullanıcı bulunamadı!"}
        
        # 3. Remove friendship (bidirectional)
        c.execute("DELETE FROM friends WHERE user_id = ? AND friend_id = ?", (user['id'], friend['id']))
        c.execute("DELETE FROM friends WHERE user_id = ? AND friend_id = ?", (friend['id'], user['id']))
        
        conn.commit()
        conn.close()
        
        await _notify_friends_changed(friend['id'])
        return {"status": "success", "message": "Arkadaş kaldırıldı."}
        
    except Exception as e:
        return safe_error(e)

@router.get("/friends")
async def get_friends_data(token: str):
    # This combines list friends and requests for the initial load
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # 2. Get friends
        c.execute('''
            SELECT u.id, u.username, u.discriminator, u.display_name, u.avatar_url, u.avatar_color, u.status, u.custom_status
            FROM friends f
            JOIN users u ON f.friend_id = u.id
            WHERE f.user_id = ?
            ORDER BY u.username
        ''', (user['id'],))
        
        friends = []
        for row in c.fetchall():
            friends.append(dict(row))
            
        # 3. Get Requests
        c.execute('''
            SELECT u.username, u.discriminator, u.display_name, u.avatar_url, u.avatar_color
            FROM friend_requests fr
            JOIN users u ON fr.sender_id = u.id
            WHERE fr.receiver_id = ?
        ''', (user['id'],))
        requests_incoming = [{"id": "req_" + row['username'], **dict(row)} for row in c.fetchall()]

        # Requests I sent that are still waiting
        c.execute('''
            SELECT u.username, u.discriminator, u.display_name, u.avatar_url, u.avatar_color
            FROM friend_requests fr
            JOIN users u ON fr.receiver_id = u.id
            WHERE fr.sender_id = ?
        ''', (user['id'],))
        requests_outgoing = [{"id": "out_" + row['username'], **dict(row)} for row in c.fetchall()]

        conn.close()
        return {
            "status": "success", 
            "friends": friends, 
            "requests": { "incoming": requests_incoming, "outgoing": requests_outgoing }
        }
    except Exception as e:
        return safe_error(e)

@router.post("/friends/list")
async def list_friends(data: dict):
    # Legacy endpoint support
    return await get_friends_data(data.get('token'))

@router.post("/friends/cancel")
async def cancel_friend_request(data: dict):
    """Withdraw a friend request I sent."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.get('token'),))
        me = c.fetchone()
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT id FROM users WHERE username = ?", (data.get('username'),))
        other = c.fetchone()
        if other:
            c.execute("DELETE FROM friend_requests WHERE sender_id = ? AND receiver_id = ?", (me['id'], other['id']))
            conn.commit()
        conn.close()
        if other:
            await _notify_friends_changed(other['id'])  # their "Bekleyen" list drops it
        return {"status": "success", "message": "İstek geri çekildi."}
    except Exception as e:
        return safe_error(e)

# --- DM ---

@router.post("/dm/conversations")
async def list_dm_conversations(data: dict):
    """People I have exchanged direct messages with, most recent first."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.get('token'),))
        me = c.fetchone()
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute('''
            SELECT u.id, u.username, u.display_name, u.discriminator, u.avatar_url, u.avatar_color,
                   u.custom_status, MAX(m.id) AS last_id, MAX(m.timestamp) AS last_ts
            FROM messages m
            JOIN users u ON u.id = CASE WHEN m.sender_id = ? THEN m.receiver_id ELSE m.sender_id END
            WHERE (m.sender_id = ? OR m.receiver_id = ?)
              AND u.id != ?
              AND COALESCE(u.discriminator, '') != '0000'
            GROUP BY u.id
            ORDER BY last_id DESC
            LIMIT 50
        ''', (me['id'], me['id'], me['id'], me['id']))
        conversations = [dict(r) for r in c.fetchall()]
        conn.close()
        return {"status": "success", "conversations": conversations}
    except Exception as e:
        return safe_error(e)

@router.post("/dm/send")
async def send_dm(dm: DMSend):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate sender
        c.execute("SELECT id, username FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (dm.token,))
        sender = c.fetchone()
        if not sender:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # 2. Validate receiver
        c.execute("SELECT id FROM users WHERE username = ?", (dm.receiver_username,))
        receiver = c.fetchone()
        if not receiver:
            conn.close()
            return {"status": "error", "message": "Kullanıcı bulunamadı"}

        # 3. Block check: reject if either party has blocked the other
        c.execute("""
            SELECT 1 FROM block_list
            WHERE (blocker_id = ? AND blocked_id = ?)
               OR (blocker_id = ? AND blocked_id = ?)
        """, (sender['id'], receiver['id'], receiver['id'], sender['id']))
        if c.fetchone():
            conn.close()
            return {"status": "error", "message": "Bu kullanıcıya mesaj gönderemezsiniz."}
            
        # 4. Save message
        c.execute("INSERT INTO messages (sender_id, receiver_id, content) VALUES (?, ?, ?)", 
                  (sender['id'], receiver['id'], dm.content))
        message_id = c.lastrowid
        conn.commit()
        conn.close()

        
        # 4. Real-time push via Lobby WebSocket
        await lobby.send(dm.receiver_username, json.dumps({
            "type": "dm_received",
            "id": message_id,
            "sender": sender['username'],
            "content": dm.content,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")  # same UTC format as the DB
        }))

        return {"status": "success", "id": message_id}
    except Exception as e:
        return safe_error(e)

@router.post("/dm/history")
async def get_dm_history(data: dict):
    try:
        token = data.get('token')
        other_username = data.get('username')
        before_id = data.get('before_id')  # pagination
        limit = min(data.get('limit', 50), 100)
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        me = c.fetchone()
        if not me: return {"status": "error"}
        
        c.execute("SELECT id FROM users WHERE username = ?", (other_username,))
        other = c.fetchone()
        if not other: return {"status": "error"}
        
        # Get history with pagination
        if before_id:
            c.execute('''
                SELECT m.id, m.content, m.timestamp, m.edited_at, u.username as sender
                FROM messages m
                JOIN users u ON m.sender_id = u.id
                WHERE ((m.sender_id = ? AND m.receiver_id = ?) 
                   OR (m.sender_id = ? AND m.receiver_id = ?))
                   AND m.id < ?
                ORDER BY m.timestamp DESC, m.id DESC
                LIMIT ?
            ''', (me['id'], other['id'], other['id'], me['id'], before_id, limit))
        else:
            c.execute('''
                SELECT m.id, m.content, m.timestamp, m.edited_at, u.username as sender
                FROM messages m
                JOIN users u ON m.sender_id = u.id
                WHERE (m.sender_id = ? AND m.receiver_id = ?) 
                   OR (m.sender_id = ? AND m.receiver_id = ?)
                ORDER BY m.timestamp DESC, m.id DESC
                LIMIT ?
            ''', (me['id'], other['id'], other['id'], me['id'], limit))
        
        rows = c.fetchall()
        messages = []
        for row in rows:
            messages.append({
                "id": row['id'],
                "sender": row['sender'],
                "content": row['content'],
                "timestamp": row['timestamp'],
                "edited_at": row['edited_at']
            })
        
        messages.reverse()  # Back to chronological
            
        conn.close()
        return {"status": "success", "messages": messages}
    except Exception as e:
        return safe_error(e)

@router.post("/dm/edit")
async def edit_dm(data: dict):
    """Edit a DM message (sender only)."""
    try:
        token = data.get('token')
        message_id = data.get('message_id')
        new_content = data.get('content')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        c.execute("SELECT sender_id FROM messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg or msg['sender_id'] != user['id']:
            conn.close()
            return {"status": "error", "message": "Unauthorized"}
        
        c.execute("UPDATE messages SET content = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ?",
                  (new_content, message_id))
        conn.commit()

        # Get receiver username to broadcast
        c.execute('''
            SELECT u.username FROM messages m
            JOIN users u ON m.receiver_id = u.id
            WHERE m.id = ?
        ''', (message_id,))
        receiver_row = c.fetchone()
        conn.close()

        # Broadcast dm_edited to receiver if online
        if receiver_row:
            await lobby.send(receiver_row['username'], json.dumps({
                    "type": "dm_edited",
                    "message_id": message_id,
                    "new_content": new_content
                }))

        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/dm/delete")
async def delete_dm(data: dict):
    """Delete a DM message (sender only)."""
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
        
        c.execute("SELECT sender_id FROM messages WHERE id = ?", (message_id,))
        msg = c.fetchone()
        if not msg or msg['sender_id'] != user['id']:
            conn.close()
            return {"status": "error", "message": "Unauthorized"}

        # Receiver first: once the row is gone it can't be joined any more
        c.execute('''
            SELECT u.username FROM messages m
            JOIN users u ON m.receiver_id = u.id
            WHERE m.id = ?
        ''', (message_id,))
        receiver_row = c.fetchone()

        c.execute("DELETE FROM messages WHERE id = ?", (message_id,))
        conn.commit()
        conn.close()

        # Broadcast dm_deleted to receiver if online
        if receiver_row:
            await lobby.send(receiver_row['username'], json.dumps({
                    "type": "dm_deleted",
                    "message_id": message_id
                }))

        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/dm/typing")
async def dm_typing(data: dict):
    """Broadcast a typing indicator to the receiver via Lobby WS."""
    try:
        token = data.get('token')
        receiver_username = data.get('receiver_username')

        if not token or not receiver_username:
            return {"status": "error", "message": "Missing fields"}

        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT username FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        conn.close()

        if not user:
            return {"status": "error", "message": "Invalid token"}

        # Broadcast to receiver if online
        await lobby.send(receiver_username, json.dumps({
                    "type": "dm_typing",
                    "sender": user['username']
                }))

        return {"status": "success"}
    except Exception as e:
        return safe_error(e)
