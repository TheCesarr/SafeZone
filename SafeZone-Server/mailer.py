"""
Outgoing e-mail over SMTP (settings in config.py / .env). Used for password reset codes.
Sending runs in a worker thread so a slow mail server never blocks the event loop.
"""
import asyncio
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import make_msgid, formatdate

import config
from utils import log_event


def _send_sync(to: str, subject: str, text: str) -> None:
    msg = EmailMessage()
    msg["From"] = config.SMTP_FROM
    msg["To"] = to
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=(config.SMTP_FROM.rsplit('@', 1)[-1].strip('> ') or None))
    msg.set_content(text)

    context = ssl.create_default_context()
    if config.SMTP_SECURITY == "ssl":
        server = smtplib.SMTP_SSL(config.SMTP_HOST, config.SMTP_PORT, timeout=20, context=context)
    else:
        server = smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=20)
    try:
        if config.SMTP_SECURITY == "starttls":
            server.starttls(context=context)
        if config.SMTP_USER:
            server.login(config.SMTP_USER, config.SMTP_PASSWORD)
        server.send_message(msg)
    finally:
        try:
            server.quit()
        except Exception:
            pass


async def send_mail(to: str, subject: str, text: str) -> bool:
    """True when the mail server accepted the message. Never raises."""
    if not config.MAIL_ENABLED:
        return False
    try:
        await asyncio.to_thread(_send_sync, to, subject, text)
        return True
    except Exception as e:  # wrong settings, server down... logged without the message body
        log_event("MAIL", f"Sending to a user failed: {type(e).__name__}: {e}")
        return False
