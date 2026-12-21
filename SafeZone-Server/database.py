import sqlite3
import os
import secrets
import hashlib
import bcrypt
from contextlib import contextmanager

# SAFEZONE_DB lets the tests use a throwaway database; the server itself uses safezone.db
DB_NAME = os.environ.get("SAFEZONE_DB", "safezone.db")


def hash_token(token) -> str:
    """Session tokens are stored only as SHA-256 hashes: a leaked database copy
    does not hand out working logins. (Tokens are 128-bit random, so no salt needed.)"""
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def get_db_connection():
    """
    Get a database connection with standard PRAGMA settings.
    Can be used as a regular call or as a context manager:

        # Traditional (still works):
        conn = get_db_connection()
        c = conn.cursor()
        ...
        conn.close()

        # Context manager (recommended — auto-close on exception):
        with get_db_connection() as conn:
            c = conn.cursor()
            ...
            # conn.close() is called automatically
    """
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    # sz_hash(?) lets SQL look a session up by the raw token the client sent:
    #   ... FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))
    conn.create_function("sz_hash", 1, hash_token, deterministic=True)
    # WAL mode: prevents "database is locked" errors under concurrent WebSocket writes
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")  # Safe performance boost with WAL
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


@contextmanager
def db_connection():
    """
    Context manager version of get_db_connection.
    Automatically commits on success, rolls back on exception,
    and always closes the connection.

    Usage:
        with db_connection() as conn:
            c = conn.cursor()
            c.execute(...)
            conn.commit()
    """
    conn = get_db_connection()
    try:
        yield conn
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ─────────────────────────────────────────────────────────────────────────────
#  Versioned Migration System
#
#  Each entry in MIGRATIONS is a (version, description, sql) tuple.
#  Migrations are applied in order, exactly once, tracked by schema_migrations.
#  Rules:
#   - Never edit an already-released migration. Add a new one instead.
#   - SQL can be any valid SQLite DDL/DML. Use semicolons to separate statements
#     inside a single migration if needed (execute_script is used).
#   - A migration that fails will be rolled back and will stop server startup.
# ─────────────────────────────────────────────────────────────────────────────

