// Ajuste de octava de los vientos: si la melodía no cabe en el instrumento, se busca el
// desplazamiento (en octavas) que deja más notas dentro de su rango. Puro y memoizado.
import type { SourceSequence } from "../types";

export interface PitchRange {
  low: number;
  high: number;
}

const SHIFTS = [0, 1, -1, 2, -2];
const cache = new WeakMap<SourceSequence, Map<string, number>>();

/**
 * Nota que toca un instrumento monofónico en cada paso: la más aguda (como en la vista).
 * Se cuentan esas, no todas las del acorde.
 */
function topNotes(sequence: SourceSequence): number[] {
  const out: number[] = [];
  for (const step of sequence) {
    let top = -Infinity;
    for (const n of step.notes) if (n.midi > top) top = n.midi;
    if (top > -Infinity) out.push(top);
  }
  return out;
}

/**
 * Desplazamiento k ∈ {−2…2} (octavas) que deja más notas de `sequence` dentro de
 * `range`. Empate → menor |k|; si sigue el empate (+k frente a −k), el que deja la media
 * más cerca del centro del rango. Secuencia vacía → 0.
 */
export function autoOctaveShift(sequence: SourceSequence, range: PitchRange): number {
  const key = `${range.low}-${range.high}`;
  let byRange = cache.get(sequence);
  const hit = byRange?.get(key);
  if (hit != null) return hit;

  const tops = topNotes(sequence);
  let best = 0;
  if (tops.length) {
    const mean = tops.reduce((a, b) => a + b, 0) / tops.length;
    const centre = (range.low + range.high) / 2;
    let bestScore: [number, number, number] | null = null;
    for (const k of SHIFTS) {
      const d = 12 * k;
      let inside = 0;
      for (const m of tops) if (m + d >= range.low && m + d <= range.high) inside++;
      const score: [number, number, number] = [inside, -Math.abs(k), -Math.abs(mean + d - centre)];
      if (!bestScore || score[0] > bestScore[0] || (score[0] === bestScore[0] && (score[1] > bestScore[1] || (score[1] === bestScore[1] && score[2] > bestScore[2])))) {
        bestScore = score;
        best = k;
      }
    }
  }
  if (!byRange) {
    byRange = new Map();
    cache.set(sequence, byRange);
  }
  byRange.set(key, best);
  return best;
}

/** «auto» → el mejor desplazamiento; un número se usa tal cual (acotado a −2…2). */
export function resolveOctaveShift(shift: "auto" | number | undefined, sequence: SourceSequence, range: PitchRange): number {
  if (typeof shift === "number" && Number.isFinite(shift)) return Math.max(-2, Math.min(2, Math.round(shift)));
  return autoOctaveShift(sequence, range);
}

/** Insignia del desplazamiento: «8va», «8vb», «15ma», «15mb» (o null si no hay). */
export function octaveBadge(k: number): string | null {
  if (k === 1) return "8va";
  if (k === -1) return "8vb";
  if (k === 2) return "15ma";
  if (k === -2) return "15mb";
  return null;
}
