from fastapi import APIRouter, UploadFile, File, Form
from models import ServerCreate, ServerJoin, RoleCreate
from database import get_db_connection
from state import enforce_room_access, broadcast_lobby_update
from utils import log_event, check_permission, get_user_permissions, create_audit_log, safe_error, PERM_MANAGE_ROLES, PERM_KICK_MEMBERS, PERM_BAN_MEMBERS, PERM_MANAGE_CHANNELS, PERM_MANAGE_SERVER, check_server_membership, check_channel_access, can_bypass_channel_locks, validate_upload, ALLOWED_IMAGE_EXTS, get_user_by_token
import uuid
import secrets
import sqlite3
import os
import datetime

router = APIRouter(prefix="/server", tags=["server"])

_ESCALATION_MSG = "Sahip olmadığın yetkileri içeren bir rolü veremez veya düzenleyemezsin."


def _beyond_my_perms(actor_id: int, server_id: str, role_perms) -> bool:
    """
    True if role_perms contains a bit the acting user doesn't have. Stops someone
    with only "Manage Roles" from creating/assigning an Administrator role to
    themselves. Owners, SysAdmins and Administrators have every bit, so they pass.
    """
    try:
        wanted = int(role_perms or 0)
    except (TypeError, ValueError):
        return True
    return bool(wanted & ~get_user_permissions(actor_id, server_id))


def _moderation_target(c, actor_id: int, server_id: str, data: dict, verb: str):
    """
    Resolve and validate the member a kick/ban is aimed at. The web client sends
    target_user_id (the old code read user_id, so every kick/ban hit "None").
    Returns (target_id, error_message).
    """
    raw = data.get('target_user_id', data.get('user_id'))
    try:
        target_id = int(raw)
    except (TypeError, ValueError):
        return None, "Kullanıcı bulunamadı."
    if target_id == actor_id:
        return None, f"Kendini {verb}."
    c.execute("SELECT owner_id FROM servers WHERE id = ?", (server_id,))
    srv = c.fetchone()
    if not srv:
        return None, "Sunucu bulunamadı."
    if srv['owner_id'] == target_id:
        return None, f"Sunucu sahibini {verb}."
    c.execute("SELECT 1 FROM members WHERE server_id = ? AND user_id = ?", (server_id, target_id))
    if not c.fetchone():
        return None, "Kullanıcı bu sunucuda değil."
    # Someone with permissions you don't have (e.g. an Administrator) is out of your reach
    if _beyond_my_perms(actor_id, server_id, get_user_permissions(target_id, server_id)):
        return None, "Senden daha yetkili birine bunu yapamazsın."
    return target_id, None


def _user_label(c, user_id) -> str:
    """'Display Name (@username)' for audit log details."""
    c.execute("SELECT username, display_name FROM users WHERE id = ?", (user_id,))
    row = c.fetchone()
    if not row:
        return str(user_id)
    return f"{row['display_name'] or row['username']} (@{row['username']})"


@router.post("/create")
async def create_server(data: ServerCreate):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # 2. Create Server
        server_id = str(uuid.uuid4())
        invite_code = secrets.token_hex(3).upper() # 6 char code
        
        c.execute("INSERT INTO servers (id, name, owner_id, invite_code) VALUES (?, ?, ?, ?)",
                 (server_id, data.name, user['id'], invite_code))
        
        # 3. Create Default Channels
        c.execute("INSERT INTO channels (id, server_id, name, type) VALUES (?, ?, ?, ?)",
                 (str(uuid.uuid4()), server_id, "Genel Sohbet", "text"))
        c.execute("INSERT INTO channels (id, server_id, name, type) VALUES (?, ?, ?, ?)",
                 (str(uuid.uuid4()), server_id, "Ses Odası", "voice"))
                 
        # 4. Add Owner as Member
        c.execute("INSERT INTO members (server_id, user_id, role) VALUES (?, ?, ?)",
                 (server_id, user['id'], 'owner'))
                 
        conn.commit()
        conn.close()
        
        log_event("SERVER", f"Server created: {data.name} ({server_id}) by user {user['id']}")
        return {"status": "success", "server_id": server_id, "invite_code": invite_code}
        
    except Exception as e:
        return safe_error(e)

