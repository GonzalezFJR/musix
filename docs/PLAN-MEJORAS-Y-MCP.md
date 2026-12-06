# Musix — plan de mejoras y servidor MCP

Estado del sistema, problemas encontrados, mejoras pendientes y plan para exponer Musix
como servidor MCP. Complementa a [ROADMAP-DEV.md](ROADMAP-DEV.md) (funcionalidad de
producto) y a [AGENTS.md](../AGENTS.md) (despliegue).

- **Fecha del análisis:** 5 de diciembre de 2026.
- **Cómo leerlo:** la sección 2 es lo ya decidido, la 3 lo ya hecho, la 4 el inventario
  completo de problemas con su estado, y la 6 el plan del MCP por fases.
- **Mantenimiento:** al cerrar un punto, cambia su estado en la tabla de la sección 4 y
  marca la casilla de su fase. No dupliques aquí lo que ya cuenta el código.

---

## 1. Estado del sistema (5 dic 2026)

| Qué | Estado |
|---|---|
| Producción (`https://mu6.es`) | En pie. Corre `main` = `2b2f753` (17 jun 2026). |
| Rama `dev` | Por delante de `main`: Score API, Audio Lab, MIDI→proyecto, la Fase 0 de este plan y las fases M1 y M2 del MCP (6 dic), **sin desplegar**. |
| Registro en producción | **Abierto** hasta que se despliegue la Fase 0 (ver 3.3). |
| Tests / CI | Creados en la Fase 0 (antes no había). |
| minibox | No verificado: desde la máquina de desarrollo no hay conexión ni por `minibox.local` (no resuelve) ni por la IP de tailscale (agota el tiempo). Contenedores, disco y `.env` de producción no se han podido inspeccionar. |

Lo que `dev` añade respecto a producción, y que producción aún no tiene: Score API
(`/api/score/*`), Audio Lab (`/api/audio/*` + worker), conversión MIDI→proyecto, y todo lo
descrito en la sección 3.

---

## 2. Política de acceso (decidida el 5 dic 2026)

1. **Registro público cerrado.** Solo existen el superadmin y las cuentas creadas por
   invitación de un admin.
2. **Superadmin** = el propietario del proyecto. Su email va en `SUPERADMIN_EMAILS` (en el
   `.env` de minibox; no se versiona). Es el único que nombra, degrada, invita o borra
   administradores, y no se le puede degradar ni borrar.
3. **Rol por defecto: `standard`.** Es el que recibe quien acepta una invitación.
4. **Usuarios sin cuenta: solo lo que corre en el navegador**, con borrador local en `/editor` (antes `/try`).
5. **`standard`: todo lo ligero, también por MCP** (decidido el 6 dic 2026). Ligero es lo
   que se hace en el navegador o, en el servidor, solo manipula partituras: el sidecar
   AlphaTab tarda milisegundos y no toca audio. **Nada de audio en el servidor**: ni MP3,
   ni instrumentos SFZ, ni Audio Lab. Eso sigue siendo experimental y solo para admins
   (`EXPERIMENTAL_ROLES`), porque minibox es CPU y un render o una transcripción ocupan
   segundos o minutos de procesador.

**Lo que puede hacer `standard`** (plataforma y MCP):

| Ligero (`standard` y `admin`) | Dónde corre |
|---|---|
| Abrir, ver, editar y reproducir partituras (síntesis con el SoundFont de AlphaTab), metrónomo, bucles, velocidad | navegador |
| Exportar PDF, GP, MuseScore, MIDI, MusicXML y `.mu6` desde el editor | navegador |
| Guardar proyectos y carpetas, historial de versiones y papelera | almacenamiento |
| Importar partituras (GP, MusicXML, MuseScore, MIDI, alphaTex) y MIDI→proyecto | navegador / sidecar |
| Score API (leer y aplicar operaciones a una partitura) | sidecar |
| **MCP**: listar, leer, crear, editar, mover y borrar proyectos y carpetas; historial y restaurar versiones; subir partituras por enlace, importarlas de una URL y exportarlas (GP, MuseScore, MIDI, alphaTex, `.mu6`) | sidecar |
| **MCP**: visor de la partitura dentro del chat, que reproduce en el navegador | navegador del usuario |

| Pesado (solo `admin`, experimental) | Por qué |
|---|---|
| Render MP3 e instrumentos SFZ (web y MCP `render_audio`) | FluidSynth/sfizz + ffmpeg, segundos de CPU por pista |
| Audio Lab: análisis, transcripción, separación, audio de YouTube (web y MCP `audio:run`) | librosa, Basic Pitch, demucs: de segundos a minutos |
| Subir audio por enlace del MCP | solo sirve para lo anterior |

Topes para `standard` por MCP: los mismos que hoy (60 llamadas por minuto, subidas de
partitura de 20 MB, descargas de URL de 25 MB, enlaces de una hora).

| | Sin cuenta (`/editor`) | `standard` | `admin` |
|---|---|---|---|
| Lo ligero de la tabla de arriba, en la web | sí (sin guardar en la nube) | sí | sí |
| Servidor MCP (lectura, escritura, ficheros de partitura, visor) | no | sí | sí |
| Render MP3, SFZ, Audio Lab, permiso MCP `audio:run` | no | no | sí |
| Panel de admin, invitar usuarios `standard` | no | no | sí |
| Nombrar/invitar/degradar/borrar admins | no | no | solo superadmin |

El rol `pro` sigue declarado pero reservado: hoy tiene los mismos permisos que `standard`.
Abrir lo pesado a más gente es cambiar `EXPERIMENTAL_ROLES` (configuración), no código.

