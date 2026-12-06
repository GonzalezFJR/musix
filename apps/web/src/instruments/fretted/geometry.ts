// Geometría del mástil (funciones puras, con pruebas en geometry.test.ts).
//
// Dos ejes: «a lo largo» (de la cejuela hacia el cuerpo) y «a lo ancho» (de cuerda a
// cuerda). En horizontal, a lo largo = x; en vertical, a lo largo = y. Todo se calcula
// ya en coordenadas de pantalla: el espejo del zurdo y la vista tablatura/jugador solo
// cambian el sentido de cada eje, nunca giran los textos.

/** Distancia de la cejuela al traste n, como fracción del tiro (regla de 2^(1/12)). */
export const fretDistance = (n: number) => 1 - Math.pow(2, -n / 12);

/** Ventana de trastes visible: el traste `lo` (0 = cejuela) a un lado y el `hi` al otro. */
export interface FretWindow {
  lo: number;
  hi: number;
}

export interface LayoutInput {
  orientation: "horizontal" | "vertical";
  width: number;
  height: number;
  /** Número de cuerdas (u órdenes, en la mandolina). */
  strings: number;
  view: "tab" | "player";
  leftHanded: boolean;
  size: "large" | "small";
  /** Separación máxima entre cuerdas (px): un ukelele no ocupa lo mismo que un bajo. */
  maxSpacing: number;
  /** Margen del diapasón fuera de la primera y última cuerda, en separaciones. */
  edge: number;
  /** Reservar una fila para el nombre del acorde (vertical). */
  title: boolean;
}

