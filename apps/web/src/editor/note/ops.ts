// Lógica pura del paquete «Nota y efectos» (P3): sin React ni DOM, sobre el modelo de
// AlphaTab. La usa `editor/note/index.tsx` y la prueban los tests de vitest.
import * as alphaTab from "@coderline/alphatab";

import type { Bar, Beat, EditorSelection, Note } from "../types";

const M = alphaTab.model;
type Staff = alphaTab.model.Staff;

// ── Contexto del pentagrama ───────────────────────────────────────

export function staffOf(b: Beat | null | undefined): Staff | null {
  return ((b as any)?.voice?.bar?.staff as Staff | undefined) ?? null;
}
/** Pentagrama de percusión (sin altura: no hay alteraciones, trinos ni armónicos). */
export function isPercussionBeat(b: Beat | null | undefined): boolean {
  return !!staffOf(b)?.isPercussion;
}
/** Pentagrama de cuerda: el mismo criterio que el visor (tiene afinación y no es percusión). */
export function isStringedBeat(b: Beat | null | undefined): boolean {
  const st = staffOf(b);
  return !!st?.tuning?.length && !st.isPercussion;
}
/** Programa GM de la pista del beat (−1 si no se sabe). */
export function programOf(b: Beat | null | undefined): number {
  const p = staffOf(b)?.track?.playbackInfo?.program;
  return typeof p === "number" ? p : -1;
}
/** Pista de teclado (pianos, GM 0–7): la única que ofrece pedal de sustain. */
export function isKeyboardBeat(b: Beat | null | undefined): boolean {
  const p = programOf(b);
  return p >= 0 && p <= 7 && !isPercussionBeat(b) && !isStringedBeat(b);
}
/** AlphaTab dibuja la digitación «de piano» (1–5) con este criterio (GeneralMidi.isPiano). */
export function usesPianoFingering(b: Beat | null | undefined): boolean {
  const p = programOf(b);
  return p >= 0 && (p <= 7 || (p >= 16 && p <= 23));
}

// ── Objetivos (lo mismo que hace el visor en applyToBeats / applyToNotes) ──

/** Beats sobre los que actúa una acción: la selección múltiple o el beat del cursor. */
export function targetBeats(sel: EditorSelection): Beat[] {
  if (sel.beats.length > 1) return sel.beats;
  return sel.beat ? [sel.beat] : [];
}
/**
 * Notas sobre las que actúa una acción: las de la selección múltiple; si no, la nota del
 * cursor (`note`) o todas las del beat (`beat`). Si en la cuerda del cursor no hay nota,
 * todas las del beat (igual que `markNotes` del visor).
 */
export function targetNotes(sel: EditorSelection, scope: "beat" | "note" = "beat"): Note[] {
  if (sel.beats.length > 1) return sel.beats.flatMap((b) => b.notes ?? []);
  if (!sel.beat) return [];
  if (scope === "note" && sel.note) return [sel.note];
  return [...(sel.beat.notes ?? [])];
}
/** Todas cumplen `has` (y hay al menos una). Para las marcas on/off. */
export function allHave<T>(items: T[], has: (x: T) => boolean): boolean {
  return items.length > 0 && items.every(has);
}

// ── Ritmo ─────────────────────────────────────────────────────────

export const TUPLETS: { num: number; den: number; label: string }[] = [
  { num: 3, den: 2, label: "Tresillo (3:2)" },
  { num: 5, den: 4, label: "Cinquillo (5:4)" },
  { num: 6, den: 4, label: "Seisillo (6:4)" },
  { num: 7, den: 4, label: "Septillo (7:4)" },
  { num: 9, den: 8, label: "Grupo de 9 (9:8)" },
];
export function hasTuplet(b: Beat, num: number, den: number): boolean {
  return b.tupletNumerator === num && b.tupletDenominator === den;
}
/** Pone el grupo irregular `num:den` o lo quita (`null`). */
export function setTuplet(b: Beat, t: { num: number; den: number } | null): void {
  if (t) {
    b.tupletNumerator = t.num;
    b.tupletDenominator = t.den;
  } else {
    b.tupletNumerator = -1;
    b.tupletDenominator = -1;
    b.tupletGroup = null; // `finish` no lo borra: si no, seguiría dibujando el corchete
  }
}

