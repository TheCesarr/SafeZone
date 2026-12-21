"""End-to-end checks through the HTTP API and the chat WebSocket (fresh test database)."""
import time

import pytest

import config
import totp
from conftest import auth


# ── helpers ──────────────────────────────────────────────────────────────────

def make_server(client, owner, name="Test Sunucusu"):
    r = client.post("/server/create", json={"token": owner["token"], "name": name}).json()
    assert r["status"] == "success", r
    servers = client.get("/server/list", headers=auth(owner)).json()["servers"]
    server = next(s for s in servers if s["id"] == r["server_id"])
    text = next(c for c in server["channels"] if c["type"] == "text")
    return server, text, r["invite_code"]


def join(client, user, invite_code):
    r = client.post("/server/join", json={"token": user["token"], "invite_code": invite_code}).json()
    assert r["status"] == "success", r


def open_room(client, user, channel_id):
    ticket = client.post("/auth/ws-ticket", json={"token": user["token"]}).json()["ticket"]
    return client.websocket_connect(f"/ws/room/{channel_id}/{user['username']}?token={ticket}")


def send(ws, text, sender):
    """Send a chat message; returns the server's answer for it ('chat' echo or 'error')."""
    ws.send_json({"type": "chat", "text": text})
    for _ in range(50):
        m = ws.receive_json()
        if m.get("type") == "error" or (m.get("type") == "chat" and m.get("sender") == sender and m.get("text") == text):
            return m
    raise AssertionError("no answer to the chat message")


