from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from database import init_db
from utils import log_event, LOG_FILE, logger
import uvicorn
import os
import asyncio
from contextlib import asynccontextmanager
import datetime
from urllib.parse import quote

# Routers
from routers import auth, server, channel, friends, chat, user, admin, voice, moderation, twofa, recovery, diagnostics

# Expired sessions already stop working (active_sessions view); a daily purge just
# keeps the table small.
@asynccontextmanager
async def lifespan(app):
    from utils import purge_expired_sessions

    async def purge_daily():
        while True:
            await asyncio.sleep(24 * 3600)
            purge_expired_sessions()

    task = asyncio.create_task(purge_daily())
    yield
    task.cancel()


# App Init
app = FastAPI(title="SafeZone Backend", version="1.0.3", lifespan=lifespan)

# Setup
os.makedirs("uploads", exist_ok=True)
app.mount("/uploads", StaticFiles(directory="uploads"), name="uploads")


# CORS: read from env for production hardening
_raw_origins = os.environ.get("ALLOWED_ORIGINS", "")
ALLOWED_ORIGINS = (
    [o.strip() for o in _raw_origins.split(",") if o.strip()]
    if _raw_origins
    else [
        "http://localhost:5173",       # Vite dev server
        "http://127.0.0.1:5173",
        "http://localhost:5199",       # second dev port (two accounts side by side)
        "http://127.0.0.1:5199",
        "http://localhost:3000",
        "http://localhost",
        # The desktop app's pages come from app://safezone whatever server it talks to,
        # so a new server address or domain needs no change here
        "app://safezone",    # Electron renderer (packaged app, app:// protocol)
        "app://.",
    ]
)

class TokenHeaderMiddleware:
    """Lets clients send the session token in the X-SafeZone-Token header instead of the URL
    (URLs end up in proxy and access logs). The endpoints keep reading `token` as before:
    the header is turned into that query parameter on a copy of the request scope, so the
    server's own access log still sees the URL without it. A header wins over a URL token."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            token = next((v for k, v in scope.get("headers", []) if k == b"x-safezone-token"), None)
            if token:
                qs = scope.get("query_string", b"")
                params = [p for p in qs.split(b"&") if p and not p.startswith(b"token=")]
                params.append(b"token=" + quote(token.decode("latin-1"), safe="").encode("ascii"))
                scope = {**scope, "query_string": b"&".join(params)}
        await self.app(scope, receive, send)


app.add_middleware(TokenHeaderMiddleware)


class CompressionAndUploadCache:
    """JSON answers (message history, server lists) are gzipped when the client accepts it,
    usually 4-6x smaller. Uploaded files are left alone: they are images and videos that are
    already compressed, and their names are unique and never reused, so the app may keep
    them for good instead of asking again every time a message list is drawn."""

    def __init__(self, app):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=1024)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith("/uploads/"):
            async def send_cached(message):
                if message["type"] == "http.response.start" and message.get("status") == 200:
                    message = {**message, "headers": [*message.get("headers", []),
                                                      (b"cache-control", b"public, max-age=31536000, immutable")]}
                await send(message)
            return await self.app(scope, receive, send_cached)
        return await self.gzip(scope, receive, send)


app.add_middleware(CompressionAndUploadCache)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Init Database
init_db()
from database import init_admin
init_admin()

# Once at start-up (the lifespan task above repeats it daily)
from utils import purge_expired_sessions
purge_expired_sessions()

# Include Routers
app.include_router(auth.router)
app.include_router(server.router)
app.include_router(channel.router)
app.include_router(friends.router)
app.include_router(chat.router)
app.include_router(user.router)
app.include_router(admin.router)
app.include_router(voice.router)
app.include_router(moderation.router)
app.include_router(twofa.router)
app.include_router(recovery.router)
app.include_router(diagnostics.router)

@app.get("/")
async def root():
    log_event("HTTP", "Root endpoint accessed")
    return {"status": "online", "server": "SafeZone-TR-1", "auth_enabled": True}

if __name__ == "__main__":
    logger.info("============================================")
    logger.info("   SAFEZONE SUNUCUSU BAŞLATILIYOR... 🚀")
    logger.info("   (Loglar server_log.txt dosyasına kaydediliyor)")
    logger.info("============================================")

    uvicorn.run("main:app", host="0.0.0.0", port=8000, log_level="warning", reload=False)
