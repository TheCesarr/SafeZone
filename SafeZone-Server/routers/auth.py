from fastapi import APIRouter, Request
from models import UserRegister, UserLogin, UserReset, TokenOnly, SessionRevoke, DeleteAccount, ChangePassword
from database import get_db_connection
from utils import log_event, rate_limit_check, safe_error, create_session, get_session, touch_session, password_problem, username_problem
from state import revoke_session_sockets, broadcast_room_update
from routers.twofa import is_enabled as twofa_enabled, check_second_factor, Login2FA
import os
import bcrypt
import secrets
import sqlite3
import random

router = APIRouter(prefix="/auth", tags=["auth"])

# Used to equalise timing when a login e-mail doesn't exist.
_DUMMY_HASH = bcrypt.hashpw(b"safezone-dummy-password", bcrypt.gensalt())

# Same message for unknown e-mail and wrong PIN, so reset can't be used to
# find out which e-mails are registered.
_RESET_FAIL_MSG = "E-Posta veya kurtarma PIN kodu hatalı."

@router.post("/register")
async def register(user: UserRegister, request: Request):
    # Rate limit: max 5 registrations per IP per 10 minutes
    client_ip = request.client.host
    allowed, err = rate_limit_check(client_ip, "register", max_attempts=5, window_seconds=600)
    if not allowed:
        return {"status": "error", "message": err}
    user.username = (user.username or "").strip()
    problem = username_problem(user.username)
    if problem:
        return {"status": "error", "message": problem}
    # Same rule as profile updates (routers/user.py)
    user.display_name = " ".join((user.display_name or "").split()) or user.username
    if len(user.display_name) > 32:
        return {"status": "error", "message": "Görünen isim en fazla 32 karakter olabilir."}
    problem = password_problem(user.password)
    if problem:
        return {"status": "error", "message": problem}
    try:
        log_event("AUTH", f"Register attempt: {user.username} ({user.email})")
        conn = get_db_connection()
        c = conn.cursor()
        
        # Check if email exists
        c.execute("SELECT id FROM users WHERE email = ?", (user.email,))
        if c.fetchone():
            conn.close()
            return {"status": "error", "message": "Bu E-Posta adresi zaten kayıtlı."}
        
        # Generate discriminator (4-digit number)
        # Find all existing discriminators for this username
        c.execute("SELECT discriminator FROM users WHERE username = ?", (user.username,))
        existing_discriminators = set(row['discriminator'] for row in c.fetchall())
        
        # Generate a unique discriminator (0001-9999)
        discriminator = None
        for attempt in range(100):  # Try 100 times
            candidate = str(random.randint(1, 9999)).zfill(4)
            if candidate not in existing_discriminators:
                discriminator = candidate
                break
        
        if not discriminator:
            conn.close()
            return {"status": "error", "message": "Bu kullanıcı adı çok popüler, başka bir isim deneyin."}
        
        # Hash password & Save
        hashed_pw_bytes = bcrypt.hashpw(user.password.encode('utf-8'), bcrypt.gensalt())
        hashed_pw_str = hashed_pw_bytes.decode('utf-8')
        
        try:
            # Hash the recovery PIN before storing (an empty PIN stays empty: no reset possible)
            pin = str(user.recovery_pin or '').strip()
            hashed_pin = bcrypt.hashpw(pin.encode('utf-8'), bcrypt.gensalt()).decode('utf-8') if pin else None
            c.execute("INSERT INTO users (username, discriminator, email, password_hash, display_name, recovery_pin) VALUES (?, ?, ?, ?, ?, ?)",
                      (user.username, discriminator, user.email, hashed_pw_str, user.display_name, hashed_pin))
            new_user_id = c.lastrowid
            token = create_session(c, new_user_id, request.headers.get("user-agent"), client_ip)
            conn.commit()
        except sqlite3.IntegrityError:
            conn.close()
            return {"status": "error", "message": "Kayıt sırasında hata oluştu (Duplicate)."}
            
        conn.close()
        log_event("AUTH", f"User registered: {user.username}#{discriminator}")
        return {"status": "success", "token": token, "id": new_user_id, "username": user.username, "display_name": user.display_name, "discriminator": discriminator, "email": user.email}
    except Exception as e:
        import traceback
        traceback.print_exc()
        return safe_error(e, "register")

