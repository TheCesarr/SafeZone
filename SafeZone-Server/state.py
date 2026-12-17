from typing import List, Dict
from fastapi import WebSocket
import json
import asyncio
from database import get_db_connection

# --- Classes ---
class VoiceRoom:
    def __init__(self, id: str, name: str):
        self.id = id
        self.name = name
        self.active_connections: List[Dict] = [] 

class Lobby:
    """
    Lobby sockets, several per user (one per device/session).
    Each entry remembers its session id so revoking a session can close exactly
    that device's socket.
    """
    def __init__(self):
        self.connections: Dict[str, List[Dict]] = {}  # username -> [{"ws": WebSocket, "sid": int}]

    def add(self, username: str, ws: WebSocket, sid: int = None):
        self.connections.setdefault(username, []).append({"ws": ws, "sid": sid})

    def remove(self, username: str, ws: WebSocket) -> int:
        """Remove one socket; returns how many sockets the user still has."""
        entries = [e for e in self.connections.get(username, []) if e["ws"] is not ws]
        if entries:
            self.connections[username] = entries
        else:
            self.connections.pop(username, None)
        return len(entries)

    def is_online(self, username: str) -> bool:
        return bool(self.connections.get(username))

    def online_usernames(self) -> List[str]:
        return [u for u, entries in self.connections.items() if entries]

    async def send(self, username: str, text: str) -> bool:
        """Send to every device of a user. True if at least one got it."""
        delivered = False
        for entry in list(self.connections.get(username, [])):
            try:
                await entry["ws"].send_text(text)
                delivered = True
            except Exception:
                self.remove(username, entry["ws"])
        return delivered

# --- Global Instances ---
# Rooms are created dynamically when users join voice channels (see chat.py room_endpoint)
rooms: Dict[str, VoiceRoom] = {}

lobby = Lobby()

# ── In-Memory User Status Cache ──────────────────────────────────────────────
# Instead of querying the DB on every broadcast, we maintain an in-memory cache
# of online users' display data. The cache is updated when:
#   - A user connects to the lobby (set from DB)
#   - A user changes their status (updated via WS message)
#   - A user disconnects (removed from cache)
#
# Structure: { username: { username, status, preferred_status, custom_status,
#                           display_name, avatar_url, avatar_color, discriminator } }
_user_cache: Dict[str, dict] = {}


def cache_user_status(username: str, data: dict = None):
    """
    Populate or update the in-memory cache for a user.
    If `data` is None, fetch from DB (used on first connect).
    """
    if data is not None:
        _user_cache[username] = data
        return

    # Fetch from DB on first connect
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute(
            "SELECT username, status, preferred_status, custom_status, "
            "display_name, avatar_url, avatar_color, discriminator "
            "FROM users WHERE username = ?",
            (username,)
        )
        row = c.fetchone()
        conn.close()
        if row:
            _user_cache[username] = dict(row)
    except Exception:
        pass


_CACHE_COLUMNS = ("username, status, preferred_status, custom_status, "
                  "display_name, avatar_url, avatar_color, discriminator")


def _fill_cache(usernames: List[str]):
    """Load several users into the cache with one query."""
    if not usernames:
        return
    try:
        conn = get_db_connection()
        try:
            marks = ",".join("?" for _ in usernames)
            for row in conn.execute(f"SELECT {_CACHE_COLUMNS} FROM users WHERE username IN ({marks})", usernames):
                _user_cache[row["username"]] = dict(row)
        finally:
            conn.close()
    except Exception:
        pass


def invalidate_cached_user(username: str = None):
    """Profile / status changed: reload on the next broadcast (everyone if no name given)."""
    if username is None:
        _user_cache.clear()
    else:
        _user_cache.pop(username, None)


def update_cached_status(username: str, status: str, preferred_status: str = None):
    """Update only the status fields in cache (no DB query needed)."""
    if username in _user_cache:
        _user_cache[username]['status'] = status
        if preferred_status is not None:
            _user_cache[username]['preferred_status'] = preferred_status


