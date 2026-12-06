// Detección del instrumento de cuerda por la afinación de la pista (WP3).
import { frettedFromTuning } from "../detect";
import type { TrackStringInfo } from "../types";
import { findTuningPreset, type FrettedKind } from "./tunings";

/**
 * Qué instrumento de cuerda sugiere la afinación de una pista. Coincidencia exacta
 * con un preset de TUNINGS → 0,99; transpuesta (todas las cuerdas igual de
 * desplazadas, hasta ±5 semitonos) → 0,95 menos 0,02 por semitono. Si no, la
 * heurística general de ../detect (número de cuerdas, registro, bordón del banjo).
 */
export function detectFretted(info: TrackStringInfo): { kind: FrettedKind; score: number } | null {
  if (!info.tuning.length) return null;
  const m = findTuningPreset(info.tuning);
  if (m) return { kind: m.kind, score: m.transpose === 0 ? 0.99 : 0.95 - 0.02 * Math.abs(m.transpose) };
  const r = frettedFromTuning(info.tuning);
  return r ? { kind: r.kind as FrettedKind, score: r.score } : null;
}
