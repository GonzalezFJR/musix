# Plan: instrumentos animados en el editor

Estado: **WP0–WP5 hechos (6 dic 2026)**: los 8 instrumentos integrados en el editor, sin desplegar aún.
Pendiente: ver «Limitaciones conocidas» al final. Lo leen personas y los agentes que implementan cada
paquete en paralelo; cada paquete trabaja solo en su carpeta y respeta los contratos de
la sección 3.

## 1. Qué queremos

Debajo o al lado de la partitura, dibujos realistas de instrumentos que muestran **qué
tocar en cada momento**: teclas, trastes, agujeros. Siguen la reproducción y, en pausa,
la posición del cursor o el beat seleccionado.

| Instrumento | Dibujo | Qué marca | Ajustes propios |
|---|---|---|---|
| Piano | Teclado de 88 teclas (rango visible ajustable) | Teclas pulsadas, **dos manos en dos colores** | Rango, colores de cada mano, de dónde sale cada mano |
| Guitarra | Mástil (diapasón, trastes, cejuela, cuerdas lisas/entorchadas) | Cuerda + traste, cuerdas al aire / apagadas | Afinación, cejilla, orientación (tablatura / jugador), zurdo, trastes visibles |
| Bajo | Mástil de bajo (4/5/6 cuerdas) | Igual que guitarra | Igual (afinaciones de bajo) |
| Banjo | Mástil de banjo de 5 cuerdas (5ª corta desde el traste 5) | Igual | Igual (afinaciones de banjo) |
| Mandolina | Mástil con **órdenes dobles** | Igual (se marca el orden) | Igual (GDAE…) |
| Ukelele | Mástil corto, afinación reentrante | Igual | Igual (GCEA, G grave, barítono) |
| Flauta dulce | Flauta de pico vertical (madera), agujero de pulgar trasero, agujeros dobles 6–7 | Agujeros tapados / medio tapados / pulgar pinzado | Tamaño (sopranino, soprano en Do, alto, tenor, bajo); digitación barroca / alemana |
| Tin whistle | Tubo metálico con boquilla, 6 agujeros | Agujeros tapados / medio tapados, 2ª octava | Afinación (Re soprano por defecto, Do, Si♭, Mi♭, Fa, Sol, Re grave) |

Requisitos de interfaz:
- **El usuario elige qué instrumentos ver** (pueden ser varios a la vez) y **a qué
  pista se asigna cada uno**. Se propone una asignación automática al abrir.
- **Posición y tamaño**:
  - abajo en grande;
  - abajo en pequeño;
  - a la derecha en vertical (guitarras y flautas).
  - **El piano siempre va abajo.**
- **Capas de anotación**, que se combinan:
  - solo posiciones;
  - nombre de las notas;
  - digitación;
  - acorde (nombre y forma);
  - escala.
  - Cada capa solo se ofrece si la partitura trae ese dato. Por ejemplo, la capa de
    acordes solo aparece si hay acordes.
- Bonita y adaptable: funciona del móvil a una pantalla grande y con los dos temas.
- **Ligero** (todo en el navegador): disponible para todas las cuentas y en `/editor`
  sin cuenta.

## 2. Qué ofrece ya el código

- **AlphaTab**:
  - `api.activeBeatsChanged` da los beats que suenan en ese instante en todas las pistas
    y voces;
  - `api.tickCache.findBeat(Set<track>, tick)` da el beat bajo el cursor en pausa;
  - `api.playedBeatChanged` ya se usa en el visor.
- **Modelo de la partitura**:
  - nota: `string`, `fret`, `realValue` (MIDI que suena), `leftHandFinger` y
    `rightHandFinger`, `isDead`, `isGhost`, `isTieDestination`, `harmonicType`;
  - pentagrama (`staff`): `tuning`, `capo`, `transpositionPitch`, `chords` y
    `isPercussion`;
  - pista: `playbackInfo.program` (GM) y `staves` (el piano suele traer 2: mano derecha
    y mano izquierda);
  - acorde (`Chord`) de Guitar Pro: `strings`, `firstFret` y `barreFrets`.