// ── Alteraciones y enarmonía ──────────────────────────────────────
// Réplica de las tablas de ModelUtils (AlphaTab no las exporta). `accidentalMode` solo
// elige cómo se ESCRIBE la altura (Do♯ o Re♭): no cambia el sonido.

/** Desplazamientos posibles (♯ = +1, ♭ = −1…) para cada clase de altura, en el orden de AlphaTab. */
const SPELLINGS: number[][] = [
  [0, -2, 1], // Do / Re𝄫 / Si♯
  [1, -1, 2], // Do♯ / Re♭ / Si𝄪
  [0, 2, -2], // Re / Do𝄪 / Mi𝄫
  [1, -1, -2], // Re♯ / Mi♭ / Fa𝄫
  [0, 2, -1], // Mi / Re𝄪 / Fa♭
  [0, 1, -2], // Fa / Mi♯ / Sol𝄫
  [1, -1, 2], // Fa♯ / Sol♭ / Mi𝄪
  [0, 2, -2], // Sol / Fa𝄪 / La𝄫
  [1, -1], // Sol♯ / La♭
  [0, 2, -2], // La / Sol𝄪 / Si𝄫
  [1, -1, -2], // La♯ / Si♭ / Do𝄫
  [0, 2, -1], // Si / La𝄪 / Do♭
];
const DEGREE_SEMITONES = [0, 2, 4, 5, 7, 9, 11];
const DEGREE_NAMES = ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"];
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // Fa Do Sol Re La Mi Si
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]; // Si Mi La Re Sol Do Fa
const BLACK = new Set([1, 3, 6, 8, 10]);

export const ACCIDENTALS: { mode: alphaTab.model.NoteAccidentalMode; offset: number; key: string; label: string; symbol: string }[] = [
  { mode: M.NoteAccidentalMode.ForceSharp, offset: 1, key: "sharp", label: "Sostenido", symbol: "♯" },
  { mode: M.NoteAccidentalMode.ForceFlat, offset: -1, key: "flat", label: "Bemol", symbol: "♭" },
  { mode: M.NoteAccidentalMode.ForceNatural, offset: 0, key: "natural", label: "Becuadro", symbol: "♮" },
  { mode: M.NoteAccidentalMode.ForceDoubleSharp, offset: 2, key: "doubleSharp", label: "Doble sostenido", symbol: "x" },
  { mode: M.NoteAccidentalMode.ForceDoubleFlat, offset: -2, key: "doubleFlat", label: "Doble bemol", symbol: "♭♭" },
];

const floorMod = (a: number, n: number) => ((a % n) + n) % n;