MIGRATIONS = [
    # ── v1: baseline schema (all original CREATE TABLE IF NOT EXISTS)
    (1, "Initial schema",
     """
     CREATE TABLE IF NOT EXISTS users (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         username TEXT NOT NULL,
         discriminator TEXT NOT NULL,
         email TEXT UNIQUE,
         password_hash TEXT NOT NULL,
         display_name TEXT NOT NULL,
         token TEXT,
         recovery_pin TEXT,
         avatar_url TEXT,
         avatar_color TEXT DEFAULT '#5865F2',
         status TEXT DEFAULT 'online',
         is_sysadmin BOOLEAN DEFAULT 0,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         UNIQUE(username, discriminator)
     );

     CREATE TABLE IF NOT EXISTS servers (
         id TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         owner_id INTEGER NOT NULL,
         invite_code TEXT UNIQUE,
         icon_url TEXT,
         description TEXT DEFAULT '',
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         deleted_at TIMESTAMP
     );

     CREATE TABLE IF NOT EXISTS channels (
         id TEXT PRIMARY KEY,
         server_id TEXT NOT NULL,
         name TEXT NOT NULL,
         type TEXT NOT NULL,
         category_id TEXT,
         position INTEGER DEFAULT 0,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS members (
         server_id TEXT NOT NULL,
         user_id INTEGER NOT NULL,
         role TEXT DEFAULT 'member',
         joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         PRIMARY KEY(server_id, user_id),
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS friends (
         user_id INTEGER NOT NULL,
         friend_id INTEGER NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         PRIMARY KEY(user_id, friend_id),
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
         FOREIGN KEY(friend_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS messages (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         sender_id INTEGER NOT NULL,
         receiver_id INTEGER NOT NULL,
         content TEXT NOT NULL,
         timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         is_read BOOLEAN DEFAULT 0,
         edited_at TIMESTAMP,
         FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE,
         FOREIGN KEY(receiver_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS roles (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         server_id TEXT NOT NULL,
         name TEXT NOT NULL,
         color TEXT NOT NULL,
         position INTEGER NOT NULL,
         permissions INTEGER DEFAULT 0,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS user_roles (
         user_id INTEGER NOT NULL,
         role_id INTEGER NOT NULL,
         server_id TEXT NOT NULL,
         PRIMARY KEY(user_id, role_id, server_id),
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
         FOREIGN KEY(role_id) REFERENCES roles(id) ON DELETE CASCADE,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS friend_requests (
         sender_id INTEGER NOT NULL,
         receiver_id INTEGER NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         PRIMARY KEY(sender_id, receiver_id),
         FOREIGN KEY(receiver_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS bans (
         server_id TEXT NOT NULL,
         user_id INTEGER NOT NULL,
         banned_by INTEGER,
         reason TEXT DEFAULT '',
         banned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         PRIMARY KEY(server_id, user_id),
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS channel_messages (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         channel_id TEXT NOT NULL,
         sender_id INTEGER NOT NULL,
         content TEXT NOT NULL,
         timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         attachment_url TEXT,
         attachment_type TEXT,
         attachment_name TEXT,
         edited_at TIMESTAMP,
         reply_to_id INTEGER,
         is_pinned BOOLEAN DEFAULT 0,
         FOREIGN KEY(channel_id) REFERENCES channels(id) ON DELETE CASCADE,
         FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS audit_log (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         server_id TEXT NOT NULL,
         user_id INTEGER NOT NULL,
         action TEXT NOT NULL,
         target_type TEXT,
         target_id TEXT,
         details TEXT,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS message_reactions (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         message_id INTEGER NOT NULL,
         user_id INTEGER NOT NULL,
         emoji TEXT NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         UNIQUE(message_id, user_id, emoji),
         FOREIGN KEY(message_id) REFERENCES channel_messages(id) ON DELETE CASCADE,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS categories (
         id TEXT PRIMARY KEY,
         server_id TEXT NOT NULL,
         name TEXT NOT NULL,
         position INTEGER DEFAULT 0,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS invites (
         code TEXT PRIMARY KEY,
         server_id TEXT NOT NULL,
         creator_id INTEGER NOT NULL,
         max_uses INTEGER DEFAULT 0,
         uses INTEGER DEFAULT 0,
         expires_at TIMESTAMP,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE,
         FOREIGN KEY(creator_id) REFERENCES users(id) ON DELETE CASCADE
     );

     CREATE TABLE IF NOT EXISTS voice_logs (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         channel_id TEXT NOT NULL,
         channel_name TEXT NOT NULL,
         user_id TEXT NOT NULL,
         action TEXT NOT NULL,
         timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(channel_id) REFERENCES channels(id) ON DELETE CASCADE
     );
     """),

    # ── v2: add custom_status + preferred_status to users
    (2, "Add custom_status and preferred_status to users",
     """
     ALTER TABLE users ADD COLUMN custom_status TEXT;
     ALTER TABLE users ADD COLUMN preferred_status TEXT DEFAULT 'online';
     """),

    # ── v3: add message edit history table
    (3, "Add message_edit_history table",
     """
     CREATE TABLE IF NOT EXISTS message_edit_history (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         message_id INTEGER NOT NULL,
         old_content TEXT NOT NULL,
         edited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(message_id) REFERENCES channel_messages(id) ON DELETE CASCADE
     );
     """),

    # ── v4/v5: locked (role-restricted) channels
    # One statement per migration: run_migrations marks a migration as done when
    # it hits "duplicate column"/"already exists", which would silently skip any
    # statements after the failing one.
    (4, "Add is_private flag to channels",
     """
     ALTER TABLE channels ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;
     """),

    (5, "Add channel_role_access table (roles allowed into private channels)",
     """
     CREATE TABLE IF NOT EXISTS channel_role_access (
         channel_id TEXT NOT NULL,
         role_id INTEGER NOT NULL,
         PRIMARY KEY (channel_id, role_id),
         FOREIGN KEY(channel_id) REFERENCES channels(id) ON DELETE CASCADE,
         FOREIGN KEY(role_id) REFERENCES roles(id) ON DELETE CASCADE
     );
     """),

    (6, "Add notification_settings table (per-user server/channel notification prefs)", """
     CREATE TABLE IF NOT EXISTS notification_settings (
         user_id INTEGER NOT NULL,
         target_type TEXT NOT NULL CHECK (target_type IN ('server', 'channel')),
         target_id TEXT NOT NULL,
         level TEXT CHECK (level IN ('all', 'mentions', 'none')),  -- NULL = inherit (channel -> server -> 'all')
         muted_until INTEGER,                                      -- NULL = not muted, 0 = until unmuted, else epoch ms
         PRIMARY KEY (user_id, target_type, target_id),
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );
     """),

    # ── v7-v11: per-device sessions with expiry (replaces the single users.token)
    (7, "Add sessions table (one row per logged-in device, hashed token, expiry)", """
     CREATE TABLE IF NOT EXISTS sessions (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         token_hash TEXT NOT NULL UNIQUE,
         created_at INTEGER NOT NULL,      -- epoch seconds
         last_used_at INTEGER NOT NULL,
         expires_at INTEGER NOT NULL,
         user_agent TEXT,
         ip TEXT,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );
     """),
    (8, "Index sessions by user", """
     CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
     """),
    (9, "Move existing logins into sessions (30 days) so nobody is logged out by the update", """
     INSERT OR IGNORE INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at, user_agent)
     SELECT id, sz_hash(token), CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER),
            CAST(strftime('%s','now') AS INTEGER) + 30 * 86400, NULL
     FROM users WHERE token IS NOT NULL AND token != '';
     """),
    (10, "Drop plaintext tokens from users", """
     UPDATE users SET token = NULL;
     """),
    (11, "active_sessions view (non-expired sessions; evaluated at query time)", """
     CREATE VIEW IF NOT EXISTS active_sessions AS
     SELECT * FROM sessions WHERE expires_at > CAST(strftime('%s','now') AS INTEGER);
     """),

    # ── v12: channel topic shown in the channel header
    (12, "channels.topic", "ALTER TABLE channels ADD COLUMN topic TEXT DEFAULT '';"),

    # Last message each user has read, per channel ('ch:<channel_id>') and per DM
    # partner ('dm:<user_id>'). Unread badges survive reloads and follow the user across devices.
    (13, "read_states",
     """
     CREATE TABLE IF NOT EXISTS read_states (
         user_id INTEGER NOT NULL,
         target TEXT NOT NULL,
         last_read_id INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (user_id, target),
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );
     """),

    # Each user's own order of the server rail, with folders (JSON, see routers/user.py)
    (14, "server_layouts",
     """
     CREATE TABLE IF NOT EXISTS server_layouts (
         user_id INTEGER PRIMARY KEY,
         layout TEXT NOT NULL,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );
     """),

    # ─────────────────────────────────────────────────────────────────────────
    # ADD NEW MIGRATIONS BELOW THIS LINE
    # Format: (version_number, "Short description", "SQL;")
    # ─────────────────────────────────────────────────────────────────────────

    # ── v15: user blocking (added on main as "v4"; renumbered when the branches were
    # merged, since this branch already used 4-14. IF NOT EXISTS keeps it harmless on
    # databases that created the table as main's v4.)
    (15, "Add block_list table",
     """
     CREATE TABLE IF NOT EXISTS block_list (
         blocker_id INTEGER NOT NULL,
         blocked_id INTEGER NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         PRIMARY KEY (blocker_id, blocked_id),
         FOREIGN KEY(blocker_id) REFERENCES users(id) ON DELETE CASCADE,
         FOREIGN KEY(blocked_id) REFERENCES users(id) ON DELETE CASCADE
     );
     """),

    # ── v16: databases that ran main's v4 (block_list) recorded version 4 as done and
    # so skipped this branch's v4 (channels.is_private). Add the column again; where it
    # already exists the runner sees "duplicate column" and just marks this done.
    (16, "Re-apply channels.is_private (version 4 collision after merge)",
     """
     ALTER TABLE channels ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;
     """),

    # ── v17: slow mode, seconds a member waits between two messages in a text channel (0 = off)
    (17, "channels.slowmode", "ALTER TABLE channels ADD COLUMN slowmode INTEGER NOT NULL DEFAULT 0;"),

    # ── v18: message reports (routers/moderation.py). The message text is copied in, so a
    # deleted message can still be reviewed; users are SET NULL when an account is deleted.
    (18, "reports",
     """
     CREATE TABLE IF NOT EXISTS reports (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         server_id TEXT NOT NULL,
         channel_id TEXT,
         message_id INTEGER,
         reporter_id INTEGER,
         reported_user_id INTEGER,
         reason TEXT NOT NULL,
         details TEXT,
         message_excerpt TEXT,
         status TEXT NOT NULL DEFAULT 'open',
         handled_by INTEGER,
         handled_at TIMESTAMP,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE,
         FOREIGN KEY(reporter_id) REFERENCES users(id) ON DELETE SET NULL,
         FOREIGN KEY(reported_user_id) REFERENCES users(id) ON DELETE SET NULL,
         FOREIGN KEY(handled_by) REFERENCES users(id) ON DELETE SET NULL
     );
     CREATE INDEX IF NOT EXISTS idx_reports_server_status ON reports(server_id, status);
     CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_once ON reports(reporter_id, message_id);
     """),

    # ── v19: per-server word filter, a JSON list of words (routers/moderation.py)
    (19, "servers.word_filter", "ALTER TABLE servers ADD COLUMN word_filter TEXT NOT NULL DEFAULT '';"),

    # ── v20: optional two-factor authentication (totp.py, routers/twofa.py). backup_codes holds
    # SHA-256 hashes of the unused backup codes; last_step stops a code from being used twice.
    (20, "user_totp",
     """
     CREATE TABLE IF NOT EXISTS user_totp (
         user_id INTEGER PRIMARY KEY,
         secret TEXT NOT NULL,
         enabled INTEGER NOT NULL DEFAULT 0,
         backup_codes TEXT NOT NULL DEFAULT '[]',
         last_step INTEGER NOT NULL DEFAULT 0,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );
     """),

    # ── v21: e-mailed password reset codes (routers/recovery.py), stored as SHA-256 hashes
    (21, "password_resets",
     """
     CREATE TABLE IF NOT EXISTS password_resets (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         code_hash TEXT NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0,
         expires_at TIMESTAMP NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
     );
     CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
     """),

    # ── v22: crash / error reports from the apps (routers/diagnostics.py). One row per
    #    distinct error and version; repeats only raise `count`.
    (22, "client_errors",
     """
     CREATE TABLE IF NOT EXISTS client_errors (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         fingerprint TEXT NOT NULL,
         version TEXT NOT NULL DEFAULT '',
         kind TEXT NOT NULL,
         message TEXT NOT NULL,
         stack TEXT,
         platform TEXT,
         count INTEGER NOT NULL DEFAULT 1,
         users INTEGER NOT NULL DEFAULT 0,
         last_user_id INTEGER,
         first_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP
     );
     CREATE UNIQUE INDEX IF NOT EXISTS idx_client_errors_fp ON client_errors(fingerprint, version);
     CREATE INDEX IF NOT EXISTS idx_client_errors_seen ON client_errors(last_seen);
     """),
]


