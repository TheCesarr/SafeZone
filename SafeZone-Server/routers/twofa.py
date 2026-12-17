"""
Two-factor authentication (optional, per user): turn on, turn off, backup codes.
The login step that asks for the code lives in routers/auth.py (/auth/login/2fa).
"""
import bcrypt
from fastapi import APIRouter
from pydantic import BaseModel

import totp
from database import get_db_connection
from utils import get_session, rate_limit_check, safe_error, log_event

router = APIRouter(prefix="/auth/2fa", tags=["2fa"])


def _user(c, token):
    session = get_session(token)
    if not session:
        return None
    c.execute("SELECT id, username, email, password_hash FROM users WHERE id = ?", (session['user_id'],))
    return c.fetchone()


def is_enabled(c, user_id: int) -> bool:
    c.execute("SELECT enabled FROM user_totp WHERE user_id = ?", (user_id,))
    row = c.fetchone()
    return bool(row and row['enabled'])


def check_second_factor(c, user_id: int, code: str) -> bool:
    """
    True when `code` is the user's current authenticator code or an unused backup code.
    Records the use (last code step / removes the backup code); the caller commits.
    Attempts are limited per account so the 6 digits can't be guessed.
    """
    allowed, _ = rate_limit_check(f"user:{user_id}", "totp", max_attempts=8, window_seconds=600)
    if not allowed:
        return False
    c.execute("SELECT secret, enabled, backup_codes, last_step FROM user_totp WHERE user_id = ?", (user_id,))
    row = c.fetchone()
    if not row or not row['enabled']:
        return False
    step = totp.verify_totp(row['secret'], code, row['last_step'] or 0)
    if step is not None:
        c.execute("UPDATE user_totp SET last_step = ? WHERE user_id = ?", (step, user_id))
        return True
    remaining = totp.use_backup_code(row['backup_codes'], code)
    if remaining is not None:
        c.execute("UPDATE user_totp SET backup_codes = ? WHERE user_id = ?", (remaining, user_id))
        log_event("AUTH", f"Backup code used by user {user_id}")
        return True
    return False


class TwoFAToken(BaseModel):
    token: str


class TwoFACode(BaseModel):
    token: str
    code: str


class TwoFADisable(BaseModel):
    token: str
    password: str
    code: str


@router.get("/status")
async def status(token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user(c, token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT enabled, backup_codes FROM user_totp WHERE user_id = ?", (user['id'],))
        row = c.fetchone()
        conn.close()
        enabled = bool(row and row['enabled'])
        return {"status": "success", "enabled": enabled,
                "backup_codes_left": totp.backup_codes_left(row['backup_codes']) if enabled else 0}
    except Exception as e:
        return safe_error(e, "2fa_status")


@router.post("/setup")
async def setup(data: TwoFAToken):
    """Start turning 2FA on: a new secret to scan. Nothing changes until /enable confirms a code."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        if is_enabled(c, user['id']):
            conn.close()
            return {"status": "error", "message": "İki adımlı doğrulama zaten açık."}
        secret = totp.new_secret()
        c.execute("""INSERT INTO user_totp (user_id, secret, enabled, backup_codes, last_step)
                     VALUES (?, ?, 0, '[]', 0)
                     ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, enabled = 0,
                                                        backup_codes = '[]', last_step = 0""",
                  (user['id'], secret))
        conn.commit()
        conn.close()
        return {"status": "success", "secret": secret, "uri": totp.otpauth_uri(secret, user['username'])}
    except Exception as e:
        return safe_error(e, "2fa_setup")


@router.post("/enable")
async def enable(data: TwoFACode):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        allowed, err = rate_limit_check(f"user:{user['id']}", "totp_enable", max_attempts=10, window_seconds=600)
        if not allowed:
            conn.close()
            return {"status": "error", "message": err}
        c.execute("SELECT secret, enabled FROM user_totp WHERE user_id = ?", (user['id'],))
        row = c.fetchone()
        if not row or row['enabled']:
            conn.close()
            return {"status": "error", "message": "Önce kurulumu başlat."}
        step = totp.verify_totp(row['secret'], data.code, 0)
        if step is None:
            conn.close()
            return {"status": "error", "message": "Kod hatalı. Uygulamadaki güncel kodu gir; telefonunun saatinin doğru olduğundan emin ol."}
        codes, hashed = totp.new_backup_codes()
        c.execute("UPDATE user_totp SET enabled = 1, last_step = ?, backup_codes = ? WHERE user_id = ?",
                  (step, hashed, user['id']))
        conn.commit()
        conn.close()
        log_event("AUTH", f"2FA enabled: {user['username']}")
        return {"status": "success", "backup_codes": codes}
    except Exception as e:
        return safe_error(e, "2fa_enable")


@router.post("/disable")
async def disable(data: TwoFADisable):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        allowed, err = rate_limit_check(f"user:{user['id']}", "totp_disable", max_attempts=5, window_seconds=900)
        if not allowed:
            conn.close()
            return {"status": "error", "message": err}
        if not bcrypt.checkpw((data.password or '').encode('utf-8'), user['password_hash'].encode('utf-8')):
            conn.close()
            return {"status": "error", "message": "Şifre hatalı."}
        if not check_second_factor(c, user['id'], data.code):
            conn.close()
            return {"status": "error", "message": "Doğrulama kodu hatalı."}
        c.execute("DELETE FROM user_totp WHERE user_id = ?", (user['id'],))
        conn.commit()
        conn.close()
        log_event("AUTH", f"2FA disabled: {user['username']}")
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "2fa_disable")


@router.post("/backup-codes")
async def regenerate_backup_codes(data: TwoFACode):
    """New set of backup codes (the old ones stop working). Needs a current code."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        if not check_second_factor(c, user['id'], data.code):
            conn.close()
            return {"status": "error", "message": "Doğrulama kodu hatalı."}
        codes, hashed = totp.new_backup_codes()
        c.execute("UPDATE user_totp SET backup_codes = ? WHERE user_id = ?", (hashed, user['id']))
        conn.commit()
        conn.close()
        return {"status": "success", "backup_codes": codes}
    except Exception as e:
        return safe_error(e, "2fa_backup_codes")


class Login2FA(BaseModel):
    ticket: str
    code: str