/** Clase de altura escrita (0 = Do) de la nota, la que usa AlphaTab para la alteración. */
export function chromaOf(n: Note): number {
  return floorMod(Math.round(n.displayValue), 12);
}
/** Armadura del compás de la nota (−7…7). */
export function keySignatureOf(n: Note): number {
  return (((n.beat as any)?.voice?.bar as Bar | undefined)?.keySignature as unknown as number) ?? 0;
}
/** Desplazamiento forzado por el modo (NaN = automático). */
export function modeOffset(mode: alphaTab.model.NoteAccidentalMode): number {
  if (mode === M.NoteAccidentalMode.Default) return Number.NaN;
  if (mode === M.NoteAccidentalMode.ForceNone) return 0;
  return ACCIDENTALS.find((a) => a.mode === mode)?.offset ?? Number.NaN;
}
export function modeForOffset(offset: number): alphaTab.model.NoteAccidentalMode {
  return ACCIDENTALS.find((a) => a.offset === offset)?.mode ?? M.NoteAccidentalMode.Default;
}
/** ¿Se puede escribir esta clase de altura con esa alteración? (Re no admite ♯; Sol♯ no admite 𝄪). */
export function canSpell(chroma: number, offset: number): boolean {
  return SPELLINGS[floorMod(chroma, 12)].includes(offset);
}
/** Grado (0 = Do … 6 = Si) de la grafía `chroma` + `offset`. */
export function degreeOf(chroma: number, offset: number): number {
  return DEGREE_SEMITONES.findIndex((s) => floorMod(s + offset - chroma, 12) === 0);
}
/** Alteración que pone la armadura a un grado. */
export function keySignatureOffset(ks: number, degree: number): number {
  if (ks > 0) return SHARP_ORDER.slice(0, ks).includes(degree) ? 1 : 0;
  if (ks < 0) return FLAT_ORDER.slice(0, -ks).includes(degree) ? -1 : 0;
  return 0;
}
/** Grafía automática de AlphaTab: la de la armadura si la hay; si no, ♭ en tonos con bemoles y ♯ en el resto. */
export function preferredOffset(ks: number, chroma: number): number {
  const c = floorMod(chroma, 12);
  const ksMatch = SPELLINGS[c].find((o) => keySignatureOffset(ks, degreeOf(c, o)) === o);
  if (ksMatch !== undefined) return ksMatch;
  if (!BLACK.has(c)) return 0;
  return ks < 0 ? -1 : 1;
}
/** Alteración con la que se escribe hoy la nota (modo forzado si es posible; si no, la automática). */
export function spelledOffset(ks: number, chroma: number, mode: alphaTab.model.NoteAccidentalMode): number {
  const o = modeOffset(mode);
  return !Number.isNaN(o) && canSpell(chroma, o) ? o : preferredOffset(ks, chroma);
}
/**
 * Siguiente grafía enarmónica (Do♯ → Re♭ → Do♯; Mi → Fa♭ → Mi; Re → Do𝄪 → Mi𝄫 → Re).
 * Prefiere las de una sola alteración; las dobles solo si no hay otra. Si la siguiente es
 * la automática, vuelve a `Default` para que siga a la armadura.
 */
export function nextEnharmonic(ks: number, chroma: number, mode: alphaTab.model.NoteAccidentalMode): alphaTab.model.NoteAccidentalMode {
  const all = SPELLINGS[floorMod(chroma, 12)];
  const simple = all.filter((o) => Math.abs(o) <= 1);
  const cycle = simple.length >= 2 ? simple : all;
  const cur = spelledOffset(ks, chroma, mode);
  const i = cycle.indexOf(cur);
  const next = cycle[(i + 1) % cycle.length];
  return next === preferredOffset(ks, chroma) ? M.NoteAccidentalMode.Default : modeForOffset(next);
}
const OFFSET_SUFFIX: Record<number, string> = { [-2]: "♭♭", [-1]: "♭", 0: "", 1: "♯", 2: "♯♯" };
/** Nombre de la grafía en solfeo: «Do♯», «Re♭», «Mi♯♯». */
export function spellName(chroma: number, offset: number): string {
  const d = degreeOf(chroma, offset);
  return d < 0 ? "?" : DEGREE_NAMES[d] + OFFSET_SUFFIX[offset];
}

// ── Articulación, adornos y octava ───────────────────────────────

/** Altura de la nota en la escala que usa `trillValue` (cuerda al aire + traste, o MIDI en teclado). */
export function trillBase(n: Note): number {
  return n.calculateRealValue(false, false);
}
export function hasTrill(n: Note, semitones: number): boolean {
  return n.isTrill && n.trillValue === trillBase(n) + semitones;
}
/** Trino con la nota `semitones` por encima (1 = semitono, 2 = tono); `null` lo quita. */
export function setTrill(n: Note, semitones: number | null): void {
  if (semitones == null) {
    n.trillValue = -1;
    return;
  }
  n.trillValue = trillBase(n) + semitones;
  n.trillSpeed = M.Duration.Sixteenth;
}

export const TREMOLOS: { speed: alphaTab.model.Duration; marks: number; label: string }[] = [
  { speed: M.Duration.Eighth, marks: 1, label: "1 barra" },
  { speed: M.Duration.Sixteenth, marks: 2, label: "2 barras" },
  { speed: M.Duration.ThirtySecond, marks: 3, label: "3 barras" },
];
export function tremoloMarks(b: Beat): number {
  return b.isTremolo ? (b.tremoloPicking?.marks ?? 0) : 0;
}

