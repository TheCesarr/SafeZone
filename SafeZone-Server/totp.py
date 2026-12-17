"""
Two-factor authentication helpers: TOTP (RFC 6238, the 6-digit codes of Google Authenticator,
Microsoft Authenticator, Aegis, 2FAS...) and single-use backup codes. Standard library only.
"""
import base64
import hashlib
import hmac
import json
import secrets
import struct
import time
from urllib.parse import quote

DIGITS = 6
PERIOD = 30          # seconds per code
DRIFT_STEPS = 1      # accept the previous and next code too (clock drift)
BACKUP_CODE_COUNT = 10
_BACKUP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # no 0/o, 1/l/i


def new_secret() -> str:
    """160-bit random secret, base32 without padding (what authenticator apps expect)."""
    return base64.b32encode(secrets.token_bytes(20)).decode('ascii').rstrip('=')


def otpauth_uri(secret: str, account: str, issuer: str = "SafeZone") -> str:
    label = quote(f"{issuer}:{account}", safe='')
    return (f"otpauth://totp/{label}?secret={secret}&issuer={quote(issuer, safe='')}"
            f"&algorithm=SHA1&digits={DIGITS}&period={PERIOD}")


def _code_at(secret: str, step: int) -> str:
    key = base64.b32decode(secret + '=' * (-len(secret) % 8), casefold=True)
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(number % (10 ** DIGITS)).zfill(DIGITS)


def verify_totp(secret: str, code: str, last_step: int = 0, now: float = None):
    """
    Check a 6-digit code. Returns the matching time step (store it as the new last_step,
    so the same code can't be used twice), or None when the code is wrong or already used.
    """
    code = ''.join(ch for ch in str(code or '') if ch.isdigit())
    if len(code) != DIGITS or not secret:
        return None
    current = int((time.time() if now is None else now) // PERIOD)
    for step in range(current - DRIFT_STEPS, current + DRIFT_STEPS + 1):
        if step > (last_step or 0) and hmac.compare_digest(_code_at(secret, step), code):
            return step
    return None


# ── Backup codes ─────────────────────────────────────────────────────────────

def _normalize_backup(code: str) -> str:
    return ''.join(ch for ch in str(code or '').lower() if ch.isalnum())


def _hash_backup(code: str) -> str:
    return hashlib.sha256(_normalize_backup(code).encode('utf-8')).hexdigest()


def new_backup_codes():
    """(codes to show the user once, JSON of their hashes to store)."""
    codes = []
    for _ in range(BACKUP_CODE_COUNT):
        raw = ''.join(secrets.choice(_BACKUP_ALPHABET) for _ in range(8))
        codes.append(f"{raw[:4]}-{raw[4:]}")
    return codes, json.dumps([_hash_backup(c) for c in codes])


def use_backup_code(stored_json: str, code: str):
    """If `code` is an unused backup code, return the stored JSON without it; else None."""
    if len(_normalize_backup(code)) != 8:
        return None
    try:
        hashes = json.loads(stored_json or '[]')
    except ValueError:
        return None
    wanted = _hash_backup(code)
    for h in hashes:
        if hmac.compare_digest(h, wanted):
            hashes.remove(h)
            return json.dumps(hashes)
    return None


def backup_codes_left(stored_json: str) -> int:
    try:
        return len(json.loads(stored_json or '[]'))
    except ValueError:
        return 0