export interface NeckLayout {
  horizontal: boolean;
  width: number;
  height: number;
  /** Coordenadas (eje del mástil) de los trastes lo y hi de la ventana; a1 < a0 si el mástil va al revés. */
  a0: number;
  a1: number;
  /** Bordes del diapasón en el eje transversal (b0 < b1). */
  b0: number;
  b1: number;
  /** Coordenada transversal de cada cuerda; índice 0 = cuerda 1 (la más aguda). */
  strings: number[];
  spacing: number;
  /** Hueco antes de la cejuela (para las marcas O / X). */
  nutMargin: number;
  /** Centro de la franja de números de traste (eje transversal). */
  numbers: number;
  /** Dónde empieza el mástil (pala) a lo largo, desde el borde de la cejuela: deja sitio al título. */
  headPad: number;
  /** Centro de la fila del título (eje del mástil, solo en vertical) o null. */
  title: number | null;
  /** Tamaño de letra de números y etiquetas. */
  font: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function computeLayout(p: LayoutInput): NeckLayout {
  const n = Math.max(1, p.strings);
  const font = p.size === "small" ? 9 : 10;
  if (p.orientation === "horizontal") {
    const strip = font + 5;
    const top = 3;
    const bottom = p.height - strip - 1;
    const spacing = Math.max(4, Math.min(p.maxSpacing, (bottom - top) / (n - 1 + 2 * p.edge)));
    const boardW = spacing * (n - 1 + 2 * p.edge);
    // Si sobra alto, el diapasón se centra (un ukelele es más estrecho que un bajo).
    const b0 = top + (bottom - top - boardW) / 2;
    const b1 = b0 + boardW;
    const first = b0 + spacing * p.edge;
    const strings = Array.from({ length: n }, (_, i) => (p.view === "tab" ? first + i * spacing : first + (n - 1 - i) * spacing));
    const nutMargin = clamp(spacing * 1.05, 16, 30);
    const end = 4;
    return {
      horizontal: true,
      width: p.width,
      height: p.height,
      a0: p.leftHanded ? p.width - nutMargin : nutMargin,
      a1: p.leftHanded ? end : p.width - end,
      b0,
      b1,
      strings,
      spacing,
      nutMargin,
      numbers: b1 + 1 + strip / 2,
      headPad: 0,
      title: null,
      font,
    };
  }
  // Vertical: cejuela arriba, como un diagrama de acordes; cuerda grave a la izquierda.
  const numW = 16;
  const titleH = p.title ? 22 : 0;
  const left = p.leftHanded ? 6 : numW + 4;
  const right = p.leftHanded ? p.width - numW - 4 : p.width - 6;
  const spacing = Math.max(4, Math.min(p.maxSpacing, (right - left) / (n - 1 + 2 * p.edge)));
  const boardW = spacing * (n - 1 + 2 * p.edge);
  const b0 = left + (right - left - boardW) / 2;
  const b1 = b0 + boardW;
  const first = b0 + spacing * p.edge;
  const last = b1 - spacing * p.edge;
  const strings = Array.from({ length: n }, (_, i) => (p.leftHanded ? first + i * spacing : last - i * spacing));
  const nutMargin = clamp(spacing * 0.8, 16, 26);
  return {
    horizontal: false,
    width: p.width,
    height: p.height,
    a0: titleH + nutMargin,
    a1: p.height - 6,
    b0,
    b1,
    strings,
    spacing,
    nutMargin,
    numbers: p.leftHanded ? b1 + 4 + numW / 2 : b0 - 4 - numW / 2,
    headPad: titleH,
    title: p.title ? titleH / 2 + 2 : null,
    font,
  };
}

/** Coordenada (eje del mástil) del traste f con la ventana dada. Admite trastes y ventanas fraccionarios. */
export function fretCoord(layout: Pick<NeckLayout, "a0" | "a1">, win: FretWindow, f: number): number {
  const d0 = fretDistance(win.lo);
  const span = fretDistance(win.hi) - d0 || 1e-6;
  return layout.a0 + ((fretDistance(f) - d0) / span) * (layout.a1 - layout.a0);
}

/** Punto de pantalla a partir de (a lo largo, a lo ancho). */
export function pt(layout: Pick<NeckLayout, "horizontal">, along: number, across: number): [number, number] {
  return layout.horizontal ? [along, across] : [across, along];
}

/**
 * Cuántos trastes caben con comodidad en la ventana automática: celdas de aproximadamente
 * el doble de la separación entre cuerdas (y no menos de 30 px), entre 5 y maxFret.
 */
export function preferredSpan(layout: NeckLayout, maxFret: number): number {
  const len = Math.abs(layout.a1 - layout.a0);
  const ideal = Math.max(30, layout.spacing * 1.9);
  return clamp(Math.round(len / ideal), Math.min(5, maxFret), maxFret);
}

/**
 * Ventana automática. `required` son las casillas que tienen que verse: un traste f > 0
 * exige ver la casilla entre f-1 y f; 0 exige ver la cejuela. Se mantiene la ventana
 * anterior mientras todo quepa (así no salta en cada nota) y, al moverse, se centra en lo
 * que suena. Si hay notas bajas se incluye la cejuela.
 */
export function autoWindow(required: number[], prev: FretWindow | null, span: number, maxFret: number): FretWindow {
  span = clamp(Math.round(span), 1, maxFret);
  const samePrev = prev && prev.hi - prev.lo === span && prev.lo >= 0 && prev.hi <= maxFret;
  if (!required.length) return samePrev ? prev! : { lo: 0, hi: span };
  const req = required.map((r) => clamp(Math.round(r), 0, maxFret));
  const needLo = Math.min(...req.map((r) => Math.max(0, r - 1)));
  // Una casilla de margen tras la nota más alta (si el mástil da para ello).
  const needHi = Math.min(maxFret, Math.max(...req, 1) + 1);
  const fits = (w: FretWindow) => w.lo <= needLo && w.hi >= needHi && (w.lo === 0 || !req.includes(0));
  if (samePrev && fits(prev!)) return prev!;
  if (req.includes(0) || needHi <= span) return { lo: 0, hi: Math.max(span, needHi) };
  if (needHi - needLo > span) return { lo: needLo, hi: needHi };
  let lo = Math.round((needLo + needHi) / 2 - span / 2);
  lo = clamp(lo, needHi - span, needLo);
  lo = clamp(lo, 0, maxFret - span);
  // A un traste de la cejuela no compensa dejarla fuera.
  if (lo === 1) return { lo: 0, hi: Math.max(span, needHi) };
  return { lo, hi: lo + span };
}

/**
 * Grosor relativo de una cuerda según su altura (calibre en pulgadas): a igual tiro,
 * cuanto más grave, más gruesa. refGauge es el calibre de la nota refMidi y perOctave
 * cuánto engorda cada octava hacia abajo.
 */
export function stringGauge(midi: number, g: { refMidi: number; refGauge: number; perOctave: number }): number {
  return g.refGauge * Math.pow(g.perOctave, (g.refMidi - midi) / 12);
}