@router.get("/list")
async def list_user_servers(token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # Get User ID
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # Get Servers user is a member of
        c.execute('''
            SELECT s.id, s.name, s.invite_code, s.owner_id, s.icon_url,
                   (SELECT COUNT(*) FROM members mm WHERE mm.server_id = s.id) AS member_count
            FROM servers s
            JOIN members m ON s.id = m.server_id
            WHERE m.user_id = ?
              AND s.deleted_at IS NULL          -- removed by an admin
            ORDER BY m.joined_at ASC, s.id      -- stable rail order: oldest join first
        ''', (user['id'],))
        
        servers = [dict(row) for row in c.fetchall()]
        
        # For each server, get channels
        for s in servers:
            c.execute("SELECT id, name, type, is_private, COALESCE(topic, '') AS topic, COALESCE(slowmode, 0) AS slowmode FROM channels WHERE server_id = ?", (s['id'],))
            channels = [dict(row) for row in c.fetchall()]
            # Locked channels the user can't access are left out entirely
            bypass = can_bypass_channel_locks(user['id'], s['id'])
            visible = []
            for ch in channels:
                ch['is_private'] = bool(ch['is_private'])
                if ch['is_private'] and not bypass and not check_channel_access(user['id'], ch['id']):
                    continue
                if ch['is_private']:
                    c.execute("SELECT role_id FROM channel_role_access WHERE channel_id = ?", (ch['id'],))
                    ch['allowed_role_ids'] = [r['role_id'] for r in c.fetchall()]
                visible.append(ch)
            s['channels'] = visible
            
            # Calculate and attach the user's permissions for this server
            s['my_permissions'] = get_user_permissions(user['id'], s['id'])
            
        conn.close()
        return {"status": "success", "servers": servers}
    except Exception as e:
        return safe_error(e)

@router.post("/join")
async def join_server(data: ServerJoin):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # 1. Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
            
        # 2. Find Server
        c.execute("SELECT id FROM servers WHERE invite_code = ?", (data.invite_code,))
        server = c.fetchone()
        if not server:
            conn.close()
            return {"status": "error", "message": "Davet kodu geçersiz!"}
            
        # 3. Check if banned
        c.execute("SELECT 1 FROM bans WHERE server_id = ? AND user_id = ?", (server['id'], user['id']))
        if c.fetchone():
            conn.close()
            return {"status": "error", "message": "Bu sunucudan yasaklandınız!"}
        
        # 4. Check if already member
        c.execute("SELECT * FROM members WHERE server_id = ? AND user_id = ?", (server['id'], user['id']))
        if c.fetchone():
            conn.close()
            return {"status": "error", "message": "Zaten bu sunucudasın."}
            
        # 4. Add Member
        c.execute("INSERT INTO members (server_id, user_id, role) VALUES (?, ?, ?)",
                 (server['id'], user['id'], 'member'))
        
        conn.commit()
        conn.close()
        await broadcast_lobby_update()  # owner/members see the newcomer right away
        return {"status": "success", "server_id": server['id'], "server_name": "Joined"}
        
    except Exception as e:
        return safe_error(e)

# --- MEMBER & ROLE MANAGEMENT ---

@router.get("/{server_id}/members")
async def get_server_members(server_id: str, token: str):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # Validate Token
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        conn.close()
        # Authorization: requesting user must be a member of this server
        if not check_server_membership(user['id'], server_id):
            return {"status": "error", "message": "Erişim reddedildi."}
        conn = get_db_connection()
        c = conn.cursor()
        # 1. Fetch Members with Details
        c.execute('''
            SELECT m.user_id, u.username, u.display_name, u.discriminator, u.avatar_url, u.avatar_color, u.status, m.role as legacy_role,
                   u.is_sysadmin, u.custom_status, u.created_at, m.joined_at
            FROM members m
            JOIN users u ON m.user_id = u.id
            WHERE m.server_id = ?
        ''', (server_id,))
        members_raw = [dict(row) for row in c.fetchall()]

        # 2. Fetch all Server Roles
        c.execute("SELECT * FROM roles WHERE server_id = ?", (server_id,))
        server_roles = {r['id']: dict(r) for r in c.fetchall()} # id -> role dict

        # 3. Fetch User Role Assignments
        c.execute("SELECT user_id, role_id FROM user_roles WHERE server_id = ?", (server_id,))
        assignments = c.fetchall()
        
        # Map user_id -> list of role_ids
        user_role_map = {}
        for row in assignments:
            uid = row['user_id']
            rid = row['role_id']
            if uid not in user_role_map: user_role_map[uid] = []
            user_role_map[uid].append(rid)

        # 4. Enrich Members
        enriched_members = []
        for m in members_raw:
            uid = m['user_id']
            
            # Find highest role
            role_ids = user_role_map.get(uid, [])
            highest_role = None
            
            # Get actual role objects
            my_roles = [server_roles[rid] for rid in role_ids if rid in server_roles]
            
            if my_roles:
                # Sort by position (Assume higher number = higher rank? Or lower? Let's stick to Higher Number = Higher Rank for Discord style)
                my_roles.sort(key=lambda x: x['position'], reverse=True) 
                highest_role = my_roles[0]
            
            m['roles'] = [r['id'] for r in my_roles] # Return list of role IDs
            m['highest_role'] = {
                "name": highest_role['name'] if highest_role else ("Owner" if m['legacy_role'] == 'owner' else "Member"),
                "color": highest_role['color'] if highest_role else "#99AAB5",
                "position": highest_role['position'] if highest_role else 0
            }
            # Flat convenience field for frontend role color lookup
            m['role_color'] = highest_role['color'] if highest_role else None
            enriched_members.append(m)
            
        conn.close()
        return {"status": "success", "members": enriched_members}
    except Exception as e:
        return safe_error(e)

@router.get("/{server_id}/roles")
async def get_server_roles(server_id: str, token: str = ""):
    try:
        # Members only (it used to answer anyone, signed in or not)
        user = get_user_by_token(token) if token else None
        if not user:
            return {"status": "error", "message": "Invalid token"}
        if not check_server_membership(user['id'], server_id):
            return {"status": "error", "message": "Erişim reddedildi."}
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT * FROM roles WHERE server_id = ? ORDER BY position ASC", (server_id,))
        roles = [dict(row) for row in c.fetchall()]
        conn.close()
        return {"status": "success", "roles": roles}
    except Exception as e:
        return safe_error(e)

@router.post("/{server_id}/roles")
async def create_role(server_id: str, data: RoleCreate):
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        # Auth
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (data.token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}

        # Check Permission (MANAGE_ROLES)
        if not check_permission(user['id'], server_id, PERM_MANAGE_ROLES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Rolleri Yönet)"}
            
        if _beyond_my_perms(user['id'], server_id, data.permissions):
            conn.close()
            return {"status": "error", "message": _ESCALATION_MSG}

        # Get next position (highest position + 1)
        c.execute("SELECT MAX(position) as max_pos FROM roles WHERE server_id = ?", (server_id,))
        row = c.fetchone()
        new_pos = (row['max_pos'] or 0) + 1
        
        c.execute("INSERT INTO roles (server_id, name, color, position, permissions) VALUES (?, ?, ?, ?, ?)",
                  (server_id, data.name, data.color, new_pos, data.permissions))
        conn.commit()
        
        # Get ID of inserted role
        new_role_id = c.lastrowid
        
        # Return the new role object
        new_role = {
            "id": new_role_id,
            "server_id": server_id,
            "name": data.name,
            "color": data.color,
            "position": new_pos,
            "permissions": data.permissions
        }
        
        conn.close()
        create_audit_log(server_id, user['id'], "ROLE_CREATE", "ROLE", str(new_role_id), data.name)
        return {"status": "success", "role": new_role}
    except Exception as e:
        return safe_error(e)

@router.post("/leave")
async def leave_server(data: dict):
    # expect token, server_id
    token = data.get('token')
    server_id = data.get('server_id')
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close() 
            return {"status":"error", "message":"Invalid token"}
            
        # Check if owner
        c.execute("SELECT owner_id FROM servers WHERE id = ?", (server_id,))
        srv = c.fetchone()
        
        if srv and srv['owner_id'] == user['id']:
             # Owner is leaving. Check if there are other members.
             c.execute("SELECT user_id FROM members WHERE server_id = ? AND user_id != ? ORDER BY joined_at ASC LIMIT 1", (server_id, user['id']))
             next_owner = c.fetchone()
             
             if next_owner:
                 # Transfer ownership
                 new_owner_id = next_owner['user_id']
                 c.execute("UPDATE servers SET owner_id = ? WHERE id = ?", (new_owner_id, server_id))
                 c.execute("UPDATE members SET role = 'owner' WHERE server_id = ? AND user_id = ?", (server_id, new_owner_id))
                 
                 # Log event
                 log_event("SERVER", f"Ownership transferred from {user['id']} to {new_owner_id} for server {server_id}")
             else:
                 # No other members, DELETE server
                 c.execute("DELETE FROM channel_messages WHERE channel_id IN (SELECT id FROM channels WHERE server_id = ?)", (server_id,))
                 c.execute("DELETE FROM notification_settings WHERE (target_type = 'server' AND target_id = ?) OR (target_type = 'channel' AND target_id IN (SELECT id FROM channels WHERE server_id = ?))", (server_id, server_id))
                 c.execute("DELETE FROM channels WHERE server_id = ?", (server_id,))
                 c.execute("DELETE FROM user_roles WHERE server_id = ?", (server_id,))
                 c.execute("DELETE FROM roles WHERE server_id = ?", (server_id,))
                 c.execute("DELETE FROM members WHERE server_id = ?", (server_id,))
                 c.execute("DELETE FROM servers WHERE id = ?", (server_id,))
                 
                 conn.commit()
                 conn.close()
                 await broadcast_lobby_update()
                 return {"status":"success", "message": "Server deleted (no other members)."}

        # Delete the user from members (applies to both regular members and old owner who transferred)
        c.execute("DELETE FROM members WHERE server_id = ? AND user_id = ?", (server_id, user['id']))
        conn.commit()
        conn.close()
        await enforce_room_access(server_id)  # out of its rooms, everyone's lists refresh
        return {"status":"success"}
    except Exception as e:
        return safe_error(e, "leave_server")

@router.post("/delete")
async def delete_server(data: dict):
    token = data.get('token')
    server_id = data.get('server_id')
    try:
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close(); return {"status":"error", "message":"Invalid token"}
            
        # Check owner
        c.execute("SELECT owner_id FROM servers WHERE id = ?", (server_id,))
        srv = c.fetchone()
        if not srv or srv['owner_id'] != user['id']:
            conn.close(); return {"status":"error", "message":"Yetkisiz işlem"}
            
        c.execute("SELECT id FROM channels WHERE server_id = ?", (server_id,))
        doomed_channels = [row['id'] for row in c.fetchall()]

        # Cascade delete (Manual for now as FKs might not cascade automatically depending on sqlite config)
        c.execute("DELETE FROM channel_messages WHERE channel_id IN (SELECT id FROM channels WHERE server_id = ?)", (server_id,))
        c.execute("DELETE FROM notification_settings WHERE (target_type = 'server' AND target_id = ?) OR (target_type = 'channel' AND target_id IN (SELECT id FROM channels WHERE server_id = ?))", (server_id, server_id))
        c.execute("DELETE FROM channels WHERE server_id = ?", (server_id,))
        c.execute("DELETE FROM user_roles WHERE server_id = ?", (server_id,))
        c.execute("DELETE FROM roles WHERE server_id = ?", (server_id,))
        c.execute("DELETE FROM members WHERE server_id = ?", (server_id,))
        c.execute("DELETE FROM servers WHERE id = ?", (server_id,))
        
        conn.commit()
        conn.close()
        # Empty its rooms; members drop the server from their rail
        await enforce_room_access(server_id, deleted_channel_ids=doomed_channels)
        return {"status":"success"}
    except Exception as e:
        return safe_error(e, "delete_server")

# --- ROLE MANAGEMENT ENDPOINTS ---

@router.post("/{server_id}/roles/{role_id}/assign")
async def assign_role(server_id: str, role_id: int, data: dict):
    """Assign a role to a user."""
    try:
        token = data.get('token')
        target_user_id = data.get('user_id')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # Permission check: MANAGE_ROLES
        if not check_permission(user['id'], server_id, PERM_MANAGE_ROLES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Rolleri Yönet)"}
        
        # Verify role exists in this server
        c.execute("SELECT id, name, permissions FROM roles WHERE id = ? AND server_id = ?", (role_id, server_id))
        role = c.fetchone()
        if not role:
            conn.close()
            return {"status": "error", "message": "Rol bulunamadı"}
        if _beyond_my_perms(user['id'], server_id, role['permissions']):
            conn.close()
            return {"status": "error", "message": _ESCALATION_MSG}
        
        # Verify target user is a member
        c.execute("SELECT 1 FROM members WHERE server_id = ? AND user_id = ?", (server_id, target_user_id))
        if not c.fetchone():
            conn.close()
            return {"status": "error", "message": "Kullanıcı bu sunucuda değil"}
        
        # Assign
        c.execute("INSERT OR IGNORE INTO user_roles (user_id, role_id, server_id) VALUES (?, ?, ?)",
                  (target_user_id, role_id, server_id))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "ROLE_ASSIGN", "USER", str(target_user_id), role['name'])
        await broadcast_lobby_update()  # the new role may unlock channels: refresh everyone's list
        return {"status": "success", "message": "Rol atandı."}
    except Exception as e:
        return safe_error(e)

