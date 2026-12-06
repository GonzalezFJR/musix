# Plan: ampliar el editor de µ6

Estado: **aprobado (6 dic 2026)**. E0, P1–P4 y la integración E6 hechos (6 dic 2026); ver la sección 8.
Decisiones: panel con **pestañas**; las pistas con candado **admiten anotaciones**
(acordes, textos, letra, secciones); las **voces 1–4 van después**.

Lo leen personas y los agentes que implementen cada paquete. Las capturas de referencia
(un editor de tablaturas de escritorio) sirven **solo como inventario de ideas**: no se
copia su diseño, ni sus iconos, ni se añade una barra de menús (Archivo, Editar, Pista…).

## 1. Principios

1. **Siempre editable.** No hay «modo edición»: un clic selecciona y el teclado edita. Lo
   que no se debe tocar se protege con el **candado** de la pista.
2. **Tres sitios para cada cosa, una sola definición.** Cada acción (p. ej. «Insertar
   compás después») se define una vez, con su nombre, atajo, cuándo está disponible y qué
   hace. Desde ahí sale a la barra superior, al panel izquierdo, al menú del clic derecho
   y a la paleta de comandos. Así no hay cuatro versiones de lo mismo.
3. **Barra superior = lo global y frecuente**: reproducción, deshacer, vista, guardar y
   exportar. **Panel izquierdo = lo que depende de lo seleccionado** (canción, pista,
   compás o nota). **Clic derecho = atajo a lo que tiene sentido justo ahí.**
4. **Contextual, no exhaustivo.** Se muestra lo que aplica: las técnicas de cuerda solo
   en pistas de cuerda, las de batería solo en batería, el pedal solo en teclados.
5. **Todo con teclado.** Cada acción frecuente tiene atajo y la paleta de comandos
   (Ctrl+K) encuentra cualquiera por su nombre. Es la alternativa moderna a los menús.

## 2. Qué hay hoy y qué falta

Leyenda: ✅ ya está · 🟡 a medias · ➕ nuevo.

### Canción
| Función | Estado | Notas |
|---|---|---|
| Título | 🟡 | Se edita en el proyecto; falta editarlo en la partitura (clic derecho / doble clic). |
| Subtítulo, artista, álbum, letra de, música de, copyright | ➕ | Ya existen en el modelo de AlphaTab (`score.subTitle`, `artist`…). |
| Tempo inicial, notación de acordes, pitch de reproducción | ✅ | |
| Tono de concierto / transpositores | ➕ | Mostrar instrumentos transpositores en sonido real o escrito. |

### Pista
| Función | Estado | Notas |
|---|---|---|
| Nombre, color, descripción, instrumento, volumen, solo, silencio, visible | ✅ | |
| Candado | ✅ | Hecho en este paso. |
| Añadir pista vacía, duplicar, eliminar, mover arriba/abajo | ➕ | Hoy solo se añaden importando un fichero. Ojo: las preferencias van por índice de pista (colores, instrumentos, candados, visualizadores) y hay que reindexarlas. |
| Afinación y cejilla de la pista | ➕ | Reutiliza `instruments/stringLogic/tunings.ts` (presets ya hechos). |
| Qué se ve: pentagrama, tablatura, barras (slash), números | ➕ | `staff.showStandardNotation`, `showTablature`, `showSlash`. |
| Pista anterior / siguiente con teclado | ➕ | Ctrl+↑/↓. |
| Biblioteca de acordes de la pista (diagramas) | ➕ | Para guitarra; enlaza con el visor de instrumentos. |

### Compás
| Función | Estado | Notas |
|---|---|---|
| Insertar antes/después, añadir al final, borrar | ✅ | |
| Clave, armadura, métrica, tempo | ✅ | |
| Repetición (inicio, fin con nº de veces), 1ª/2ª vuelta, saltos (D.C., D.S., Coda, Fine) | ✅ | |
| Doble barra, compás libre (sin métrica), anacrusa | ➕ | En el modelo: `isDoubleBar`, `isFreeTime`, `isAnacrusis`. |
| Tresillo genérico (3, 5, 6, 7… en cualquier figura) | 🟡 | Hoy solo tresillo. |
| Multisilencio (agrupar compases vacíos) | ➕ | Opción de vista. |
| Forzar o impedir salto de línea en un compás | ➕ | Complementa el «compases por línea» que ya existe. |
| Verificar duración y completar con silencios | 🟡 | Ya marcamos compases incompletos o pasados; falta «completar / recortar» de un clic. |
| Copiar compases, pegar, repetir el compás anterior (marca de símil) | 🟡 | Copiar/pegar ya va; falta la marca ⁒ de símil. |