def remove_cached_user(username: str):
    """Remove user from cache on disconnect."""
    _user_cache.pop(username, None)


# ── Debounced Broadcast ──────────────────────────────────────────────────────
# Multiple rapid events (e.g. 5 users joining simultaneously) are coalesced
# into a single broadcast after a short delay, reducing WebSocket traffic.
_broadcast_task: asyncio.Task = None
_BROADCAST_DEBOUNCE_MS = 150  # 150ms debounce window


async def _debounced_broadcast():
    """Wait for debounce window then perform the actual broadcast."""
    await asyncio.sleep(_BROADCAST_DEBOUNCE_MS / 1000.0)
    await _do_broadcast()


async def broadcast_room_update():
    """
    Schedule a debounced lobby broadcast.
    If called multiple times within 150ms, only the last one fires.
    """
    global _broadcast_task
    # Cancel any pending broadcast
    if _broadcast_task and not _broadcast_task.done():
        _broadcast_task.cancel()
    _broadcast_task = asyncio.create_task(_debounced_broadcast())


async def _do_broadcast():
    """
    Actual broadcast logic — reads from in-memory cache (no DB query).
    Builds the JSON payload once and sends it to all lobby connections.
    """
    # 1. Online Users — from the cache; anyone missing (just connected, or their
    #    profile changed) is loaded in one query
    online_usernames = lobby.online_usernames()
    _fill_cache([u for u in online_usernames if u not in _user_cache])
    users_with_status = []
    for uname in online_usernames:
        cached = _user_cache.get(uname)
        if cached:
            users_with_status.append(cached)

    # 2. Room Details (Who is in which room)
    room_details = {}
    for r_id, r in rooms.items():
        if r.active_connections:  # Skip empty rooms
            room_details[r_id] = [u['user_id'] for u in r.active_connections]

    # 3. Build JSON once, send to all
    message = json.dumps({
        "type": "lobby_update",
        "total_online": len(online_usernames),
        "online_users": users_with_status,
        "room_details": room_details
    })
    
    for username in online_usernames:
        await lobby.send(username, message)  # drops sockets that fail

async def broadcast_lobby_update():
    """
    Servers / channels / categories / roles changed: tell every online client to
    reload its server list (the event carries no data, each client fetches only
    what it may see), then refresh room occupancy.
    """
    message = json.dumps({"type": "servers_changed"})
    for username in lobby.online_usernames():
        await lobby.send(username, message)
    await broadcast_room_update()


async def broadcast_user_list(room_id: str):
    """Notifies users IN a specific room about who is with them."""
    room = rooms.get(room_id)
    if not room: return
    
    # Send detailed user info
    users = []
    for conn in room.active_connections:
        users.append({
            "uuid": conn['user_id'],
            "is_muted": conn.get('is_muted', False),
            "is_deafened": conn.get('is_deafened', False),
            "is_screen_sharing": conn.get('is_screen_sharing', False),
            "is_camera_on": conn.get('is_camera_on', False),
            "camera_stream_id": conn.get('camera_stream_id'),
        })

    message = json.dumps({ "type": "user_list", "users": users })
    
    for conn in room.active_connections:
        try:
            await conn['ws'].send_text(message)
        except Exception:
            pass