- **Musix**:
  - acordes propios en `beat.chordId` (`lib/chords.ts`: fundamental y calidad, en
    notación americana o española);
  - escalas por rango de compases (`lib/scales.ts`);
  - colores de pista (`trackColors`);
  - preferencias por proyecto (`loadPrefs`/`prefsKey`, que también se exportan en el
    `.mu6`).
- **Paneles**: regiones izquierda, derecha y abajo (`RegionPanel`, `viewConfig.ts`).
  Los instrumentos **no** van en ese sistema de bloques, porque necesitan tamaños
  propios (grande/pequeño, vertical). Tienen un *dock* propio que convive con esas
  regiones.
- `ScoreViewer.tsx` tiene unas 5 800 líneas. **Todo lo nuevo va fuera**; el visor solo
  monta `<InstrumentDock … />` y le pasa el `api` y unos pocos datos.

## 3. Arquitectura y contratos

```
apps/web/src/instruments/
  types.ts            ← contratos (WP0). No se cambian sin avisar a todos.
  registry.ts         ← catálogo: id, nombre, icono, posiciones permitidas, detección (WP0)
  store.ts            ← configuración por proyecto + preferencias globales (WP0)
  useActiveNotes.ts   ← fuente de notas: reproducción, pausa y selección (WP0)
  autoAssign.ts       ← propone instrumento y pista al abrir (WP0, la parte de cuerdas la da WP3)
  InstrumentDock.tsx  ← contenedor: abajo grande/pequeño, derecha vertical, varios a la vez (WP0)
  InstrumentsPanel.tsx← panel «Instrumentos»: añadir, asignar, mostrar/ocultar, ajustes (WP0)
  piano/              ← WP1
  fretted/            ← WP2 (dibujo del mástil y pieles de los 5 instrumentos)
  stringLogic/        ← WP3 (afinaciones, digitación automática, formas de acorde)
  winds/              ← WP4 (flauta dulce y tin whistle: dibujo + tablas de digitación)
  annotations/        ← WP5 (nombres, acordes, escala)
```

### 3.1 Tipos compartidos

**La fuente de verdad es `apps/web/src/instruments/types.ts`** (lo de abajo es el
resumen del primer borrador). Diferencias importantes ya fijadas en WP0:
- **Cuerdas en convención de tablatura: 1 = la más aguda = `tuning[0]`.** En el modelo
  de AlphaTab `note.string` va al revés (1 = la más grave); `frames.ts` lo convierte.
- `ActiveNote.attack` (id del beat) sirve de `key` para reanimar notas repetidas.
- `ActiveNote.color` es el color de la pista; el piano lo sustituye por el de la mano.
- `ActiveNote.hand` solo se rellena en el piano.
- `InstrumentFrame.sequence`: toda la música de las fuentes en orden de partitura (el
  mismo objeto mientras no se edite) para memoizar la digitación automática.
- `InstrumentFrame.trackStrings`: afinación y cejilla de la pista si es de cuerda.
- Contrato de cuerdas (WP2 ↔ WP3) en `stringLogic/index.ts`: `TUNINGS`, `Position`,
  `positionsFor(frame, tuning, capo, opts)`, `ChordShape`, `chordShape(chord, tuning, capo)`.
- Opciones de cada instrumento: `PianoOptions` (piano/index.tsx), `FrettedOptions`
  (fretted/index.tsx), `RecorderOptions` y `WhistleOptions` (winds/index.tsx).
- Banco de pruebas: `/dev/instruments?kind=guitar&sample=c-chord-tab&layers=chord&animate=1`
  (solo en `npm run dev`). Frames de ejemplo en `samples.ts`.