def _get_applied_versions(conn) -> set:
    """Return the set of migration version numbers already applied."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            description TEXT NOT NULL,
            applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.commit()
    rows = conn.execute("SELECT version FROM schema_migrations").fetchall()
    return {row[0] for row in rows}


def run_migrations():
    """
    Apply any pending migrations in order.
    Each migration runs in its own transaction; a failure rolls back only that
    migration and raises an exception that stops server startup.
    Progress is printed to stdout so it appears in server logs.
    """
    conn = get_db_connection()
    try:
        applied = _get_applied_versions(conn)
        pending = [(v, desc, sql) for v, desc, sql in MIGRATIONS if v not in applied]

        if not pending:
            print("[Migrations] Schema is up to date.")
            return

        for version, description, sql in sorted(pending, key=lambda x: x[0]):
            print(f"[Migrations] Applying v{version}: {description}...")
            try:
                # Use executescript for multi-statement SQL (it auto-commits)
                conn.executescript(sql)
                # Record success inside its own transaction
                conn.execute(
                    "INSERT INTO schema_migrations (version, description) VALUES (?, ?)",
                    (version, description)
                )
                conn.commit()
                print(f"[Migrations] ✓ v{version} applied.")
            except Exception as e:
                err_msg = str(e).lower()
                # If the column/table already exists, the migration was already
                # applied outside of the migration system — just mark it done.
                if "duplicate column name" in err_msg or "already exists" in err_msg:
                    print(f"[Migrations] ⚠ v{version} skipped (already applied outside migrations): {e}")
                    conn.execute(
                        "INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
                        (version, description)
                    )
                    conn.commit()
                else:
                    conn.rollback()
                    raise RuntimeError(
                        f"[Migrations] FAILED at v{version} ({description}): {e}"
                    ) from e

        print(f"[Migrations] Done. Applied {len(pending)} migration(s).")
    finally:
        conn.close()


# ─── Legacy shim — kept so existing imports don't break ───────────────────────
def migrate_db():
    """Deprecated: use run_migrations(). Kept for backwards compatibility."""
    run_migrations()


def init_db():
    """Bootstrap the database: run all pending migrations."""
    run_migrations()


def init_admin():
    """Ensure ADMIN#0001 user exists."""
    conn = get_db_connection()
    c = conn.cursor()

    c.execute("SELECT * FROM users WHERE discriminator = '0001' AND is_sysadmin = 1")
    admin = c.fetchone()

    if not admin:
        print("Creating Default ADMIN#0001 User...")
        pw = secrets.token_urlsafe(16)
        hashed = bcrypt.hashpw(pw.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')

        try:
            c.execute(
                """INSERT INTO users
                   (username, discriminator, email, password_hash, display_name, is_sysadmin, avatar_color)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                ('ADMIN', '0001', 'admin@safezone.local', hashed, 'System Admin', 1, '#ED4245')
            )
            conn.commit()
            print(f"ADMIN Created. Password (if needed): {pw}")
        except sqlite3.IntegrityError:
            print("Admin creation failed (might already exist with different params).")

    conn.close()


if __name__ == "__main__":
    run_migrations()
    init_admin()
    print("Database initialized.")
