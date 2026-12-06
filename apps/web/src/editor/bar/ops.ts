// Lógica pura del área «Compás»: rellenar/recortar voces con figuras correctas, marca
// de símil, saltos de línea forzados y multisilencios. Sin React ni DOM; se prueba con
// vitest sobre modelos de AlphaTab (ops.test.ts).
//
// Las duraciones se calculan aquí a partir de figura, puntillos y grupo irregular (no
// de `beat.displayDuration`), porque tras editar el modelo esos valores no se
// recalculan hasta el siguiente `score.finish`.
import * as alphaTab from "@coderline/alphatab";

import type { Bar, Beat, MasterBar, Score, Track } from "../types";

type Voice = alphaTab.model.Voice;
const M = alphaTab.model;
const D = M.Duration;

/** Ticks de una redonda (960 por negra, como AlphaTab). */
export const WHOLE_TICKS = 3840;

/** Ticks de una figura con puntillos (sin grupo irregular). */
export function figureTicks(duration: number, dots = 0): number {
  const base = duration > 0 ? WHOLE_TICKS / duration : WHOLE_TICKS * -duration;
  if (dots === 1) return base + base / 2;
  if (dots === 2) return base + base / 2 + base / 4;
  return base;
}

/** ¿El beat lleva un grupo irregular (tresillo, cinquillo…)? */
function hasTuplet(b: Beat): boolean {
  const n = b.tupletNumerator;
  const d = b.tupletDenominator;
  return n > 0 && d > 0 && !(n === 1 && d === 1);
}

/** Duración escrita de un beat en ticks (0 para las notas de adorno). */
export function beatTicks(b: Beat): number {
  if (b.graceType !== M.GraceType.None) return 0;
  const t = figureTicks(b.duration, b.dots);
  return hasTuplet(b) ? ((t * b.tupletDenominator) / b.tupletNumerator) | 0 : t;
}

/** ¿La voz tiene algo escrito? Las voces de relleno (beats vacíos sin notas) no cuentan. */
export function voiceHasContent(v: Voice): boolean {
  return v.beats.some((b) => !b.isEmpty || b.notes.length > 0);
}

/** Silencio de compás completo (una redonda de silencio sola llena cualquier métrica). */
function isFullBarRest(v: Voice): boolean {
  const real = v.beats.filter((b) => b.graceType === M.GraceType.None);
  return real.length === 1 && real[0].notes.length === 0 && real[0].duration === D.Whole && !hasTuplet(real[0]);
}

/** Capacidad del compás según su métrica, en ticks. */
export function barCapacity(mb: MasterBar): number {
  return mb.timeSignatureNumerator * (WHOLE_TICKS / mb.timeSignatureDenominator);
}

/** Lo escrito en una voz frente a lo que pide la métrica. */
export function voiceFill(v: Voice, mb: MasterBar = v.bar.masterBar): { content: number; capacity: number } {
  const capacity = barCapacity(mb);
  if (!voiceHasContent(v)) return { content: 0, capacity };
  if (isFullBarRest(v)) return { content: capacity, capacity };
  let content = 0;
  for (const b of v.beats) content += beatTicks(b);
  return { content, capacity };
}

/** Estado de duración de una voz: completa, le falta o le sobra (ticks de diferencia). */
export function fillState(v: Voice): { state: "ok" | "short" | "over" | "empty"; diff: number } {
  if (!voiceHasContent(v)) return { state: "empty", diff: 0 };
  const { content, capacity } = voiceFill(v);
  if (content === capacity) return { state: "ok", diff: 0 };
  return content < capacity ? { state: "short", diff: capacity - content } : { state: "over", diff: content - capacity };
}

// ── Reparto de una duración en figuras ───────────────────────────
export interface Piece {
  duration: alphaTab.model.Duration;
  dots: number;
  ticks: number;
  /** Grupo irregular (p. ej. 3:2 de un tresillo), si lo lleva. */
  tuplet?: { num: number; den: number };
}

const PLAIN: alphaTab.model.Duration[] = [D.Whole, D.Half, D.Quarter, D.Eighth, D.Sixteenth, D.ThirtySecond, D.SixtyFourth];
const MIN_TICKS = figureTicks(D.SixtyFourth); // 60

/** Métrica compuesta (6/8, 9/8, 12/8…): el pulso es una negra con puntillo, etc. */
export function isCompound(num: number, den: number): boolean {
  return den >= 8 && num > 3 && num % 3 === 0;
}