---|---|---|---|
| Abrir, editar, reproducir, exportar PDF/GP/MuseScore/MIDI/`.mu6` (navegador) | sí | sí | sí |
| Guardar | borrador local (IndexedDB) | proyectos y carpetas en la nube | ídem |
| Render MP3, instrumentos SFZ | no | no | sí |
| Audio Lab (análisis, separación, transcripción) | no | no | sí |
| Score API, MIDI→proyecto | no | no | sí |
| Panel de admin, invitar usuarios `standard` | no | no | sí |
| Nombrar/invitar/degradar/borrar admins | no | no | solo superadmin |

El rol `pro` sigue declarado pero reservado: hoy tiene los mismos permisos que `standard`.
Abrir una función experimental a más gente es cambiar `EXPERIMENTAL_ROLES` (configuración),
no código.

---

## 3. Fase 0 — hecha y desplegada (6 dic 2026)

### 3.1 Qué se ha hecho

**Acceso**
- [x] Registro cerrado por defecto (`ALLOW_REGISTRATION=false`; forzado en
      `docker-compose.prod.yml`).
- [x] Invitaciones: modelo, repositorio (SQLite y DynamoDB), endpoints de admin
      (`/api/admin/invitations`), alta del invitado (`/api/auth/invitation`,
      `/api/auth/invitation/accept`), sección en el panel de admin y página `/invite`.
      Una invitación por email, de un solo uso, caduca a los 14 días; en BD se guarda el
      hash del token.
- [x] Superadmin (`SUPERADMIN_EMAILS` + el `ADMIN_USERNAME` sembrado) con las reglas de 2.2.
- [x] Roles `admin | standard | pro`; los antiguos `free`/`invited` se leen como
      `standard` (también en los contadores de estadísticas).
- [x] Funciones de backend tras `ExperimentalUser` (403 para el resto): `/api/render/*`,
      `/api/instruments`, `/api/audio/*`, `/api/score/*`, `/api/projects/from-midi`.
- [x] Editor sin cuenta en `/editor` (antes `/try`) (borrador en IndexedDB; cero llamadas al backend).
- [x] Frontend: se oculta lo vetado (Audio Lab, MP3/SFZ), landing y login sin "crear
      cuenta", errores legibles del login con Google.

**Despliegue**
- [x] Un solo `apps/api/Dockerfile` (targets `prod` y `dev`). Sustituye a los dos que
      divergían; el paso que rompía el build (lista manual de subpaquetes) desaparece.
- [x] La imagen de producción incluye Node y el sidecar `score-engine`.
- [x] Servicio `audio-worker` en `docker-compose.prod.yml`; engines de análisis en la imagen.
- [x] `.dockerignore` en la raíz (el contexto de build pasa a ser la raíz del repo).
- [x] IP real del visitante (`CLIENT_IP_HEADER=X-Real-IP`) para Turnstile y el freno de login.

**Correcciones**
- [x] Guardado del editor con ETag (`expected_etag` → 409) y sin reenviar la partitura
      en la respuesta. El editor avisa del conflicto y deja elegir.
- [x] Login con contraseña en cuenta solo-Google: 401 en vez de 500.
- [x] Google: se exige `email_verified`; no se crean cuentas sin invitación.
- [x] Freno de fuerza bruta en el login (8 fallos / 15 min por email e IP).
- [x] Contraseña mínima de 8 caracteres al crearla (registro, invitación, reseteo).
- [x] Tokens con tipo (`typ`): un `state` de OAuth ya no vale como sesión.
- [x] Audio Lab: la ingesta por URL solo admite enlaces https de YouTube (SSRF).
- [x] Listados de DynamoDB paginados (proyectos, carpetas, borrado de usuario).
- [x] Correo del formulario de contacto con el contenido escapado.

**Calidad**
- [x] 25 tests (`apps/api/tests`): acceso, invitaciones, superadmin, Google, ETag,
      aislamiento entre usuarios, migración SQLite y adaptador DynamoDB (con `moto`).
- [x] CI en GitHub Actions: tests del backend + selftest del sidecar, build de la web y
      build de la imagen Docker.
- [x] Carga diferida de rutas: la primera descarga pasa de ~1,7 MB a ~180 kB de JS
      (AlphaTab solo se baja al abrir el editor).
- [x] README, AGENTS.md y `.env.example` puestos al día.

### 3.2 Cómo se ha verificado

- `pytest` → 25 en verde. `tsc --noEmit` y `vite build` → sin errores.
- Imagen `prod` construida en local (1,43 GB): `sfizz_render`, FluidSynth, ffmpeg y Node
  presentes; sidecar disponible; engines `probe`, `librosa` y `essentia` disponibles.
- Recorrido en navegador (Chrome sin cabeza) contra API local con login activado, 24
  comprobaciones: editor sin cuenta sin tocar el backend, invitación de extremo a
  extremo, restricciones del usuario `standard`, conflicto de ETag y su resolución.
- **No verificado:** nada contra AWS real (DynamoDB/S3/SES), ni el login con Google real,
  ni el build en minibox. La CI de `dev` salió en verde con la Fase 0 (6 dic 2026).

### 3.3 Para cerrar la Fase 0 (requiere al propietario)

- [x] Commit en `dev`, push y CI en verde (6 dic 2026).
- [ ] Fusionar `dev` → `main` y push.
- [ ] En minibox, añadir al `.env`: `SUPERADMIN_EMAILS=<email del propietario>`.
- [ ] Comprobar disco libre en minibox (`df -h`): la imagen nueva ocupa ~1,4 GB y el
      primer build compila sfizz e instala librosa (varios minutos).
- [ ] `./scripts/deploy.sh` y los smoke tests de AGENTS.md.
- [ ] Entrar con Google como superadmin y comprobar en `/adminpanel` que el rol es admin.
      Si esa cuenta ya existía con contraseña y **no** era admin, su contraseña se
      invalida al promoverla (pudo crearla otra persona cuando el registro no verificaba
      el email): se entra con Google o se restablece por correo.
- [ ] Revisar la lista de usuarios: el registro ha estado abierto seis meses. Borrar las
      cuentas que no se reconozcan y pulsar "recalcular estadísticas"
      (`POST /api/admin/recompute-stats`).