@router.post("/{server_id}/roles/{role_id}/unassign")
async def unassign_role(server_id: str, role_id: int, data: dict):
    """Remove a role from a user."""
    try:
        token = data.get('token')
        target_user_id = data.get('user_id')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_ROLES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Rolleri Yönet)"}
        
        c.execute("SELECT name, permissions FROM roles WHERE id = ? AND server_id = ?", (role_id, server_id))
        role = c.fetchone()
        if not role:
            conn.close()
            return {"status": "error", "message": "Rol bulunamadı"}
        if _beyond_my_perms(user['id'], server_id, role['permissions']):
            conn.close()
            return {"status": "error", "message": _ESCALATION_MSG}

        c.execute("DELETE FROM user_roles WHERE user_id = ? AND role_id = ? AND server_id = ?",
                  (target_user_id, role_id, server_id))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "ROLE_UNASSIGN", "USER", str(target_user_id), role['name'])
        await enforce_room_access(server_id)  # they may have lost access to a locked channel
        return {"status": "success", "message": "Rol kaldırıldı."}
    except Exception as e:
        return safe_error(e)

@router.put("/{server_id}/roles/{role_id}")
async def update_role(server_id: str, role_id: int, data: dict):
    """Update a role's name, color, position, or permissions."""
    try:
        token = data.get('token')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_ROLES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Rolleri Yönet)"}
        
        # Verify role exists
        c.execute("SELECT * FROM roles WHERE id = ? AND server_id = ?", (role_id, server_id))
        role = c.fetchone()
        if not role:
            conn.close()
            return {"status": "error", "message": "Rol bulunamadı"}
        
        # Update fields
        new_name = (str(data.get('name', role['name']) or '').strip() or role['name'])[:32]
        new_color = data.get('color', role['color'])
        new_position = data.get('position', role['position'])
        new_permissions = data.get('permissions', role['permissions'])
        # Can't edit a role stronger than yourself, or give it bits you don't have
        if _beyond_my_perms(user['id'], server_id, role['permissions']) or _beyond_my_perms(user['id'], server_id, new_permissions):
            conn.close()
            return {"status": "error", "message": _ESCALATION_MSG}
        
        c.execute("UPDATE roles SET name = ?, color = ?, position = ?, permissions = ? WHERE id = ? AND server_id = ?",
                  (new_name, new_color, new_position, new_permissions, role_id, server_id))
        conn.commit()
        conn.close()
        create_audit_log(server_id, user['id'], "ROLE_UPDATE", "ROLE", str(role_id), new_name)
        # Permissions/colour changed: members' access and everyone's member list may change
        await enforce_room_access(server_id)
        
        return {"status": "success", "role": {
            "id": role_id, "name": new_name, "color": new_color,
            "position": new_position, "permissions": new_permissions
        }}
    except Exception as e:
        return safe_error(e)

