# Servidor MCP de Musix

Musix expone un servidor [MCP](https://modelcontextprotocol.io) para que un cliente de IA
(Claude Code y otros compatibles) trabaje con los proyectos de un usuario. Musix no hace
inferencia: el modelo lo pone el cliente; aquí solo hay herramientas.

- **Estado:** fases M1 (lectura), M2 (OAuth), M3 (escritura con historial) y M4
  (ficheros y audio). Abierto a todas las cuentas; el audio, solo a administradores. Se entra con OAuth (conectores de Claude,
  ChatGPT…) o con un token personal. El plan está en
  [PLAN-MEJORAS-Y-MCP.md](PLAN-MEJORAS-Y-MCP.md), sección 6.
- **Endpoint:** `https://mu6.es/mcp` (Streamable HTTP, sin estado, respuestas JSON).
- **Código:** [`apps/api/app/mcp_server.py`](../apps/api/app/mcp_server.py) (servidor y
  herramientas), [`apps/api/app/services/oauth.py`](../apps/api/app/services/oauth.py) y
  [`routers/oauth.py`](../apps/api/app/routers/oauth.py) (OAuth),
  [`routers/tokens.py`](../apps/api/app/routers/tokens.py) (tokens personales),
  [`services/score_store.py`](../apps/api/app/services/score_store.py) (guardado
  condicional e historial) y, en el sidecar,
  [`read.mjs`](../apps/score-engine/src/read.mjs) (lectura por rangos) y
  [`write.mjs`](../apps/score-engine/src/write.mjs) (escritura por rangos). Ficheros y
  audio (M4): [`mcp_files.py`](../apps/api/app/mcp_files.py),
  [`services/transfer.py`](../apps/api/app/services/transfer.py) (enlaces firmados),
  [`services/importer.py`](../apps/api/app/services/importer.py),
  [`services/audio_jobs.py`](../apps/api/app/services/audio_jobs.py),
  [`services/fetch.py`](../apps/api/app/services/fetch.py) (descargas de URL) y
  [`transfer.mjs`](../apps/score-engine/src/transfer.mjs) (importar/exportar).

## Conectar un cliente

### Con OAuth (recomendado)

El cliente solo necesita la URL `https://mu6.es/mcp`. Al conectarlo abre el navegador en
Musix, el usuario inicia sesión (si no la tenía) y pulsa *Permitir*.

- **Claude (web o escritorio):** *Ajustes → Conectores → Añadir conector personalizado*,
  URL `https://mu6.es/mcp`.
- **ChatGPT:** conector personalizado (modo desarrollador) con la misma URL.
- **Claude Code:** `claude mcp add --transport http musix https://mu6.es/mcp` y luego
  `/mcp` dentro de Claude Code para autenticarse.

Las aplicaciones autorizadas aparecen en **Ajustes → Aplicaciones conectadas**;
*Desconectar* les quita el acceso al instante.

### Con token personal

Para scripts, o clientes sin OAuth:

1. En la web, **Ajustes → Conexión MCP**: pon un nombre, elige la caducidad, decide si
   puede editar (*Permitir que edite*; si no, solo lee) y, si tu rol lo permite, si puede
   lanzar trabajos de audio (*Trabajos de audio*), y pulsa *Crear token*. El token
   (`mu6_pat_…`) se muestra una sola vez.
2. En Claude Code:
   ```bash
   claude mcp add --transport http musix https://mu6.es/mcp \
     --header "Authorization: Bearer mu6_pat_…"
   ```
   Cualquier otro cliente: URL `https://mu6.es/mcp` y cabecera
   `Authorization: Bearer <token>`.
3. Para cortar el acceso, pulsa *Revocar* en la misma pantalla: surte efecto al instante.

Un token personal solo sirve para `/mcp`; la API REST (`/api/*`) lo rechaza. En la base
de datos se guarda su hash, nunca el secreto. Máximo 10 tokens vivos por usuario.

## OAuth: cómo funciona

Musix es su propio servidor de autorización (OAuth 2.1). Los usuarios ya existen; no hay
proveedor de identidad externo.

| Pieza | Dónde | Detalle |
|---|---|---|
| Metadatos del recurso | `/.well-known/oauth-protected-resource/mcp` | RFC 9728. `/mcp` sin token responde 401 apuntando aquí |
| Metadatos del servidor | `/.well-known/oauth-authorization-server` | RFC 8414. `issuer` = `https://mu6.es` (sin barra final: los clientes lo comparan como texto) |
| Autorización | `/oauth/authorize` (la web) | Pide login si hace falta y muestra el consentimiento. Valida y emite el código la API (`/api/oauth/authorize`) |
| Token | `POST /api/oauth/token` | `authorization_code` con PKCE S256 obligatorio, y `refresh_token` |
| Revocación | `POST /api/oauth/revoke` | RFC 7009 |
| Registro dinámico | `POST /api/oauth/register` | RFC 7591, para clientes sin documento de metadatos (Claude Code). `OAUTH_ALLOW_DCR=false` lo apaga |
| Clientes por URL | — | *Client ID Metadata Documents*: el `client_id` es una URL https con los metadatos del cliente. Se descarga (solo IPs públicas, sin redirecciones, 10 KB, 5 s) y se cachea 5 min |

- **Redirecciones:** comparación exacta con las registradas, salvo el puerto en
  `http://localhost` / `127.0.0.1` (apps nativas, RFC 8252). Si el cliente o la
  `redirect_uri` no cuadran, el error se muestra en pantalla y no se redirige a nadie.
- **Tokens de acceso:** JWT de `OAUTH_ACCESS_TOKEN_MINUTES` (60) con `typ=mcp`,
  `aud=https://mu6.es/mcp` y el id de la conexión. `/mcp` comprueba en cada petición que
  la conexión sigue viva y que el usuario conserva el rol.
- **Refresh tokens:** opacos, guardados como hash, válidos `OAUTH_REFRESH_TOKEN_DAYS`
  (30) y rotados en cada uso. Si vuelve a aparecer uno ya usado (pasados 10 s, para no
  confundir reintentos con un robo), se revoca la conexión entera.
- **Una conexión por usuario y cliente:** reautorizar el mismo cliente la reutiliza.
- **Permisos (scopes):** `projects:read` (leer) y `projects:write` (crear, editar, mover
  y borrar). Si el cliente no pide ninguno, se conceden los dos; los que no existen (p.
  ej. `offline_access`) se ignoran. Para entrar basta `projects:read`; la escritura se
  comprueba en cada herramienta. Una conexión de antes de M3 solo tiene lectura: hay que
  desconectarla y volver a conectar para poder escribir.
- **Auditoría:** autorizar, desconectar y revocar quedan en el registro del panel de admin.
- **CORS:** no se sirve CORS en estos endpoints. Los clientes conocidos (Claude, ChatGPT,
  Claude Code) los llaman desde servidor o desde un proceso local; un cliente que corra en
  una página web de otro dominio (p. ej. MCP Inspector en el navegador) no podrá.

## Quién puede usarlo

Los roles de `MCP_ROLES` (por defecto todos: `admin`, `standard`, `pro`). Se comprueba en
**cada petición** con el rol actual: quitar el rol de la lista, degradar a un usuario o
borrarlo corta su acceso aunque el token siga vivo. `MCP_ENABLED=false` apaga el servidor
entero.

Lo que puede hacer cada uno lo marcan sus permisos. `projects:read` y `projects:write` son
para todos: leer, editar, importar y exportar partituras solo ocupa el sidecar unos
milisegundos. **`audio:run`** (transcribir, analizar, renderizar MP3, subir audio) solo se
concede a los roles de `EXPERIMENTAL_ROLES` (por defecto `admin`), porque procesa audio en
la CPU de minibox. Sin ese permiso las herramientas de audio **no aparecen** en el
catálogo (18 herramientas en vez de 25), y llamarlas da error; si a alguien le quitan el
rol, su token deja de verlas aunque conserve el permiso.

## Herramientas

Todas solo ven los proyectos de quien llama. Los índices de pista y compás empiezan en 0
(el editor muestra el compás N como N+1).

**Lectura** (`projects:read`):

| Herramienta | Qué devuelve |
|---|---|
| `list_projects(query?, folder_id?, limit?, offset?)` | Proyectos, del más reciente al más antiguo; paginado |
| `get_project(project_id)` | Metadatos y enlace al editor |
| `list_folders()` | Carpetas con su ruta y nº de proyectos |
| `show_score(project_id, track?, from_bar?, to_bar?)` | Muestra la partitura en el chat con botón de reproducir (MCP Apps, ver [Visor](#visor-en-el-chat)); en clientes sin MCP Apps, un enlace al editor |
| `get_score_overview(project_id)` | Estructura sin notas: pistas (afinación, compases en los que suenan), nº de compases, cambios de compás/tempo/armadura, secciones, repeticiones y `etag` |
| `read_bars(project_id, track, from_bar?, to_bar?, format?)` | Notas de una pista en un rango (16 compases por defecto) |
| `list_versions(project_id, limit?)` | Historial de la partitura, de la más reciente a la más antigua |

**Escritura** (`projects:write`):

| Herramienta | Qué hace |
|---|---|
| `create_project(title, artist?, folder_id?, tempo?, track_name?, midi_program?, tuning?)` | Proyecto nuevo con una pista y un compás vacío. Con `tuning` (notas de la cuerda aguda a la grave), tablatura |
| `update_project(project_id, title?, artist?, description?)` | Cambia los datos del proyecto (no la música) |
| `move_project(project_id, folder_id?)` | A una carpeta, o a la raíz con `null` |
| `create_folder(name, parent_id?)` | Carpeta nueva |
| `delete_project(project_id)` | A la papelera (recuperable 30 días). Es la única marcada como destructiva |
| `write_bars(project_id, track, from_bar, alphatex, expected_etag, to_bar?)` | Reescribe un rango de una pista desde alphaTex (máx. 64 compases) |
| `apply_score_ops(project_id, ops, expected_etag)` | Lote atómico de operaciones de la Score API (pistas, compases, notas…) |
| `restore_version(project_id, version_id, expected_etag?)` | Vuelve a una versión del historial |

**Ficheros** (importar, `projects:write`; exportar y consultar, `projects:read`):

| Herramienta | Qué hace |
|---|---|
| `create_upload_link(kind, title?, folder_id?, engine?, params?)` | Enlace de un solo uso para subir un fichero (ver [Ficheros](#ficheros)). `kind: "audio"` exige `audio:run` y un `engine` |
| `get_upload(upload_id)` | Estado de la subida: `pending` (con `error` si falló el último intento), `done` con el proyecto o el trabajo creado, o `expired` |
| `import_from_url(url, title?, folder_id?)` | Descarga una partitura de una URL https pública y crea el proyecto |
| `export_project(project_id, format)` | Enlace de descarga: `gp`, `musescore` (.mscz), `midi`, `alphatex` o `mu6` |

**Audio** (`audio:run`, solo roles experimentales):

| Herramienta | Qué hace |
|---|---|
| `list_audio_engines()` | Engines instalados (transcripción, análisis, separación) con sus parámetros y las cuotas |
| `start_audio_job(engine, youtube_url? \| audio_url? \| from_job_id?, params?)` | Lanza un trabajo sobre un enlace de YouTube, un audio en una URL https o el audio de un trabajo anterior |
| `get_audio_job(job_id, wait_seconds?)` | Estado y resultado; `wait_seconds` (≤ 50) espera a que acabe. Las salidas llevan enlace de descarga |
| `list_audio_jobs(limit?)` | Trabajos del usuario, del más reciente al más antiguo |
| `audio_job_to_project(job_id, title?, folder_id?)` | Convierte el MIDI de una transcripción en un proyecto (exige además `projects:write`) |
| `list_render_instruments(query?, limit?)` | Instrumentos SFZ disponibles para el render |
| `render_audio(project_id, tracks?, bitrate?, instruments?)` | MP3 de la partitura tal como está, como trabajo en segundo plano |

`read_bars` devuelve una línea de cabecera JSON y, tras una línea en blanco, la música
en [alphaTex](https://alphatab.net/docs/alphatex/introduction):

```
{"project_id":"…","etag":"…","track":0,"from":20,"to":35,"bars":216,"context":{"tempo":116,"time":"4/4","key":"D","section":"Intro"},"nextFrom":36}

// bar 20
   0.5{lr}.8
   4.4{lr}.8
  |
// bar 21
   …
```

- Cada pulso es `traste.cuerda.duración` en tablatura o `nota.duración` en pentagrama;
  `r` es silencio, los acordes van entre paréntesis y los efectos entre llaves.
- **La cuerda 1 es la más aguda**, en alphaTex y en todo el MCP (también en la IR de
  `read_bars` y en las operaciones de `apply_score_ops`). En la Score API REST es al
  revés: la cuerda 1 es la más grave, como en el modelo de AlphaTab.
- Si el rango no cabe en el tope de tamaño se acorta: la cabecera lleva `truncated` y
  `nextFrom` dice por dónde seguir.
- `context` da el tempo, compás, armadura y sección vigentes al empezar el rango (un
  extracto no los trae si se fijaron antes). `tiedIn` cuenta las notas que venían
  ligadas desde antes del rango y aparecen como notas normales.

## Escribir

Toda escritura de partitura sigue tres reglas:

1. **ETag obligatorio.** `expected_etag` es el `etag` de la versión que el cliente leyó
   (lo dan `get_score_overview`, `read_bars` y cada escritura). Si el usuario guardó en
   el editor entretanto, la escritura se rechaza y no se pisa nada. Comparar y escribir es
   atómico: lo hace S3 con `If-Match`.
2. **Historial.** Cada escritura deja una versión con su origen (*Asistente (MCP)*, con
   la herramienta, el rango y el nombre del token o de la app). Se deshace con
   `restore_version` o desde el editor (botón *Historial de versiones*); restaurar crea
   otra versión, así que también se puede deshacer.
3. **El editor se entera.** Si el usuario tiene el proyecto abierto, al volver a la
   pestaña (y cada minuto) ve un aviso de que la partitura cambió fuera, con *Recargar*.
   Si además tenía cambios sin guardar, se le avisa de que los perdería; si guarda igual,
   la escritura del asistente queda en el historial.

`write_bars` reescribe compases desde alphaTex, el mismo formato que devuelve
`read_bars`: el flujo natural es leer, editar el texto y devolverlo.

- **Solo cambia lo que cambió.** alphaTex no representa todo lo que guarda un `.mu6`
  (algunos efectos, articulaciones de percusión…). Para no degradar lo demás se hace un
  merge a tres bandas: se compara el texto recibido con el que devolvería `read_bars` para
  ese rango, y solo se tocan las voces y propiedades de compás que difieren. Escribir lo
  mismo que se leyó no cambia ni un byte. Medido con el corpus de pruebas de AlphaTab (551
  ficheros, 1.568 rangos): identidad exacta en todos, salvo 7 rangos cuyo alphaTex el
  propio exportador de AlphaTab genera mal (armónicos, percusión con nombres raros); ahí
  la escritura se rechaza con el error y su línea.
- Sin cabecera `\track`, el texto usa la afinación y los pentagramas de la pista.
- Debe traer `to_bar - from_bar + 1` compases separados por `|`; los que falten al final
  quedan vacíos. Si `from_bar` es el nº de compases, se añade al final (las demás pistas
  reciben compases vacíos).
- Cambios de compás, tempo o sección en el texto afectan a todas las pistas.
- Las ligaduras que cruzan el borde del rango se vuelven a enlazar solas.
- Los errores de sintaxis vuelven con línea y columna del texto enviado.

`apply_score_ops` aplica las 16 operaciones de la Score API (ver la descripción de la
herramienta). Devuelve el resultado de cada una, el `etag` nuevo, los rangos tocados y un
extracto en alphaTex de esos compases; si el lote cambia la estructura (añade o quita
compases o pistas), sin extracto porque los índices se mueven.

## Ficheros

Por el chat solo viaja texto, así que los ficheros van por **enlaces firmados** de vida
corta (`TRANSFER_LINK_MINUTES`, 60). Son JWT con la clave del servidor: no hay tabla
nueva, y el enlace es la credencial (no hace falta sesión), aunque en cada uso se
comprueba que el usuario siga existiendo y conserve el acceso.

- **Subir:** `create_upload_link` devuelve `page_url`, una página de Musix
  (`/upload/<token>`) donde el usuario suelta el fichero, y `upload_url` para clientes con
  terminal (`curl -F "file=@cancion.gp" <upload_url>`, o `curl -T` con `?filename=`). Lo
  que llega se procesa al momento: una partitura (GP3-8, GPX, MusicXML, Capella,
  MuseScore, alphaTex, MIDI o `.mu6`) se convierte en proyecto con su fichero original
  adjunto; un audio se encola para el engine indicado. Si el fichero no sirve, el enlace
  sigue valiendo para probar con otro; cuando sale bien, ya no se puede reutilizar.
  Máximos: 20 MB las partituras y 25 MB el audio (lo que deja pasar el nginx de la EC2).
- **Importar de una URL:** solo `https`, y el servidor resuelve el nombre y exige que
  todas sus IP sean públicas antes de conectar (y conecta a esa IP): nada de LAN,
  tailscale, metadatos de nube ni localhost. Máximo `FETCH_MAX_MB` (25) y 30 s.
- **Exportar:** el enlace genera el fichero al abrirse, con la partitura de ese momento.
  GP y MuseScore los escribe AlphaTab (los mismos exportadores que la web); `mu6` es el
  formato propio, sin pérdidas.

## Audio

Los trabajos los ejecuta el `audio-worker` (el mismo que el Audio Lab de la web), así
que van en segundo plano: se arrancan y se consulta su estado. Cuotas por usuario:
`AUDIO_JOBS_ACTIVE` (3) a la vez y `AUDIO_JOBS_PER_DAY` (30) en 24 horas, también para
el Audio Lab de la web.

- **Transcribir** una grabación: `create_upload_link(kind="audio", engine="basic-pitch")`
  (o `start_audio_job` con YouTube o una URL), `get_audio_job(…, wait_seconds=50)` y
  `audio_job_to_project`. Basic Pitch es polifónico y genérico: el resultado es un punto
  de partida que conviene repasar (y que el propio asistente puede limpiar con
  `read_bars`/`write_bars`).
- **Render MP3:** `render_audio` guarda una copia de la partitura al encargarlo y el
  worker genera un MIDI por pista (sidecar), los sintetiza (FluidSynth con General MIDI,
  o sfizz con el instrumento SFZ que se indique por pista) y los mezcla con ffmpeg.

## Visor en el chat

`show_score` está enlazada (extensión [MCP Apps](https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp),
`io.modelcontextprotocol/ui`) al recurso `ui://musix/score-viewer.html`. Los clientes que
la soportan pintan ese HTML en un iframe aislado y le pasan el resultado de la
herramienta. Todo corre en el **navegador del usuario**, sin CPU del servidor, así que
es para todas las cuentas:

- El HTML ([`mcp_viewer_html.py`](../apps/api/app/mcp_viewer_html.py)) carga AlphaTab como
  script clásico desde `https://mu6.es/embed/alphaTab.min.js`, la fuente Bravura y el
  SoundFont de `/assets/alphatab/`, y la partitura por un enlace firmado de una hora
  (`structuredContent.score_url`). El recurso declara ese origen en `_meta.ui.csp`
  (`connectDomains` y `resourceDomains`), y el nginx de la web y las descargas firmadas
  responden con `Access-Control-Allow-Origin: *`.
- Dibuja los compases pedidos de una pista (se puede cambiar de pista) y **reproduce**
  solo esos compases con un cursor. Los clientes no dejan crear workers desde `blob:`,
  así que el sintetizador de AlphaTab (`AlphaSynth` + `ScriptProcessor`) va en el hilo
  principal; para unos compases sobra.
- «Abrir en Musix» usa `ui/open-link`. Si el enlace ha caducado (pasada una hora), el
  visor lo dice; basta con volver a pedir la partitura.
- Clientes sin MCP Apps reciben el texto con el enlace al editor.

Probado en local con un host que reproduce lo que exige la especificación: iframe
`sandbox="allow-scripts"` y la CSP restrictiva construida con los dominios declarados.
Dibuja, reproduce y el cursor sigue la música, sin errores de CSP. Falta comprobarlo en
Claude y ChatGPT.

## Papelera

Borrar un proyecto (desde la web o con `delete_project`) lo manda a la papelera:
desaparece de los listados y se recupera desde **Inicio → Papelera** durante
`TRASH_DAYS` (30) días; después se borra del todo, historial y ficheros incluidos. Desde
la papelera también se puede borrar para siempre.

## Coste

Nunca se devuelve una partitura entera. Medido con una partitura real de 216 compases y
10 pistas (un `.mu6` de 11,9 MB):

| Operación | Tamaño | Tiempo |
|---|---|---|
| Catálogo de herramientas (26; 19 sin audio) | ~5.800 tokens | — |
| `get_score_overview` | ~580 tokens | 0,5 s |
| `read_bars`, 16 compases de una pista | ~700 tokens | 0,9 s |
| Leer la partitura completa (13 llamadas) | ~48.000 tokens en total; la mayor respuesta, ~4.800 | <1 s cada una |
| `write_bars`, 16 compases de una pista | envío ~700 tokens; respuesta ~100 | 1,7 s |
| `restore_version` | ~50 tokens | 0,1 s |

Como referencia, la misma partitura en la IR JSON de la Score API serían del orden de
medio millón de tokens.

## Límites y registro

- `MCP_CALLS_PER_MINUTE` (60) llamadas a herramientas por usuario y minuto, y
  `MCP_WRITES_PER_HOUR` (300) escrituras por hora. Los contadores viven en memoria del
  proceso `api`.
- Crear y borrar proyectos desde el MCP queda además en la auditoría del panel de admin.
- Cada llamada queda registrada (usuario, token, herramienta, duración, tamaño, error)
  durante `MCP_LOG_TTL_DAYS` (30) días. Se ve en **Panel de administración → Actividad del
  MCP** (`GET /api/admin/mcp-calls`).

## Probarlo

```bash
# Sin token: 401 con la cabecera WWW-Authenticate
curl -si -X POST https://mu6.es/mcp -H 'Content-Type: application/json' -d '{}' | head -8

# Con token: catálogo de herramientas
curl -s https://mu6.es/mcp \
  -H "Authorization: Bearer $MUSIX_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Los tests están en [`apps/api/tests/test_mcp.py`](../apps/api/tests/test_mcp.py),
[`test_mcp_write.py`](../apps/api/tests/test_mcp_write.py),
[`test_mcp_files.py`](../apps/api/tests/test_mcp_files.py),
[`test_history.py`](../apps/api/tests/test_history.py) y
[`test_oauth.py`](../apps/api/tests/test_oauth.py), y el autotest de la lectura, la
escritura por rangos y la importación/exportación en `apps/score-engine`
(`npm run selftest`).

## Notas de implementación

- El servidor usa el SDK oficial `mcp` (2.x) como servidor de recursos. Va montado en la
  app FastAPI y arranca en su *lifespan*; no es un proceso aparte.
- La comprobación de `Host` del SDK (anti DNS-rebinding) está desactivada: está pensada
  para servidores en localhost y aquí toda petición exige un token explícito.
- Los mensajes de las herramientas van en inglés (los leen modelos); los errores del
  sidecar, en español, como en la Score API. Las etiquetas del historial van en español y
  numeran pistas y compases desde 1, como el editor: las lee el usuario.
- El SDK anunciaría en los metadatos del recurso solo los scopes obligatorios
  (`projects:read`), y los clientes OAuth piden lo que se anuncia: por eso esa ruta la
  sirve Musix con todos. Al autorizar se conceden solo los que el rol del usuario
  permite (`audio:run`, solo roles experimentales), y en cada llamada se vuelve a
  comprobar el rol.
- Cada escritura arranca un proceso Node para el sidecar (~0,2 s de arranque). Con los
  tiempos medidos no compensa un proceso persistente (E5 del plan).