### Nota y ritmo
| Función | Estado | Notas |
|---|---|---|
| Figura, puntillo, silencio, borrar, cambiar altura, ligadura, tresillo | ✅ | |
| Doble puntillo, figuras 1/32 y 1/64 | ➕ | |
| Alteraciones explícitas y enarmonía (Do♯ ↔ Re♭) | ➕ | |
| Dinámicas ppp–fff, crescendo/diminuendo | 🟡 | Hoy de pp a ff. |
| Acento, acento fuerte, staccato, calderón | ✅ | |
| Tenuto, staccatissimo, nota fantasma | ➕ | |
| Notas de adorno (antes del pulso / en el pulso), trino, trémolo | ➕ | `graceType`, `trillValue`, `tremoloSpeed`. |
| Octava (8va, 8vb, 15ma, 15mb) | ➕ | `beat.ottava`. |
| Voces (hasta 4 por pentagrama) y mover/intercambiar voces | ➕ | Las capturas tienen 1–4 arriba de la paleta. Es grande: tocar con cuidado la selección. |
| Digitación de mano izquierda y derecha | ➕ | Ya la leemos para los instrumentos animados. |
| Texto, acorde, sección, letra | ✅ | |

### Efectos de cuerda, viento y teclado
| Función | Estado | Notas |
|---|---|---|
| H/P, slide, palm mute, bend ½ y 1, vibrato | ✅ | |
| Dejar sonar (let ring), nota muerta, tapping, slap, pop | ➕ | |
| Armónicos (natural, artificial, pinch…) | ➕ | |
| Rasgueo arriba/abajo, arpegio, golpe de púa | ➕ | `brushType`, `pickStroke`. |
| Bends con curva y barra de trémolo | ➕ | Editor de curva sencillo (no prioritario). |
| Pedal de sustain (teclado) | ➕ | `beat.sustainPedals`. |
| Respiración, golpe de lengua (vientos) | ➕ | Baja prioridad. |

### Herramientas
| Función | Estado | Notas |
|---|---|---|
| Transponer pistas, escalas por zonas, círculo de quintas | ✅ | |
| **Digitación automática** (asignar cuerda/traste a una pista de tab) | ➕ | Reutiliza el planificador de `instruments/stringLogic/fingering.ts`. |
| Organizar compases (vista de cronograma con arrastrar) | 🟡 | El cronograma existe; falta reordenar arrastrando. |
| Paleta de comandos (Ctrl+K) | ➕ | Pieza clave de la fase A. |

### Reproducción
| Función | Estado | Notas |
|---|---|---|
| Play/pausa, stop, velocidad, metrónomo configurable, repetir selección, volumen, pitch | ✅ | |
| Conteo de entrada (1, 2, 3, 4 antes de empezar) | ➕ | Con el metrónomo nuevo es sencillo. |
| Reproducir desde el inicio, ir al compás N (Ctrl+G), primer/último compás | 🟡 | Inicio con Inicio; faltan «ir a» y «último». |
| Oír la nota al colocarla o cambiarla | ➕ | Conmutador «Oír al editar». |
| Entrenador de velocidad (sube un % en cada vuelta del bucle) | ➕ | Muy útil para estudiar. |

### Vista
| Función | Estado | Notas |
|---|---|---|
| Página/extendido/central/ajustable, zoom, compases por línea, letra, instrumentos animados | ✅ | |
| **Piano con notas que caen** (como la última captura) | ➕ | Un modo más del visor de piano; ya tenemos `sequence` en los frames. |
| Pantalla completa | ➕ | |

## 3. Cómo se organiza la interfaz

### 3.1 Barra superior (se queda como está, con pocos añadidos)
`▶ ■ | velocidad | metrónomo ▾ | bucle | volumen | pitch | deshacer rehacer | Instrumentos ▾ | Vista ▾ | zoom | ⌘K | guardar · exportar · ajustes`

- Se añade un botón **⌘K** (paleta de comandos) y, dentro del desplegable del metrónomo,
  **conteo de entrada**. El entrenador de velocidad vive en el menú del bucle.
- Nada de lo contextual (nota, compás) sube a la barra.

### 3.2 Panel izquierdo: cuatro pestañas en lugar de bloques sueltos
Hoy el panel tiene «Edición», «Herramientas» y «Pistas» uno debajo de otro. Se propone
una cabecera con pestañas **Canción · Pista · Compás · Nota**, y la lista de pistas
siempre debajo (plegable):

