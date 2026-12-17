"""
Password reset by e-mail: the user asks for a code, gets it by e-mail and types it into the
app together with a new password. Works only when SMTP is set up (config.MAIL_ENABLED);
the recovery PIN (/auth/reset) keeps working either way.

- The answer to "send me a code" is the same whether or not the e-mail is registered.
- Codes: 8 digits, stored as SHA-256 hashes, valid 15 minutes, 5 tries, one at a time.
- With two-factor authentication on, the authenticator or a backup code is needed too.
"""
import hashlib
import hmac
import secrets
from typing import Optional

import bcrypt
from fastapi import APIRouter, Request
from pydantic import BaseModel

import config
from database import get_db_connection
from mailer import send_mail
from routers.twofa import is_enabled as twofa_enabled, check_second_factor
from state import revoke_session_sockets
from utils import rate_limit_check, safe_error, log_event, password_problem

router = APIRouter(prefix="/auth", tags=["recovery"])

CODE_TTL_MINUTES = 15
CODE_ATTEMPTS = 5
_SENT_MSG = "Bu e-posta adresi kayıtlıysa birkaç dakika içinde bir kod gelecek. Gereksiz klasörüne de bak."
_FAIL_MSG = "Kod hatalı ya da süresi dolmuş."


def _hash(code: str) -> str:
    return hashlib.sha256(code.encode('utf-8')).hexdigest()


class ForgotRequest(BaseModel):
    email: str


class EmailReset(BaseModel):
    email: str
    code: str
    new_password: str
    totp_code: Optional[str] = None


@router.get("/recovery-options")
async def recovery_options():
    """Which reset methods the login screen should offer."""
    return {"status": "success", "email": config.MAIL_ENABLED, "pin": True}


@router.post("/forgot")
async def forgot_password(data: ForgotRequest, request: Request):
    if not config.MAIL_ENABLED:
        return {"status": "error", "message": "E-posta ile sıfırlama bu sunucuda kapalı. Kurtarma PIN'ini kullan."}
    email = (data.email or '').strip().lower()
    allowed, err = rate_limit_check(request.client.host, "forgot", max_attempts=5, window_seconds=3600)
    if allowed:
        allowed, err = rate_limit_check(email, "forgot_email", max_attempts=3, window_seconds=3600)
    if not allowed:
        return {"status": "error", "message": err}
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id, username, email FROM users WHERE lower(email) = ?", (email,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "success", "message": _SENT_MSG}
        code = f"{secrets.randbelow(10 ** 8):08d}"
        # One live code per account: asking again replaces the previous one
        c.execute("DELETE FROM password_resets WHERE user_id = ?", (user['id'],))
        c.execute("""INSERT INTO password_resets (user_id, code_hash, expires_at)
                     VALUES (?, ?, datetime('now', ?))""",
                  (user['id'], _hash(code), f'+{CODE_TTL_MINUTES} minutes'))
        conn.commit()
        conn.close()
        body = (
            f"Merhaba {user['username']},\n\n"
            f"SafeZone şifreni sıfırlamak için kodun:\n\n    {code[:4]} {code[4:]}\n\n"
            f"Kod {CODE_TTL_MINUTES} dakika geçerli. Uygulamada Şifremi Unuttum ekranına yaz.\n\n"
            "Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.\n"
        )
        sent = await send_mail(user['email'], "SafeZone şifre sıfırlama kodu", body)
        if not sent:
            return {"status": "error", "message": "E-posta şu an gönderilemedi. Biraz sonra tekrar dene ya da kurtarma PIN'ini kullan."}
        log_event("AUTH", f"Password reset code e-mailed to user {user['id']}")
        return {"status": "success", "message": _SENT_MSG}
    except Exception as e:
        return safe_error(e, "forgot_password")


@router.post("/reset-email")
async def reset_with_email_code(data: EmailReset, request: Request):
    if not config.MAIL_ENABLED:
        return {"status": "error", "message": "E-posta ile sıfırlama bu sunucuda kapalı."}
    allowed, err = rate_limit_check(request.client.host, "reset_email_code", max_attempts=10, window_seconds=900)
    if not allowed:
        return {"status": "error", "message": err}
    problem = password_problem(data.new_password)
    if problem:
        return {"status": "error", "message": problem}
    email = (data.email or '').strip().lower()
    code = ''.join(ch for ch in (data.code or '') if ch.isdigit())
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("""SELECT pr.id, pr.code_hash, pr.attempts, u.id AS user_id, u.username
                     FROM password_resets pr JOIN users u ON u.id = pr.user_id
                     WHERE lower(u.email) = ? AND pr.expires_at > datetime('now')""", (email,))
        row = c.fetchone()
        if not row or row['attempts'] >= CODE_ATTEMPTS:
            conn.close()
            return {"status": "error", "message": _FAIL_MSG}
        if len(code) != 8 or not hmac.compare_digest(row['code_hash'], _hash(code)):
            c.execute("UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?", (row['id'],))
            conn.commit()
            conn.close()
            return {"status": "error", "message": _FAIL_MSG}

        if twofa_enabled(c, row['user_id']):
            if not (data.totp_code or '').strip():
                conn.close()
                return {"status": "error", "code": "2fa_required",
                        "message": "Bu hesapta iki adımlı doğrulama açık. Doğrulama uygulamandaki kodu ya da bir yedek kodu da gir."}
            if not check_second_factor(c, row['user_id'], data.totp_code):
                conn.commit()
                conn.close()
                return {"status": "error", "code": "2fa_required", "message": "Doğrulama kodu hatalı."}

        new_hashed = bcrypt.hashpw(data.new_password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
        c.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hashed, row['user_id']))
        c.execute("DELETE FROM password_resets WHERE user_id = ?", (row['user_id'],))
        c.execute("SELECT id FROM sessions WHERE user_id = ?", (row['user_id'],))
        revoked = {r['id'] for r in c.fetchall()}
        c.execute("DELETE FROM sessions WHERE user_id = ?", (row['user_id'],))
        conn.commit()
        conn.close()
        await revoke_session_sockets(row['username'], revoked)
        log_event("AUTH", f"Password reset by e-mail code for user {row['user_id']}")
        return {"status": "success", "message": "Şifren değiştirildi. Şimdi giriş yapabilirsin."}
    except Exception as e:
        return safe_error(e, "reset_with_email_code")
