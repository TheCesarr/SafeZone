"""
Test setup: every run uses a fresh database in a temporary folder, so the real
safezone.db is never touched. Logs and uploads also go to that folder.
Run from SafeZone-Server:  python -m pytest
"""
import os
import secrets
import sys
import tempfile
from pathlib import Path

import pytest

SERVER_DIR = Path(__file__).resolve().parent.parent
_TMP = tempfile.mkdtemp(prefix="safezone-test-")
os.environ["SAFEZONE_DB"] = os.path.join(_TMP, "test.db")
os.environ["JWT_SECRET"] = "test-only-not-a-secret"   # so config.py never writes a .env
os.environ["SMTP_HOST"] = ""                            # e-mail off unless a test turns it on
sys.path.insert(0, str(SERVER_DIR))
os.chdir(_TMP)

from fastapi.testclient import TestClient  # noqa: E402
import utils  # noqa: E402
from main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def _no_rate_limits_between_tests():
    """Each test starts with clean rate-limit counters (they are per IP, and all tests share one)."""
    utils._rate_store.clear()
    yield


@pytest.fixture
def make_user(client):
    """Registers a new user and returns {token, username, email, password, pin}."""
    def _make(prefix="u"):
        name = f"{prefix}_{secrets.token_hex(3)}"
        user = {"username": name, "email": f"{name}@example.test",
                "password": secrets.token_urlsafe(12) + "Aa1!", "pin": "4826"}
        r = client.post("/auth/register", json={
            "username": user["username"], "email": user["email"], "password": user["password"],
            "display_name": name, "recovery_pin": user["pin"],
        }).json()
        assert r["status"] == "success", r
        user["token"] = r["token"]
        return user
    return _make


def auth(user):
    return {"X-SafeZone-Token": user["token"]}