/**
 * Figuras que ocupan `length` ticks empezando en `start` (ticks desde el inicio del
 * compás), como se escribirían los silencios: de mayor a menor, cada una alineada a su
 * propia duración para no cruzar el pulso (en 4/4, tras una corchea va corchea, negra
 * y blanca; no una blanca con puntillo a destiempo). En métricas compuestas se usa el
 * pulso con puntillo (negra con puntillo en 6/8) y no se cruzan sus límites.
 *
 * `tuplet`: si lo escrito termina en un grupo irregular sin cerrar, primero se cierra
 * con silencios de ese mismo grupo. Devuelve `null` si no hay forma exacta de
 * escribirlo con figuras (p. ej. un resto que no es múltiplo de la semifusa).
 */
export function splitDuration(
  start: number,
  length: number,
  meter: { num: number; den: number },
  tuplet?: { duration: alphaTab.model.Duration; dots: number; num: number; den: number } | null,
): Piece[] | null {
  const out: Piece[] = [];
  let p = start;
  let r = length;
  if (r <= 0) return out;
  // Cerrar el grupo irregular pendiente.
  if (tuplet && (p % MIN_TICKS !== 0 || r % MIN_TICKS !== 0)) {
    const t = ((figureTicks(tuplet.duration, tuplet.dots) * tuplet.den) / tuplet.num) | 0;
    for (let i = 0; i < tuplet.num && t > 0 && r >= t && (p % MIN_TICKS !== 0 || r % MIN_TICKS !== 0); i++) {
      out.push({ duration: tuplet.duration, dots: tuplet.dots, ticks: t, tuplet: { num: tuplet.num, den: tuplet.den } });
      p += t;
      r -= t;
    }
  }
  if (p % MIN_TICKS !== 0 || r % MIN_TICKS !== 0) return null;

  const compound = isCompound(meter.num, meter.den);
  const pulse = compound ? figureTicks(D.Quarter, 1) * (8 / meter.den) : 0; // negra con puntillo en x/8
  type Cand = { duration: alphaTab.model.Duration; dots: number; ticks: number };
  const cands: Cand[] = [];
  for (const d of PLAIN) {
    const ticks = figureTicks(d);
    // En compuesta, ninguna figura sin puntillo mayor que el pulso (cruzaría su mitad).
    if (compound && ticks > pulse) continue;
    cands.push({ duration: d, dots: 0, ticks });
  }
  if (compound) {
    for (const d of PLAIN) {
      const ticks = figureTicks(d, 1);
      // Pulso con puntillo y sus múltiplos (negra con puntillo, blanca con puntillo…).
      if (ticks >= pulse && ticks % pulse === 0) cands.push({ duration: d, dots: 1, ticks });
    }
  }
  cands.sort((a, b) => b.ticks - a.ticks);

  // En compuesta, lo menor que el pulso no lo cruza (en 6/8, de la 3.ª a la 4.ª corchea
  // van dos corcheas, no una negra).
  const fits = (c: Cand) =>
    !compound || c.ticks >= pulse || Math.floor(p / pulse) === Math.floor((p + c.ticks - 1) / pulse);
  while (r > 0) {
    let pick = cands.find((c) => c.ticks <= r && p % c.ticks === 0 && fits(c));
    // A destiempo: la mayor que llegue al siguiente punto alineado.
    if (!pick) pick = cands.find((c) => c.ticks <= r && (p + c.ticks) % c.ticks === 0) ?? cands.find((c) => c.ticks <= r);
    if (!pick) return null;
    out.push({ duration: pick.duration, dots: pick.dots, ticks: pick.ticks });
    p += pick.ticks;
    r -= pick.ticks;
  }
  return out;
}

// ── Ids nuevos (ver docs/FORK.md: los ids del fichero no adelantan el contador) ──
export function maxBeatId(score: Score): number {
  let m = -1;
  for (const t of score.tracks)
    for (const st of t.staves) for (const b of st.bars) for (const v of b.voices) for (const bt of v.beats) if (bt.id > m) m = bt.id;
  return m;
}
export function maxNoteId(score: Score): number {
  let m = -1;
  for (const t of score.tracks)
    for (const st of t.staves)
      for (const b of st.bars) for (const v of b.voices) for (const bt of v.beats) for (const n of bt.notes) if (n.id > m) m = n.id;
  return m;
}
/** Generador de ids por encima de los existentes. */
export function idSource(score: Score): { beat: () => number; note: () => number } {
  let b = maxBeatId(score) + 1;
  let n = maxNoteId(score) + 1;
  return { beat: () => b++, note: () => n++ };
}
type Ids = ReturnType<typeof idSource>;

