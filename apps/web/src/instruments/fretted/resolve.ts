// Resolución de afinación, cejilla y límites del mástil a partir de las opciones del
// usuario y de la pista (función pura, con pruebas en resolve.test.ts).
import { MAX_FRET, TUNINGS, isBanjoTuning, isBassTuning, stringStartFor, type FrettedKind } from "../stringLogic";
import type { InstrumentFrame, SourceSequence, TrackStringInfo } from "../types";

export interface FrettedOptions {
  /** "track" = la afinación de la pista (si es de cuerda); si no, id de TUNINGS[kind] o "custom". */
  tuning: string;
  /** Afinación propia cuando tuning === "custom" ([0] = cuerda 1). */
  customTuning: number[];
  /** "track" = la cejilla de la pista; si no, traste de la cejilla (0 = sin cejilla). */
  capo: "track" | number;
  /** "tab": cuerda aguda arriba (como la tablatura); "player": cuerda grave arriba. */
  view: "tab" | "player";
  leftHanded: boolean;
  /** Trastes visibles: "auto" = ventana alrededor de lo que suena. */
  frets: "auto" | 12 | 15 | 22;
  /** Con cejilla: números de traste relativos a ella o absolutos. */
  fretNumbers: "relative" | "absolute";
  /** Octavas que se desplazan las notas para que quepan ("auto" = las que dejen más dentro). */
  octave: "auto" | number;
}

export { MAX_FRET };

/** Número de cuerdas que admite cada instrumento (además de las de sus presets). */
const STRING_COUNTS: Record<FrettedKind, number[]> = {
  guitar: [6, 7, 8],
  bass: [4, 5, 6],
  banjo: [4, 5],
  mandolin: [4],
  ukulele: [4],
};

/**
 * ¿La afinación de la pista es de este instrumento? Además del número de cuerdas: un
 * bajo solo con afinación de bajo (y al revés), y un banjo de 5 solo con su bordón.
 */
export function trackTuningFits(kind: FrettedKind, notes: number[]): boolean {
  if (!validNotes(notes, kind)) return false;
  if ((kind === "bass") !== isBassTuning(notes)) return false;
  return kind !== "banjo" || notes.length === 4 || isBanjoTuning(notes);
}

/** Cejilla más alta que se ofrece. */
export const MAX_CAPO = 12;

export function compatibleStringCounts(kind: FrettedKind): number[] {
  return [...new Set([...STRING_COUNTS[kind], ...TUNINGS[kind].map((t) => t.notes.length)])].sort((a, b) => a - b);
}

const validNotes = (notes: unknown, kind: FrettedKind): notes is number[] =>
  Array.isArray(notes) &&
  compatibleStringCounts(kind).includes(notes.length) &&
  notes.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 127);

export interface FrettedSetup {
  /** MIDI de cada cuerda al aire; [0] = cuerda 1 (la más aguda). */
  tuning: number[];
  /** De dónde sale la afinación. */
  tuningSource: "track" | "preset" | "custom";
  /** Traste real de la cejilla (0 = sin cejilla). */
  capo: number;
  maxFret: number;
  /** Traste en el que empieza cada cuerda (5ª del banjo) o undefined si todas nacen en la cejuela. */
  stringStart: number[] | undefined;
}

export function resolveTuning(
  kind: FrettedKind,
  options: Pick<FrettedOptions, "tuning" | "customTuning">,
  track: TrackStringInfo | null | undefined,
): { notes: number[]; source: FrettedSetup["tuningSource"] } {
  const presets = TUNINGS[kind];
  if (options.tuning === "track" && track && trackTuningFits(kind, track.tuning)) return { notes: [...track.tuning], source: "track" };
  if (options.tuning === "custom" && validNotes(options.customTuning, kind)) return { notes: [...options.customTuning], source: "custom" };
  const preset = presets.find((t) => t.id === options.tuning) ?? presets[0];
  return { notes: [...preset.notes], source: "preset" };
}

export function resolveCapo(options: Pick<FrettedOptions, "capo">, track: TrackStringInfo | null | undefined): number {
  const raw = options.capo === "track" ? (track?.capo ?? 0) : options.capo;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(MAX_CAPO, Math.round(raw))) : 0;
}

