# SafeZone Server Configuration
# Secrets are loaded from .env file (NOT tracked by Git)

import os
from dotenv import load_dotenv

load_dotenv()

# Admin auto-login with a shared secret was removed: the secret had to be shipped
# inside the public Admin EXE. Sysadmins now log in with their own account.

# JWT Secret (if used later, currently using random tokens stored in DB)
JWT_SECRET = os.environ.get("JWT_SECRET")  # no insecure default

# TURN relay (coturn, "use-auth-secret" mode). Lets voice connect when two users
# can't reach each other directly (strict NAT / mobile / some home routers).
# Set both in .env; if TURN_SECRET is empty, clients only get public STUN.
#   TURN_SECRET=<same value as static-auth-secret in /etc/turnserver.conf>
#   TURN_URLS=turn:31.57.156.201:3478?transport=udp,turn:31.57.156.201:3478?transport=tcp
TURN_SECRET = os.environ.get("TURN_SECRET", "")
TURN_URLS = [u.strip() for u in os.environ.get("TURN_URLS", "").split(",") if u.strip()]
TURN_TTL_SECONDS = int(os.environ.get("TURN_TTL_SECONDS", "43200"))  # 12h

# Sessions: one per logged-in device. Expires after this many days without use
# (each use slides the expiry forward). Logging out / "log out other devices" ends them at once.
SESSION_TTL_DAYS = int(os.environ.get("SESSION_TTL_DAYS", "30"))
