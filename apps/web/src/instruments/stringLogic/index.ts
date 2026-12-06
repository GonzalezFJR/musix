// WP3 · Lógica de cuerdas (sin interfaz). PROVISIONAL: implementación mínima para que
// el mástil (WP2) pueda trabajar; WP3 la sustituye respetando estas firmas
// (ver docs/PLAN-INSTRUMENTOS.md §4.3).
import { frettedFromTuning } from "../detect";
import type { ActiveNote, ChordInfo, InstrumentFrame, TrackStringInfo } from "../types";

export type FrettedKind = "guitar" | "bass" | "banjo" | "mandolin" | "ukulele";

export interface TuningPreset {
  id: string;
  /** «Estándar (EADGBE)». */
  label: string;
  /** MIDI de cada cuerda al aire; [0] = cuerda 1 (la más aguda), como en AlphaTab. */
  notes: number[];
}

/** Afinaciones por instrumento; la primera es la estándar. */
export const TUNINGS: Record<FrettedKind, TuningPreset[]> = {
  guitar: [{ id: "standard", label: "Estándar (EADGBE)", notes: [64, 59, 55, 50, 45, 40] }],
  bass: [{ id: "standard4", label: "4 cuerdas (EADG)", notes: [43, 38, 33, 28] }],
  banjo: [{ id: "openG", label: "Open G (gDGBD)", notes: [62, 59, 55, 50, 67] }],
  mandolin: [{ id: "standard", label: "Estándar (GDAE)", notes: [76, 69, 62, 55] }],
  ukulele: [{ id: "standard", label: "Estándar (GCEA)", notes: [69, 64, 60, 67] }],
};

/** Una nota colocada en el mástil. string: 1 = la más aguda. fret: traste real (con la cejilla ya sumada). */
export interface Position {
  string: number;
  fret: number;
  midi: number;
  finger?: number;
  color: string;
  attack: number;
  tied: boolean;
  dead: boolean;
  source: number;
}

export interface PositionOptions {
  /** Último traste del instrumento (por defecto 22; ukelele 15…). */
  maxFret?: number;
  /** Traste en torno al que se prefiere tocar (posición de la mano). */
  preferFret?: number;
  /**
   * Traste en el que empieza cada cuerda (índice 0 = cuerda 1). Solo el banjo lo usa:
   * su 5ª cuerda nace en el traste 5 → [0, 0, 0, 0, 5]; esa cuerda se toca al aire (0)
   * o en trastes > 5, numerados como el resto del mástil.
   */
  stringStartFret?: number[];
}

/** Dónde empieza cada cuerda por instrumento (por defecto, todas en la cejuela). */
export const STRING_START: Partial<Record<FrettedKind, number[]>> = { banjo: [0, 0, 0, 0, 5] };

const sameTuning = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Dónde se toca lo que suena. Si la pista trae tablatura con la MISMA afinación y
 * cejilla, se respeta. Si no, se digita a partir de la altura (WP3: programación
 * dinámica sobre `frame.sequence`; aquí, provisional, el traste más bajo posible).
 * El traste devuelto es el real en el mástil (con la cejilla sumada).
 */
export function positionsFor(
  frame: InstrumentFrame,
  tuning: number[],
  capo: number,
  opts: PositionOptions = {},
): Position[] {
  const maxFret = opts.maxFret ?? 22;
  const fromTab =
    frame.trackStrings && sameTuning(frame.trackStrings.tuning, tuning) && frame.trackStrings.capo === capo;
  const used = new Set<number>();
  const out: Position[] = [];
  const base = (n: ActiveNote) => ({
    midi: n.midi,
    finger: n.finger,
    color: n.color,
    attack: n.attack,
    tied: n.tied,
    dead: n.dead,
    source: n.source,
  });
  for (const n of [...frame.notes].sort((a, b) => b.midi - a.midi)) {
    if (fromTab && n.string != null && n.fret != null) {
      used.add(n.string);
      out.push({ ...base(n), string: n.string, fret: n.fret + capo });
      continue;
    }
    let best: { s: number; f: number } | null = null;
    tuning.forEach((open, i) => {
      const s = i + 1;
      const f = n.midi - open;
      const start = opts.stringStartFret?.[i] ?? 0;
      if (used.has(s) || f < capo || f > maxFret || (f > 0 && f <= start)) return;
      if (!best || f < best.f) best = { s, f };
    });
    if (best) {
      const b = best as { s: number; f: number };
      used.add(b.s);
      out.push({ ...base(n), string: b.s, fret: b.f });
    }
  }
  return out;
}

export interface ChordShape {
  /** Traste por cuerda (índice 0 = cuerda 1); -1 = no se toca; 0 = al aire (o cejilla). */
  frets: number[];
  /** Primer traste del diagrama. */
  baseFret: number;
  barre?: { fret: number; fromString: number; toString: number };
}

/** Forma del acorde para esta afinación. Provisional: solo el diagrama de Guitar Pro. */
export function chordShape(chord: ChordInfo, tuning: number[], capo: number): ChordShape | null {
  const d = chord.diagram;
  if (!d || d.strings.length !== tuning.length) return null;
  return {
    frets: d.strings.map((f) => (f < 0 ? -1 : f + capo)),
    baseFret: d.firstFret,
    barre: d.barreFrets.length ? { fret: d.barreFrets[0] + capo, fromString: 1, toString: tuning.length } : undefined,
  };
}

/** Qué instrumento de cuerda sugiere la afinación de una pista. */
export function detectFretted(info: TrackStringInfo): { kind: FrettedKind; score: number } | null {
  const r = frettedFromTuning(info.tuning);
  return r ? { kind: r.kind as FrettedKind, score: r.score } : null;
}