```ts
export type InstrumentKind =
  | "piano" | "guitar" | "bass" | "banjo" | "mandolin" | "ukulele" | "recorder" | "whistle";

export type DockPlacement = "bottom-large" | "bottom-small" | "right";

/** Una nota que suena ahora (o bajo el cursor en pausa). */
export interface ActiveNote {
  midi: number;            // altura que SUENA (note.realValue, sin el pitch global de reproducción)
  string?: number;         // 1 = la más aguda (convención de AlphaTab); solo en pistas de cuerda
  fret?: number;           // traste escrito (sin sumar la cejilla)
  finger?: number;         // 0–4 (pulgar–meñique) si la partitura lo trae
  hand?: "right" | "left"; // piano
  sourceId: string;        // de qué fuente viene (pista/pentagrama/voz)
  color: string;           // color resuelto (pista o mano)
  tied: boolean;           // continúa una ligadura (no es ataque nuevo)
  dead: boolean;           // nota apagada (x)
  ghost: boolean;
}

/** De dónde salen las notas de un instrumento. */
export interface NoteSource {
  track: number;
  staff?: number;          // si se omite, todos los pentagramas de la pista
  voice?: number;          // si se omite, todas las voces
  hand?: "right" | "left"; // piano: a qué mano va
}

export interface ChordInfo {
  name: string;                  // ya en la notación elegida (C / Do)
  pitchClasses: number[];        // para resaltar en piano y escala
  diagram?: { strings: number[]; firstFret: number; barreFrets: number[] }; // si viene del GP
}

export interface InstrumentFrame {
  notes: ActiveNote[];
  chord: ChordInfo | null;
  scale: { tonic: number; pitchClasses: number[] } | null;
  playing: boolean;
}

export type AnnotationLayer = "names" | "fingers" | "chord" | "scale";

/** Una instancia visible: piano, guitarra… con su configuración. */
export interface VisualizerConfig {
  id: string;
  kind: InstrumentKind;
  visible: boolean;
  placement: DockPlacement;              // el piano solo admite bottom-*
  sources: NoteSource[];                 // piano: hasta 2 (derecha/izquierda)
  annotations: AnnotationLayer[];
  options: Record<string, unknown>;      // propias del instrumento (afinación, cejilla, colores…)
}

/** Lo que recibe cada componente de instrumento. */
export interface InstrumentViewProps<O = Record<string, unknown>> {
  frame: InstrumentFrame;
  options: O;
  orientation: "horizontal" | "vertical";
  size: "large" | "small";
  annotations: AnnotationLayer[];
  notation: "american" | "spanish";
  width: number;                         // px disponibles (el dibujo se adapta)
  height: number;
}

/** Entrada del catálogo (registry.ts). Cada paquete rellena la suya. */
export interface InstrumentDefinition<O = Record<string, unknown>> {
  kind: InstrumentKind;
  label: string;
  placements: DockPlacement[];
  defaultOptions: O;
  View: React.ComponentType<InstrumentViewProps<O>>;
  Settings: React.ComponentType<{ options: O; onChange: (o: O) => void; track?: unknown }>;
  /** 0–1: cuánto encaja una pista con este instrumento (para la asignación automática). */
  matchTrack(track: unknown): number;
}
```

### 3.2 Reglas comunes (para que todos los instrumentos se comporten igual)

- **Altura**:
  - se usa la que suena (`realValue`), sin el «Pitch» global de reproducción.
  - En pistas de cuerda, la **posición** sale de `string`/`fret` de la partitura; la
    cejilla se suma solo al calcular la altura.
  - Los vientos aplican la transposición del instrumento: la flauta soprano suena una
    octava por encima de lo escrito.
- **Notas fuera de rango**:
  - cada instrumento busca el **desplazamiento de octava** que deja más notas de la
    fuente dentro de su rango. Se calcula una vez por asignación y el usuario puede
    fijarlo.
  - Lo que queda fuera se dibuja como aviso (flecha o gris), nunca se calla.