- [ ] Enviar una invitación de prueba y comprobar que el correo llega (SES).

Hasta que esto se despliegue, **el registro de producción sigue abierto**. Atajo si se
quiere cerrar ya sin esperar: poner `ALLOW_REGISTRATION=false` en el `.env` de minibox y
reiniciar `api`; cierra el alta con contraseña, pero el código antiguo sigue creando
cuentas a quien entre con Google.

---

## 4. Problemas y mejoras: inventario

Estado: **hecho** (en `dev`, Fase 0) · **pendiente** · **decidir** (necesita criterio del
propietario). "Fase" indica dónde encaja lo pendiente (M1–M5 = fases del MCP, sección 6.7).

### 4.1 Seguridad y acceso

| # | Problema | Dónde | Estado |
|---|---|---|---|
| S1 | Registro abierto a cualquiera | `routers/auth.py` | hecho |
| S2 | Google creaba cuentas sin control y enlazaba por email sin `email_verified` | `routers/auth.py` | hecho |
| S3 | Login con contraseña en cuenta solo-Google → 500 | `security.py` | hecho |
| S4 | Sin límite de intentos de login | `services/ratelimit.py` | hecho (en memoria; vale para un solo proceso de API) |
| S5 | Sin longitud mínima de contraseña | `schemas.py` | hecho |
| S6 | Endpoints que lanzan Node sin autenticación (`/api/score/ops`, `/health`) y `/api/audio/engines` público | `routers/score.py`, `audio.py` | hecho |
| S7 | `youtube_url` pasaba cualquier URL a yt-dlp (SSRF) | `routers/audio.py` | hecho |
| S8 | IP del cliente = la de Caddy (Turnstile y límites inútiles) | `deps.client_ip` | hecho |
| S9 | Un `state` de OAuth valía como token de sesión | `security.py` | hecho |
| S10 | HTML sin escapar en el correo de contacto | `routers/contact.py` | hecho |
| S11 | Sesión: JWT de 7 días en `localStorage`, sin revocación (ni al cambiar contraseña ni al degradar un rol) | `security.py`, `lib/api.ts` | **hecho** (M2): `session_version` por usuario dentro del JWT. Se invalidan todas al restablecer la contraseña, al cambiar el rol, desde Ajustes ("cerrar sesión en los demás dispositivos") o desde el panel de admin. El JWT sigue en `localStorage` y dura 7 días |
| S12 | Tokens de reseteo de contraseña guardados en claro (son la clave del item) | `db/*` | **hecho** (M4): se guarda el sha256; el enlace sigue igual |
| S13 | `forgot-password` y contacto solo tienen captcha, sin límite por IP/email | `routers/auth.py`, `contact.py` | **hecho**: 3 por email y 10 por IP a la hora; contacto, 5 por IP a la hora |
| S14 | El `state` de Google no está ligado al navegador (sin cookie/nonce): CSRF de login posible | `routers/auth.py` | **hecho**: nonce en cookie `HttpOnly`/`SameSite=Lax` cuyo hash va en el `state` |
| S15 | Subidas leídas enteras en memoria y sin límite propio (`/projects/{id}/file`, MIDI); hoy solo las acota el edge (25 MB) | `routers/projects.py` | **hecho**: tope global de 110 MB por petición (middleware) y lectura por trozos con tope propio en cada subida |
| S16 | Los contenedores corren como root | `apps/api/Dockerfile` | **hecho** (api y worker): usuario `musix` (uid 10001); el entrypoint pasa los volúmenes existentes a ese usuario y suelta root con `setpriv`. La web (nginx) sigue igual |
| S17 | No hay registro de auditoría de acciones de admin (cambios de rol, borrados, invitaciones) | `app/audit.py` | **hecho** (M2): roles, borrados, invitaciones, cierres de sesión, tokens y conexiones OAuth; se ve en el panel de admin y se guarda un año |
| S18 | Sin borrado de cuenta por el propio usuario ni exportación de sus datos | — | decidir (RGPD si se abre a terceros) |

### 4.2 Integridad de datos

| # | Problema | Dónde | Estado |
|---|---|---|---|
| D1 | El guardado del editor pisaba cualquier cambio hecho por otra vía | `routers/projects.py`, `EditorPage.tsx` | hecho |
| D2 | Listados de DynamoDB truncados en silencio a partir de 1 MB | `db/dynamo.py` | hecho |
| D3 | La comprobación de ETag no es atómica (leer → escribir) | `services/score_store.py` | **hecho** (M3): escritura condicional (`If-Match` en S3; cerrojo en disco local) |
| D4 | El editor guarda cualquier JSON sin validarlo con AlphaTab | `routers/projects.py` | **hecho** (M3): las escrituras del MCP y de la Score API las produce y valida el sidecar; las del editor pasan una comprobación mínima de forma (validarlas con el sidecar costaría un proceso Node por guardado) |
| D5 | Sin historial de versiones: una mala edición (humana o de un LLM) no se puede deshacer tras guardar | S3 | **hecho** (M3): historial en la aplicación, no versionado del bucket (sirve igual en local, guarda quién hizo cada cambio y se poda solo): 50 versiones por proyecto, comprimidas; `list_versions`/`restore_version` y botón *Historial* en el editor |
| D6 | Borrar un proyecto o un usuario es inmediato e irreversible | `routers/projects.py`, `admin.py` | **hecho para proyectos** (M3): papelera de 30 días. Borrar un usuario (solo el admin) sigue siendo inmediato |
| D7 | Copias de seguridad: no se ha podido comprobar si la tabla tiene PITR ni el bucket versionado | AWS | pendiente — verificar en la consola |
| D8 | Contadores (`project_count`, estadísticas) se actualizan fuera de transacción y pueden desviarse | `db/dynamo.py` | pendiente (hay "recalcular"; baja prioridad) |

