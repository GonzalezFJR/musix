# Musix

Editor de partituras y tablatura multipista basado en web — una alternativa moderna,
elegante y autoalojable al estilo "Guitar Pro", servible en web pública con login.

> "Guitar Pro" es una marca registrada de Arobas Music. Musix no está afiliado a Arobas
> Music. Musix puede **importar** ficheros que poseas (`.gp3/.gp4/.gp5/.gpx/.gp`, MuseScore
> `.mscz`/`.mscx`, MusicXML) y **exportar** a Guitar Pro (`.gp`) y MuseScore 4 (`.mscz`)
> mediante librerías de código abierto.

## Arquitectura

```
Navegador (React + AlphaTab)  ── render SVG + audio MIDI (SoundFont) en el cliente
        │  REST/JSON (JWT)
FastAPI (Python)              ── auth, usuarios/roles, invitaciones, carpetas, proyectos
        │                        ├─ Metadatos: capa de repositorio  → SQLite (dev) | DynamoDB (prod)
        │                        ├─ Ficheros (.mu6, originales)    → disco (dev) | S3 + caché (prod)
        │                        └─ Experimental (solo admins): render MP3, Audio Lab (worker),
        │                           Score API (sidecar Node + AlphaTab), MIDI→proyecto
Caddy ── reverse proxy (en producción, detrás de nginx + certbot)
```