- **Ligaduras**: la nota ligada sigue marcada pero sin «ataque». Las teclas no
  vuelven a bajar.
- **En pausa**: se muestra el beat bajo el cursor de reproducción. En modo edición, el
  beat seleccionado.
- **Color**:
  - por defecto, el color de la pista (`trackColors`);
  - piano: un color por mano (por defecto teal de marca para la derecha y ámbar para la
    izquierda).
- **Notación de los nombres**: la del proyecto (`chordNotation`: C o Do).
- **Rendimiento**:
  - cada dibujo tiene una **capa estática** (madera, trastes, teclas), memorizada y
    con filtros SVG si hace falta;
  - y una **capa dinámica** ligera, sin filtros, con las notas activas.
  - Las actualizaciones van con `requestAnimationFrame`.
- **«Reducir movimiento»**: sin animaciones de pulsación, solo color.

## 4. Diseño de cada instrumento

### 4.1 Piano (WP1)
- **Dibujo**:
  - 88 teclas con gradientes (marfil y ébano), fieltro rojo y sombra interior.
  - Una tecla pulsada **baja 2–3 px**, se rellena con el color de su mano y lleva un
    brillo suave.
- **Rango**:
  - «Automático»: abarca las notas de las fuentes, ajustado a Do y con un mínimo de
    2 octavas.
  - «Completo» (88 teclas).
  - «Manual» (desde/hasta).
  - En pantallas estrechas, el teclado se desplaza solo hacia lo que suena.
- **Dos manos**, configurables. La propuesta automática elige la primera que encaje:
  1. una pista con 2 pentagramas: el pentagrama 0 es la mano derecha y el 1 la
     izquierda;
  2. dos pistas distintas;
  3. una sola pista separada por **voz** (voz 1 / voz 2);
  4. una sola pista separada por **punto de corte** (Do central por defecto).
- **Anotaciones**:
  - nombre de nota sobre la tecla;
  - digitación (1–5) si la partitura la trae;
  - acorde: notas del acorde marcadas con un punto tenue;
  - escala: teclas de la escala con un tinte suave.
- Tamaños: grande (unos 170 px de alto) y pequeño (unos 90 px). Siempre abajo.

### 4.2 Mástil común (WP2): guitarra, bajo, banjo, mandolina, ukelele
- **Geometría real**:
  - los trastes se espacian con la regla de 2^(1/12) (cada traste es 1/17,817 del
    resto), así que el dibujo se parece al instrumento de verdad.
  - Se ven los trastes 0–12, 0–15 o 0–22, o una **ventana automática** alrededor de
    lo que suena.
- **Materiales por instrumento**:
  - guitarra: diapasón de palosanto, cejuela de hueso, trastes de níquel y puntos en
    3-5-7-9-12(doble)-15-17-19-21;
  - bajo: diapasón más ancho y cuerdas gruesas entorchadas;
  - banjo: 5ª cuerda corta con su clavija en el traste 5;
  - mandolina: 4 órdenes dobles y puntos en 5-7-10-12-15;
  - ukelele: diapasón corto y 12–15 trastes.
  - Las cuerdas tienen grosor según calibre; las entorchadas llevan textura.
- **Orientación**:
  - **«Vista tablatura»**: la cuerda aguda arriba, como en la tab. Es la opción por
    defecto en horizontal.
  - **«Vista de jugador»**: la cuerda grave arriba, como al mirar el propio mástil.
  - Opción **zurdo** (espejo).
  - En vertical (dock derecho), la cejuela va arriba, como un diagrama de acorde.
- **Marcas**:
  - punto en cuerda/traste con el dedo o el nombre según las capas;
  - «O» en la cejuela para la cuerda al aire y «X» para la apagada;
  - la **cejilla** se dibuja como barra y los números de traste pueden ser relativos
    a ella o absolutos.