- **Canción**: información (título, subtítulo, artista…), tempo, notación de acordes,
  escalas por zonas.
- **Pista** (la de la selección): instrumento, afinación y cejilla, qué se ve
  (pentagrama/tab/barras), transposición, candado, digitación automática.
- **Compás** (el de la selección): insertar/borrar, clave, armadura, métrica, doble barra,
  anacrusa, compás libre, repeticiones, vueltas, saltos, tempo, salto de línea.
- **Nota** (paleta): figura y puntillo, tresillos, voz 1–4, alteraciones, dinámica,
  articulaciones, adornos, y abajo los efectos que aplican al instrumento de la pista.

La pestaña activa sigue a la selección: al pinchar una nota se abre «Nota», al pinchar el
número de compás se abre «Compás». Se puede fijar una pestaña para que no salte.
Plegado, el panel queda como una tira de iconos con las cuatro pestañas.

### 3.3 Paleta de comandos (Ctrl+K)
Busca cualquier acción por nombre («tresillo», «cejilla», «añadir pista»), muestra su
atajo y respeta si está disponible. Sustituye a la barra de menús de las capturas.

## 4. Menús del clic derecho

Reglas comunes:
- El clic derecho **selecciona primero** lo que hay debajo, salvo que caiga dentro de una
  selección múltiple, en cuyo caso el menú actúa sobre toda la selección.
- Cada opción enseña su atajo; lo que no aplica sale desactivado con el motivo en la
  ayuda, no oculto, para que se aprenda dónde está todo.
- Con teclado: tecla Menú o Mayús+F10 abre el menú de la selección actual. En táctil:
  pulsación larga.
- En una pista con candado, el menú solo ofrece copiar, reproducir desde aquí y
  «Desbloquear pista».

| Dónde | Opciones |
|---|---|
| **Título de la partitura** | Editar título · Editar subtítulo y autores… · Tempo inicial… · Información de la canción |
| **Nombre de la pista (en la partitura)** | Renombrar · Instrumento… · Afinación y cejilla… · Color · Ver solo esta pista · Ocultar · Silenciar/solo · Bloquear · Duplicar · Eliminar pista |
| **Pista en el panel de pistas** | Lo mismo, más Mover arriba/abajo y Añadir pista debajo |
| **Número de compás o barra de compás** | Seleccionar compás · Insertar antes/después · Duplicar · Borrar · Clave… · Armadura… · Métrica… · Tempo… · Repetición ▸ (inicio, fin, nº de veces) · Vuelta ▸ · Salto ▸ (D.C., D.S., Coda, Fine) · Doble barra · Salto de línea aquí · Sección… |
| **Nota** | Figura ▸ · Puntillo · Tresillo ▸ · Alteración ▸ (♯, ♭, ♮, enarmonía) · Ligadura · Dinámica ▸ · Articulación ▸ · Efectos ▸ (los del instrumento) · Digitación… · Acorde… · Letra… · Texto… · Copiar/cortar/pegar · Borrar nota · Reproducir desde aquí |
| **Silencio o posición vacía** | Colocar nota · Figura ▸ · Pegar · Completar compás con silencios · Reproducir desde aquí |
| **Selección múltiple** | Copiar/cortar/pegar · Vaciar · Transponer ▸ (±semitono, ±octava, a escala…) · Figura ▸ · Dinámica ▸ · Repetir selección en bucle · Borrar compases vacíos |
| **Acorde (nombre sobre la nota)** | Editar acorde… · Diagrama ▸ · Quitar acorde |
| **Sección, texto o marca de tempo** | Editar… · Quitar |
| **Letra** | Editar letra… · Pasar a la sílaba siguiente · Quitar |
| **Clave, armadura o métrica al inicio del compás** | Cambiar… · Quitar el cambio (heredar la anterior) |
| **Fondo de la página (fuera de la partitura)** | Pegar · Añadir compás al final · Añadir pista · Vista ▸ · Información de la canción |
| **Tarjeta de instrumento animado** | Ajustes · Más grande/pequeño · Llevar a la derecha/abajo · Ocultar · Eliminar |
| **Celda del cronograma de compases** | Seleccionar · Reproducir desde aquí · Copiar/pegar compás · Insertar/borrar |

**Cómo se sabe qué hay debajo:** `api.renderer.boundsLookup` da nota, beat, compás y
sistema bajo el puntero (`getNoteAtPos`, `findBeatAtPos`, límites de cada `masterBar` y
de cada sistema). El título y los autores son la zona por encima del primer sistema; el
nombre de pista, la franja que ahora reservamos encima del primer pentagrama del grupo.
Los acordes, textos y secciones se localizan por los efectos del beat. Lo que no se pueda
distinguir con fiabilidad cae al menú del compás.