### 4.3 Despliegue y operación

| # | Problema | Dónde | Estado |
|---|---|---|---|
| O1 | El build de Docker de `dev` fallaba (`app/audio` fuera del stub) | `apps/api/Dockerfile` | hecho |
| O2 | La imagen de producción no traía Node ni el sidecar | `apps/api/Dockerfile` | hecho |
| O3 | Producción sin worker de audio | `docker-compose.prod.yml` | hecho |
| O4 | Sin tests ni CI | `apps/api/tests`, `.github/workflows` | hecho |
| O5 | Dos Dockerfiles que divergían | `apps/api/Dockerfile` | hecho |
| O6 | El borde corta las subidas en 25 MB y la API acepta 100 MB de audio | nginx de la EC2 | **hecho**: `location = /api/audio/jobs` con 105 MB; el resto del sitio sigue en 25 MB (copia de la config anterior en `/etc/nginx/mu6.bak-*`) |
| O7 | `POST /api/audio/jobs/{id}/run` ejecuta el engine dentro del proceso de la API | `routers/audio.py` | **hecho**: quitado (y el botón «ejecutar ahora»). Tampoco el render MP3 de la web corre ya en la API: es un trabajo del worker (`POST /api/render/jobs`) |
| O8 | Sin monitorización ni alertas (caída del sitio, disco de minibox, errores 5xx) | `.github/workflows/uptime.yml` | **hecho**: GitHub comprueba web, API y MCP cada 15 min y avisa por email si falla; `/api/health` dice `degraded` con menos de 2 GB o del 5 % de disco. Sin alertas de 5xx todavía |
| O9 | El despliegue construye en minibox (lento por WiFi) y no hay vuelta atrás rápida | `scripts/deploy.sh` | **hecho**: las imágenes en marcha se etiquetan `:previous` antes de construir y `./scripts/deploy.sh --rollback` vuelve a ellas en un minuto; se limpian las capas huérfanas tras cada despliegue. El build sigue siendo en minibox |
| O10 | Sin conexión a minibox desde la máquina de desarrollo (ni `minibox.local` ni la IP de tailscale) | red / tailscale | pendiente — comprobar que tailscale está activo en ambas máquinas |
| O11 | La imagen de la web usa `npm install` sin lockfile: builds no reproducibles | `apps/web/Dockerfile` | **hecho**: `npm ci`. El lockfile apuntaba al AlphaTab del registro y no al fork: la CI compilaba la web con AlphaTab original. Corregido, y `build-alphatab-fork.sh` actualiza los locks |
| O12 | `aws_region` por defecto `eu-west-1`, producción en `us-east-1` | `config.py` | **hecho**: `us-east-1` por defecto en la API, compose y scripts |
| O13 | El worker sondea la cola cada 2 s aunque no haya nada | `audio/worker.py` | **hecho**: de 2 s a 15 s en reposo |
| O14 | Los eventos de login no guardan la IP en DynamoDB | `db/dynamo.py` | **hecho** (también en el login con Google) |

### 4.4 Eficiencia

| # | Problema | Medida | Estado |
|---|---|---|---|
| E1 | Cada guardado devolvía la partitura entera | — | hecho |
| E2 | Landing y login descargaban el editor completo | ~1,7 MB → 180 kB de JS | hecho |
| E3 | El `.mu6` se sube y se guarda sin comprimir | 694 KB por 64 compases × 1 pista; 9,4 KB con gzip (74×) | **parcial** — M3: se guarda con gzip en S3 y en la caché (las antiguas se siguen leyendo). Falta comprimir la subida desde el navegador (`CompressionStream`): una canción larga multipista se acerca a los 25 MB del borde |
| E4 | Guardado solo manual y siempre completo | — | pendiente — autoguardado con espera; con E3 el coste es despreciable |
| E5 | Cada llamada al sidecar arranca un proceso Node | ~0,22 s de arranque | no hace falta por ahora — medido en M3: escribir 16 compases en una partitura de 11,9 MB tarda 1,7 s, casi todo en procesar la partitura, no en arrancar Node |
| E6 | La IR devuelve la partitura entera en cada lectura y cada mutación | ~250 tokens por compás y pista | **hecho para el MCP** — M1 lee por rangos en alphaTex (20-50 tokens por compás y pista) y M3 escribe devolviendo solo lo afectado. La Score API REST sigue devolviendo la IR entera |
| E7 | El panel de admin hace una consulta de último login por usuario | N+1 | pendiente — guardar `last_login` en el usuario |
| E8 | Audio Lab sondea cada 2 s | — | pendiente — espera creciente |
| E9 | `ScoreViewer.tsx` tiene 4.100 líneas | — | pendiente — partir por paneles al tocar cada zona, no como proyecto aparte |
| E10 | "Recalcular estadísticas" escanea toda la tabla | — | pendiente (aceptable con el volumen actual) |

### 4.5 Documentación

| # | Problema | Estado |
|---|---|---|
| X1 | README desfasado (backend, variables, compose de producción) | hecho |
| X2 | `PLAN.md` (local, no versionado) marca como pendientes fases ya construidas | pendiente — es del propietario |
| X3 | La vista `/docs` de la app describe la arquitectura antigua (tablas, `STORAGE_BACKEND`) | pendiente — solo se corrigieron los roles |

---

## 5. Planes anteriores que siguen abiertos

De [ROADMAP-DEV.md](ROADMAP-DEV.md):
- Fases 1–6 hechas en `dev`; pasan a producción con la Fase 0.
- **Fase 7 (asistente IA): se sustituye por el MCP** (sección 6). El diseño original
  (un gateway que usa las suscripciones de Claude Code/Codex) tenía encaje dudoso en sus
  términos de uso y obligaba a Musix a pagar o intermediar la inferencia.
