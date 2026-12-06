# Musix — guía de despliegue y operación

Este documento explica cómo se despliega Musix en producción. Lo leen tanto
personas como agentes (Claude Code, etc.); manténlo actualizado.

## Arquitectura de producción

```
Navegador ──HTTPS──> EC2 (nginx + certbot)  ──tailscale──>  minibox (docker)  ──>  AWS
                     mu6.es / www.mu6.es       100.105.44.45:8088              DynamoDB + S3
```

- **EC2 `EC2NAUX`** (`ssh EC2NAUX`, IP pública 32.193.246.214): edge. nginx termina
  TLS (Let's Encrypt/certbot) y hace `proxy_pass` a minibox por tailscale. Config del
  sitio: `/etc/nginx/sites-available/mu6` (→ `sites-enabled/mu6`). Cert en
  `/etc/letsencrypt/live/mu6.es/`. Renovación automática por certbot.
- **minibox** (`ssh minibox`, tailscale 100.105.44.45): corre el stack docker de Musix
  (y otras webs, cada una en su puerto). Musix expone **:8088** (Caddy interno → web + /api).
  Servicios: `api` (FastAPI + sidecar Node `score-engine`), `audio-worker` (misma imagen,
  ejecuta los jobs del Audio Lab), `web` (nginx con la SPA) y `caddy`.
- **AWS**: DynamoDB single-table `musix_users` (us-east-1, con GSI1 y GSI3) + bucket S3 `mu6`.
- El código vive en `~/musix` en minibox (repo git, `origin` = GitHub).
  Los secretos están en `~/musix/.env` (NO versionado).

## Flujo de despliegue (de ahora en adelante)

1. **En local**: haz los cambios y pruébalos:
   ```bash
   (cd apps/api && pip install -e ".[dev]" && pytest -q)   # backend (SQLite, sin AWS)
   (cd apps/web && npm run build)                           # tsc --noEmit + vite build
   ```
   La CI de GitHub (`.github/workflows/ci.yml`) repite esto y además construye la imagen
   Docker del backend en cada push a `main`/`dev`. No despliegues con la CI en rojo.
2. **Commit + push** a `main`:
   ```bash
   git add -A && git commit -m "..." && git push origin main
   ```
3. **Conéctate a minibox y actualiza**:
   ```bash
   ssh minibox
   cd ~/musix
   git pull --ff-only
   ```
4. **Re-deploy** (reconstruye solo lo que cambió):
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
   O usa el helper: `./scripts/deploy.sh` (hace pull + build + up + health-check).
   **Ojo con Caddy:** monta `Caddyfile.prod` como fichero y `up -d` no lo recrea, así que
   si el pull cambió ese fichero sigue con la config vieja. `deploy.sh` lo detecta y lo
   reinicia; a mano: `docker compose -f docker-compose.prod.yml restart caddy`.
5. **Verifica** (ver "Smoke tests").

> Atajo: los pasos 3–5 están en `scripts/deploy.sh`. Desde minibox:
> `cd ~/musix && ./scripts/deploy.sh`.

**Vuelta atrás:** antes de construir, `deploy.sh` etiqueta las imágenes en marcha como
`musix-api:previous` y `musix-web:previous`. Si lo nuevo falla:
`cd ~/musix && ./scripts/deploy.sh --rollback` (un minuto, sin construir ni tocar la red).
No deshace el `git pull`: revierte después el commit en `main` para que el siguiente
despliegue no vuelva a traer el fallo.

**Vigilancia:** `.github/workflows/uptime.yml` comprueba cada 15 minutos la web, la API y
el MCP y falla si algo no responde o si `/api/health` dice `degraded` (queda poco disco en
minibox). GitHub avisa por email de las ejecuciones fallidas a quien editó el workflow
por última vez.

## Smoke tests post-deploy

Desde minibox (local al stack):
```bash
curl -s http://localhost:8088/api/health           # {"status":"ok"}
curl -s http://localhost:8088/api/public-config     # claves públicas; registration_enabled=false
docker compose -f docker-compose.prod.yml ps        # api (healthy), audio-worker, web, caddy
# Sidecar AlphaTab dentro de la imagen (Score API / MIDI→proyecto):
docker compose -f docker-compose.prod.yml exec api python -c \
  "from app.services import score_engine as se; print(se.available())"   # True
```
Desde fuera (edge real):
```bash
curl -s https://mu6.es/api/health
# Servidor MCP: sin token debe responder 401 con cabecera WWW-Authenticate
curl -si -X POST https://mu6.es/mcp -H 'Content-Type: application/json' -d '{}' | head -8
# OAuth: issuer exactamente "https://mu6.es" (sin barra final)
curl -s https://mu6.es/.well-known/oauth-authorization-server | head -c 300
```
Login admin (sin exponer credenciales):
```bash
U=$(grep ^ADMIN_USERNAME= .env|cut -d= -f2-); P=$(grep ^ADMIN_PASSWORD= .env|cut -d= -f2-)
curl -s https://mu6.es/api/auth/login --data-urlencode "username=$U" --data-urlencode "password=$P"
```
Logs: `docker compose -f docker-compose.prod.yml logs -f api`

## Acceso y roles

- **Registro público cerrado** (`ALLOW_REGISTRATION=false`, forzado en
  `docker-compose.prod.yml`). Las cuentas se crean **por invitación** desde
  `/adminpanel` → *Invitaciones*: se envía un enlace por email (y se muestra una vez en
  pantalla por si el correo no llega). El invitado elige contraseña o entra con Google
  con ese mismo email.
- **Superadmin**: emails de `SUPERADMIN_EMAILS` en `.env` (y el `ADMIN_USERNAME`
  sembrado). Siempre es admin, no se puede degradar ni borrar y es el único que nombra,
  degrada o invita admins. Puede entrar con Google sin invitación (la cuenta se crea).
- **Roles**: `admin`, `standard` (por defecto), `pro` (reservado; hoy = `standard`). Los
  roles antiguos `free`/`invited` se leen como `standard`.
- **Ligero y pesado** (decidido el 6 dic 2026; tabla completa en la sección 2 de
  `docs/PLAN-MEJORAS-Y-MCP.md`):
  - **Ligero, para todas las cuentas**: lo que corre en el navegador, guardar proyectos y
    carpetas, y lo que en el servidor solo manipula partituras con el sidecar: Score API,
    MIDI→proyecto y el MCP sin audio. La Score API y MIDI→proyecto tienen un límite de 60
    llamadas por minuto y usuario. Quien entra sin cuenta en `/editor` (`/try` redirige ahí) solo usa el navegador.
  - **Pesado, solo `EXPERIMENTAL_ROLES`** (por defecto `admin`): todo lo que procesa audio
    en el servidor (render MP3, instrumentos SFZ, Audio Lab y el permiso MCP `audio:run`).
    Trabajos de audio por usuario: `AUDIO_JOBS_ACTIVE` (3) a la vez y `AUDIO_JOBS_PER_DAY`
    (30) al día.
- **Servidor MCP** (`https://mu6.es/mcp`, ver `docs/MCP.md`): clientes de IA que leen y
  editan los proyectos del usuario (escribir exige el permiso `projects:write` y el `etag`
  leído; cada escritura deja versión en el historial). Entran por **OAuth** (Musix es su propio servidor de
  autorización; el consentimiento está en `/oauth/authorize`) o con un **token personal**
  creado en *Ajustes → Conexión MCP*. `PUBLIC_BASE_URL` es el `issuer` de OAuth: si
  cambia, los clientes conectados tendrán que reconectarse.
  Los ficheros entran y salen por enlaces firmados de una hora (página pública
  `/upload/<token>` y `/api/uploads/…`, `/api/downloads/…`); el audio y el render los
  ejecuta el `audio-worker`.
  Solo `MCP_ROLES` (por defecto todos; sin `audio:run` no se ven las herramientas de
  audio); `MCP_ENABLED=false` lo apaga. Lo sirve el
  propio contenedor `api`; Caddy le enruta `/mcp` y `/.well-known/oauth-*`. El nginx de
  la EC2 debe dejar pasar esas rutas a minibox igual que `/api`.
- **Visor en el chat** (`show_score`, MCP Apps): el iframe del cliente carga
  `/embed/alphaTab.min.js`, `/assets/alphatab/…` y la partitura (`/api/downloads/…`) con
  CORS abierto (nginx de la web y la API). Si cambia `PUBLIC_BASE_URL`, cambia también el
  origen que declara el recurso.
- **Límite de subida en la EC2**: 25 MB para todo el sitio, salvo `POST /api/audio/jobs`
  (Audio Lab, 105 MB), con su propio `location` en `/etc/nginx/sites-available/mu6`.
- **Sesiones web revocables**: cada JWT lleva la `session_version` del usuario. Cambiar la
  contraseña o el rol, o "cerrar sesión en los demás dispositivos", las invalida.
- **Auditoría**: las acciones de admin y de seguridad se ven en `/adminpanel` → *Auditoría*.
- **Historial y papelera**: cada guardado de partitura (editor, MCP, Score API) deja una
  versión comprimida en `users/{uid}/projects/{pid}/versions/` (50 por proyecto); se
  restauran desde el editor. Borrar un proyecto lo manda a la papelera `TRASH_DAYS` (30)
  días. Los `.mu6` se guardan con gzip; los antiguos sin comprimir se siguen leyendo.
- La regla vive en `apps/api/app/access.py` + `deps.py` (`ExperimentalUser`,
  `SuperAdminUser`, `McpUser`). El frontend solo oculta lo vetado; quien manda es el
  backend (403).

## Notas importantes

### `vendor/` no está en el repo
El fork de AlphaTab (`vendor/`) **solo vive en local**. La web consume el artefacto
ya construido `apps/web/alphatab-fork.tgz` (ese sí versionado). Si tocas el fork:
1. Edita `vendor/alphatab/...` en local.
2. Reconstruye: `./scripts/build-alphatab-fork.sh` (regenera `apps/web/alphatab-fork.tgz`).
3. Commitea el `.tgz` y despliega normal.

### Red minibox ↔ GitHub
minibox sale por WiFi y la **descarga grande desde GitHub por HTTPS es lenta/inestable**
(un `git clone` completo puede fallar con "EOF temprano"). Por eso:
- El repo en minibox se **bootstrapeó por LAN** (rsync de un clon shallow), con `origin`
  apuntando a GitHub. Los `git pull` incrementales (deltas de KB) funcionan bien.
- Si un commit incluye un fichero **grande** (p. ej. regenerar `alphatab-fork.tgz`, ~4.5 MB),
  el `git pull` puede ir lento o atascarse. En ese caso, súbelo por LAN:
  ```bash
  # desde local
  rsync -az apps/web/alphatab-fork.tgz minibox:musix/apps/web/alphatab-fork.tgz
  ```
  y luego en minibox `git pull` (ya sin ese fichero pendiente) + rebuild.
- Re-bootstrap completo (si hiciera falta rehacer el repo), desde local:
  ```bash
  git clone --depth 1 "file://$PWD" /tmp/musix-shallow
  git -C /tmp/musix-shallow remote set-url origin https://github.com/GonzalezFJR/musix.git
  git -C /tmp/musix-shallow branch --set-upstream-to=origin/main main
  rsync -az --delete --exclude='.env' /tmp/musix-shallow/ minibox:musix/
  ```

### Secretos (`.env` en minibox)
- No se versiona. Vive en `~/musix/.env`.
- **Sin comillas envolventes** en los valores: `docker --env-file` las pasa literales
  (a diferencia de la interpolación de `${VAR}` de compose). P. ej. `S3_BUCKET_NAME=mu6`,
  no `S3_BUCKET_NAME="mu6"`.
- Variables propias de producción ya fijadas: `PUBLIC_BASE_URL=https://mu6.es`,
  `ALLOWED_ORIGINS=https://mu6.es,https://www.mu6.es`. `DYNAMODB_ENDPOINT_URL` lo fuerza a
  vacío `docker-compose.prod.yml` (usa AWS real), que también fija
  `ALLOW_REGISTRATION=false` y `CLIENT_IP_HEADER=X-Real-IP`.
- **`SUPERADMIN_EMAILS=<email>`** debe estar en `.env` (no se versiona el email). Sin
  ella, el único superadmin es el `ADMIN_USERNAME` sembrado.

### Imagen del backend
- Un solo `apps/api/Dockerfile` para dev y prod, con **contexto = raíz del repo** (necesita
  `apps/score-engine` y `apps/web/alphatab-fork.tgz`). Targets: `prod` (con sfizz, el de
  producción) y `dev` (sin sfizz, build rápido; lo usa `docker-compose.dev.yml` y la CI).
- El **primer build tras este cambio tarda** (compila sfizz e instala librosa; ~1,4 GB de
  imagen). Los siguientes reutilizan capas: un cambio en `apps/api/app` solo rehace la
  última.
- **Sin root**: `api` y `audio-worker` corren como el usuario `musix` (uid 10001). El
  entrypoint (`apps/api/docker-entrypoint.sh`) arranca como root solo para pasar `/data`
  y `/soundbanks` a ese usuario si hace falta, y suelta root con `setpriv`. Para entrar
  como root a depurar: `docker compose -f docker-compose.prod.yml exec -u root api sh`.
- El render MP3 (web y MCP) y todo el Audio Lab corren solo en el `audio-worker`; la API
  únicamente encola. La web pide el render en `POST /api/render/jobs`.
- Engines de audio por build-arg (en `.env` o en el entorno al construir):
  `INSTALL_AUDIO_ANALYSIS` (por defecto `true`: librosa, essentia, yt-dlp),
  `INSTALL_TRANSCRIPTION` (en producción `true`: Basic Pitch con ONNX, ~60 MB) e
  `INSTALL_SEPARATION` (por defecto `false`: demucs arrastra torch, varios GB).

### AWS
- Tabla y bucket ya existen. Para (re)crear o validar conectividad e índices:
  ```bash
  docker run --rm --env-file .env -v ~/musix/scripts:/s:ro python:3.12-slim \
    sh -c "pip install -q boto3 && python /s/init-aws-resources.py"
  ```
  El script es idempotente: crea tabla (pk/sk + GSI1 + GSI3 + TTL) y bucket si faltan.
- **Soundbanks**: el bucket debe tener `soundbanks/` para que el render MP3 tenga
  instrumentos. Subida inicial: `scripts/push-soundbanks-s3.sh`. Se sincronizan a local
  al arrancar el contenedor.

### nginx + certbot en la EC2 (referencia)
El sitio se creó copiando el patrón de las otras webs. Para un dominio nuevo:
```bash
# en EC2NAUX: config con proxy_pass http://100.105.44.45:<PUERTO>; luego:
sudo certbot --nginx -d <dominio> -d www.<dominio> --non-interactive --agree-tos --redirect
```
