// Afinaciones de los instrumentos de cuerda (WP3). MIDI con Do central = C4 = 60.
// Convención: [0] = cuerda 1 = la más aguda (como staff.tuning de AlphaTab). En el
// banjo la 5ª cuerda (índice 4) es el bordón agudo, que nace en el traste 5.

export type FrettedKind = "guitar" | "bass" | "banjo" | "mandolin" | "ukulele";

export const FRETTED_KINDS: FrettedKind[] = ["guitar", "bass", "banjo", "mandolin", "ukulele"];

export interface TuningPreset {
  id: string;
  /** «Estándar (EADGBE)». */
  label: string;
  /** MIDI de cada cuerda al aire; [0] = cuerda 1 (la más aguda), como en AlphaTab. */
  notes: number[];
}

/** Afinaciones por instrumento; la primera es la estándar. Los id son estables (se guardan). */
export const TUNINGS: Record<FrettedKind, TuningPreset[]> = {
  guitar: [
    { id: "standard", label: "Estándar (EADGBE)", notes: [64, 59, 55, 50, 45, 40] },
    { id: "dropD", label: "Drop D (DADGBE)", notes: [64, 59, 55, 50, 45, 38] },
    { id: "dropC", label: "Drop C (CGCFAD)", notes: [62, 57, 53, 48, 43, 36] },
    { id: "dadgad", label: "DADGAD", notes: [62, 57, 55, 50, 45, 38] },
    { id: "openG", label: "Open G (DGDGBD)", notes: [62, 59, 55, 50, 43, 38] },
    { id: "openD", label: "Open D (DADF#AD)", notes: [62, 57, 54, 50, 45, 38] },
    { id: "halfDown", label: "Medio tono abajo (E♭A♭D♭G♭B♭E♭)", notes: [63, 58, 54, 49, 44, 39] },
    { id: "seven", label: "7 cuerdas (BEADGBE)", notes: [64, 59, 55, 50, 45, 40, 35] },
  ],
  bass: [
    { id: "standard4", label: "4 cuerdas (EADG)", notes: [43, 38, 33, 28] },
    { id: "standard5", label: "5 cuerdas (BEADG)", notes: [43, 38, 33, 28, 23] },
    { id: "standard6", label: "6 cuerdas (BEADGC)", notes: [48, 43, 38, 33, 28, 23] },
    { id: "dropD", label: "Drop D (DADG)", notes: [43, 38, 33, 26] },
  ],
  banjo: [
    { id: "openG", label: "Open G (gDGBD)", notes: [62, 59, 55, 50, 67] },
    { id: "doubleC", label: "Double C (gCGCD)", notes: [62, 60, 55, 48, 67] },
    { id: "openD", label: "Open D (aDF#AD)", notes: [62, 57, 54, 50, 69] },
  ],
  mandolin: [{ id: "standard", label: "Estándar (GDAE)", notes: [76, 69, 62, 55] }],
  ukulele: [
    { id: "standard", label: "Estándar (GCEA, reentrante)", notes: [69, 64, 60, 67] },
    { id: "lowG", label: "Sol grave (GCEA)", notes: [69, 64, 60, 55] },
    { id: "baritone", label: "Barítono (DGBE)", notes: [64, 59, 55, 50] },
    { id: "d", label: "Re (ADF#B, reentrante)", notes: [71, 66, 62, 69] },
  ],
};

/** Dónde empieza cada cuerda por instrumento (por defecto, todas en la cejuela). */
export const STRING_START: Partial<Record<FrettedKind, number[]>> = { banjo: [0, 0, 0, 0, 5] };

/** Último traste habitual de cada instrumento (para `PositionOptions.maxFret`). */
export const MAX_FRET: Record<FrettedKind, number> = { guitar: 22, bass: 21, banjo: 22, mandolin: 20, ukulele: 15 };

/** Afinación de bajo: su cuerda más aguda no pasa de Do3 (el bajo de 6 llega a C3 = 48). */
export const isBassTuning = (tuning: number[]) => tuning.length > 0 && Math.max(...tuning) < 50;

/**
 * Trastes que abarca la mano sin desplazarse (apertura): 4 en general, 5 en el bajo
 * (la digitación y los acordes exigen máx − mín ≤ apertura − 1).
 */
export const defaultHandSpan = (tuning: number[]) => (isBassTuning(tuning) ? 5 : 4);

/** Banjo: 5 cuerdas y la 5ª (bordón) más aguda que la 4ª. */
export const isBanjoTuning = (tuning: number[]) => tuning.length === 5 && tuning[4] > tuning[3] + 5;

/** Inicio de cada cuerda deducido de la afinación (el bordón del banjo empieza en el 5). */
export function stringStartFor(tuning: number[]): number[] {
  return isBanjoTuning(tuning) ? [0, 0, 0, 0, 5] : tuning.map(() => 0);
}

export interface TuningMatch {
  kind: FrettedKind;
  preset: TuningPreset;
  /** Semitonos respecto al preset (0 = exacta; −1 = medio tono abajo…). */
  transpose: number;
}

const sameNotes = (a: number[], b: number[], k = 0) => a.length === b.length && a.every((x, i) => x === b[i] + k);

/**
 * Preset que coincide con una afinación: exacto o transpuesto (todas las cuerdas
 * desplazadas lo mismo, como mucho ±5 semitonos). Los exactos ganan; entre
 * transpuestos, el más cercano. Sirve para la detección y para nombrar «la afinación
 * de la pista».
 */
export function findTuningPreset(tuning: number[], kind?: FrettedKind): TuningMatch | null {
  let best: TuningMatch | null = null;
  for (const k of kind ? [kind] : FRETTED_KINDS) {
    for (const preset of TUNINGS[k]) {
      if (preset.notes.length !== tuning.length) continue;
      const t = tuning[0] - preset.notes[0];
      if (Math.abs(t) > 5 || !sameNotes(tuning, preset.notes, t)) continue;
      if (!best || Math.abs(t) < Math.abs(best.transpose)) best = { kind: k, preset, transpose: t };
    }
  }
  return best;
}