- Manifiesto de tools (JSON Schema por operación): se hace en M1/M3, es la misma pieza.
- Engines con GPU y decisión de broker para la cola: sin cambios, diferidos.
- ~~Confirmar una ejecución real de Basic Pitch~~: hecho en M4 (ONNX, en producción).

De `PLAN.md` (local):
- Probar a mano lo marcado como "pendiente de probar por el usuario".
- Metrónomo: seguir los cambios de tempo y de compás.
- Reproducción con D.S. y repeticiones (posible límite del generador MIDI de AlphaTab).
- Editor avanzado en el fork: cursor sobre el pentagrama, crear/borrar compases, tabla de
  herramientas, compases incompletos en rojo.
- Decisión sobre la marca de agua de AlphaTab.

---

## 6. Plan del servidor MCP

### 6.1 Objetivo y enfoque

Que un usuario registrado conecte su propio cliente (Claude, Claude Code, ChatGPT,
VS Code…) a `https://mu6.es/mcp` y pueda leer, crear y editar sus partituras, y lanzar los
trabajos de audio, con los mismos permisos que tiene en la web.

- **Un servidor MCP remoto dentro del proceso FastAPI existente.** Reutiliza repositorios,
  almacenamiento y `score_engine` directamente, sin pasar por HTTP ni duplicar permisos.
- **Musix no hace inferencia.** El modelo lo pone el cliente del usuario; Musix expone
  herramientas. No hay gateway de LLM, ni coste por token, ni claves de terceros.
- **Encaje con la política de acceso (sección 2):** el MCP es una función de backend, así
  que nace experimental y solo para admins. Se abre a `standard` añadiendo roles a la
  configuración, por *scope*: primero lectura, después escritura.

### 6.2 Protocolo y librería

Datos contrastados el 5 dic 2026 contra la documentación pública; **volver a
comprobarlos al implementar**, porque el protocolo se mueve rápido.

- Revisión vigente de la especificación: `2026-07-28`. Sin sesiones de protocolo, con
  Streamable HTTP como único transporte remoto (un endpoint `POST`, respuesta JSON o SSE
  por petición). El registro dinámico de clientes (DCR) queda deprecado en favor de los
  *Client ID Metadata Documents* (CIMD).
- Servidor "de doble era": que responda también al `initialize` de clientes anteriores.
- SDK oficial de Python `mcp` 2.x, usado **solo como servidor de recursos** (valida
  tokens, publica metadatos, despacha tools). Su servidor de autorización embebido está
  desaconsejado y no implementa CIMD: la autorización se escribe como rutas FastAPI.
- Montaje (hecho en M1): la app del SDK cuelga de la app FastAPI en `/mcp` y en la ruta
  de metadatos; el *lifespan* de FastAPI arranca el gestor de sesiones del SDK; modo sin
  estado y respuestas JSON. La comprobación de `Host` del SDK queda desactivada: es una
  defensa para servidores en localhost y aquí toda petición exige un token explícito.

### 6.3 Autenticación y autorización

Musix actúa como su propio servidor de autorización OAuth 2.1. Los usuarios ya existen;
no se añade un proveedor de identidad externo.

| Pieza | Detalle |
|---|---|
| Metadatos del recurso | `/.well-known/oauth-protected-resource/mcp` (RFC 9728). Sin token, `/mcp` responde 401 con `WWW-Authenticate` apuntando ahí |
| Metadatos del servidor | `/.well-known/oauth-authorization-server` (RFC 8414), con `client_id_metadata_document_supported: true` y `"none"` entre los métodos de autenticación del endpoint de token |
| Autorización | `GET /api/oauth/authorize` → pantalla de consentimiento en la SPA. Reutiliza el login actual (contraseña o Google) y muestra qué cliente pide qué permisos |
| Token | `POST /api/oauth/token`: código + PKCE S256; rotación de refresh tokens; `POST /api/oauth/revoke` |
| Clientes | CIMD como vía principal. DCR opcional para clientes antiguos. Validar siempre el `redirect_uri` contra los metadatos del cliente |
| Tokens de acceso | JWT de 1 h con `typ: "mcp"`, `aud: "https://mu6.es/mcp"`, `sub`, `scope` y `client_id`. La web los rechaza y `/mcp` rechaza los de sesión (el campo `typ` ya existe desde la Fase 0) |
| Refresh tokens | Opacos, guardados como hash en DynamoDB con TTL; al rotar se invalida la familia entera si se reutiliza uno viejo |
| Tokens personales | Para Claude Code y scripts: se crean en Ajustes, se muestran una vez, se guardan como hash. Se usan con `Authorization: Bearer …` |
| Revocación | Página "Aplicaciones conectadas" en Ajustes: clientes autorizados, último uso, revocar. El admin puede revocar los de cualquier usuario |

**Scopes** (lo que el usuario concede) cruzados con el **rol** (lo que el usuario puede):

| Scope | Permite | Rol necesario |
|---|---|---|
| `projects:read` | Listar y leer proyectos, carpetas y partituras | cualquiera con acceso al MCP |
| `projects:write` | Crear, editar, mover y borrar | ídem |
| `audio:run` | Trabajos del Audio Lab | `EXPERIMENTAL_ROLES` |
| `render` | Render MP3 en el servidor | `EXPERIMENTAL_ROLES` |

El acceso al propio MCP se controla con una opción nueva (`MCP_ROLES`, por defecto
`admin`). La comprobación se hace en cada llamada con el rol actual del usuario: degradar
a alguien surte efecto de inmediato, aunque su token siga vivo.

Datos nuevos en DynamoDB (misma tabla): concesiones por usuario y cliente, refresh
tokens, tokens personales, códigos de autorización (TTL de minutos).

### 6.4 Catálogo de herramientas

Unas 20, pensadas por resultado y acotadas en tokens. Todas llevan `title` y las
anotaciones `readOnlyHint` / `destructiveHint` (Claude y ChatGPT las exigen), y devuelven
el enlace al editor (`https://mu6.es/projects/{id}`) para que el usuario vea el resultado.

