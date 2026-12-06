// Rango y ventana del teclado (funciones puras, con pruebas en range.test.ts).
//
// Trabajamos con dos medidas:
// - MIDI (21 = La0 … 108 = Do8, las 88 teclas);
// - «índice de blanca»: posición de una tecla blanca contando desde MIDI 0. Sirve para
//   colocar las teclas en horizontal (todas las blancas miden lo mismo).
import { isBlackKey, pc } from "../theory";

export const PIANO_LOW = 21; // La0
export const PIANO_HIGH = 108; // Do8

export type RangeMode = "auto" | "full" | "manual";

export interface KeyRange {
  /** MIDI de la tecla más grave (siempre blanca). */
  low: number;
  /** MIDI de la tecla más aguda (siempre blanca). */
  high: number;
}

// Blancas de la octava con clase de altura menor que p.
const WHITES_BEFORE = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
const WHITE_PCS = [0, 2, 4, 5, 7, 9, 11];

/**
 * Blancas por debajo de `midi`. Para una blanca es su índice; una negra queda en la
 * frontera entre la blanca `whitesBelow(m) - 1` y la blanca `whitesBelow(m)`.
 */
export function whitesBelow(midi: number): number {
  return Math.floor(midi / 12) * 7 + WHITES_BEFORE[pc(midi)];
}

/** MIDI de la blanca con índice `i`. */
export function whiteMidi(i: number): number {
  return Math.floor(i / 7) * 12 + WHITE_PCS[((i % 7) + 7) % 7];
}

/** Número de teclas blancas de un rango. */
export function whiteCount(r: KeyRange): number {
  return whitesBelow(r.high) - whitesBelow(r.low) + 1;
}

const clampMidi = (m: number) => Math.max(PIANO_LOW, Math.min(PIANO_HIGH, Math.round(m)));

/** Ajusta un extremo a tecla blanca (hacia fuera del rango). */
const whiteDown = (m: number) => (isBlackKey(m) ? m - 1 : m);
const whiteUp = (m: number) => (isBlackKey(m) ? m + 1 : m);

/** Rango por defecto si la pieza aún no tiene notas: Do3–Do6. */
export const DEFAULT_RANGE: KeyRange = { low: 48, high: 84 };

/**
 * Rango del teclado según las opciones:
 * - "auto": lo que suena en la pieza ampliado a Do por abajo y a Do por arriba,
 *   con un mínimo de 2 octavas y limitado a las 88 teclas;
 * - "full": las 88 teclas;
 * - "manual": low..high (se ordenan, se limitan y se ajustan a teclas blancas).
 */
export function pianoRange(
  opts: { range: RangeMode; low: number; high: number },
  sourceRange: { min: number; max: number } | null,
): KeyRange {
  if (opts.range === "full") return { low: PIANO_LOW, high: PIANO_HIGH };
  if (opts.range === "manual") {
    let low = clampMidi(Math.min(opts.low, opts.high));
    let high = clampMidi(Math.max(opts.low, opts.high));
    if (high - low < 11) high = Math.min(PIANO_HIGH, low + 11);
    if (high - low < 11) low = Math.max(PIANO_LOW, high - 11);
    return { low: whiteDown(low), high: whiteUp(high) };
  }
  if (!sourceRange) return { ...DEFAULT_RANGE };
  let low = sourceRange.min - pc(sourceRange.min); // Do por debajo
  let high = sourceRange.max + ((12 - pc(sourceRange.max)) % 12); // Do por encima
  // Mínimo 2 octavas: se amplía por octavas alternando arriba y abajo.
  let up = true;
  while (high - low < 24) {
    if ((up && high + 12 <= PIANO_HIGH + 11) || low - 12 < PIANO_LOW - 11) high += 12;
    else low -= 12;
    up = !up;
  }
  low = Math.max(PIANO_LOW, low);
  high = Math.min(PIANO_HIGH, high);
  // Si al limitar se quedó corto, se completa por el otro lado.
  if (high - low < 24) {
    if (low === PIANO_LOW) high = Math.min(PIANO_HIGH, Math.max(high, 48));
    else low = Math.max(PIANO_LOW, Math.min(low, 84));
  }
  return { low: whiteDown(low), high: whiteUp(high) };
}

/**
 * Amplía un rango por octavas (abajo y arriba, alternando) hasta tener al menos
 * `minWhites` teclas blancas o llegar a las 88. Sirve para que en pantallas anchas
 * el modo automático no dibuje teclas gordísimas.
 */
