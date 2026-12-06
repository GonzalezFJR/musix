// WP3 · Lógica de cuerdas (sin interfaz): afinaciones, digitación automática, formas
// de acorde y detección (ver docs/PLAN-INSTRUMENTOS.md §4.3). El mástil (WP2) consume
// estas firmas: no se rompen, solo se amplían.
export {
  TUNINGS,
  STRING_START,
  MAX_FRET,
  FRETTED_KINDS,
  defaultHandSpan,
  findTuningPreset,
  isBanjoTuning,
  isBassTuning,
  stringStartFor,
  type FrettedKind,
  type TuningMatch,
  type TuningPreset,
} from "./tunings";
export { positionsFor, planSequence, type Position, type PositionOptions } from "./fingering";
export { chordShape, type ChordShape, type ChordShapeOptions } from "./chords";
export { detectFretted } from "./detect";