@router.post("/login")
async def login(user: UserLogin, request: Request):
    # Rate limit: per IP 10 attempts / minute, and per account 10 attempts / 15 min
    # so one password can't be guessed from many IPs.
    client_ip = request.client.host
    allowed, err = rate_limit_check(client_ip, "login", max_attempts=10, window_seconds=60)
    if allowed:
        allowed, err = rate_limit_check((user.email or "").strip().lower(), "login_email", max_attempts=10, window_seconds=900)
    if not allowed:
        return {"status": "error", "message": err}
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # Login with Email
        c.execute("SELECT * FROM users WHERE email = ?", (user.email,))
        db_user = c.fetchone()
        
        if not db_user:
            conn.close()
            # Spend the same bcrypt time as a real check so response time
            # doesn't reveal whether the e-mail is registered.
            bcrypt.checkpw(user.password.encode('utf-8'), _DUMMY_HASH)
            return {"status": "error", "message": "E-Posta veya şifre hatalı."}
            
        # Verify password
        stored_hash = db_user['password_hash'].encode('utf-8')
        if not bcrypt.checkpw(user.password.encode('utf-8'), stored_hash):
            conn.close()
            return {"status": "error", "message": "E-Posta veya şifre hatalı."}
        
        # Two-factor authentication: the password was right, now the code is needed.
        # The ticket proves the password step and works for a few minutes only.
        if twofa_enabled(c, db_user['id']):
            conn.close()
            return {"status": "2fa_required", "ticket": _new_login_challenge(db_user['id'])}

        # New session for this device; other devices stay logged in
        new_token = create_session(c, db_user['id'], request.headers.get("user-agent"), client_ip)
        conn.commit()
        conn.close()
        return _login_payload(db_user, new_token)
    except Exception as e:
        import traceback
        traceback.print_exc()
        return safe_error(e, "login")


# ── Two-factor login step ────────────────────────────────────────────────────
_login_challenges: dict = {}   # ticket -> {"user_id", "expires", "attempts"}
LOGIN_CHALLENGE_TTL = 300
LOGIN_CHALLENGE_ATTEMPTS = 5


def _new_login_challenge(user_id: int) -> str:
    import time as _t
    now = _t.monotonic()
    for k in [k for k, v in _login_challenges.items() if v["expires"] < now]:
        _login_challenges.pop(k, None)
    ticket = secrets.token_urlsafe(32)
    _login_challenges[ticket] = {"user_id": user_id, "expires": now + LOGIN_CHALLENGE_TTL, "attempts": 0}
    return ticket


@router.post("/login/2fa")
async def login_second_step(data: Login2FA, request: Request):
    import time as _t
    client_ip = request.client.host
    allowed, err = rate_limit_check(client_ip, "login_2fa", max_attempts=10, window_seconds=300)
    if not allowed:
        return {"status": "error", "message": err}
    challenge = _login_challenges.get(data.ticket or '')
    if not challenge or challenge["expires"] < _t.monotonic():
        _login_challenges.pop(data.ticket or '', None)
        return {"status": "error", "code": "2fa_expired", "message": "Süre doldu. Lütfen tekrar giriş yap."}
    challenge["attempts"] += 1
    if challenge["attempts"] > LOGIN_CHALLENGE_ATTEMPTS:
        _login_challenges.pop(data.ticket, None)
        return {"status": "error", "code": "2fa_expired", "message": "Çok fazla hatalı deneme. Lütfen tekrar giriş yap."}
    try:
        conn = get_db_connection()
        c = conn.cursor()
        if not check_second_factor(c, challenge["user_id"], data.code):
            conn.commit()
            conn.close()
            return {"status": "error", "message": "Doğrulama kodu hatalı."}
        _login_challenges.pop(data.ticket, None)
        c.execute("SELECT * FROM users WHERE id = ?", (challenge["user_id"],))
        db_user = c.fetchone()
        if not db_user:
            conn.close()
            return {"status": "error", "code": "2fa_expired", "message": "Lütfen tekrar giriş yap."}
        new_token = create_session(c, db_user['id'], request.headers.get("user-agent"), client_ip)
        conn.commit()
        conn.close()
        return _login_payload(db_user, new_token)
    except Exception as e:
        return safe_error(e, "login_2fa")