## 5. Arquitectura

- **Registro de acciones** (`apps/web/src/editor/actions/`): cada acción es
  `{id, label, icon?, shortcut?, group, when(ctx) → disponible | motivo, run(ctx)}`.
  `ctx` lleva la partitura, la selección, la pista y si tiene candado. Barra, panel,
  clic derecho, atajos y paleta leen del registro.
- **Sacar lógica de `ScoreViewer.tsx`** (≈5900 líneas): las operaciones de edición pasan
  a módulos puros sobre el modelo (`editor/ops/bars.ts`, `notes.ts`, `tracks.ts`), con
  tests de vitest. ScoreViewer se queda con el render, la selección y el estado de UI.
  Se hace por partes, empezando por lo que tocan las fases siguientes.
- **Componente `ContextMenu`** propio: submenús, atajos, desactivados con motivo,
  navegación con teclado, se recoloca al borde de la pantalla. Reutilizable en el panel
  de pistas, el cronograma y las tarjetas.
- **Candado en el registro:** `when()` rechaza toda acción que modifique una pista con
  candado, así que ningún camino nuevo puede saltárselo.

## 6. Fases y paquetes en paralelo

| Paquete | Carpeta | Qué |
|---|---|---|
| **E0 Base** ✅ | `editor/` | Contratos (`types.ts`), registro y menús (`registry.ts`), `ContextMenu`, paleta Ctrl+K, hit-testing, panel con pestañas, acciones existentes (`editor/core/`), candado central. |
| **P1 Pista** ✅ | `editor/track/` | Añadir pista vacía (con instrumento), duplicar, eliminar, mover arriba/abajo (con `svc.tracksChanged`); afinación y cejilla de pistas de cuerda (presets de `instruments/stringLogic/tunings.ts`, opción de conservar alturas recalculando trastes); qué se ve (pentagrama, tablatura, barras); sección «Pista» del panel; menú del nombre de pista. |
| **P2 Compás** ✅ | `editor/bar/` | Doble barra, compás libre, anacrusa, forzar salto de línea, completar con silencios / recortar, marca de símil, multisilencio (opción de vista); clave, armadura, métrica, tempo, repeticiones, vueltas y saltos en el menú del compás; secciones de la pestaña «Compás». |
| **P3 Nota y efectos** ✅ | `editor/note/` | Alteraciones y enarmonía, doble puntillo, 1/64, ppp y fff, tenuto, staccatissimo, nota fantasma, adornos, trino, trémolo, octava (8va…), dejar sonar, nota muerta, armónicos, rasgueo/arpegio, golpe de púa, pedal, digitación izq./der., tresillos genéricos (3, 5, 6, 7, 9); secciones de la pestaña «Nota», contextuales según el instrumento. |
| **P4 Canción y reproducción** ✅ | `editor/song/` | Metadatos (título, subtítulo, artista, álbum, letra/música de, copyright) en la pestaña «Canción» y en el clic derecho del título; conteo de entrada; ir al compás N; oír la nota al editar; entrenador de velocidad en bucle. |
| **E6 Integración** (yo) ✅ | — | Atajos de teclado nuevos, repaso visual, pruebas de punta a punta, docs. |
| **Después** | | Voces 1–4, digitación automática, notas que caen, reordenar compases arrastrando, editor de curvas de bend. |

## 7. Riesgos

- **`ScoreViewer.tsx` es el cuello de botella**: por eso E0 extrae primero el registro y
  los paquetes no lo tocan.
- **Reindexar pistas** al añadir, borrar o mover rompe cualquier preferencia guardada
  por índice si se olvida una. Se centraliza en una función y se prueba.
- **Voces 1–4** cambian el modelo de selección (hoy todo asume la voz 1). Por eso va
  después.
- **Exportar a Guitar Pro / MusicXML**: lo que añadamos debe sobrevivir a la ida y
  vuelta. Cada efecto nuevo lleva una prueba de exportación e importación.

## 8. Hecho en este paso

- **Siempre editable**: se quita el interruptor «Modo edición». Con algo seleccionado,
  las flechas y `+`/`−` editan; sin selección, mueven la reproducción y la velocidad,
  como antes. `Esc` quita la selección.
