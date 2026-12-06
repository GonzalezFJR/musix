# Servidor MCP de Musix

Musix expone un servidor [MCP](https://modelcontextprotocol.io) para que un cliente de IA
(Claude Code y otros compatibles) trabaje con los proyectos de un usuario. Musix no hace
inferencia: el modelo lo pone el cliente; aquí solo hay herramientas.

- **Estado:** fases M1 y M2 — solo lectura, solo administradores. Se entra con OAuth
  (conectores de Claude, ChatGPT…) o con un token personal. El plan completo
  (escritura, audio) está en [PLAN-MEJORAS-Y-MCP.md](PLAN-MEJORAS-Y-MCP.md), sección 6.
- **Endpoint:** `https://mu6.es/mcp` (Streamable HTTP, sin estado, respuestas JSON).
- **Código:** [`apps/api/app/mcp_server.py`](../apps/api/app/mcp_server.py) (servidor y
  herramientas), [`apps/api/app/services/oauth.py`](../apps/api/app/services/oauth.py) y
  [`routers/oauth.py`](../apps/api/app/routers/oauth.py) (OAuth),
  [`routers/tokens.py`](../apps/api/app/routers/tokens.py) (tokens personales) y
  [`apps/score-engine/src/read.mjs`](../apps/score-engine/src/read.mjs) (lectura por rangos).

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

1. En la web, **Ajustes → Conexión MCP**: pon un nombre, elige la caducidad y pulsa
   *Crear token*. El token (`mu6_pat_…`) se muestra una sola vez.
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
- **Permisos (scopes):** de momento solo `projects:read`. Los que no existen (p. ej.
  `offline_access`) se ignoran.
- **Auditoría:** autorizar, desconectar y revocar quedan en el registro del panel de admin.
- **CORS:** no se sirve CORS en estos endpoints. Los clientes conocidos (Claude, ChatGPT,
  Claude Code) los llaman desde servidor o desde un proceso local; un cliente que corra en
  una página web de otro dominio (p. ej. MCP Inspector en el navegador) no podrá.

## Quién puede usarlo

Los roles de `MCP_ROLES` (por defecto `admin`). Se comprueba en **cada petición** con el
rol actual: degradar a un usuario o borrarlo corta su acceso aunque el token siga vivo.
`MCP_ENABLED=false` apaga el servidor entero.

## Herramientas (M1)

Todas son de solo lectura y solo ven los proyectos de quien llama. Los índices de pista
y compás empiezan en 0 (el editor muestra el compás N como N+1).

| Herramienta | Qué devuelve |
|---|---|
| `list_projects(query?, folder_id?, limit?, offset?)` | Proyectos, del más reciente al más antiguo; paginado |
| `get_project(project_id)` | Metadatos y enlace al editor |
| `list_folders()` | Carpetas con su ruta y nº de proyectos |
| `get_score_overview(project_id)` | Estructura sin notas: pistas (afinación, compases en los que suenan), nº de compases, cambios de compás/tempo/armadura, secciones, repeticiones y `etag` |
| `read_bars(project_id, track, from_bar?, to_bar?, format?)` | Notas de una pista en un rango (16 compases por defecto) |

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
- **La cuerda 1 de alphaTex es la más aguda.** En la IR (`format: "ir"`) y en la Score
  API es al revés: la cuerda 1 es la más grave, como en el modelo de AlphaTab.
- Si el rango no cabe en el tope de tamaño se acorta: la cabecera lleva `truncated` y
  `nextFrom` dice por dónde seguir.
- `context` da el tempo, compás, armadura y sección vigentes al empezar el rango (un
  extracto no los trae si se fijaron antes). `tiedIn` cuenta las notas que venían
  ligadas desde antes del rango y aparecen como notas normales.

## Coste

Nunca se devuelve una partitura entera. Medido con una partitura real de 216 compases y
10 pistas (un `.mu6` de 11,9 MB):

| Operación | Tamaño | Tiempo |
|---|---|---|
| Catálogo de herramientas | ~950 tokens | — |
| `get_score_overview` | ~580 tokens | 0,5 s |
| `read_bars`, 16 compases de una pista | ~700 tokens | 0,9 s |
| Leer la partitura completa (13 llamadas) | ~48.000 tokens en total; la mayor respuesta, ~4.800 | <1 s cada una |

Como referencia, la misma partitura en la IR JSON de la Score API serían del orden de
medio millón de tokens.

## Límites y registro

- `MCP_CALLS_PER_MINUTE` (60) llamadas a herramientas por usuario y minuto. El contador
  vive en memoria del proceso `api`.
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

Los tests están en [`apps/api/tests/test_mcp.py`](../apps/api/tests/test_mcp.py) y
[`test_oauth.py`](../apps/api/tests/test_oauth.py), y el autotest de la lectura por
rangos en `apps/score-engine` (`npm run selftest`).

## Notas de implementación

- El servidor usa el SDK oficial `mcp` (2.x) como servidor de recursos. Va montado en la
  app FastAPI y arranca en su *lifespan*; no es un proceso aparte.
- La comprobación de `Host` del SDK (anti DNS-rebinding) está desactivada: está pensada
  para servidores en localhost y aquí toda petición exige un token explícito.
- Los mensajes de las herramientas van en inglés (los leen modelos); los errores del
  sidecar, en español, como en la Score API.
