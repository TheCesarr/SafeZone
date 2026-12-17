from typing import Literal, Optional
from pydantic import BaseModel

# --- AUTH ---
class UserRegister(BaseModel):
    username: str
    email: str
    password: str
    display_name: str
    recovery_pin: str = ""

class UserLogin(BaseModel):
    email: str
    password: str

class UserReset(BaseModel):
    email: str
    recovery_pin: str
    new_password: str
    totp_code: Optional[str] = None  # needed when the account has two-factor authentication

# --- SERVER ---
class ServerCreate(BaseModel):
    token: str
    name: str

class ServerJoin(BaseModel):
    token: str
    invite_code: str

# --- CHANNELS ---
class ChannelCreate(BaseModel):
    token: str
    server_id: str
    channel_name: str
    channel_type: str  # "text" or "voice"

class ChannelRename(BaseModel):
    token: str
    channel_id: str
    new_name: str
    topic: Optional[str] = None  # None = leave the topic as it is
    slowmode: Optional[int] = None  # seconds between messages; None = leave as it is, 0 = off

class ChannelDelete(BaseModel):
    token: str
    channel_id: str

class DeleteAccount(BaseModel):
    token: str
    password: str
    delete_messages: bool = False  # False: server messages stay, shown as "Silinmiş Kullanıcı"

class TokenOnly(BaseModel):
    token: str

class ChangePassword(BaseModel):
    token: str
    current_password: str
    new_password: str
    logout_others: bool = True  # end every other device's session

class SessionRevoke(BaseModel):
    token: str
    session_id: int

class NotificationSetting(BaseModel):
    token: str
    target_type: Literal['server', 'channel']
    target_id: str
    level: Optional[Literal['all', 'mentions', 'none']] = None  # None = inherit
    muted_until: Optional[int] = None  # None = not muted, 0 = until unmuted, else epoch ms

class ChannelPermissions(BaseModel):
    token: str
    channel_id: str
    is_private: bool
    role_ids: list[int] = []  # roles allowed into the channel when it is private

# --- ROLES ---
class RoleCreate(BaseModel):
    token: str
    name: str
    color: str
    permissions: int

class RoleUpdate(BaseModel):
    token: str
    name: str
    color: str
    permissions: int
    position: int

class RoleAssign(BaseModel):
    token: str
    user_id: int

# --- MESSAGING ---
class DMSend(BaseModel):
    token: str
    receiver_username: str
    content: str

# --- ADMIN UPDATES ---
class AdminUserUpdate(BaseModel):
    username: Optional[str] = None
    display_name: Optional[str] = None
    email: Optional[str] = None
    password: Optional[str] = None
    is_sysadmin: Optional[bool] = None

class AdminServerUpdate(BaseModel):
    name: Optional[str] = None
    owner_id: Optional[int] = None
