"""
Crash and error reports from the desktop app.

The app sends what broke (error message, stack, app version, OS) when an error
reaches the top of the UI or a process of the app crashes. Nothing the user wrote
is sent, and session tokens are scrubbed here again in case one slipped into a
message. Users can turn reports off in Settings > About.

One row per distinct error and version: a repeat raises `count`, so a crash loop
on many machines stays one row. The table is capped at MAX_ROWS.
"""
import hashlib
import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from database import get_db_connection
from utils import get_user_by_token, rate_limit_check
from routers.admin import get_current_sysadmin

router = APIRouter(tags=["diagnostics"])

MAX_ROWS = 2000
KINDS = {"arayuz", "beklenmeyen", "promise", "ana-surec", "pencere-coktu", "alt-surec-coktu"}

# token=..., ticket=..., X-SafeZone-Token: ..., Bearer ..., long opaque strings
_SECRET_PATTERNS = [
    (re.compile(r"(?i)\b(token|ticket|code|password|secret)=([^&\s\"'<>]+)"), r"\1=<gizli>"),
    (re.compile(r"(?i)(x-safezone-token|authorization)\s*[:=]\s*(bearer\s+)?\S+"), r"\1: <gizli>"),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}"), "Bearer <gizli>"),
    (re.compile(r"\b[A-Za-z0-9_-]{32,}\b"), "<gizli>"),
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "<e-posta>"),
]


def scrub(text: str) -> str:
    for pattern, repl in _SECRET_PATTERNS:
        text = pattern.sub(repl, text)
    return text


class ErrorReport(BaseModel):
    kind: str = Field(max_length=32)
    message: str = Field(max_length=4000)
    stack: str | None = Field(default=None, max_length=20000)
    version: str = Field(default="", max_length=32)
    platform: str | None = Field(default=None, max_length=64)


def _fingerprint(kind: str, message: str, stack: str) -> str:
    # Numbers vary between occurrences (ids, line:col in a bundle, sizes): leave them out
    first_frames = "\n".join(stack.splitlines()[:4])
    basis = re.sub(r"\d+", "#", f"{kind}|{message}|{first_frames}")
    return hashlib.sha256(basis.encode("utf-8", "replace")).hexdigest()[:32]


@router.post("/diagnostics/error")
def report_error(report: ErrorReport, request: Request):
    ip = request.client.host if request.client else "?"
    allowed, _ = rate_limit_check(ip, "error_report", max_attempts=30, window_seconds=600)
    if not allowed:
        return {"status": "ignored"}  # a crash loop must not hammer the server or the log

    kind = report.kind if report.kind in KINDS else "beklenmeyen"
    message = scrub(report.message.strip())[:1000] or "(mesajsız hata)"
    stack = scrub((report.stack or "").strip())[:8000]
    version = re.sub(r"[^0-9A-Za-z.+-]", "", report.version)[:32]
    platform = scrub(report.platform or "")[:64] or None

    # Optional: who saw it, only to count affected users. An anonymous report (a crash
    # before sign-in) is just as welcome.
    token = request.headers.get("x-safezone-token")
    user = get_user_by_token(token) if token else None
    user_id = user["id"] if user else None

    fp = _fingerprint(kind, message, stack)
    conn = get_db_connection()
    try:
        c = conn.cursor()
        c.execute("SELECT id, last_user_id FROM client_errors WHERE fingerprint = ? AND version = ?", (fp, version))
        row = c.fetchone()
        if row:
            new_user = 1 if user_id and user_id != row["last_user_id"] else 0
            c.execute(
                """UPDATE client_errors SET count = count + 1, users = users + ?, last_seen = CURRENT_TIMESTAMP,
                   last_user_id = COALESCE(?, last_user_id) WHERE id = ?""",
                (new_user, user_id, row["id"]),
            )
        else:
            c.execute(
                """INSERT INTO client_errors (fingerprint, version, kind, message, stack, platform, users, last_user_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (fp, version, kind, message, stack or None, platform, 1 if user_id else 0, user_id),
            )
            c.execute(
                """DELETE FROM client_errors WHERE id IN (
                       SELECT id FROM client_errors ORDER BY last_seen DESC LIMIT -1 OFFSET ?)""",
                (MAX_ROWS,),
            )
        conn.commit()
    finally:
        conn.close()
    return {"status": "ok"}


@router.get("/admin/client-errors")
def list_errors(admin=Depends(get_current_sysadmin)):
    conn = get_db_connection()
    try:
        rows = conn.execute(
            """SELECT id, version, kind, message, stack, platform, count, users, first_seen, last_seen
               FROM client_errors ORDER BY last_seen DESC LIMIT 300"""
        ).fetchall()
        return {"errors": [dict(r) for r in rows]}
    finally:
        conn.close()


@router.delete("/admin/client-errors/{error_id}")
def delete_error(error_id: int, admin=Depends(get_current_sysadmin)):
    conn = get_db_connection()
    try:
        conn.execute("DELETE FROM client_errors WHERE id = ?", (error_id,))
        conn.commit()
    finally:
        conn.close()
    return {"status": "ok"}


@router.delete("/admin/client-errors")
def clear_errors(admin=Depends(get_current_sysadmin)):
    conn = get_db_connection()
    try:
        conn.execute("DELETE FROM client_errors")
        conn.commit()
    finally:
        conn.close()
    return {"status": "ok"}