@router.delete("/{server_id}/roles/{role_id}")
async def delete_role(server_id: str, role_id: int, token: str):
    """Delete a role from the server."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_ROLES):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Rolleri Yönet)"}
        
        c.execute("SELECT name, permissions FROM roles WHERE id = ? AND server_id = ?", (role_id, server_id))
        role = c.fetchone()
        if not role:
            conn.close()
            return {"status": "error", "message": "Rol bulunamadı"}
        if _beyond_my_perms(user['id'], server_id, role['permissions']):
            conn.close()
            return {"status": "error", "message": _ESCALATION_MSG}

        # Remove all user assignments for this role
        c.execute("DELETE FROM user_roles WHERE role_id = ? AND server_id = ?", (role_id, server_id))
        # Delete the role
        c.execute("DELETE FROM roles WHERE id = ? AND server_id = ?", (role_id, server_id))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "ROLE_DELETE", "ROLE", str(role_id), role['name'])
        await enforce_room_access(server_id)  # members of this role may lose locked channels
        return {"status": "success", "message": "Rol silindi."}
    except Exception as e:
        return safe_error(e)

# --- MODERATION ENDPOINTS ---

@router.post("/{server_id}/kick")
async def kick_member(server_id: str, data: dict):
    """Kick a member from the server."""
    try:
        token = data.get('token')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_KICK_MEMBERS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Üyeleri At)"}
        
        target_user_id, err = _moderation_target(c, user['id'], server_id, data, "atamazsın")
        if err:
            conn.close()
            return {"status": "error", "message": err}
        
        target_label = _user_label(c, target_user_id)
        # Remove member
        c.execute("DELETE FROM user_roles WHERE user_id = ? AND server_id = ?", (target_user_id, server_id))
        c.execute("DELETE FROM members WHERE server_id = ? AND user_id = ?", (server_id, target_user_id))
        conn.commit()
        conn.close()
        
        log_event("MOD", f"User {target_user_id} kicked from {server_id} by {user['id']}")
        create_audit_log(server_id, user['id'], "KICK", "USER", str(target_user_id), target_label)
        await enforce_room_access(server_id)  # drop them from any open room right away
        return {"status": "success", "message": "Kullanıcı sunucudan atıldı."}
    except Exception as e:
        return safe_error(e)

@router.post("/{server_id}/ban")
async def ban_member(server_id: str, data: dict):
    """Ban a member from the server."""
    try:
        token = data.get('token')
        reason = str(data.get('reason') or '').strip()[:200]
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_BAN_MEMBERS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Üyeleri Yasakla)"}
        
        target_user_id, err = _moderation_target(c, user['id'], server_id, data, "yasaklayamazsın")
        if err:
            conn.close()
            return {"status": "error", "message": err}
        
        target_label = _user_label(c, target_user_id)
        # Add to bans
        c.execute("INSERT OR IGNORE INTO bans (server_id, user_id, banned_by, reason) VALUES (?, ?, ?, ?)",
                  (server_id, target_user_id, user['id'], reason))
        
        # Remove from server
        c.execute("DELETE FROM user_roles WHERE user_id = ? AND server_id = ?", (target_user_id, server_id))
        c.execute("DELETE FROM members WHERE server_id = ? AND user_id = ?", (server_id, target_user_id))
        conn.commit()
        conn.close()
        
        log_event("MOD", f"User {target_user_id} banned from {server_id} by {user['id']} (reason: {reason})")
        create_audit_log(server_id, user['id'], "BAN", "USER", str(target_user_id), f"{target_label}{' · ' + reason if reason else ''}")
        await enforce_room_access(server_id)  # drop them from any open room right away
        return {"status": "success", "message": "Kullanıcı yasaklandı."}
    except Exception as e:
        return safe_error(e)

@router.post("/{server_id}/unban")
async def unban_member(server_id: str, data: dict):
    """Unban a user from the server."""
    try:
        token = data.get('token')
        target_user_id = data.get('user_id')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_BAN_MEMBERS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        target_label = _user_label(c, target_user_id)
        c.execute("DELETE FROM bans WHERE server_id = ? AND user_id = ?", (server_id, target_user_id))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "UNBAN", "USER", str(target_user_id), target_label)
        return {"status": "success", "message": "Yasak kaldırıldı."}
    except Exception as e:
        return safe_error(e)

@router.get("/{server_id}/bans")
async def get_bans(server_id: str, token: str):
    """List all banned users."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_BAN_MEMBERS):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        c.execute("""
            SELECT b.user_id, b.reason, b.banned_at, u.username, u.display_name
            FROM bans b
            JOIN users u ON b.user_id = u.id
            WHERE b.server_id = ?
        """, (server_id,))
        
        bans = [dict(row) for row in c.fetchall()]
        conn.close()
        
        return {"status": "success", "bans": bans}
    except Exception as e:
        return safe_error(e)

# --- AUDIT LOG ---

@router.get("/{server_id}/audit-log")
async def get_audit_log(server_id: str, token: str, limit: int = 50):
    """Get the audit log for a server."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # Only server owner or users with MANAGE_SERVER can view audit log
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        c.execute("""
            SELECT al.id, al.action, al.target_type, al.target_id, al.details, al.created_at,
                   u.username, u.display_name
            FROM audit_log al
            JOIN users u ON al.user_id = u.id
            WHERE al.server_id = ?
            ORDER BY al.created_at DESC, al.id DESC
            LIMIT ?
        """, (server_id, min(limit, 100)))
        
        logs = [dict(row) for row in c.fetchall()]
        conn.close()
        
        return {"status": "success", "logs": logs}
    except Exception as e:
        return safe_error(e)