async def enforce_room_access(server_id: str, deleted_channel_ids=None):
    """
    Disconnect everyone in this server's open text/voice rooms who no longer has
    access (channel got locked, role removed/deleted, kicked or banned).
    Without this, people already inside a room would keep reading/talking until
    they reconnected.
    """
    from utils import check_channel_access  # local import: utils <-> state stay decoupled

    conn = get_db_connection()
    c = conn.cursor()
    c.execute("SELECT id FROM channels WHERE server_id = ?", (server_id,))
    channel_ids = {row['id'] for row in c.fetchall()}
    # Deleted channels are no longer in the table: their rooms get emptied too
    # (check_channel_access fails for a channel that doesn't exist)
    channel_ids |= set(deleted_channel_ids or ())

    for room_id in list(rooms.keys()):
        if room_id not in channel_ids:
            continue
        room = rooms[room_id]
        removed = False
        for conn_info in list(room.active_connections):
            c.execute("SELECT id FROM users WHERE username = ?", (conn_info['user_id'],))
            row = c.fetchone()
            if row and check_channel_access(row['id'], room_id):
                continue
            try:
                await conn_info['ws'].send_text(json.dumps({"type": "access_revoked", "channel_id": room_id}))
                await conn_info['ws'].close(code=4003)
            except Exception:
                pass
            if conn_info in room.active_connections:
                room.active_connections.remove(conn_info)
            removed = True
        if removed:
            await broadcast_user_list(room_id)
    conn.close()
    await broadcast_lobby_update()  # visible channels may have changed (lock, role, kick, ban)


_MENTION_RE = None


async def notify_channel_message(channel_id: str, message_id: int, sender_username: str, text: str,
                                 has_attachment: bool, reply_to_sender: str, mention_everyone: bool,
                                 present_usernames: set):
    """
    Clients only hold a socket for the channel they are looking at, so without this
    nobody hears about messages elsewhere (no unread badges, no @mention alerts).
    Sends a small 'channel_message' event over the lobby socket to every online member
    who can access the channel (locked channels respected) and is not already in it.
    The client decides, from the user's notification settings, whether to badge,
    play a sound or show a desktop notification.
    """
    global _MENTION_RE
    import re
    from utils import check_channel_access  # local import: avoid utils <-> state cycle
    if _MENTION_RE is None:
        _MENTION_RE = re.compile(r'@([\w.]+)')

    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT server_id, name FROM channels WHERE id = ?", (channel_id,))
        channel = c.fetchone()
        c.execute("SELECT id, display_name FROM users WHERE username = ?", (sender_username,))
        sender = c.fetchone()
        if not channel or not sender:
            conn.close()
            return
        server_id = channel['server_id']
        c.execute("""SELECT u.id, u.username FROM members m JOIN users u ON u.id = m.user_id
                     WHERE m.server_id = ?""", (server_id,))
        members = c.fetchall()
        conn.close()

        text = text or ""
        mentioned = {m.lower() for m in _MENTION_RE.findall(text)}
        preview = text[:120] if text else ("📎 Dosya" if has_attachment else "")
        reply_to = (reply_to_sender or "").lower()

        for m in members:
            username = m['username']
            if username == sender_username or username in present_usernames:
                continue
            if not lobby.is_online(username) or not check_channel_access(m['id'], channel_id):
                continue
            is_mention = mention_everyone or username.lower() in mentioned or username.lower() == reply_to
            try:
                await lobby.send(username, json.dumps({
                    "type": "channel_message",
                    "server_id": server_id,
                    "channel_id": channel_id,
                    "channel_name": channel['name'],
                    "message_id": message_id,
                    "sender": sender_username,
                    "sender_display_name": sender['display_name'] or sender_username,
                    "preview": preview,
                    "mentioned": is_mention,
                }))
            except Exception:
                pass
    except Exception as e:
        print(f"[notify_channel_message] {e}")


async def revoke_session_sockets(username: str, session_ids: set):
    """
    A session was logged out / revoked / its account deleted: close that device's
    lobby and room sockets right away. The socket endpoints clean up after
    themselves when the close arrives.
    """
    if not session_ids:
        return
    payload = json.dumps({"type": "session_revoked"})
    for entry in list(lobby.connections.get(username, [])):
        if entry["sid"] in session_ids:
            try:
                await entry["ws"].send_text(payload)
                await entry["ws"].close(code=4001)
            except Exception:
                pass
            lobby.remove(username, entry["ws"])
    for room in list(rooms.values()):
        for conn_info in list(room.active_connections):
            if conn_info.get('user_id') == username and conn_info.get('sid') in session_ids:
                try:
                    await conn_info['ws'].close(code=4001)
                except Exception:
                    pass