- **Acorde**:
  - forma del acorde en fantasma detrás de las notas y etiqueta con el nombre;
  - si el GP trae diagrama se usa ese; si no, la forma que calcule WP3.

### 4.3 Lógica de cuerdas (WP3, sin interfaz, con pruebas)
- **Afinaciones**:
  - guitarra: estándar, Drop D, Drop C, DADGAD, Open G, Open D, medio tono abajo;
  - bajo: 4, 5 y 6 cuerdas, más Drop D;
  - banjo: Open G (gDGBD), Double C, D;
  - mandolina: GDAE;
  - ukelele: GCEA reentrante, G grave, barítono DGBE.
  - Por defecto se usa la **afinación de la pista** si es de cuerda; si no, la estándar
    del instrumento.
- **Digitación automática** (pistas sin tablatura, p. ej. una melodía asignada a la
  guitarra):
  - programación dinámica sobre la secuencia de beats;
  - coste: apertura de mano (≤ 4 trastes; 5 en el bajo), salto de posición respecto al
    beat anterior, preferencia por posiciones bajas y cuerdas al aire;
  - se puede pedir que prefiera una **posición** (traste de inicio).
  - Se calcula por asignación y se recalcula al editar (con *debounce*).
- **Formas de acorde**:
  - generador genérico a partir de las notas del acorde y la afinación: cubre todas las
    notas, fundamental en el bajo si se puede, apertura ≤ 4 y puntuado;
  - así sirve para cualquier afinación de los 5 instrumentos sin tablas a mano.
- **Detección del instrumento** de una pista de cuerda, por afinación y número de
  cuerdas: EADGBE → guitarra; EADG → bajo; gDGBD → banjo; GDAE en G3–E5 → mandolina;
  GCEA con G4 → ukelele.
- **Pruebas** (vitest):
  - digitar «Für Elise» o una escala de Do en la guitarra da posiciones tocables;
  - los acordes C, G, Am, F, Dm7 dan las formas conocidas en guitarra y ukelele;
  - cada afinación produce las alturas esperadas.

### 4.4 Vientos (WP4): flauta dulce y tin whistle
- **Flauta dulce**:
  - dibujo vertical en madera de peral/arce con cabeza, bisel, anillos de unión y
    agujeros 6–7 dobles;
  - el **pulgar trasero** se dibuja aparte, como un círculo al lado; el pinzado (2ª
    octava) se ve como medio círculo.
  - Tablas de digitación **barroca** (por defecto) y **alemana**, del Do grave al Re
    agudo (2 octavas y un tono). Incluyen alteraciones con medios agujeros y
    horquillas.
  - Tamaños: sopranino (Fa), soprano (Do, por defecto), alto (Fa), tenor (Do), bajo
    (Fa). Las tablas son relativas a la tónica, así que las de alto y bajo son las de
    soprano trasladadas.
- **Tin whistle**:
  - tubo de níquel con boquilla de plástico y 6 agujeros;
  - tabla relativa a la tónica: 1ª y 2ª octava con indicador «soplar más fuerte», Do
    natural con medio agujero (OXX OOO) y alteraciones con medio agujero;
  - afinaciones: **Re soprano (por defecto)**, Do, Si♭, Mi♭, Fa, Sol, Re grave.
- **Comunes**:
  - un agujero tapado se dibuja como yema en el color de la pista; uno medio tapado,
    como semicírculo;
  - etiqueta con la nota y la octava.
  - **Instrumentos monofónicos**: si la fuente trae acordes, se toma la nota más
    aguda. Se puede elegir voz.
  - En horizontal (dock abajo) el dibujo gira 90°.
- **Pruebas**: cada nota de la escala da la digitación de la tabla de referencia y las
  notas sin digitación dan «fuera de rango».

## 5. Interfaz

