"""
Voice helpers: ICE server list for WebRTC.

TURN credentials are short-lived and derived from a shared secret (coturn's
"TURN REST API" / use-auth-secret scheme), so no static TURN password ever
ships inside the client:
    username   = "<unix expiry>:<user id>"
    credential = base64(HMAC-SHA1(TURN_SECRET, username))
coturn recomputes the same HMAC and rejects expired usernames.
"""
import base64
import hashlib
import hmac
import time

from fastapi import APIRouter

from config import TURN_SECRET, TURN_URLS, TURN_TTL_SECONDS
from utils import get_user_by_token

router = APIRouter(prefix="/voice", tags=["voice"])

PUBLIC_STUN = [
    {"urls": "stun:stun.l.google.com:19302"},
    {"urls": "stun:stun1.l.google.com:19302"},
]


def make_turn_credentials(user_id, now=None):
    expiry = int(now if now is not None else time.time()) + TURN_TTL_SECONDS
    username = f"{expiry}:{user_id}"
    digest = hmac.new(TURN_SECRET.encode(), username.encode(), hashlib.sha1).digest()
    return username, base64.b64encode(digest).decode(), expiry


@router.get("/ice-servers")
async def ice_servers(token: str):
    user = get_user_by_token(token)
    if not user:
        return {"status": "error", "message": "Invalid token"}

    servers = list(PUBLIC_STUN)
    expires_at = None
    if TURN_SECRET and TURN_URLS:
        username, credential, expires_at = make_turn_credentials(user["id"])
        servers.append({"urls": TURN_URLS, "username": username, "credential": credential})

    return {"status": "success", "iceServers": servers, "expiresAt": expires_at}