def _login_payload(db_user, new_token):
    try:
        return {
            "status": "success", 
            "token": new_token, 
            "id": db_user['id'],
            "username": db_user['username'], 
            "display_name": db_user['display_name'], 
            "discriminator": db_user['discriminator'],
            "email": db_user['email'],
            "is_sysadmin": bool(db_user['is_sysadmin']),
            "avatar_url": db_user['avatar_url'],
            "avatar_color": db_user['avatar_color'] or '#5865F2',
            "preferred_status": db_user['preferred_status'] or 'online',
            "custom_status": db_user['custom_status'],
        }
    except Exception as e:
        return safe_error(e, "login_payload")

@router.post("/verify")
async def verify_token(data: dict):
    try:
        # Simple token check
        token = data.get("token")
        if not token:
            return {"status": "error", "message": "No token"}
            
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id, username, display_name, discriminator, email, is_sysadmin, avatar_url, avatar_color, status, preferred_status, custom_status FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        conn.close()
        
        if user:
            touch_session(token)  # sliding expiry: using the app keeps you logged in
            return {
                "status": "success", 
                "id": user['id'],  # needed client-side, e.g. to know which servers you own
                "username": user['username'], 
                "display_name": user['display_name'], 
                "discriminator": user['discriminator'],
                "email": user['email'],
                "is_sysadmin": bool(user['is_sysadmin']),
                "avatar_url": user['avatar_url'],
                "avatar_color": user['avatar_color'] or '#5865F2',
                # Separate key: a second "status" used to overwrite "success" with the
                # presence value, so the client rejected every stored session on restart.
                "user_status": user['status'] or 'online',
                # The status the user picked (online/idle/dnd/invisible) and their custom text
                "preferred_status": user['preferred_status'] or 'online',
                "custom_status": user['custom_status'],
            }
        else:
            return {"status": "error", "message": "Invalid token"}
    except Exception as e:
        import traceback
        traceback.print_exc()
        return safe_error(e, "verify")

@router.post("/reset")
async def reset_password(data: UserReset, request: Request):
    # Rate limit: the recovery PIN is only 4 digits, so brute force must be blocked.
    # Per IP: 5 attempts / 10 min. Per e-mail: 5 attempts / hour (stops distributed guessing).
    client_ip = request.client.host
    allowed, err = rate_limit_check(client_ip, "reset", max_attempts=5, window_seconds=600)
    if allowed:
        allowed, err = rate_limit_check((data.email or "").strip().lower(), "reset_email", max_attempts=5, window_seconds=3600)
    if not allowed:
        return {"status": "error", "message": err}
    problem = password_problem(data.new_password)
    if problem:
        return {"status": "error", "message": problem}
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # Find user by Email
        c.execute("SELECT * FROM users WHERE email = ?", (data.email,))
        user = c.fetchone()
        
        if not user:
            conn.close()
            return {"status": "error", "message": _RESET_FAIL_MSG}
            
        # Check PIN: bcrypt for PINs set since hashing was added, constant-time
        # comparison for older plaintext ones
        stored_pin = str(user['recovery_pin'] or '')
        if stored_pin.startswith('$2'):
            try:
                pin_ok = bcrypt.checkpw(str(data.recovery_pin).encode('utf-8'), stored_pin.encode('utf-8'))
            except ValueError:
                pin_ok = False
        else:
            pin_ok = bool(stored_pin) and secrets.compare_digest(stored_pin, str(data.recovery_pin))
        if not pin_ok:
            conn.close()
            return {"status": "error", "message": _RESET_FAIL_MSG}

        # The recovery PIN alone must not get around two-factor authentication
        if twofa_enabled(c, user['id']):
            if not (data.totp_code or '').strip():
                conn.close()
                return {"status": "error", "code": "2fa_required",
                        "message": "Bu hesapta iki adımlı doğrulama açık. Doğrulama uygulamandaki kodu ya da bir yedek kodu da gir."}
            if not check_second_factor(c, user['id'], data.totp_code):
                conn.commit()
                conn.close()
                return {"status": "error", "code": "2fa_required", "message": "Doğrulama kodu hatalı."}
            
        # Update Password
        new_hashed = bcrypt.hashpw(data.new_password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
        c.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hashed, user['id']))
        # Whoever knew the old password may be logged in somewhere: end every session
        c.execute("SELECT id FROM sessions WHERE user_id = ?", (user['id'],))
        revoked = {r['id'] for r in c.fetchall()}
        c.execute("DELETE FROM sessions WHERE user_id = ?", (user['id'],))
        conn.commit()
        conn.close()
        await revoke_session_sockets(user['username'], revoked)
        
        log_event("AUTH", f"Password reset for: {data.email}")
        return {"status": "success", "message": "Şifre başarıyla değiştirildi. Şimdi giriş yapabilirsin."}
        
    except Exception as e:
        import traceback
        traceback.print_exc()
        return safe_error(e, "reset")