- **Candado por pista** en el panel de pistas: con candado no se puede seleccionar nada
  de esa pista (avisa); no se deja borrar un compás con notas en una pista con candado;
  «Transponer pistas» y transponer por escala la dejan igual. Insertar compases sí la
  alarga (con compases vacíos). Se guarda en las preferencias del proyecto y en el `.mu6`.
- **Nombre de pista encima** del primer sistema (nueva orientación `Above` en el fork de
  AlphaTab): la primera fila ya no se desplaza respecto a las demás.
- **Eliminar** en la cabecera de cada tarjeta de instrumento.

### Paquetes P1–P4 y E6 (6 dic 2026)

- **Pista** (`editor/track/`): añadir, duplicar (con su sonido y descripción), eliminar
  y mover pistas; afinación y cejilla; qué se ve por pentagrama. `Ctrl+↑/↓` cambia de pista.
- **Compás** (`editor/bar/`): menú del compás completo (clave, armadura, métrica, tempo,
  repeticiones, vueltas, saltos), doble barra, compás libre, anacrusa, salto de línea,
  símil, multisilencio, completar/recortar. Los saltos de línea siguen a su compás al
  insertar o borrar.
- **Nota** (`editor/note/`): todo lo de la tabla de la sección 3 salvo staccatissimo
  (AlphaTab no lo tiene). Las secciones de cuerda y teclado solo aparecen en su
  instrumento.
- **Canción** (`editor/song/`): datos de la canción, conteo de entrada, ir al compás
  (`Ctrl+G`), oír al editar y entrenador de velocidad.
- **Integración**: el clic derecho busca el beat en el pentagrama bajo el puntero
  (`getBeatAtPos` de AlphaTab devolvía el de la primera pista) y reconoce notas por
  encima de las líneas; deshacer y recargar respetan las pistas visibles; cabecera
  («Letra», «Música»…) y «Tiempo libre» en español en el fork.

**Limitaciones conocidas** (de AlphaTab): el pedal y el arpegio de piano se dibujan
pero no cambian el sonido; el conteo de entrada es siempre de un compás; los saltos de
línea y el multisilencio no se exportan a Guitar Pro; copiar y pegar no lleva las marcas
de pedal (viven en el compás).

## 9. Guía para los paquetes (P1–P4)

- **Solo tu carpeta** (`apps/web/src/editor/<área>/`) y **una línea** en
  `editor/extensions.ts`. No se toca `ScoreViewer.tsx`, `editor/types.ts` ni
  `editor/registry.ts`; si falta un servicio, se apunta en el informe final.
- Tu extensión exporta `EditorExtension` con `actions(svc)` y `sections`.
  Ids con prefijo de área (`track.duplicate`, `bar.doubleBar`, `note.ghost`, `song.countIn`).
- **Candado:** marca bien `effect` (`notes` si cambia notas o su sonido; `annotation` para
  anotaciones; `structure` para compases de toda la partitura). El registro hace el resto.
- **Editar el modelo:** `svc.snapshot()` antes, luego modificar, luego
  `svc.commit({ beat, full })` (`full: true` si cambian compases). Para «lo
  seleccionado» usa `svc.ops.applyToBeats` / `applyToNotes`, que ya hacen las tres cosas.
- **Menús:** `menus: [{ target, section, submenu?, order? }]`; bloques en
  `SECTION_ORDER` (`registry.ts`). `when()` devuelve `false` si no aplica (se oculta: p. ej.
  efectos de cuerda en un piano) o un texto con el motivo si ahora no se puede.
- **Panel:** `sections: [{ id, tab, title, order, Component }]`; el componente recibe
  `{ svc, sel, rev }` y debe ser ligero (se repinta con cada cambio de selección). Usa
  `ToolButton`/`ToolLabel` de `components/viewer/ToolControls.tsx` para encajar.
- **Lógica pura en ficheros aparte** (`ops.ts`) con tests de vitest (`*.test.ts`) sobre
  modelos de AlphaTab construidos a mano o con `alphaTex`.
- **Probar en el navegador**: `npm run build` y `npm test` en `apps/web`; la página de
  editor sin cuenta `/editor` («Partitura en blanco») sirve para probar sin API.
- **Exportación:** lo que añadas debe sobrevivir a guardar y recargar (JSON de AlphaTab)
  y, si el formato lo admite, a exportar a Guitar Pro.
- Textos de la interfaz en español, sin anglicismos innecesarios.

## 10. Decisiones tomadas
1. Panel izquierdo con pestañas (Canción · Pista · Compás · Nota).
2. Con candado se permiten anotaciones (acorde, texto, letra, sección).
3. Voces 1–4: baja prioridad, después de P1–P4.