export function expandRange(r: KeyRange, minWhites: number): KeyRange {
  let { low, high } = r;
  let down = true;
  let guard = 0;
  while (whiteCount({ low, high }) < minWhites && (low > PIANO_LOW || high < PIANO_HIGH) && guard++ < 20) {
    if ((down && low > PIANO_LOW) || high >= PIANO_HIGH) low = Math.max(PIANO_LOW, low - 12);
    else high = Math.min(PIANO_HIGH, high + 12);
    down = !down;
  }
  return { low: whiteDown(low), high: whiteUp(high) };
}

export interface KeyboardPlan {
  /** Teclas que se dibujan (todas; si hay ventana, se desplaza por ellas). */
  extent: KeyRange;
  /** Ancho de cada tecla blanca (px). */
  whiteWidth: number;
  /** Blancas que caben a la vista si hay ventana; null si se ve todo el rango. */
  windowWhites: number | null;
  /** Margen izquierdo para centrar el teclado si sobra sitio (px). */
  offsetX: number;
}

/** Ancho mínimo de una blanca antes de pasar a ventana (px). */
export const MIN_WHITE = 10;

/**
 * Decide cómo cabe el teclado en `width` px con teclas de `keyHeight` px de largo:
 * - en "auto" amplía el rango si las teclas saldrían demasiado anchas;
 * - en "auto"/"full", si las blancas quedarían de menos de MIN_WHITE px, muestra una
 *   ventana que se desplaza (en vez de comprimir el teclado);
 * - en "manual" se ve siempre el rango completo (centrado si sobra sitio).
 */
export function planKeyboard(range: KeyRange, mode: RangeMode, width: number, keyHeight: number): KeyboardPlan {
  // Proporción de una tecla blanca real ≈ 1:6.5; dejamos algo más de anchura.
  const maxWhite = Math.max(MIN_WHITE + 2, keyHeight / 4.2);
  let extent = range;
  if (mode === "auto") extent = expandRange(range, Math.ceil(width / maxWhite));
  const whites = whiteCount(extent);
  if (mode !== "manual" && whites * MIN_WHITE > width) {
    // Ventana: blancas algo más anchas que el mínimo para que se lean bien.
    const target = Math.max(MIN_WHITE + 3, Math.min(20, keyHeight / 6));
    const windowWhites = Math.max(7, Math.floor(width / target));
    if (windowWhites < whites) return { extent, whiteWidth: width / windowWhites, windowWhites, offsetX: 0 };
  }
  const limit = mode === "manual" ? maxWhite * 1.6 : Infinity;
  const whiteWidth = Math.min(width / whites, limit);
  return { extent, whiteWidth, windowWhites: null, offsetX: (width - whiteWidth * whites) / 2 };
}

/** Blancas (índice) que ocupa una nota: la suya si es blanca; las dos vecinas si es negra. */
function whiteSpan(midi: number): [number, number] {
  const w = whitesBelow(midi);
  return isBlackKey(midi) ? [w - 1, w] : [w, w];
}

/**
 * Primera blanca visible de la ventana. Si todo lo que suena ya se ve (con una tecla
 * de margen), no se mueve; si no, se centra en lo que suena. Sin notas se queda donde
 * estaba (o en `fallbackMidi` la primera vez). Siempre dentro de `extent`.
 */
export function followWindow(
  extent: KeyRange,
  windowWhites: number,
  activeMidis: number[],
  prevStart: number | null,
  fallbackMidi: number,
): number {
  const first = whitesBelow(extent.low);
  const maxStart = first + whiteCount(extent) - windowWhites;
  const clamp = (s: number) => Math.max(first, Math.min(maxStart, Math.round(s)));
  const center = (lo: number, hi: number) => clamp((lo + hi) / 2 - (windowWhites - 1) / 2);
  const inside = activeMidis.filter((m) => m >= extent.low && m <= extent.high);
  if (!inside.length) {
    if (prevStart != null) return clamp(prevStart);
    const [a, b] = whiteSpan(fallbackMidi);
    return center(a, b);
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const m of inside) {
    const [a, b] = whiteSpan(m);
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
  }
  const margin = windowWhites > 6 ? 1 : 0;
  if (prevStart != null) {
    const s = clamp(prevStart);
    // En los extremos del teclado no hace falta margen: no hay más teclas que enseñar.
    const loOk = lo >= s + (s === first ? 0 : margin);
    const hiOk = hi <= s + windowWhites - 1 - (s === maxStart ? 0 : margin);
    if (loOk && hiOk) return s;
  }
  return center(lo, hi);
}
