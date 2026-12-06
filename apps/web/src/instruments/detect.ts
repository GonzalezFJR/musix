// Detección básica: cuánto encaja una pista con cada instrumento (0–1). Los paquetes
// pueden afinarla (p. ej. stringLogic/ con las afinaciones completas).
import type { InstrumentKind, TrackSummary } from "./types";

const inRange = (p: number, lo: number, hi: number) => p >= lo && p <= hi;
const sameSet = (a: number[], b: number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** Instrumento de cuerda que sugiere una afinación (tuning[0] = cuerda más aguda). */
export function frettedFromTuning(tuning: number[]): { kind: InstrumentKind; score: number } | null {
  const n = tuning.length;
  const low = Math.min(...tuning);
  if (n >= 6) return low < 36 ? { kind: "bass", score: 0.8 } : { kind: "guitar", score: 0.95 };
  if (n === 5) {
    // Banjo: la 5ª cuerda (la última) es un bordón agudo, más alto que la 4ª.
    if (tuning[4] > tuning[3] + 5) return { kind: "banjo", score: 0.95 };
    return low < 36 ? { kind: "bass", score: 0.9 } : { kind: "guitar", score: 0.4 };
  }
  if (n === 4) {
    if (sameSet(tuning, [76, 69, 62, 55])) return { kind: "mandolin", score: 0.95 };
    if (low < 40) return { kind: "bass", score: 0.95 };
    // Ukelele: reentrante (la 4ª más aguda que la 3ª) o GCEA/DGBE.
    if (tuning[3] > tuning[2] || sameSet(tuning.map((t) => t % 12), [7, 0, 4, 9])) return { kind: "ukulele", score: 0.9 };
    if (tuning[0] >= 74) return { kind: "mandolin", score: 0.6 };
    return { kind: "ukulele", score: 0.5 };
  }
  return null;
}

/** Puntuación por programa General MIDI. */
export function programScore(kind: InstrumentKind, program: number): number {
  switch (kind) {
    case "piano":
      return inRange(program, 0, 7) ? 0.95 : inRange(program, 16, 20) ? 0.5 : 0;
    case "guitar":
      return inRange(program, 24, 31) ? 0.8 : 0;
    case "bass":
      return inRange(program, 32, 39) ? 0.9 : 0;
    case "banjo":
      return program === 105 ? 0.95 : 0;
    case "recorder":
      return program === 74 ? 0.95 : inRange(program, 72, 79) ? 0.4 : 0;
    case "whistle":
      return program === 78 ? 0.95 : inRange(program, 72, 79) ? 0.35 : 0;
    default:
      return 0;
  }
}

/** Encaje genérico de una pista con un instrumento (lo usan los stubs de cada carpeta). */
export function basicMatch(kind: InstrumentKind, t: TrackSummary): number {
  if (t.isPercussion) return 0;
  let s = programScore(kind, t.program);
  if (t.strings) {
    const f = frettedFromTuning(t.strings.tuning);
    if (f?.kind === kind) s = Math.max(s, f.score);
    else if (kind === "piano" || kind === "recorder" || kind === "whistle") s *= 0.5;
  }
  // Piano: dos pentagramas y sin tablatura → muy probable.
  if (kind === "piano" && t.staffCount === 2 && !t.strings) s = Math.max(s, 0.85);
  return s;
}
