# SafeZone Server Configuration
# Secrets are loaded from .env file (NOT tracked by Git)
# If secrets are not set, they are auto-generated and saved to .env on first run.

import os
import secrets as _secrets
from dotenv import load_dotenv


# ── Secret Auto-Generation ────────────────────────────────────────────────────
# If a required secret is missing from .env, generate a cryptographically secure
# random value, save it to .env so it persists across restarts, and log a warning.

_ENV_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
load_dotenv(_ENV_FILE)  # the .env next to this file, whatever folder the server is started from


def _get_or_generate_secret(env_key: str, length: int = 32) -> str:
    """
    Returns the secret from environment, or generates a new one, appends it
    to the .env file, and returns it.
    """
    value = os.environ.get(env_key)
    if value and value not in ("your-secret-key", "SAFEZONE_ADMIN_V2_SECRET_KEY_99887766"):
        return value

    # Generate a secure random secret
    new_secret = _secrets.token_urlsafe(length)
    print(f"[CONFIG] ⚠️  {env_key} not set — auto-generated a secure random value.")
    print(f"[CONFIG]    Saved to {_ENV_FILE}")

    # Append to .env file
    try:
        with open(_ENV_FILE, "a", encoding="utf-8") as f:
            f.write(f"\n{env_key}={new_secret}\n")
        # Also set in current process environment
        os.environ[env_key] = new_secret
    except Exception as e:
        print(f"[CONFIG] ⚠️  Could not write to .env: {e}")
        print(f"[CONFIG]    Using ephemeral secret (will change on restart!)")

    return new_secret


# Admin auto-login with a shared secret was removed: the secret had to be shipped
# inside the public Admin EXE. Sysadmins now log in with their own account.

# JWT Secret (if used later, currently using random tokens stored in DB)
JWT_SECRET = _get_or_generate_secret("JWT_SECRET")

# TURN relay (coturn, "use-auth-secret" mode). Lets voice connect when two users
# can't reach each other directly (strict NAT / mobile / some home routers).
# Set both in .env; if TURN_SECRET is empty, clients only get public STUN.
#   TURN_SECRET=<same value as static-auth-secret in /etc/turnserver.conf>
#   TURN_URLS=turn:turn.alanadin.com:3478?transport=udp,turn:turn.alanadin.com:3478?transport=tcp
TURN_SECRET = os.environ.get("TURN_SECRET", "")
TURN_URLS = [u.strip() for u in os.environ.get("TURN_URLS", "").split(",") if u.strip()]
TURN_TTL_SECONDS = int(os.environ.get("TURN_TTL_SECONDS", "43200"))  # 12h

# Sessions: one per logged-in device. Expires after this many days without use
# (each use slides the expiry forward). Logging out / "log out other devices" ends them at once.
SESSION_TTL_DAYS = int(os.environ.get("SESSION_TTL_DAYS", "30"))

# E-mail (optional): sends password reset codes. Leave SMTP_HOST empty to turn it off;
# users can then still reset with their recovery PIN. Example for a mail provider:
#   SMTP_HOST=smtp.example.com
#   SMTP_PORT=587
#   SMTP_SECURITY=starttls        # starttls (port 587), ssl (port 465) or none (local relay only)
#   SMTP_USER=no-reply@example.com
#   SMTP_PASSWORD=<app password>
#   SMTP_FROM=SafeZone <no-reply@example.com>
SMTP_HOST = os.environ.get("SMTP_HOST", "").strip()
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_SECURITY = os.environ.get("SMTP_SECURITY", "starttls").strip().lower()
SMTP_USER = os.environ.get("SMTP_USER", "").strip()
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("SMTP_FROM", "").strip()
MAIL_ENABLED = bool(SMTP_HOST and SMTP_FROM)