# --- FAZ 4: SERVER SETTINGS ---

@router.post("/{server_id}/settings")
async def update_server_settings(server_id: str, data: dict):
    """Update server name, description."""
    try:
        token = data.get('token')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok! (Sunucu Yönet)"}
        
        # Get current values
        c.execute("SELECT name, description FROM servers WHERE id = ?", (server_id,))
        srv = c.fetchone()
        if not srv:
            conn.close()
            return {"status": "error", "message": "Server not found"}
        
        if data.get('remove_icon'):
            c.execute("UPDATE servers SET icon_url = NULL WHERE id = ?", (server_id,))
            conn.commit()
            conn.close()
            create_audit_log(server_id, user['id'], "SERVER_ICON", "SERVER", server_id, "kaldırıldı")
            await broadcast_lobby_update()
            return {"status": "success"}

        new_name = str(data.get('name', srv['name']) or '').strip()[:64]
        if not new_name:
            conn.close()
            return {"status": "error", "message": "Sunucu adı boş olamaz."}
        new_desc = str(data.get('description', srv['description'] or '') or '')[:500]
        
        c.execute("UPDATE servers SET name = ?, description = ? WHERE id = ?",
                  (new_name, new_desc, server_id))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "SERVER_UPDATE", "SERVER", server_id, 
                        f"ad: {new_name}")
        await broadcast_lobby_update()  # rails/headers update for every member
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