- **Barra del editor**: botón **«Instrumentos»** (icono propio) que abre/cierra el
  dock. Su menú desplegable abre el **panel de instrumentos**:
  - **Añadir**: rejilla de 8 tarjetas con la miniatura de cada instrumento.
  - **Lista de instrumentos añadidos**, cada uno con:
    - ojo (mostrar/ocultar);
    - pista asignada (con su color);
    - posición: «Abajo grande», «Abajo pequeño» o «Derecha»;
    - capas de anotación (solo las disponibles);
    - engranaje → ajustes propios (afinación, cejilla, orientación, tamaño de flauta,
      rango del piano, manos…).
- **Dock**:
  - **abajo**: los grandes apilados a todo el ancho; los pequeños, uno al lado de otro
    si caben;
  - **derecha**: columnas verticales (mástil de pie y flautas de pie), varias en fila.
  - Cada tarjeta lleva una cabecera fina con el nombre, la pista, el acorde actual y
    accesos rápidos (tamaño, posición, ocultar, ajustes).
  - Se puede plegar como las regiones actuales.
- **Adaptable**:
  - por debajo de unos 768 px todo va abajo y pequeño;
  - el mástil muestra una ventana de trastes y el piano se desplaza;
  - los dibujos escalan con el ancho, en SVG con `viewBox`.
- **Temas**:
  - los dibujos tienen colores propios (madera, metal, marfil);
  - el marco y las etiquetas siguen el tema claro/oscuro.
- **Accesibilidad**: `aria-label` con lo que suena («Guitarra: Do en 2ª cuerda,
  traste 1») y «reducir movimiento».

## 6. Persistencia

- **Por proyecto**: `visualizers: VisualizerConfig[]` dentro de las preferencias del
  proyecto. Viaja también en el `.mu6`, igual que `trackColors`. En `/editor` sin
  cuenta se guarda con el borrador local.
- **Global** (`localStorage` `musix_instruments`): dock abierto o plegado, último
  tamaño elegido e instrumentos favoritos para proponerlos en proyectos nuevos.
- **Primera vez en un proyecto**: se proponen instrumentos con `autoAssign`, por
  programa GM y afinación. Ejemplos: pista de piano → piano a dos manos; pista con
  tablatura EADGBE → guitarra; programa 74 → flauta dulce. Se proponen **ocultos**:
  aparecen al pulsar el botón, no sorprenden al abrir.

## 7. Paquetes de trabajo y orden

| Paquete | Quién | Toca | Depende de | Entrega |
|---|---|---|---|---|
| **WP0 Fundaciones** | yo, primero | `instruments/` (núcleo), 1 punto de montaje en `ScoreViewer.tsx`, vitest, partituras de prueba | — | Contratos, fuente de notas, dock, panel, asignación, instrumento «depuración» que lista notas, pruebas e2e base |
| **WP1 Piano** | agente A | `instruments/piano/` | WP0 | Teclado, dos manos, rango, anotaciones |
| **WP2 Mástil** | agente B | `instruments/fretted/` | WP0 (usa `Position[]` de WP3; mientras tanto, un stub) | Dibujo de los 5 instrumentos de cuerda, orientación, zurdo, cejilla, acorde fantasma |
| **WP3 Lógica de cuerdas** | agente C | `instruments/stringLogic/` | WP0 | Afinaciones, digitación automática, formas de acorde, detección, pruebas |
| **WP4 Vientos** | agente D | `instruments/winds/` | WP0 | Flauta dulce + tin whistle: dibujo, tablas, afinaciones, pruebas |
| **WP5 Integración y anotaciones** | yo, al final | `instruments/annotations/`, ajustes finales | WP1–4 | Nombres, digitación, acordes, escala; repaso visual, e2e, docs, despliegue |

- WP1–WP4 van **en paralelo**, cada uno en su *worktree* de git y solo en su carpeta.
- WP0 deja en `registry.ts` una entrada provisional por instrumento, para que nadie
  tenga que tocar ficheros comunes.