export const OTTAVAS: { value: alphaTab.model.Ottavia; key: string; label: string }[] = [
  { value: M.Ottavia._8va, key: "8va", label: "8va (una octava arriba)" },
  { value: M.Ottavia._8vb, key: "8vb", label: "8vb (una octava abajo)" },
  { value: M.Ottavia._15ma, key: "15ma", label: "15ma (dos octavas arriba)" },
  { value: M.Ottavia._15mb, key: "15mb", label: "15mb (dos octavas abajo)" },
];

/** Rasgueo/arpegio: tipo y duración como hace el importador de alphaTex (¼ o todo el beat). */
export function setBrush(b: Beat, type: alphaTab.model.BrushType): void {
  b.brushType = type;
  if (type === M.BrushType.None) {
    b.brushDuration = 0;
    return;
  }
  const arpeggio = type === M.BrushType.ArpeggioUp || type === M.BrushType.ArpeggioDown;
  const dur = b.playbackDuration || 960;
  b.brushDuration = Math.round((dur * (arpeggio ? 1 : 0.25)) / Math.max(1, b.notes?.length ?? 1));
}

// ── Armónicos ─────────────────────────────────────────────────────

/** Valor de armónico natural para un traste (ModelUtils.deltaFretToHarmonicValue). */
export function naturalHarmonicValue(fret: number): number {
  switch (fret) {
    case 2:
      return 2.4;
    case 3:
      return 3.2;
    case 4:
    case 5:
    case 7:
    case 9:
    case 12:
    case 16:
    case 17:
    case 19:
    case 24:
      return fret;
    case 8:
      return 8.2;
    case 10:
      return 9.6;
    case 14:
    case 15:
      return 14.7;
    case 21:
    case 22:
      return 21.7;
    default:
      return 12;
  }
}
export const HARMONICS: { type: alphaTab.model.HarmonicType; key: string; label: string }[] = [
  { type: M.HarmonicType.Natural, key: "natural", label: "Natural" },
  { type: M.HarmonicType.Artificial, key: "artificial", label: "Artificial" },
  { type: M.HarmonicType.Pinch, key: "pinch", label: "Pellizcado (pinch)" },
  { type: M.HarmonicType.Tap, key: "tap", label: "Con tapping" },
  { type: M.HarmonicType.Semi, key: "semi", label: "Semiarmónico" },
];
/** Natural: en el traste de la nota; los demás, una octava (12 trastes) por encima. */
export function setHarmonic(n: Note, type: alphaTab.model.HarmonicType): void {
  n.harmonicType = type;
  n.harmonicValue =
    type === M.HarmonicType.None ? 0 : type === M.HarmonicType.Natural ? naturalHarmonicValue(n.fret) : 12;
}

// ── Digitación ────────────────────────────────────────────────────

const F = M.Fingers;
/** Opciones de cada mano con el símbolo que dibuja AlphaTab (FingeringGroupGlyph). */
export function fingerOptions(hand: "left" | "right", piano: boolean): { finger: alphaTab.model.Fingers; symbol: string; label: string }[] {
  if (piano)
    return [
      { finger: F.Thumb, symbol: "1", label: "1 (pulgar)" },
      { finger: F.IndexFinger, symbol: "2", label: "2 (índice)" },
      { finger: F.MiddleFinger, symbol: "3", label: "3 (medio)" },
      { finger: F.AnnularFinger, symbol: "4", label: "4 (anular)" },
      { finger: F.LittleFinger, symbol: "5", label: "5 (meñique)" },
    ];
  if (hand === "left")
    return [
      { finger: F.NoOrDead, symbol: "0", label: "0 (al aire)" },
      { finger: F.IndexFinger, symbol: "1", label: "1 (índice)" },
      { finger: F.MiddleFinger, symbol: "2", label: "2 (medio)" },
      { finger: F.AnnularFinger, symbol: "3", label: "3 (anular)" },
      { finger: F.LittleFinger, symbol: "4", label: "4 (meñique)" },
      { finger: F.Thumb, symbol: "T", label: "T (pulgar)" },
    ];
  return [
    { finger: F.Thumb, symbol: "p", label: "p (pulgar)" },
    { finger: F.IndexFinger, symbol: "i", label: "i (índice)" },
    { finger: F.MiddleFinger, symbol: "m", label: "m (medio)" },
    { finger: F.AnnularFinger, symbol: "a", label: "a (anular)" },
    { finger: F.LittleFinger, symbol: "c", label: "c (meñique)" },
  ];
}

