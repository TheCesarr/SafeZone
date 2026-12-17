"""
Moderation: message reports and a per-server word filter.

Reports
  Any member can report someone else's message in a channel they can read. Moderators
  (MANAGE_MESSAGES) see the reports of their server and close them. A copy of the message
  text is kept with the report, so deleting the message does not hide what was reported.
  Closed reports are removed after REPORT_RETENTION_DAYS.

Word filter
  Server managers (MANAGE_SERVER) keep a list of words. A message containing one of them is
  not sent (members with MANAGE_MESSAGES are exempt). "kelime" matches the whole word only,
  "kelime*" also matches words that start with it. Matching ignores case and the Turkish
  dotted/dotless i.
"""
import json
import re
from typing import Optional

from fastapi import APIRouter
from pydantic import BaseModel

from database import get_db_connection
from utils import (check_permission, check_channel_access, create_audit_log, safe_error,
                   PERM_MANAGE_MESSAGES, PERM_MANAGE_SERVER)

router = APIRouter()

REPORT_REASONS = {
    "spam": "Spam veya reklam",
    "harassment": "Taciz veya zorbalık",
    "hate": "Nefret söylemi",
    "nsfw": "Uygunsuz içerik",
    "scam": "Dolandırıcılık veya kimlik avı",
    "other": "Diğer",
}
REPORTS_PER_HOUR = 20
REPORT_RETENTION_DAYS = 90
MAX_FILTER_WORDS = 300
MAX_WORD_LEN = 60


def _user_from_token(c, token):
    c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))",
              (token or '',))
    return c.fetchone()


# ── Word filter ──────────────────────────────────────────────────────────────

_TR_FOLD = str.maketrans({'İ': 'i', 'I': 'i', 'ı': 'i'})


def normalize_text(text: str) -> str:
    """Lowercase for matching; Turkish İ/I/ı all become i so 'IŞIK', 'ışık' and 'isik'-style typing match."""
    return (text or '').translate(_TR_FOLD).casefold()


def clean_words(words) -> list:
    """Validate and de-duplicate a word list from the client."""
    out, seen = [], set()
    for w in words or []:
        if not isinstance(w, str):
            continue
        w = ' '.join(w.split())[:MAX_WORD_LEN]
        star = w.endswith('*')
        core = w.rstrip('*').strip()
        if len(core) < 2:
            continue
        key = normalize_text(core) + ('*' if star else '')
        if key in seen:
            continue
        seen.add(key)
        out.append(core + ('*' if star else ''))
        if len(out) >= MAX_FILTER_WORDS:
            break
    return out


# server_id -> (raw JSON it was built from, compiled pattern or None)
_filter_cache: dict = {}


def _compile(words: list):
    parts = []
    for w in words:
        prefix = w.endswith('*')
        core = re.escape(normalize_text(w.rstrip('*')))
        core = core.replace(r'\ ', r'\s+')  # "iki kelime" also matches with more spaces
        parts.append(rf'(?<!\w){core}' + ('' if prefix else r'(?!\w)'))
    return re.compile('|'.join(parts)) if parts else None


def blocked_by_word_filter(c, server_id: str, user_id: int, text: str) -> bool:
    """True when `text` hits the server's word filter and the user is not exempt."""
    if not server_id or not text:
        return False
    c.execute("SELECT COALESCE(word_filter, '') AS wf FROM servers WHERE id = ?", (server_id,))
    row = c.fetchone()
    raw = row['wf'] if row else ''
    if not raw or raw == '[]':
        return False
    cached = _filter_cache.get(server_id)
    if not cached or cached[0] != raw:
        try:
            words = json.loads(raw)
        except ValueError:
            words = []
        cached = (raw, _compile(clean_words(words)))
        _filter_cache[server_id] = cached
    pattern = cached[1]
    if not pattern or not pattern.search(normalize_text(text)):
        return False
    return not check_permission(user_id, server_id, PERM_MANAGE_MESSAGES)


WORD_FILTER_MESSAGE = "Mesajın bu sunucunun kelime filtresine takıldı ve gönderilmedi."


class WordFilterUpdate(BaseModel):
    token: str
    words: list