- El contrato entre WP2 y WP3:
  ```ts
  interface Position { string: number; fret: number; midi: number; finger?: number }
  stringLogic.positionsFor(frame, tuning, capo): Position[]
  ```
- Cada paquete entrega:
  - `npm run build` en verde;
  - sus pruebas (`npm test`);
  - una página de muestra en `/dev/instruments` (solo en desarrollo) que pinta el
    instrumento con frames de ejemplo, tamaños y orientaciones;
  - capturas en grande, pequeño y vertical, en los dos temas.
- Revisión e integración: reviso cada paquete, lo fusiono en `dev` y la CI pasa.
  Despliegue a producción solo con tu visto bueno.

## 8. Pruebas

- **Unitarias (vitest, nuevo en `apps/web`)**: digitación de cuerdas, formas de
  acorde, tablas de vientos, ajuste de octava, separación de manos del piano. La CI
  añade `npm test`.
- **e2e (Playwright, como hasta ahora)**: partituras de prueba:
  - piano a 2 pentagramas;
  - guitarra con tablatura y acordes GP;
  - melodía sin tablatura (digitación automática y vientos);
  - bajo de 5 cuerdas;
  - banjo, ukelele y mandolina.
- **Qué se comprueba en e2e**:
  - durante la reproducción, el instrumento marca las notas del beat activo;
  - en pausa sigue al cursor;
  - cambiar afinación o cejilla mueve las posiciones;
  - las capas solo aparecen si hay datos;
  - el piano nunca se ofrece a la derecha.
- **Rendimiento**: reproducir 60 s con 3 instrumentos visibles sin tirones. Se mide el
  tiempo por frame.

## 9. Riesgos y decisiones tomadas por defecto

- **`activeBeatsChanged` y pistas ocultas**: hay que confirmar en WP0 que trae beats de
  pistas no renderizadas. Si no, se usa `tickCache` por pista en cada
  `playerPositionChanged`.
- **«Visión de tablatura»**: se interpreta como la orientación con la cuerda aguda
  arriba (como la tab), frente a la vista de jugador. Si se quería además una tira de
  tablatura bajo el mástil, se añade en WP5.
- **La digitación automática no siempre coincide con la humana**. Por eso se puede
  fijar una posición preferida y, si la pista ya trae tablatura, siempre manda la
  tablatura.
- **Varios instrumentos a la vez**: sí, sin límite estricto. La interfaz sugiere 3 como
  máximo en pantallas medianas.
- **Fuera de alcance de esta primera versión**: batería, violín y otros arcos,
  armónica, saxo; bends y slides animados (se marcan con una flecha simple);
  entrada de notas tocando el instrumento dibujado. Quedan apuntados como siguiente
  paso.

## 10. Limitaciones conocidas (tras WP5)

- Las anotaciones (nombres, dedos, acorde, escala) las dibuja cada vista; no hizo falta
  la carpeta común `annotations/`.
- Banjo y mandolina: si la pista trae un diagrama de acorde de otro instrumento, se
  ignora y se calcula la forma propia. La 5.ª cuerda del banjo no se mueve con la
  cejilla (cejilla parcial pendiente).
- La forma del acorde aún no guía la colocación de las notas sueltas; los dedos que
  calcula la digitación automática no se muestran (solo los de la partitura).
- `SequenceStep` aún no guarda el instante exacto de cada paso (`at`): con varias voces
  a la vez, el orden de la secuencia es aproximado.
- Digitaciones de vientos por revisar con un músico: Do natural en tin whistle
  (horquilla frente a medio agujero), Re de la 2.ª octava, y algunas posiciones agudas de
  la flauta barroca.
- Rendimiento: con los 8 instrumentos a la vez, unas 5 tareas de ~50 ms cada 4 s; con
  uno o dos, ninguna.