function restBeat(piece: Piece, ids: Ids): Beat {
  const b = new M.Beat();
  b.id = ids.beat();
  b.duration = piece.duration;
  b.dots = piece.dots;
  if (piece.tuplet) {
    b.tupletNumerator = piece.tuplet.num;
    b.tupletDenominator = piece.tuplet.den;
  }
  return b;
}

/** Sustituye los beats de la voz (reindexa; `score.finish` encadena el resto). */
function setBeats(v: Voice, beats: Beat[]) {
  v.beats.length = 0;
  for (const b of beats) {
    b.voice = v;
    v.beats.push(b);
  }
  v.beats.forEach((b, i) => {
    b.index = i;
    b.previousBeat = i > 0 ? v.beats[i - 1] : null;
    b.nextBeat = i < v.beats.length - 1 ? v.beats[i + 1] : null;
  });
}

/**
 * Completa la voz con silencios hasta llenar el compás. Devuelve los beats añadidos
 * (vacío si no faltaba nada) o `null` si lo que falta no se puede escribir con figuras.
 * Una voz sin nada escrito (relleno) recibe un silencio de compás completo si es la
 * primera; las demás se dejan como están.
 */
export function fillWithRests(v: Voice, ids: Ids): Beat[] | null {
  const mb = v.bar.masterBar;
  if (!voiceHasContent(v)) {
    if (v.index !== 0) return [];
    const rest = new M.Beat();
    rest.id = ids.beat();
    rest.duration = D.Whole;
    setBeats(v, [rest]);
    return [rest];
  }
  const { content, capacity } = voiceFill(v, mb);
  if (content >= capacity) return [];
  const last = [...v.beats].reverse().find((b) => b.graceType === M.GraceType.None);
  const tuplet =
    last && hasTuplet(last)
      ? { duration: last.duration, dots: last.dots, num: last.tupletNumerator, den: last.tupletDenominator }
      : null;
  const pieces = splitDuration(content, capacity - content, { num: mb.timeSignatureNumerator, den: mb.timeSignatureDenominator }, tuplet);
  if (!pieces) return null;
  const added = pieces.map((p) => restBeat(p, ids));
  setBeats(v, [...v.beats, ...added]);
  return added;
}

function tiedCopy(src: Beat, piece: Piece, ids: Ids): Beat {
  const b = restBeat(piece, ids);
  for (const n of src.notes) {
    const c = new M.Note();
    c.id = ids.note();
    c.string = n.string;
    c.fret = n.fret;
    c.octave = n.octave;
    c.tone = n.tone;
    if (n.isPercussion) c.percussionArticulation = n.percussionArticulation;
    c.isTieDestination = true;
    b.addNote(c);
  }
  b.dynamics = src.dynamics;
  return b;
}

/**
 * Recorta lo que sobra de la voz: quita lo que empieza fuera del compás y acorta lo que
 * cruza el final (si es una nota, con las figuras necesarias ligadas). Devuelve cuántos
 * ticks se quitaron o `null` si no se puede escribir exacto.
 */
export function trimExcess(v: Voice, ids: Ids): number | null {
  const mb = v.bar.masterBar;
  const { content, capacity } = voiceFill(v, mb);
  if (content <= capacity || !voiceHasContent(v)) return 0;
  const keep: Beat[] = [];
  let pos = 0;
  for (const b of v.beats) {
    const len = beatTicks(b);
    if (pos >= capacity) break; // empieza fuera: fuera (y sus adornos)
    if (pos + len <= capacity) {
      keep.push(b);
      pos += len;
      continue;
    }
    // Cruza el final: se acorta a lo que cabe.
    const pieces = splitDuration(pos, capacity - pos, { num: mb.timeSignatureNumerator, den: mb.timeSignatureDenominator });
    if (!pieces?.length) return null;
    b.duration = pieces[0].duration;
    b.dots = pieces[0].dots;
    b.tupletNumerator = -1;
    b.tupletDenominator = -1;
    keep.push(b);
    for (const p of pieces.slice(1)) keep.push(b.notes.length ? tiedCopy(b, p, ids) : restBeat(p, ids));
    pos = capacity;
  }
  // Notas de adorno colgando al final (sin beat principal detrás): fuera.
  while (keep.length > 1 && keep[keep.length - 1].graceType !== M.GraceType.None) keep.pop();
  if (!keep.length) return null;
  setBeats(v, keep);
  return content - capacity;
}