def current_code(secret, after_step=0):
    """An authenticator code the server will accept (newer than the last one used)."""
    step = max(int(time.time() // totp.PERIOD), after_step + 1)
    return totp._code_at(secret, step), step


# ── accounts ─────────────────────────────────────────────────────────────────

def test_register_login_and_wrong_password(client, make_user):
    u = make_user("acc")
    ok = client.post("/auth/login", json={"email": u["email"], "password": u["password"]}).json()
    assert ok["status"] == "success" and ok["token"]
    bad = client.post("/auth/login", json={"email": u["email"], "password": "yanlis-sifre-123"}).json()
    assert bad["status"] == "error" and "token" not in bad
    nobody = client.post("/auth/login", json={"email": "yok@example.test", "password": "x" * 10}).json()
    assert nobody["message"] == bad["message"]  # unknown e-mail looks the same


def test_token_works_from_header_not_without_it(client, make_user):
    u = make_user("hdr")
    assert client.get("/server/list", headers=auth(u)).json()["status"] == "success"
    assert client.get("/server/list").json().get("status") != "success"


# ── two-factor authentication ────────────────────────────────────────────────

def test_two_factor_login_backup_codes_and_reset(client, make_user):
    u = make_user("tfa")
    setup = client.post("/auth/2fa/setup", json={"token": u["token"]}).json()
    assert client.post("/auth/2fa/enable", json={"token": u["token"], "code": "000000"}).json()["status"] == "error"
    code, step = current_code(setup["secret"])
    enabled = client.post("/auth/2fa/enable", json={"token": u["token"], "code": code}).json()
    assert enabled["status"] == "success" and len(enabled["backup_codes"]) == 10
    backup = enabled["backup_codes"]

    # Password alone no longer logs in
    first = client.post("/auth/login", json={"email": u["email"], "password": u["password"]}).json()
    assert first["status"] == "2fa_required" and "token" not in first
    assert client.post("/auth/login/2fa", json={"ticket": first["ticket"], "code": code}).json()["status"] == "error"  # replay
    code2, step = current_code(setup["secret"], step)
    done = client.post("/auth/login/2fa", json={"ticket": first["ticket"], "code": code2}).json()
    assert done["status"] == "success" and done["token"]
    assert client.post("/auth/login/2fa", json={"ticket": first["ticket"], "code": code2}).json()["code"] == "2fa_expired"

    # Backup code: once only
    t = client.post("/auth/login", json={"email": u["email"], "password": u["password"]}).json()["ticket"]
    assert client.post("/auth/login/2fa", json={"ticket": t, "code": backup[0]}).json()["status"] == "success"
    t = client.post("/auth/login", json={"email": u["email"], "password": u["password"]}).json()["ticket"]
    assert client.post("/auth/login/2fa", json={"ticket": t, "code": backup[0]}).json()["status"] == "error"

    # The recovery PIN alone can't get around 2FA
    new_pw = "Yeni-sifre-12345"
    r = client.post("/auth/reset", json={"email": u["email"], "recovery_pin": u["pin"], "new_password": new_pw}).json()
    assert r["code"] == "2fa_required"
    r = client.post("/auth/reset", json={"email": u["email"], "recovery_pin": u["pin"], "new_password": new_pw,
                                         "totp_code": backup[1]}).json()
    assert r["status"] == "success"

    # Turning it off needs the password and a code
    t = client.post("/auth/login", json={"email": u["email"], "password": new_pw}).json()["ticket"]
    token = client.post("/auth/login/2fa", json={"ticket": t, "code": backup[2]}).json()["token"]
    assert client.post("/auth/2fa/disable", json={"token": token, "password": "yanlis", "code": backup[3]}).json()["status"] == "error"
    assert client.post("/auth/2fa/disable", json={"token": token, "password": new_pw, "code": backup[3]}).json()["status"] == "success"
    assert client.post("/auth/login", json={"email": u["email"], "password": new_pw}).json()["status"] == "success"


# ── e-mail password reset ────────────────────────────────────────────────────

def test_email_reset_off_without_smtp(client):
    assert client.get("/auth/recovery-options").json()["email"] is False
    assert client.post("/auth/forgot", json={"email": "a@example.test"}).json()["status"] == "error"


def test_email_reset_flow(client, make_user, monkeypatch):
    import routers.recovery as recovery
    sent = []

    async def fake_send(to, subject, text):
        sent.append((to, text))
        return True

    monkeypatch.setattr(config, "MAIL_ENABLED", True)
    monkeypatch.setattr(recovery, "send_mail", fake_send)
    u = make_user("mail")

    unknown = client.post("/auth/forgot", json={"email": "kimse@example.test"}).json()
    known = client.post("/auth/forgot", json={"email": u["email"].upper()}).json()
    assert unknown["message"] == known["message"] and len(sent) == 1  # no hint which e-mail exists
    code = "".join(ch for ch in sent[0][1].split("kodun:")[1].split("Kod")[0] if ch.isdigit())
    assert len(code) == 8

    new_pw = "Mail-ile-yeni-123"
    assert client.post("/auth/reset-email", json={"email": u["email"], "code": "00000000", "new_password": new_pw}).json()["status"] == "error"
    ok = client.post("/auth/reset-email", json={"email": u["email"], "code": code, "new_password": new_pw}).json()
    assert ok["status"] == "success"
    assert client.post("/auth/reset-email", json={"email": u["email"], "code": code, "new_password": "Baska-sifre-123"}).json()["status"] == "error"
    assert client.post("/auth/login", json={"email": u["email"], "password": new_pw}).json()["status"] == "success"
    # The old session ended with the reset
    assert client.get("/server/list", headers=auth(u)).json().get("status") != "success"


# ── moderation ───────────────────────────────────────────────────────────────

def test_word_filter_and_reports(client, make_user):
    owner, member = make_user("own"), make_user("mem")
    server, text, invite = make_server(client, owner)
    join(client, member, invite)

    r = client.post(f"/server/{server['id']}/word-filter", json={"token": owner["token"], "words": ["yasak", "reklam*"]}).json()
    assert r["words"] == ["yasak", "reklam*"]
    assert client.get(f"/server/{server['id']}/word-filter", headers=auth(member)).json()["status"] == "error"
    assert client.post(f"/server/{server['id']}/word-filter", json={"token": member["token"], "words": []}).json()["status"] == "error"

    with open_room(client, member, text["id"]) as ws:
        blocked = send(ws, "bu YASAK bir söz", member["username"])
        assert blocked["type"] == "error" and blocked["code"] == "word_filter" and blocked["text"] == "bu YASAK bir söz"
        assert send(ws, "yasaklı kelime değil", member["username"])["type"] == "chat"
        mine = send(ws, "temiz mesaj", member["username"])
    with open_room(client, owner, text["id"]) as ws:
        theirs = send(ws, "sahip reklamcılık diyebilir", owner["username"])
        assert theirs["type"] == "chat"  # managers are exempt

    # Editing into a filtered word is refused too
    assert client.post("/message/edit", json={"token": member["token"], "message_id": mine["id"], "content": "artık yasak"}).json()["status"] == "error"

    # Reports
    assert client.post("/report", json={"token": member["token"], "message_id": mine["id"], "reason": "spam"}).json()["status"] == "error"  # own
    assert client.post("/report", json={"token": member["token"], "message_id": theirs["id"], "reason": "uydurma"}).json()["status"] == "error"
    assert client.post("/report", json={"token": member["token"], "message_id": theirs["id"], "reason": "harassment", "details": "test"}).json()["status"] == "success"
    assert client.post("/report", json={"token": member["token"], "message_id": theirs["id"], "reason": "spam"}).json()["status"] == "error"  # twice
    assert client.get(f"/server/{server['id']}/reports", headers=auth(member)).json()["status"] == "error"

    open_list = client.get(f"/server/{server['id']}/reports", headers=auth(owner)).json()["reports"]
    assert len(open_list) == 1 and open_list[0]["message_excerpt"] == "sahip reklamcılık diyebilir"
    rid = open_list[0]["id"]
    assert client.post(f"/report/{rid}/resolve", json={"token": member["token"], "status": "resolved"}).json()["status"] == "error"
    assert client.post(f"/report/{rid}/resolve", json={"token": owner["token"], "status": "resolved"}).json()["status"] == "success"
    assert client.get(f"/server/{server['id']}/reports", headers=auth(owner)).json()["reports"] == []
    closed = client.get(f"/server/{server['id']}/reports?status=closed", headers=auth(owner)).json()["reports"]
    assert closed[0]["status"] == "resolved"


def test_report_needs_access_to_the_channel(client, make_user):
    owner, outsider = make_user("own2"), make_user("out")
    server, text, _ = make_server(client, owner)
    with open_room(client, owner, text["id"]) as ws:
        msg = send(ws, "sadece üyeler görür", owner["username"])
    r = client.post("/report", json={"token": outsider["token"], "message_id": msg["id"], "reason": "spam"}).json()
    assert r["status"] == "error"


# ── slow mode ────────────────────────────────────────────────────────────────

def test_slowmode(client, make_user):
    owner, member = make_user("own3"), make_user("mem3")
    server, text, invite = make_server(client, owner)
    join(client, member, invite)

    rename = lambda user, value: client.post("/channel/rename", json={
        "token": user["token"], "channel_id": text["id"], "new_name": text["name"], "slowmode": value}).json()
    assert rename(owner, 7)["status"] == "error"        # not one of the offered steps
    assert rename(member, 10)["status"] == "error"      # members can't change it
    assert rename(owner, 10)["status"] == "success"
    channels = client.get("/server/list", headers=auth(member)).json()["servers"]
    assert next(c for s in channels for c in s["channels"] if c["id"] == text["id"])["slowmode"] == 10

    with open_room(client, member, text["id"]) as ws:
        assert send(ws, "ilk", member["username"])["type"] == "chat"
        second = send(ws, "ikinci", member["username"])
        assert second["code"] == "slowmode" and 1 <= second["retry_after"] <= 10 and second["text"] == "ikinci"
    with open_room(client, owner, text["id"]) as ws:
        assert send(ws, "bir", owner["username"])["type"] == "chat"
        assert send(ws, "iki", owner["username"])["type"] == "chat"   # exempt


@pytest.mark.parametrize("value", [0, 5, 21600])
def test_slowmode_allowed_values(client, make_user, value):
    owner = make_user("own4")
    _, text, _ = make_server(client, owner)
    r = client.post("/channel/rename", json={"token": owner["token"], "channel_id": text["id"],
                                             "new_name": text["name"], "slowmode": value}).json()
    assert r["status"] == "success"


# ── data usage ───────────────────────────────────────────────────────────────

def test_room_history_is_latest_and_optional(client, make_user):
    owner = make_user("hist")
    _, text, _ = make_server(client, owner)
    with open_room(client, owner, text["id"]) as ws:
        for i in range(55):
            send(ws, f"mesaj {i}", owner["username"])

    ticket = client.post("/auth/ws-ticket", json={"token": owner["token"]}).json()["ticket"]
    with client.websocket_connect(f"/ws/room/{text['id']}/{owner['username']}?token={ticket}") as ws:
        history = None
        for _ in range(10):
            m = ws.receive_json()
            if m.get("type") == "history":
                history = m["messages"]
                break
    # Older clients: the latest 50, oldest first (not the channel's first 50)
    assert [m["text"] for m in history] == [f"mesaj {i}" for i in range(5, 55)]

    # Current clients load history over HTTP and ask the socket not to send it again
    ticket = client.post("/auth/ws-ticket", json={"token": owner["token"]}).json()["ticket"]
    with client.websocket_connect(f"/ws/room/{text['id']}/{owner['username']}?token={ticket}&history=0") as ws:
        ws.send_json({"type": "chat", "text": "işaret"})
        seen = []
        for _ in range(10):
            m = ws.receive_json()
            seen.append(m.get("type"))
            if m.get("type") == "chat":
                break
    assert "history" not in seen


def test_json_is_gzipped(client, make_user):
    owner = make_user("gz")
    _, text, _ = make_server(client, owner)
    with open_room(client, owner, text["id"]) as ws:
        for i in range(30):
            send(ws, f"sıkıştırma testi {i} " * 5, owner["username"])
    r = client.get(f"/channel/{text['id']}/messages?limit=50", headers={**auth(owner), "Accept-Encoding": "gzip"})
    assert r.headers.get("content-encoding") == "gzip"
    assert len(r.json()["messages"]) == 30


def test_uploads_are_cached_and_not_gzipped(client):
    import os
    os.makedirs("uploads", exist_ok=True)
    with open(os.path.join("uploads", "cache_test.txt"), "w") as f:
        f.write("x" * 5000)
    r = client.get("/uploads/cache_test.txt", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert "immutable" in r.headers.get("cache-control", "")
    assert r.headers.get("content-encoding") is None


# ── crash / error reports ────────────────────────────────────────────────────

def _make_sysadmin(user):
    from database import get_db_connection
    conn = get_db_connection()
    conn.execute("UPDATE users SET is_sysadmin = 1 WHERE username = ?", (user["username"],))
    conn.commit()
    conn.close()
    return {"Authorization": f"Bearer {user['token']}"}


def test_error_reports_are_scrubbed_grouped_and_admin_only(client, make_user):
    reporter, other, admin = make_user("rep"), make_user("rep2"), make_user("adm")
    leaky = (f"Hata: fetch http://x/server/list?token={reporter['token']} başarısız "
             f"({reporter['email']}) X-SafeZone-Token: {reporter['token']}")
    body = {"kind": "arayuz", "message": leaky, "stack": "at f (app.js:12:34)\nat g (app.js:56:78)",
            "version": "1.9.30", "platform": "win32"}
    assert client.post("/diagnostics/error", json=body, headers=auth(reporter)).json()["status"] == "ok"
    # Same error again, other line numbers and another user: one row, count 2, 2 users
    body2 = {**body, "stack": "at f (app.js:99:1)\nat g (app.js:5:5)"}
    client.post("/diagnostics/error", json=body2, headers=auth(other))
    # Before sign-in: anonymous reports are accepted too
    client.post("/diagnostics/error", json={"kind": "ana-surec", "message": "çöktü", "version": "1.9.30"})

    # Only a sysadmin can read them
    assert client.get("/admin/client-errors", headers={"Authorization": f"Bearer {reporter['token']}"}).status_code == 403
    errors = client.get("/admin/client-errors", headers=_make_sysadmin(admin)).json()["errors"]
    assert len(errors) == 2
    grouped = next(e for e in errors if e["kind"] == "arayuz")
    assert grouped["count"] == 2 and grouped["users"] == 2
    for text in (grouped["message"], grouped["stack"] or ""):
        assert reporter["token"] not in text and reporter["email"] not in text
    assert "<gizli>" in grouped["message"] and "<e-posta>" in grouped["message"]

    client.delete("/admin/client-errors", headers=_make_sysadmin(admin))
    assert client.get("/admin/client-errors", headers=_make_sysadmin(admin)).json()["errors"] == []


def test_error_reports_are_rate_limited(client):
    for i in range(40):
        r = client.post("/diagnostics/error", json={"kind": "promise", "message": f"döngü {i}", "version": "1.9.30"}).json()
    assert r["status"] == "ignored"