| Grupo | Herramienta | Notas |
|---|---|---|
| Biblioteca | `list_projects`, `get_project` | Paginadas; filtro por carpeta y texto |
| | `create_project`, `update_project`, `move_project` | |
| | `delete_project` | Destructiva: va a la papelera (D6) |
| | `list_folders`, `create_folder` | |
| Lectura | `get_score_overview` | Metadatos, pistas, afinaciones, secciones, nº de compases y **ETag**. Punto de entrada obligado |
| | `read_bars(track, from, to, format)` | Por rangos. `format`: `alphatex` (compacto, por defecto) o `ir` |
| Escritura | `apply_score_ops(ops, expected_etag)` | Las 16 operaciones de la Score API. Devuelve resultados, ETag nuevo y solo los compases afectados |
| | `write_bars(track, from, to, alphatex, expected_etag)` | Reescribe un rango desde notación compacta: mucho más barato para un LLM que encadenar `addNote` |
| Versiones | `list_versions`, `restore_version` | Deshacer lo que haya hecho el modelo (D5) |
| Ficheros | `create_upload_link`, `import_from_url` | Importar GP, MusicXML, MIDI |
| | `export_project(format)` | `mu6`, `midi`, `gp`. Devuelve un enlace firmado de descarga, de vida corta |
| Audio | `list_audio_engines`, `start_audio_job`, `get_audio_job` | Asíncronas: arrancar y consultar |
| | `audio_job_to_project` | Transcripción → proyecto editable |

Además, **recursos** (referencia de operaciones, guía de la notación, catálogo de
instrumentos General MIDI) y **prompts** de ejemplo ("transcribe esta progresión",
"añade una línea de bajo").

Por qué la notación compacta: la IR actual cuesta unos 250 tokens por compás y pista, y
hoy cada mutación la devuelve entera. Una canción de 100 compases y 4 pistas son ~100.000
tokens por lectura; inviable. El fork de AlphaTab (1.8.3) ya trae `AlphaTexImporter`,
`AlphaTexExporter`, `Gp7Exporter` y `MidiFileGenerator`, así que lectura/escritura en
alphaTex y la exportación a MIDI y GP se pueden hacer en el sidecar. **Hay que comprobar
la fidelidad de ida y vuelta de alphaTex** con partituras reales antes de apoyarse en él
para escribir: es el mayor riesgo técnico del plan.

### 6.5 Límites que condicionan el diseño

| Límite | Valor | Consecuencia |
|---|---|---|
| Resultado de una tool en Claude Code | 25.000 tokens por defecto | Lecturas por rangos; nunca la partitura entera |
| Resultado de una tool en Claude.ai | ~150.000 caracteres | Ídem |
| Duración de una llamada en Claude.ai | 240 s | Audio y render como trabajo + consulta |
| Respuesta de los endpoints OAuth | 10 s | Sin trabajo pesado en `/authorize` ni `/token` |
| Ficheros binarios en conectores personalizados | Solo texto e imagen documentados | Exportaciones por enlace firmado |

Por usuario: límite de llamadas por minuto y de escrituras por hora, cuota de trabajos de
audio, y registro de cada llamada (usuario, cliente, tool, duración, resultado) visible
para el admin.

### 6.6 Infraestructura

- **Caddy** (`Caddyfile.prod`): enrutar `/mcp` y `/.well-known/oauth-*` a `api:8000`.
- **nginx de la EC2**: en `/mcp`, `proxy_buffering off`, HTTP/1.1 y tiempo de lectura
  ≥ 300 s (ya está en 86.400 s).
- **uvicorn**: `--proxy-headers` con Caddy como proxy de confianza, para que las URLs de
  los metadatos salgan con `https`.
- **S3**: el historial (D5) lo lleva la aplicación (`versions/` dentro de cada
  proyecto), así que no hace falta versionar el bucket.
- **Concurrencia con el editor**: el ETag protege (Fase 0) y, desde M3, el editor
  comprueba al recuperar el foco (y cada minuto) si la partitura cambió y ofrece recargar.

### 6.7 Fases

Cada fase se despliega y se usa antes de empezar la siguiente.

**M1 — Lectura con token personal** (solo admins) — **hecha y desplegada el 6 dic
2026**. Uso y medidas en [MCP.md](MCP.md).
- [x] Servidor MCP montado en `/mcp` (SDK `mcp` 2.3); rutas en Caddy. El nginx de la EC2
      deja pasar `/mcp` y `/.well-known/oauth-*` sin cambios (`location /`): comprobado
      en producción.
- [x] Tokens personales (`mu6_pat_…`): crear, listar y revocar en Ajustes; hash en BD,
      caducidad opcional, máximo 10 por usuario, revocación inmediata.
- [x] Sidecar: comandos `overview` y `read` (rangos en alphaTex e IR), con recorte
      automático al tope de tamaño.
- [x] Tools: `list_projects`, `get_project`, `list_folders`, `get_score_overview`, `read_bars`.
- [x] Límite de llamadas por usuario y minuto, y registro de llamadas visible en el
      panel de admin.
- Verificado en local con el cliente oficial del SDK: una partitura de 216 compases y 10
  pistas se lee entera en 13 llamadas, con ~4.800 tokens en la respuesta mayor.
- [ ] Pendiente para darla por cerrada: desplegar y repetir la prueba con Claude Code
      contra `https://mu6.es/mcp` (`claude mcp add --transport http musix
      https://mu6.es/mcp --header "Authorization: Bearer …"`).

