# Servidor MCP de Musix

Musix expone un servidor [MCP](https://modelcontextprotocol.io) para que un cliente de IA
(Claude Code y otros compatibles) trabaje con los proyectos de un usuario. Musix no hace
inferencia: el modelo lo pone el cliente; aquí solo hay herramientas.

- **Estado:** fase M1 — solo lectura, con token personal, solo administradores.
  El plan completo (OAuth, escritura, audio) está en
  [PLAN-MEJORAS-Y-MCP.md](PLAN-MEJORAS-Y-MCP.md), sección 6.
- **Endpoint:** `https://mu6.es/mcp` (Streamable HTTP, sin estado, respuestas JSON).
- **Código:** [`apps/api/app/mcp_server.py`](../apps/api/app/mcp_server.py) (servidor y
  herramientas), [`apps/api/app/routers/tokens.py`](../apps/api/app/routers/tokens.py)
  (tokens) y [`apps/score-engine/src/read.mjs`](../apps/score-engine/src/read.mjs)
  (lectura por rangos).

## Conectar un cliente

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

Los tests están en [`apps/api/tests/test_mcp.py`](../apps/api/tests/test_mcp.py) y el
autotest de la lectura por rangos en `apps/score-engine` (`npm run selftest`).

## Notas de implementación

- El servidor usa el SDK oficial `mcp` (2.x) como servidor de recursos. Va montado en la
  app FastAPI y arranca en su *lifespan*; no es un proceso aparte.
- `/.well-known/oauth-protected-resource/mcp` ya se publica (RFC 9728) y anuncia a Musix
  como servidor de autorización, pero **ese servidor OAuth aún no existe** (fase M2): un
  cliente que intente el flujo OAuth en vez de mandar el token fallará.
- La comprobación de `Host` del SDK (anti DNS-rebinding) está desactivada: está pensada
  para servidores en localhost y aquí toda petición exige un token explícito.
- Los mensajes de las herramientas van en inglés (los leen modelos); los errores del
  sidecar, en español, como en la Score API.