// ── Pedal de sustain (teclado) ────────────────────────────────────
// En AlphaTab el pedal vive en el compás (`bar.sustainPedals`), con una posición relativa
// (0–1) dentro del compás. `Bar.finish` añade marcas «Hold» al inicio de los compases que
// siguen con el pedal pisado y las deja en el modelo: antes de editar las quitamos para
// que se recalculen (si no, un pedal ya soltado seguiría dibujándose en los compases
// siguientes).
const PT = M.SustainPedalMarkerType;
const EPS = 1e-6;

function barOf(b: Beat): Bar {
  return (b as any).voice.bar as Bar;
}
function barDuration(bar: Bar): number {
  return bar.masterBar.calculateDuration() || 1;
}
/** Posición relativa del inicio del beat en su compás. */
export function beatRatio(b: Beat): number {
  return Math.min(1, Math.max(0, b.playbackStart / barDuration(barOf(b))));
}
/** Posición relativa del final del beat en su compás. */
export function beatEndRatio(b: Beat): number {
  return Math.min(1, Math.max(0, (b.playbackStart + b.playbackDuration) / barDuration(barOf(b))));
}
/** Marca de pedal puesta por el usuario en esa posición (las «Hold» de inicio de compás no cuentan). */
export function pedalAt(bar: Bar, ratio: number): alphaTab.model.SustainPedalMarker | null {
  return (
    bar.sustainPedals.find(
      (m) => Math.abs(m.ratioPosition - ratio) < EPS && !(m.pedalType === PT.Hold && m.ratioPosition < EPS),
    ) ?? null
  );
}
/** «down» si en la posición se pisa (o se repisa), «up» si se suelta, null si no hay marca. */
export function pedalKindAt(b: Beat, end = false): "down" | "up" | null {
  const m = pedalAt(barOf(b), end ? beatEndRatio(b) : beatRatio(b));
  if (!m) return null;
  return m.pedalType === PT.Up ? "up" : "down";
}
/** Quita las «Hold» generadas al inicio de compás y devuelve a «Down» las que eran pisadas. */
export function normalizePedals(staff: Staff): void {
  for (const bar of staff.bars) {
    if (!bar.sustainPedals.length) continue;
    bar.sustainPedals = bar.sustainPedals.filter((m) => !(m.pedalType === PT.Hold && m.ratioPosition < EPS));
    for (const m of bar.sustainPedals) {
      if (m.pedalType === PT.Hold) m.pedalType = PT.Down;
      m.nextPedalMarker = null;
      m.previousPedalMarker = null;
    }
  }
}
/** Pone (o quita, con `null`) una marca de pedal en el compás `bar`, en `ratio`. */
export function setPedal(bar: Bar, ratio: number, kind: "down" | "up" | null): void {
  normalizePedals(bar.staff);
  bar.sustainPedals = bar.sustainPedals.filter((m) => Math.abs(m.ratioPosition - ratio) >= EPS);
  if (kind) {
    const m = new M.SustainPedalMarker();
    m.ratioPosition = ratio;
    m.pedalType = kind === "down" ? PT.Down : PT.Up;
    m.bar = bar;
    bar.sustainPedals.push(m);
  }
  bar.sustainPedals.sort((a, b) => a.ratioPosition - b.ratioPosition);
}
/** Pedal en la marca de un beat (inicio). */
export function setPedalAtBeat(b: Beat, kind: "down" | "up" | null): void {
  setPedal(barOf(b), beatRatio(b), kind);
}
/** Pisa al empezar `first` y suelta al terminar `last` (pueden estar en compases distintos). */
export function setPedalRange(first: Beat, last: Beat): void {
  setPedal(barOf(first), beatRatio(first), "down");
  setPedal(barOf(last), beatEndRatio(last), "up");
}