// ── Marca de símil ───────────────────────────────────────────────
export function isSimile(bar: Bar): boolean {
  return bar.simileMark !== M.SimileMark.None;
}

/**
 * Pone o quita la marca de símil (⁒: repetir el compás anterior) en un compás de un
 * pentagrama. Al ponerla, el compás se vacía (como lo guarda Guitar Pro: un beat vacío
 * por voz; al reproducir suena el anterior). Al quitarla queda un silencio de compás.
 */
export function setSimile(bar: Bar, on: boolean, ids: Ids) {
  if (on) {
    bar.simileMark = M.SimileMark.Simple;
    for (const v of bar.voices) {
      const b = new M.Beat();
      b.id = ids.beat();
      b.duration = D.Whole;
      b.isEmpty = true;
      setBeats(v, [b]);
    }
  } else {
    bar.simileMark = M.SimileMark.None;
    bar.voices.forEach((v, i) => {
      const b = new M.Beat();
      b.id = ids.beat();
      b.duration = D.Whole;
      b.isEmpty = i > 0;
      setBeats(v, [b]);
    });
  }
}

// ── Salto de línea forzado ───────────────────────────────────────
// AlphaTab (maquetación de página) rompe el sistema ANTES del compás `i` si todas las
// pistas que se pintan tienen `i` en `track.lineBreaks`. Se pone en todas las pistas.
export function hasLineBreak(score: Score, barIndex: number): boolean {
  return score.tracks.length > 0 && score.tracks.every((t: Track) => !!t.lineBreaks?.has(barIndex));
}
export function setLineBreak(score: Score, barIndex: number, on: boolean) {
  for (const t of score.tracks) {
    if (on) t.addLineBreaks(barIndex);
    else if (t.lineBreaks) {
      t.lineBreaks.delete(barIndex);
      if (!t.lineBreaks.size) t.lineBreaks = undefined;
    }
  }
}

// ── Multisilencio (opción de la hoja de estilo, se guarda con la partitura) ──
export function isMultiRest(score: Score): boolean {
  return !!score.stylesheet?.multiTrackMultiBarRest;
}
export function setMultiRest(score: Score, on: boolean) {
  const ss = score.stylesheet;
  ss.multiTrackMultiBarRest = on;
  ss.perTrackMultiBarRest = on ? new Set(score.tracks.map((t) => t.index)) : null;
}

// ── Rango de compases ────────────────────────────────────────────
export function barIndices(range: { start: number; end: number } | null, fallback: number | null): number[] {
  const r = range ?? (fallback != null ? { start: fallback, end: fallback } : null);
  if (!r) return [];
  const out: number[] = [];
  for (let i = Math.min(r.start, r.end); i <= Math.max(r.start, r.end); i++) out.push(i);
  return out;
}

/** Pone o quita una propiedad booleana en varios compases: si todos la tienen, se quita. */
export function toggleAll<T>(items: T[], get: (x: T) => boolean, set: (x: T, on: boolean) => void): boolean {
  const on = !items.every(get);
  items.forEach((x) => set(x, on));
  return on;
}

/** Tempo vigente en un compás: el último cambio en él o antes (120 si no hay). */
export function tempoAt(mb: MasterBar | null): number {
  for (let m: MasterBar | null = mb; m; m = m.previousMasterBar) {
    const a = m.tempoAutomations;
    if (a?.length) return a[a.length - 1].value;
  }
  return mb?.score?.tempo || 120;
}

/** Describe una diferencia de ticks con la figura mayor que la mide («2 corcheas»). */
export function describeTicks(ticks: number): string {
  const names: [number, string, string][] = [
    [3840, "redonda", "redondas"],
    [1920, "blanca", "blancas"],
    [960, "negra", "negras"],
    [480, "corchea", "corcheas"],
    [240, "semicorchea", "semicorcheas"],
    [120, "fusa", "fusas"],
    [60, "semifusa", "semifusas"],
  ];
  const f = names.find(([t]) => ticks % t === 0);
  if (!f) return `${ticks} ticks`;
  const n = ticks / f[0];
  return `${n} ${n === 1 ? f[1] : f[2]}`;
}
