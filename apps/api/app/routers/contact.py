from html import escape

from fastapi import APIRouter, HTTPException, Request, status

from ..config import get_settings
from ..deps import Repos, client_ip
from ..models import ContactMessage
from ..schemas import ContactRequest
from ..services.captcha import verify_turnstile
from ..services.email import send_mail

router = APIRouter(prefix="/api/contact", tags=["contact"])
settings = get_settings()


@router.post("", status_code=status.HTTP_201_CREATED)
def submit_contact(data: ContactRequest, request: Request, repos: Repos) -> dict:
    if not verify_turnstile(data.captcha_token, client_ip(request)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Captcha no válido")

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
