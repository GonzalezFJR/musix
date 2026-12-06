from html import escape

from fastapi import APIRouter, HTTPException, Request, status

from ..config import get_settings
from ..deps import Repos, client_ip
from ..models import ContactMessage
from ..schemas import ContactRequest
from ..services.captcha import verify_turnstile
from ..services.email import send_mail
from ..services.ratelimit import RateLimiter

router = APIRouter(prefix="/api/contact", tags=["contact"])
settings = get_settings()
# Además del captcha: tope de mensajes por IP (cada uno manda un correo).
contact_limiter = RateLimiter(5, 3600)


@router.post("", status_code=status.HTTP_201_CREATED)
def submit_contact(data: ContactRequest, request: Request, repos: Repos) -> dict:
    ip = client_ip(request)
    if not verify_turnstile(data.captcha_token, ip):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Captcha no válido")
    if ip and not contact_limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Demasiados mensajes. Prueba más tarde.")

    message = repos.contacts.create(
        ContactMessage(
            name=data.name.strip(),
            email=data.email,
            subject=data.subject.strip(),
            body=data.message.strip(),
        )
    )

    if settings.mail_to:
        send_mail(
            settings.mail_to,
            f"[Contacto Musix] {message.subject or '(sin asunto)'}",
            # El contenido lo escribe un visitante anónimo: se escapa antes de
            # incrustarlo en el HTML del correo.
            f"<p><b>De:</b> {escape(message.name)} &lt;{escape(message.email)}&gt;</p>"
            f"<p><b>Asunto:</b> {escape(message.subject)}</p>"
            f"<hr><p>{escape(message.body).replace(chr(10), '<br>')}</p>",
            reply_to=message.email,
        )
    return {"ok": True}