@router.get("/server/{server_id}/word-filter")
async def get_word_filter(server_id: str, token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user_from_token(c, token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Sunucuyu Yönet)"}
        c.execute("SELECT COALESCE(word_filter, '') AS wf FROM servers WHERE id = ?", (server_id,))
        row = c.fetchone()
        conn.close()
        try:
            words = json.loads(row['wf']) if row and row['wf'] else []
        except ValueError:
            words = []
        return {"status": "success", "words": clean_words(words)}
    except Exception as e:
        return safe_error(e, "get_word_filter")


@router.post("/server/{server_id}/word-filter")
async def set_word_filter(server_id: str, data: WordFilterUpdate):
    try:
        if not isinstance(data.words, list) or len(data.words) > MAX_FILTER_WORDS * 2:
            return {"status": "error", "message": "Geçersiz kelime listesi."}
        conn = get_db_connection()
        c = conn.cursor()
        user = _user_from_token(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Sunucuyu Yönet)"}
        words = clean_words(data.words)
        c.execute("UPDATE servers SET word_filter = ? WHERE id = ?", (json.dumps(words, ensure_ascii=False), server_id))
        conn.commit()
        conn.close()
        _filter_cache.pop(server_id, None)
        create_audit_log(server_id, user['id'], "WORD_FILTER_UPDATE", "SERVER", server_id, f"{len(words)} kelime")
        return {"status": "success", "words": words}
    except Exception as e:
        return safe_error(e, "set_word_filter")


# ── Reports ──────────────────────────────────────────────────────────────────

class ReportCreate(BaseModel):
    token: str
    message_id: int
    reason: str
    details: Optional[str] = None


class ReportResolve(BaseModel):
    token: str
    status: str  # 'resolved' | 'dismissed'


@router.post("/report")
async def create_report(data: ReportCreate):
    try:
        if data.reason not in REPORT_REASONS:
            return {"status": "error", "message": "Geçersiz şikayet sebebi."}
        conn = get_db_connection()
        c = conn.cursor()
        user = _user_from_token(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        c.execute("""SELECT cm.id, cm.channel_id, cm.sender_id, cm.content, cm.attachment_name, ch.server_id
                     FROM channel_messages cm JOIN channels ch ON ch.id = cm.channel_id
                     WHERE cm.id = ?""", (data.message_id,))
        msg = c.fetchone()
        # Same answer for "no such message" and "not allowed to see it"
        if not msg or not check_channel_access(user['id'], msg['channel_id']):
            conn.close()
            return {"status": "error", "message": "Mesaj bulunamadı."}
        if msg['sender_id'] == user['id']:
            conn.close()
            return {"status": "error", "message": "Kendi mesajını şikayet edemezsin."}

        c.execute("SELECT 1 FROM reports WHERE reporter_id = ? AND message_id = ?", (user['id'], msg['id']))
        if c.fetchone():
            conn.close()
            return {"status": "error", "message": "Bu mesajı zaten şikayet ettin."}
        c.execute("""SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ?
                     AND created_at > datetime('now', '-1 hour')""", (user['id'],))
        if c.fetchone()['n'] >= REPORTS_PER_HOUR:
            conn.close()
            return {"status": "error", "message": "Çok fazla şikayet gönderdin. Biraz sonra tekrar dene."}

        excerpt = (msg['content'] or '')[:1000]
        if not excerpt and msg['attachment_name']:
            excerpt = f"[Ek dosya: {msg['attachment_name'][:200]}]"
        details = (data.details or '').strip()[:500] or None
        c.execute("""INSERT INTO reports (server_id, channel_id, message_id, reporter_id, reported_user_id,
                                          reason, details, message_excerpt)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                  (msg['server_id'], msg['channel_id'], msg['id'], user['id'], msg['sender_id'],
                   data.reason, details, excerpt))
        conn.commit()
        conn.close()
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "create_report")


@router.get("/server/{server_id}/reports")
async def list_reports(server_id: str, token: str, status: str = 'open'):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        user = _user_from_token(c, token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        if not check_permission(user['id'], server_id, PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Mesajları Yönet)"}

        c.execute("DELETE FROM reports WHERE status != 'open' AND handled_at < datetime('now', ?)",
                  (f'-{REPORT_RETENTION_DAYS} days',))
        conn.commit()

        where = "r.status = 'open'" if status == 'open' else "r.status != 'open'"
        c.execute(f"""
            SELECT r.id, r.channel_id, r.message_id, r.reason, r.details, r.message_excerpt, r.status,
                   r.created_at, r.handled_at,
                   ch.name AS channel_name,
                   rep.username AS reporter_username, rep.display_name AS reporter_name,
                   tgt.username AS reported_username, tgt.display_name AS reported_name,
                   hb.display_name AS handled_by_name, hb.username AS handled_by_username,
                   EXISTS(SELECT 1 FROM channel_messages cm WHERE cm.id = r.message_id) AS message_exists
            FROM reports r
            LEFT JOIN channels ch ON ch.id = r.channel_id
            LEFT JOIN users rep ON rep.id = r.reporter_id
            LEFT JOIN users tgt ON tgt.id = r.reported_user_id
            LEFT JOIN users hb ON hb.id = r.handled_by
            WHERE r.server_id = ? AND {where}
            ORDER BY r.created_at DESC, r.id DESC
            LIMIT 200
        """, (server_id,))
        rows = []
        for r in c.fetchall():
            row = dict(r)
            row['message_exists'] = bool(row['message_exists'])
            row['reason_label'] = REPORT_REASONS.get(row['reason'], row['reason'])
            rows.append(row)
        conn.close()
        return {"status": "success", "reports": rows}
    except Exception as e:
        return safe_error(e, "list_reports")


@router.post("/report/{report_id}/resolve")
async def resolve_report(report_id: int, data: ReportResolve):
    try:
        if data.status not in ('resolved', 'dismissed'):
            return {"status": "error", "message": "Geçersiz durum."}
        conn = get_db_connection()
        c = conn.cursor()
        user = _user_from_token(c, data.token)
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        c.execute("SELECT id, server_id, status FROM reports WHERE id = ?", (report_id,))
        rep = c.fetchone()
        if not rep or not check_permission(user['id'], rep['server_id'], PERM_MANAGE_MESSAGES):
            conn.close()
            return {"status": "error", "message": "Şikayet bulunamadı."}
        c.execute("UPDATE reports SET status = ?, handled_by = ?, handled_at = CURRENT_TIMESTAMP WHERE id = ?",
                  (data.status, user['id'], report_id))
        conn.commit()
        conn.close()
        create_audit_log(rep['server_id'], user['id'],
                         "REPORT_RESOLVE" if data.status == 'resolved' else "REPORT_DISMISS",
                         "REPORT", str(report_id), None)
        return {"status": "success"}
    except Exception as e:
        return safe_error(e, "resolve_report")