# --- SESSIONS ----------------------------------------------------------------

def _current(c, token):
    """(session, user) for a raw token, or (None, None)."""
    session = get_session(token)
    if not session:
        return None, None
    c.execute("SELECT id, username FROM users WHERE id = ?", (session['user_id'],))
    return session, c.fetchone()


@router.post("/logout")
async def logout(data: TokenOnly):
    """End this device's session (the token stops working immediately)."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, user = _current(c, data.token)
        if session:
            c.execute("DELETE FROM sessions WHERE id = ?", (session['id'],))
            conn.commit()
        conn.close()
        if session and user:
            await revoke_session_sockets(user['username'], {session['id']})
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "logout")


@router.get("/sessions")
async def list_sessions(token: str):
    """Active sessions of the current user, newest activity first."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, user = _current(c, token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("""SELECT id, created_at, last_used_at, expires_at, user_agent, ip
                     FROM active_sessions WHERE user_id = ? ORDER BY last_used_at DESC""", (user['id'],))
        sessions = [dict(r, current=(r['id'] == session['id'])) for r in c.fetchall()]
        conn.close()
        return {"status": "success", "sessions": sessions}
    except Exception as e:
        return safe_error(e, "list_sessions")


@router.post("/sessions/revoke")
async def revoke_session(data: SessionRevoke):
    """Log out one of your own devices."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, user = _current(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("DELETE FROM sessions WHERE id = ? AND user_id = ?", (data.session_id, user['id']))
        found = c.rowcount > 0
        conn.commit()
        conn.close()
        if not found:
            return {"status": "error", "message": "Oturum bulunamadı."}
        await revoke_session_sockets(user['username'], {data.session_id})
        log_event("AUTH", f"Session {data.session_id} revoked by {user['username']}")
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "revoke_session")