@router.post("/{server_id}/icon")
async def upload_server_icon(server_id: str, token: str = Form(...), file: UploadFile = File(...)):
    """Upload server icon."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        conn.close()

        # Read + validate file (size, extension, magic bytes)
        content = await file.read()
        is_valid, err_msg = validate_upload(content, file.filename, ALLOWED_IMAGE_EXTS)
        if not is_valid:
            return {"status": "error", "message": err_msg}
        
        # Save file
        ext = file.filename.rsplit('.', 1)[-1].lower() if '.' in file.filename else 'png'
        filename = f"server_{server_id[:8]}_{uuid.uuid4().hex[:8]}.{ext}"
        filepath = os.path.join("uploads", filename)
        
        with open(filepath, "wb") as f:
            f.write(content)
        
        icon_url = f"/uploads/{filename}"
        conn = get_db_connection()
        c = conn.cursor()
        c.execute("UPDATE servers SET icon_url = ? WHERE id = ?", (icon_url, server_id))
        conn.commit()
        conn.close()
        
        create_audit_log(server_id, user['id'], "SERVER_ICON", "SERVER", server_id)
        await broadcast_lobby_update()
        return {"status": "success", "icon_url": icon_url}
    except Exception as e:
        return {"status": "error", "message": "Dosya yükleme hatası"}

# --- FAZ 4: INVITE SYSTEM ---

@router.post("/{server_id}/invites")
async def create_invite(server_id: str, data: dict):
    """Create a new invite link."""
    try:
        token = data.get('token')
        max_uses = data.get('max_uses', 0)  # 0 = unlimited
        expires_hours = data.get('expires_hours', 0)  # 0 = never
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        # Any member can create invites (basic permission)
        c.execute("SELECT 1 FROM members WHERE server_id = ? AND user_id = ?", (server_id, user['id']))
        if not c.fetchone():
            conn.close()
            return {"status": "error", "message": "Bu sunucuda değilsiniz"}
        
        code = secrets.token_hex(4).upper()
        expires_at = None
        if expires_hours > 0:
            expires_at = (datetime.datetime.now() + datetime.timedelta(hours=expires_hours)).isoformat()
        
        c.execute("INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at) VALUES (?, ?, ?, ?, ?)",
                  (code, server_id, user['id'], max_uses, expires_at))
        conn.commit()
        conn.close()
        
        return {"status": "success", "code": code, "max_uses": max_uses, "expires_at": expires_at}
    except Exception as e:
        return safe_error(e)

@router.get("/{server_id}/invites")
async def list_invites(server_id: str, token: str):
    """List all active invites for a server."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        c.execute("""
            SELECT i.code, i.max_uses, i.uses, i.expires_at, i.created_at, u.username as creator
            FROM invites i
            JOIN users u ON i.creator_id = u.id
            WHERE i.server_id = ?
            ORDER BY i.created_at DESC
        """, (server_id,))
        
        invites = [dict(row) for row in c.fetchall()]
        conn.close()
        
        return {"status": "success", "invites": invites}
    except Exception as e:
        return safe_error(e)

@router.delete("/{server_id}/invites/{code}")
async def delete_invite(server_id: str, code: str, data: dict):
    """Delete/revoke an invite."""
    try:
        token = data.get('token')
        
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        
        if not check_permission(user['id'], server_id, PERM_MANAGE_SERVER):
            conn.close()
            return {"status": "error", "message": "Yetkiniz yok!"}
        
        c.execute("DELETE FROM invites WHERE code = ? AND server_id = ?", (code, server_id))
        conn.commit()
        conn.close()
        
        return {"status": "success"}
    except Exception as e:
        return safe_error(e)

# --- CATEGORIES LIST ---

@router.get("/{server_id}/categories")
async def get_categories(server_id: str, token: str):
    """Get all categories for a server."""
    try:
        conn = get_db_connection()
        c = conn.cursor()
        
        c.execute("SELECT id FROM users WHERE id = (SELECT user_id FROM active_sessions WHERE token_hash = sz_hash(?))", (token,))
        user = c.fetchone()
        if not user:
            conn.close()
            return {"status": "error", "message": "Invalid token"}
        if not check_server_membership(user['id'], server_id):
            conn.close()
            return {"status": "error", "message": "Erişim reddedildi."}

        c.execute("SELECT * FROM categories WHERE server_id = ? ORDER BY position ASC", (server_id,))
        categories = [dict(row) for row in c.fetchall()]
        conn.close()
        
        return {"status": "success", "categories": categories}
    except Exception as e:
        return safe_error(e)