/** Inicio de cada cuerda (bordón del banjo), o undefined si todas nacen en la cejuela. */
export function resolveStringStart(tuning: number[]): number[] | undefined {
  const s = stringStartFor(tuning);
  return s.some((x) => x > 0) ? s : undefined;
}

export function resolveSetup(
  kind: FrettedKind,
  options: Pick<FrettedOptions, "tuning" | "customTuning" | "capo">,
  track: TrackStringInfo | null | undefined,
): FrettedSetup {
  const t = resolveTuning(kind, options, track);
  return {
    tuning: t.notes,
    tuningSource: t.source,
    capo: resolveCapo(options, track),
    maxFret: MAX_FRET[kind],
    stringStart: resolveStringStart(t.notes),
  };
}

/** Trastes visibles fijos (o null si es automático), limitados al instrumento. */
export function fixedFrets(kind: FrettedKind, frets: FrettedOptions["frets"]): number | null {
  if (frets === "auto" || typeof frets !== "number") return null;
  return Math.min(frets, MAX_FRET[kind]);
}

/** Número que se escribe junto al traste f (relativo a la cejilla si se pide). */
export function fretLabel(f: number, capo: number, mode: FrettedOptions["fretNumbers"]): number {
  return capo > 0 && mode === "relative" ? f - capo : f;
}

// La secuencia desplazada se memoiza por secuencia original: la digitación de WP3 usa el
// objeto `sequence` como clave de su propia memoria.
const shiftedSequences = new WeakMap<SourceSequence, Map<number, SourceSequence>>();

/**
 * El frame con las notas desplazadas k octavas. Al desplazar, la tablatura de la pista
 * deja de valer (otra altura): se quitan cuerda/traste y `trackStrings`.
 */
export function shiftFrame(frame: InstrumentFrame, k: number): InstrumentFrame {
  if (!k) return frame;
  const d = 12 * k;
  let byK = shiftedSequences.get(frame.sequence);
  if (!byK) shiftedSequences.set(frame.sequence, (byK = new Map()));
  let sequence = byK.get(k);
  if (!sequence) {
    sequence = frame.sequence.map((s) => ({ ...s, notes: s.notes.map((n) => ({ midi: n.midi + d, source: n.source })) }));
    byK.set(k, sequence);
  }
  return {
    ...frame,
    notes: frame.notes.map((n) => ({ ...n, midi: n.midi + d, string: undefined, fret: undefined, finger: undefined })),
    trackStrings: null,
    sourceRange: frame.sourceRange && { min: frame.sourceRange.min + d, max: frame.sourceRange.max + d },
    sequence,
  };
}

/** Desplazamientos de octava que se prueban (y se ofrecen en los ajustes). */
export const OCTAVE_SHIFTS = [-3, -2, -1, 0, 1, 2, 3];

/** Alturas que alcanza el mástil: de la cuerda más grave al aire al último traste de la más aguda. */
export function instrumentRange(setup: Pick<FrettedSetup, "tuning" | "capo" | "maxFret">): { min: number; max: number } {
  return { min: Math.min(...setup.tuning) + setup.capo, max: Math.max(...setup.tuning) + setup.maxFret };
}

/**
 * Octavas que se suben (+) o bajan (−) las notas para que quepan en el mástil: la que
 * deja más rango de la fuente dentro del instrumento; a igualdad, la más cercana a 0.
 * "auto" lo calcula con `sourceRange`; un número lo fija el usuario.
 */
export function resolveOctave(
  option: FrettedOptions["octave"] | undefined,
  sourceRange: { min: number; max: number } | null | undefined,
  setup: Pick<FrettedSetup, "tuning" | "capo" | "maxFret">,
): number {
  if (typeof option === "number" && Number.isFinite(option)) return Math.max(-3, Math.min(3, Math.round(option)));
  if (!sourceRange) return 0;
  const inst = instrumentRange(setup);
  const span = Math.max(1, sourceRange.max - sourceRange.min);
  let best = 0;
  let bestScore = -Infinity;
  for (const k of OCTAVE_SHIFTS) {
    const lo = sourceRange.min + 12 * k;
    const hi = sourceRange.max + 12 * k;
    const overlap = Math.max(0, Math.min(hi, inst.max) - Math.max(lo, inst.min));
    const inside = lo >= inst.min && hi <= inst.max ? 1 : 0;
    const score = inside * 1000 + overlap / span - Math.abs(k) * 1e-3;
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  return best;
}