**M2 — OAuth y aplicaciones conectadas** — **hecha y desplegada el 6 dic 2026**. Detalle en [MCP.md](MCP.md#oauth-cómo-funciona).
- [x] Metadatos (RFC 8414), consentimiento en `/oauth/authorize`, `/token`, `/revoke`,
      CIMD y DCR (Claude Code lo necesita). El `authorize_endpoint` es una página de la
      web, no de la API: así reutiliza el login (contraseña o Google) tal cual.
- [x] Tokens `mcp` con `aud`, `iss` y scopes; refresh opaco con rotación y detección de
      reutilización; `iss` en la respuesta de autorización (RFC 9207).
- [x] "Aplicaciones conectadas" en Ajustes; el admin ve y revoca tokens y conexiones de
      cualquier usuario.
- [x] Sesión web revocable (S11) y auditoría de admin (S17).
- Verificado en local: el cliente oficial del SDK de MCP descubre, se registra, obtiene
  el consentimiento, canjea con PKCE, refresca solo al caducar el token y pierde el
  acceso al desconectarlo; y la pantalla de consentimiento en Chrome (13 comprobaciones).
- [ ] Pendiente para darla por cerrada: desplegar y añadir Musix como conector
      personalizado en Claude.ai y en ChatGPT.

**M3 — Escritura** — **hecha y desplegada el 6 dic 2026**. Detalle en
[MCP.md](MCP.md#escribir).
- [x] `apply_score_ops` con respuesta acotada (resultados, rangos tocados y extracto en
      alphaTex); `write_bars` desde alphaTex con merge a tres bandas.
- [x] Historial de versiones + `list_versions` / `restore_version` + botón en el editor;
      papelera de 30 días (D5, D6).
- [x] ETag obligatorio y atómico con `If-Match` (D3); validación (D4); `.mu6` con gzip (E3).
- [x] Aviso de recarga en el editor.
- [x] `create_project`, `update_project`, `move_project`, `delete_project`, `create_folder`.
- [x] Permiso `projects:write` en OAuth y en los tokens personales (*Permitir que edite*).
- Verificado en local: con el cliente oficial del SDK, 16 compases reescritos en una
  partitura real (216 compases, 10 pistas, 11,9 MB) en 1,7 s, sin tocar las demás pistas,
  y deshechos con `restore_version` (vuelve el mismo `etag`); y en Chrome, el aviso de
  recarga con el editor abierto, el historial y la papelera (14 comprobaciones).
- En producción: guardado condicional con `If-Match` contra S3 real (el etag viejo da
  409), historial, papelera y purga, con un proyecto de prueba ya borrado.
- [ ] Pendiente para darla por cerrada: repetirlo con un cliente real (Claude.ai/ChatGPT).

**M4 — Ficheros y audio** — **hecha y desplegada el 6 dic 2026**. Detalle en
[MCP.md](MCP.md#ficheros).
- [x] Importación (`create_upload_link` con página de subida en `/upload/<token>`,
      `import_from_url` con protección SSRF) y exportación (`export_project`: GP,
      MuseScore, MIDI, alphaTex, mu6) con enlaces firmados de una hora.
- [x] Tools de audio sobre la cola existente (`list_audio_engines`, `start_audio_job`,
      `get_audio_job` con espera, `list_audio_jobs`, `audio_job_to_project`), permiso
      `audio:run` solo para roles experimentales, y cuotas (3 a la vez, 30 al día) también
      en el Audio Lab de la web.
- [x] Render MP3 como trabajo del worker (`render_audio`, `list_render_instruments`). La
      web sigue usando el endpoint síncrono.
- [x] Basic Pitch (transcripción, ONNX, sin TensorFlow) en la imagen de producción.
- Hecho cuando: "transcribe este mp3 y conviértelo en proyecto" funciona de principio a
  fin desde un cliente MCP.
- En producción, con el cliente oficial del SDK contra `https://mu6.es/mcp`: subida de un
  GP por enlace a través de la EC2, exportación, transcripción de un MP3 (16 s) y render
  MP3 (22 s), con todo lo de prueba borrado después.
- El bucket no tenía `soundbanks/` (el render MP3 nunca había funcionado en producción):
  subidos los 701 ficheros (757 MB). La sincronización al arrancar bloqueaba la API
  varios minutos con el volumen vacío; ahora va en segundo plano.
- [ ] Pendiente para darla por cerrada: repetirlo con un cliente real (Claude.ai/ChatGPT).

**M5 — Apertura y extras**
- [x] Abrir a `standard` todo lo ligero (sección 2): lectura, escritura, ficheros de
      partitura y visor; nada de audio. `MCP_ROLES` por defecto incluye `standard` y `pro`;
      sin `audio:run` el catálogo esconde las 7 herramientas de audio.
- [x] Visor de la partitura embebido en el chat (extensión MCP Apps), con reproducción en
      el navegador: `show_score` (sección 9 y [MCP.md](MCP.md#visor-en-el-chat)). Falta
      probarlo en Claude y ChatGPT.
- [ ] Extensión de *tasks* para los trabajos largos, si los clientes objetivo la soportan.
- [ ] Alta en los directorios de conectores.

### 6.8 Riesgos

| Riesgo | Mitigación |
|---|---|
| alphaTex pierde información al ir y volver (efectos, voces, letras) | Medido en M1 con el corpus de AlphaTab (534 ficheros, 2.055 rangos): la **lectura** no falla nunca; al **reimportar** el alphaTex leído, 8 rangos no se pueden importar (articulaciones de percusión, armónicos) y 3 pierden notas. Además, los compases vacíos al final de un rango desaparecen al reimportar. **Resuelto en M3** con un merge a tres bandas en `write_bars`: solo cambia lo que difiere de lo leído, así que lo que alphaTex no sabe expresar no se toca. Con el corpus (551 ficheros, 1.568 rangos): escribir lo leído es la identidad exacta en todos los que se pueden reimportar; los 7 que no, se rechazan con el error |
| El protocolo y los clientes cambian entre fases | Servidor de doble era; revisar la especificación al empezar cada fase |
| Un modelo destroza una partitura | ETag obligatorio en las escrituras del MCP + historial con deshacer (hecho en M3) |
| Coste de CPU en minibox (audio, render) | Solo admins hasta M5; cuotas; engines pesados sin instalar |
| Superficie de ataque nueva (OAuth propio) | Rutas de autorización cortas y con tests; PKCE obligatorio; tokens con audiencia; nada de secretos de cliente |

---

## 7. Decisiones abiertas

| Decisión | Recomendación |
|---|---|
| ¿Cuándo se abre el MCP a `standard`? | **Decidido (6 dic 2026)**: ya, con todo lo ligero (sección 2). Audio y render, solo admins mientras minibox sea CPU |
| ¿Separación y transcripción en producción? | Transcripción sí desde M4: Basic Pitch con ONNX pesa ~60 MB y tarda segundos. Separación no: arrastra varios GB (torch) y horas de CPU; reconsiderar con GPU o con un worker fuera de minibox |
| ¿Qué hacer con el rol `pro`? | Mantenerlo reservado hasta que haya algo que cobrar (audio, cuotas mayores) |
| ¿Sesión web más corta (S11)? | Sí, junto con M2: el mismo mecanismo de refresh sirve para la web |
| ¿Comprimir el `.mu6` (E3)? | Hecho en el almacenamiento (M3). Queda comprimir la subida desde el navegador |
| ¿Mantener la marca «rendered by alphaTab»? | Hoy el fork la quita con un parche. El autor pide no quitarla sin su permiso (cortesía, no licencia). Decide el propietario: pedir permiso, o devolverla discreta al pie del PDF |

---

## 8. Editor: bloque de producto (decidido el 6 dic 2026)

Estado de partida auditado en el código el 6 dic (el `PLAN.md` local estaba desfasado:
paleta, crear compases y cursor de pentagrama ya existen, con huecos). Por orden de
impacto:

| # | Pieza | Hoy | Qué falta |
|---|---|---|---|
| P1 | **Autoguardado** (E4) | solo el botón Guardar | guardar solo tras una pausa sin cambios, `Ctrl+S`, aviso al cerrar la pestaña con cambios sin guardar, estado visible («Guardado», «Guardando…», «Sin guardar») |
| P2 | **Repeticiones que suenan** | se editan, pero no se reconstruyen los grupos de repetición: no suenan hasta recargar | `rebuildRepeatGroups()` tras cada cambio de repetición o casilla; «To Coda» en las marcas de salto |
| P3 | **Navegación con repeticiones** | ←/→ y la línea de tiempo usan posiciones calculadas una vez, sin repeticiones | recalcular tras editar y usar la posición real de reproducción |
| P4 | **Metrónomo** | tempo y compás fijos, del principio | seguir cambios de tempo y de compás, acentos bien al empezar a mitad de compás y al saltar o repetir |
| P5 | **Compases incompletos y sobrecargados** | rojo solo si falta, solo pista 1/voz 1 | también los que se pasan, todas las pistas y voces visibles, y cuántos pulsos hay frente a los que caben |
| P6 | **Borrar compases con el teclado** | solo con botón, de uno en uno | `Supr` sobre un compás vacío o una selección de compases, deshacible |
| P7 | **Copiar y pegar** | no existe | `Ctrl+C`/`Ctrl+X`/`Ctrl+V` de una selección de pulsos, también entre proyectos |
| P8 | **Cursor de pentagrama** | falla en sistemas sin notas; ↑↓ sobre nota sube semitonos | anclar con la geometría del pentagrama; ↑↓ por línea/espacio con alteración de la armadura |
| P9 | **Notación que falta** | sin ligadura de expresión, solo tresillos, sin indicación de tempo | ligadura de expresión, cambios de tempo, staccato, acento, calderón; después bends, slides, ligados de guitarra |

**Estado (6 dic 2026): P1–P9 hechos.** P1–P5 en el commit `809e576`; P6–P9 en el
siguiente. Lo que queda abierto:

- **Notación**: faltan las notas de adorno y los armónicos.
- **Limitaciones de AlphaTab**:
  - La ligadura de expresión solo se dibuja en el pentagrama, no en la tablatura.
  - Ni la ligadura de expresión ni el calderón suenan.
  - Una cadena de ligados de guitarra que cruza una barra de compás puede dar un error
    de dibujo. Es de AlphaTab, no del editor.

Fuera de este bloque: la decisión de la marca de agua (sección 7), y D.S. con repeticiones.
Por convención, tras un D.S. o D.C. no se repite salvo que la partitura diga lo
contrario, así que lo que se describía como fallo puede ser el comportamiento correcto.
Se comprueba al cerrar P2.

## 9. Visor de partitura en el chat (MCP Apps)

Objetivo: cuando un cliente de IA lee o edita una partitura, mostrarla dentro del chat
(pentagrama y tablatura renderizados con AlphaTab) y poder **reproducirla en el navegador
del usuario**, sin CPU del servidor. Para todas las cuentas (es ligero).

- Extensión **MCP Apps**: una herramienta declara un recurso `ui://` con HTML; el cliente
  lo pinta en un iframe aislado y le pasa el resultado de la herramienta.
- El HTML carga AlphaTab y la partitura desde `https://mu6.es` con un enlace firmado de
  lectura (sin la sesión del usuario), declarados en la CSP del recurso.
- Primero solo lectura y reproducción (rango de compases, pista elegida); editar desde el
  visor, más adelante.
- Comprobar qué clientes lo soportan hoy (Claude, ChatGPT) y degradar a texto en los demás.

**Hecho el 6 dic 2026** (sin desplegar): `show_score` + `ui://musix/score-viewer.html`,
con el SDK de Python (`mcp.server.apps`). Dibuja y reproduce en el navegador dentro de la
CSP restrictiva de la especificación; el audio va en el hilo principal porque los clientes
no dejan crear workers desde `blob:`. Pendiente: probarlo en Claude y ChatGPT.