@router.post("/logout-others")
async def logout_other_sessions(data: TokenOnly):
    """Log out every device except this one."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, user = _current(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT id FROM sessions WHERE user_id = ? AND id != ?", (user['id'], session['id']))
        others = {r['id'] for r in c.fetchall()}
        c.execute("DELETE FROM sessions WHERE user_id = ? AND id != ?", (user['id'], session['id']))
        conn.commit()
        conn.close()
        await revoke_session_sockets(user['username'], others)
        log_event("AUTH", f"{user['username']} logged out {len(others)} other session(s)")
        return {"status": "success", "count": len(others)}
    except Exception as e:
        return safe_error(e, "logout_other_sessions")


@router.post("/change-password")
async def change_password(data: ChangePassword):
    """
    Change the password while logged in. Needs the current password (a stolen token
    alone is not enough). By default every other device is logged out; this one stays.
    """
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, me = _current(c, data.token)
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        # Stops guessing the current password with a stolen token
        allowed, err = rate_limit_check(f"user:{me['id']}", "change_password", max_attempts=5, window_seconds=900)
        if not allowed:
            conn.close()
            return {"status": "error", "message": err}

        c.execute("SELECT password_hash FROM users WHERE id = ?", (me['id'],))
        stored = c.fetchone()['password_hash'].encode('utf-8')
        if not bcrypt.checkpw((data.current_password or "").encode('utf-8'), stored):
            conn.close()
            return {"status": "error", "code": "wrong_password", "message": "Mevcut şifre hatalı."}

        problem = password_problem(data.new_password)
        if problem:
            conn.close()
            return {"status": "error", "code": "weak_password", "message": problem}
        if bcrypt.checkpw(data.new_password.encode('utf-8'), stored):
            conn.close()
            return {"status": "error", "code": "same_password", "message": "Yeni şifre eskisiyle aynı olamaz."}

        new_hash = bcrypt.hashpw(data.new_password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
        c.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, me['id']))
        others = set()
        if data.logout_others:
            c.execute("SELECT id FROM sessions WHERE user_id = ? AND id != ?", (me['id'], session['id']))
            others = {r['id'] for r in c.fetchall()}
            c.execute("DELETE FROM sessions WHERE user_id = ? AND id != ?", (me['id'], session['id']))
        conn.commit()
        conn.close()
        if others:
            await revoke_session_sockets(me['username'], others)
        log_event("AUTH", f"{me['username']} changed password ({len(others)} other session(s) ended)")
        return {"status": "success", "count": len(others)}
    except Exception as e:
        return safe_error(e, "change_password")


# --- ACCOUNT DELETION (KVKK) -------------------------------------------------

# Placeholder author for messages of deleted accounts. Real accounts never get
# discriminator 0000 (register picks 0001-9999) and it has no e-mail, so nobody can log in as it.
DELETED_USERNAME = "silinmis_kullanici"
DELETED_DISCRIMINATOR = "0000"


def _deleted_user_id(c) -> int:
    c.execute("SELECT id FROM users WHERE username = ? AND discriminator = ?", (DELETED_USERNAME, DELETED_DISCRIMINATOR))
    row = c.fetchone()
    if row:
        return row['id']
    c.execute("""INSERT INTO users (username, discriminator, email, password_hash, display_name, avatar_color, status)
                 VALUES (?, ?, NULL, '!', 'Silinmiş Kullanıcı', '#747f8d', 'offline')""",
              (DELETED_USERNAME, DELETED_DISCRIMINATOR))
    return c.lastrowid


@router.post("/delete-account")
async def delete_account(data: DeleteAccount, request: Request):
    """
    Permanently delete the caller's account and personal data. Requires the password
    (a stolen token alone is not enough).
    - Owned servers must be deleted first (they would otherwise be left without an owner).
    - Server messages are deleted, or kept under "Silinmiş Kullanıcı" (delete_messages=False).
    - DMs, friendships, memberships, roles, reactions, settings, sessions and the avatar are removed.
    """
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, me = _current(c, data.token)
        if not me:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        allowed, err = rate_limit_check(f"user:{me['id']}", "delete_account", max_attempts=5, window_seconds=3600)
        if not allowed:
            conn.close()
            return {"status": "error", "message": err}

        c.execute("SELECT * FROM users WHERE id = ?", (me['id'],))
        user = c.fetchone()
        if not bcrypt.checkpw((data.password or "").encode('utf-8'), user['password_hash'].encode('utf-8')):
            conn.close()
            return {"status": "error", "message": "Şifre hatalı."}
        if user['is_sysadmin']:
            conn.close()
            return {"status": "error", "message": "Sistem yöneticisi hesabı buradan silinemez."}

        c.execute("SELECT name FROM servers WHERE owner_id = ?", (user['id'],))
        owned = [r['name'] for r in c.fetchall()]
        if owned:
            conn.close()
            return {"status": "error", "code": "owns_servers", "servers": owned,
                    "message": "Önce sahibi olduğun sunucuları silmelisin: " + ", ".join(owned)}

        uid, username = user['id'], user['username']
        c.execute("SELECT id FROM sessions WHERE user_id = ?", (uid,))
        session_ids = {r['id'] for r in c.fetchall()}

        # Server messages
        if data.delete_messages:
            mine = "SELECT id FROM channel_messages WHERE sender_id = ?"
            c.execute(f"DELETE FROM message_reactions WHERE message_id IN ({mine})", (uid,))
            c.execute(f"DELETE FROM message_edit_history WHERE message_id IN ({mine})", (uid,))
            c.execute("DELETE FROM channel_messages WHERE sender_id = ?", (uid,))
        else:
            c.execute("SELECT 1 FROM channel_messages WHERE sender_id = ? LIMIT 1", (uid,))
            if c.fetchone():
                c.execute("UPDATE channel_messages SET sender_id = ? WHERE sender_id = ?", (_deleted_user_id(c), uid))

        # Moderation history belongs to the servers: keep the entries, drop the name
        c.execute("SELECT 1 FROM audit_log WHERE user_id = ? LIMIT 1", (uid,))
        if c.fetchone():
            c.execute("UPDATE audit_log SET user_id = ? WHERE user_id = ?", (_deleted_user_id(c), uid))
        c.execute("UPDATE bans SET banned_by = NULL WHERE banned_by = ?", (uid,))

        # Personal data (explicit, older databases may lack ON DELETE CASCADE)
        for sql in (
            "DELETE FROM message_reactions WHERE user_id = ?",
            "DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?",
            "DELETE FROM friends WHERE user_id = ? OR friend_id = ?",
            "DELETE FROM friend_requests WHERE sender_id = ? OR receiver_id = ?",
            "DELETE FROM user_roles WHERE user_id = ?",
            "DELETE FROM members WHERE user_id = ?",
            "DELETE FROM bans WHERE user_id = ?",
            "DELETE FROM invites WHERE creator_id = ?",
            "DELETE FROM notification_settings WHERE user_id = ?",
            "DELETE FROM read_states WHERE user_id = ?",
            "DELETE FROM server_layouts WHERE user_id = ?",
            "DELETE FROM block_list WHERE blocker_id = ? OR blocked_id = ?",
            "DELETE FROM sessions WHERE user_id = ?",
            "UPDATE client_errors SET last_user_id = NULL WHERE last_user_id = ?",
        ):
            c.execute(sql, (uid,) * sql.count("?"))
        c.execute("DELETE FROM voice_logs WHERE user_id = ?", (username,))
        c.execute("DELETE FROM users WHERE id = ?", (uid,))
        conn.commit()
        conn.close()

        # Avatar file (only inside our uploads folder)
        avatar = user['avatar_url'] or ""
        if avatar.startswith("/uploads/"):
            path = os.path.normpath(avatar.lstrip("/"))
            if path.startswith("uploads") and os.path.isfile(path):
                try:
                    os.remove(path)
                except OSError:
                    pass

        await revoke_session_sockets(username, session_ids)
        await broadcast_room_update()
        log_event("AUTH", f"Account deleted: user id {uid} (messages {'deleted' if data.delete_messages else 'anonymised'})")
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "delete_account")


# ── WebSocket Ticket System ──────────────────────────────────────────────────
# Instead of sending the session token in WebSocket URLs (they show up in proxy
# logs, dev tools and server logs), the client first trades it for a short-lived,
# single-use ticket over HTTPS and puts the ticket in the WS URL.
#   - 30 second TTL, single use, 32 random bytes
#   - carries the session id, so logging that device out still closes its sockets
# WS endpoints still accept the session token itself (older clients).

import time as _time

# In-memory ticket store: { ticket: {"username", "session_id", "expires"} }
_ws_tickets: dict[str, dict] = {}
_ticket_cleanup_counter = 0
WS_TICKET_TTL = 30


@router.post("/ws-ticket")
async def get_ws_ticket(data: TokenOnly):
    """Exchange a session token for a short-lived WebSocket ticket."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        session, user = _current(c, data.token)
        conn.close()
        if not user:
            return {"status": "error", "message": "Invalid token"}
        touch_session(data.token)

        ticket = secrets.token_urlsafe(32)
        _ws_tickets[ticket] = {
            "username": user["username"],
            "session_id": session["id"],
            "expires": _time.monotonic() + WS_TICKET_TTL,
        }

        # Periodic cleanup of expired tickets
        global _ticket_cleanup_counter
        _ticket_cleanup_counter += 1
        if _ticket_cleanup_counter >= 50:
            _ticket_cleanup_counter = 0
            now = _time.monotonic()
            for k in [k for k, v in _ws_tickets.items() if v["expires"] < now]:
                del _ws_tickets[k]

        return {"status": "success", "ticket": ticket}
    except Exception as e:
        return safe_error(e, "ws_ticket")


def validate_ws_ticket(ticket: str):
    """
    Consume a WS ticket. Returns (username, session_id) if it is valid, unexpired
    and its session is still active; otherwise None. Single use.
    """
    entry = _ws_tickets.pop(ticket, None) if ticket else None
    if not entry or _time.monotonic() > entry["expires"]:
        return None
    conn = get_db_connection()
    try:
        row = conn.execute("SELECT 1 FROM active_sessions WHERE id = ?", (entry["session_id"],)).fetchone()
    finally:
        conn.close()
    if not row:
        return None  # logged out in the meantime
    return entry["username"], entry["session_id"]