El trabajo pesado (renderizado de partituras, reproducción de audio, edición) ocurre
**en el navegador** gracias a [AlphaTab](https://github.com/CoderLine/alphaTab). El backend
es principalmente CRUD + autenticación + conversión de formatos, por lo que los requisitos
de servidor son modestos (un VPS de 2 vCPU / 4 GB RAM basta para el MVP).

## Stack

- **Frontend:** React 18 + TypeScript + Vite + TailwindCSS + AlphaTab + React Router
- **Backend:** Python 3.12 + FastAPI + Pydantic + PyGuitarPro + Argon2; sidecar Node
  [`apps/score-engine`](apps/score-engine) (AlphaTab) para la Score API.
- **Metadatos:** capa de repositorio (`app/db/`) — SQLite (desarrollo) y DynamoDB
  single-table (producción).
- **Ficheros:** capa de almacenamiento (`app/storage/`) — disco (dev) o S3 con caché local
  (prod). Los proyectos guardan su score como `.mu6`; la BD solo lleva metadatos ligeros.
- **Infra:** Docker Compose + Caddy. Despliegue de producción: ver [AGENTS.md](AGENTS.md).
- **Calidad:** `pytest` en `apps/api/tests` + CI en GitHub Actions
  ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Funcionalidades de plataforma

- **Dashboard con carpetas:** directorios/subdirectorios por usuario; arrastra proyectos a
  carpetas (drag & drop). Botón "Nuevo proyecto" en la barra superior.
- **Acceso por invitación:** el registro público está cerrado. Un admin invita por email
  desde `/adminpanel`; el invitado crea su cuenta con contraseña o con Google.
- **Roles:** `admin` (todo + funciones experimentales de backend), `standard` (por defecto:
  todo lo que corre en el navegador + guardar proyectos) y `pro` (reservado). Los
  **superadmins** (`SUPERADMIN_EMAILS`) son los únicos que nombran admins. Admin inicial vía
  `ADMIN_USERNAME`/`ADMIN_PASSWORD`.
- **Editor sin cuenta** (`/editor`): abre, edita, reproduce y exporta enteramente en el
  navegador; el borrador se guarda en IndexedDB y nada llega al servidor.
- **Servidor MCP** (experimental, solo admins): un cliente de IA (Claude, ChatGPT,
  Claude Code…) lee y edita tus proyectos y partituras. Se conecta por OAuth con la URL
  `https://mu6.es/mcp`, o con un token personal creado en **Ajustes**. Ver
  [docs/MCP.md](docs/MCP.md).
- **Historial y papelera:** cada guardado deja una versión que se restaura desde el
  editor (*Historial de versiones*), y los proyectos borrados se recuperan durante 30 días.
  Si la partitura cambia fuera del editor abierto (otra pestaña, un asistente), avisa.
- **Temas:** claro / normal / oscuro (el oscuro lleva también la partitura a fondo oscuro);
  se elige en **Ajustes** y se guarda en el perfil.
- **/docs:** resumen técnico del proyecto, accesible solo para administradores autenticados.
- **Landing + login:** en dev con `AUTH_DISABLED=true` se entra directo como admin.

## Variables de entorno

Ver [`.env.example`](.env.example). Las principales:

| Variable | Por defecto | Para qué |
|---|---|---|
| `DB_BACKEND` | `dynamodb` | `dynamodb` (producción) o `sqlite` (desarrollo, un fichero). |
| `SQLITE_PATH` | `/data/musix.db` | Fichero de la BD cuando `DB_BACKEND=sqlite`. |
| `DYNAMODB_TABLE` / `AWS_REGION` / `AWS_ACCESS_KEY` / `AWS_SECRET_KEY` | — | DynamoDB single-table. |
| `DYNAMODB_ENDPOINT_URL` | — | Solo para DynamoDB Local; vacío en AWS real. |
| `S3_BUCKET_NAME` | — | Bucket de ficheros. Vacío = disco local (`FILES_DIR`). |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | — | Crea/asegura un usuario admin al arrancar. |
| `ALLOW_REGISTRATION` | `false` | Registro público. Cerrado: alta solo por invitación. |
| `SUPERADMIN_EMAILS` | — | Emails (coma-separados) de los superadmins. |
| `EXPERIMENTAL_ROLES` | `admin` | Roles con acceso a las funciones de backend experimentales. |
| `CLIENT_IP_HEADER` | — | Cabecera con la IP real tras un proxy de confianza (`X-Real-IP` en prod). |
| `AUTH_DISABLED` | `false` | Solo desarrollo: sin login, toda petición entra como admin. |
| `PUBLIC_BASE_URL` / `ALLOWED_ORIGINS` | localhost | URL pública (enlaces de email, OAuth) y CORS. |

## Arranque rápido (Ubuntu)

```bash
./setup.sh           # instala Docker si falta, genera .env con secretos, y levanta todo
```

Luego abre `http://localhost`. Para producción con HTTPS, pon tu dominio en `SITE_ADDRESS`
(ej. `musix.midominio.com`) y un email en `ACME_EMAIL` dentro de `.env`, y vuelve a
ejecutar `./setup.sh` — Caddy obtiene el certificado Let's Encrypt automáticamente.

### Despliegue LOCAL (SQLite + disco, sin AWS, sin login)

Para correr todo en local sin DynamoDB ni S3 y sin pantalla de login (se entra
directo como admin), usa el compose de desarrollo:

```bash
docker compose -f docker-compose.dev.yml up --build
# → http://localhost  (entra directo como admin, sin login)
```

Esto levanta `api` + `web` + `caddy` con:

- **Metadatos en SQLite** (`DB_BACKEND=sqlite`) — un fichero en el volumen `dev-data`.
- **Ficheros en disco local** (`S3_BUCKET_NAME` vacío) — mismo volumen.
- **Sin autenticación** (`AUTH_DISABLED=true`, `ALLOW_REGISTRATION=false`): toda
  petición entra como el usuario admin `admin@local`.

⚠️ No hay autenticación: **no usar esta configuración en producción.** El despliegue
de producción es `docker-compose.prod.yml` (DynamoDB + S3 + login), descrito en
[AGENTS.md](AGENTS.md). `docker-compose.yml` es una variante autoalojada con DynamoDB Local
y HTTPS de Caddy.

### Desarrollo (sin Docker para iterar rápido)

```bash
# Backend (SQLite local + login desactivado)
cd apps/api && python -m venv .venv && source .venv/bin/activate
pip install -e .
DB_BACKEND=sqlite SQLITE_PATH=./musix.db AUTH_DISABLED=true \
  ALLOW_REGISTRATION=false S3_BUCKET_NAME= FILES_DIR=./data/files \
  uvicorn app.main:app --reload

# Frontend
cd apps/web && npm install && npm run dev

# Tests del backend (SQLite + disco temporal; DynamoDB simulado con moto)
cd apps/api && pip install -e ".[dev]" && pytest -q
```

## Estructura

```
musix/
├── apps/
│   ├── api/          # Backend FastAPI
│   │   └── app/
│   │   ├── app/
│   │   │   ├── routers/   # auth, admin, folders, projects, score, audio, render…
│   │   │   ├── access.py  # política de acceso (superadmin, funciones experimentales)
│   │   │   ├── audio/     # Audio Lab: engines + worker de jobs
│   │   │   ├── storage/   # StorageBackend: local + S3 con caché
│   │   │   └── db/        # repositorios: SQLite (dev) + DynamoDB (prod)
│   │   └── tests/         # pytest
│   ├── score-engine/ # Sidecar Node + AlphaTab (Score API)
│   └── web/          # Frontend React
│       └── src/
│           ├── theme/     # ThemeContext (claro/normal/oscuro)
│           └── pages/     # Dashboard, Editor, GuestEditor (/editor), Invite, Admin…
├── docs/             # Roadmap, Score API, Audio Lab, servidor MCP, plan de mejoras
├── docker-compose.prod.yml   # Producción (ver AGENTS.md)
├── docker-compose.dev.yml    # Local: SQLite + disco, sin login
├── docker-compose.yml        # Autoalojado con DynamoDB Local + HTTPS de Caddy
├── Caddyfile         # Reverse proxy + HTTPS
├── setup.sh          # Script maestro (Ubuntu)
└── .env.example
```

## Créditos

Musix usa un **fork de [AlphaTab](https://github.com/CoderLine/alphaTab)** (MPL-2.0) para el
renderizado de partituras, la reproducción MIDI y la base del editor. Agradecemos a Daniel
Kuschny y a los contribuidores de AlphaTab. Nuestras modificaciones se mantienen bajo MPL-2.0
en [`vendor/alphatab`](vendor/alphatab) — ver [docs/FORK.md](docs/FORK.md).

## Notas técnicas

- **Assets autoalojados:** las fuentes musicales (Bravura, SIL OFL) y el SoundFont
  (`sonivox.sf2`) se copian desde `@coderline/alphatab` a `/assets/alphatab/` en build
  (`vite-plugin-static-copy`). Sin dependencias de CDN externo.
- **Carga protegida:** AlphaTab no envía cabeceras de auth, así que el cliente descarga el
  fichero original como `ArrayBuffer` (con el JWT) y lo pasa al visor por bytes.
- **Verificado:** backend probado de extremo a extremo (registro/login/CRUD/gating) sobre
  SQLite; frontend compila y empaqueta los assets correctamente.

## ⚠️ Login desactivado (modo desarrollo)

Con `AUTH_DISABLED=true` (activo en `docker-compose.dev.yml`), la API trata toda
petición como el usuario admin sembrado `ADMIN_USERNAME` (por defecto `admin@local`,
rol `admin`, así `/docs` y `/adminpanel` son accesibles) y el frontend entra directo
sin pantalla de login. El registro queda deshabilitado (`ALLOW_REGISTRATION=false`).
El despliegue de producción (`docker-compose.prod.yml`) deja `AUTH_DISABLED` sin definir,
por lo que el login con JWT funciona con normalidad.

## Estado

Andamiaje inicial **verificado**: proyectos + visor/editor AlphaTab con reproducción,
cursor de compás/beat e interacción por clic. Importación de Guitar Pro, MuseScore
(`.mscz`/`.mscx`), MusicXML y Capella; exportación a Guitar Pro (`.gp`), MuseScore 4
(`.mscz`), MIDI, PDF y al formato propio Musix (`.mu6`). Login implementado pero
desactivado en dev.
