// Teoría mínima compartida por los instrumentos: nombres de nota, notas de acordes y
// escalas. Sin dependencias de AlphaTab (se prueba con vitest).
import { QUALITIES, rootName, type ChordNotation } from "../lib/chords";
import type { ModeKey } from "../lib/scales";

export const pc = (midi: number) => ((midi % 12) + 12) % 12;

/** Octava científica (Do central = C4 = MIDI 60). */
export const octaveOf = (midi: number) => Math.floor(midi / 12) - 1;

/** «C4», «Do#4»… (sostenidos, como el resto de la app). */
export function noteName(midi: number, notation: ChordNotation, withOctave = true): string {
  return rootName(pc(midi), notation) + (withOctave ? String(octaveOf(midi)) : "");
}

export const isBlackKey = (midi: number) => [1, 3, 6, 8, 10].includes(pc(midi));

// Intervalos (semitonos desde la fundamental) de cada calidad de lib/chords.ts.
export const QUALITY_INTERVALS: Record<string, number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  "7": [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  "6": [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  dim: [0, 3, 6],
  dim7: [0, 3, 6, 9],
  m7b5: [0, 3, 6, 10],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  "9": [0, 4, 7, 10, 14],
  m9: [0, 3, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  add9: [0, 4, 7, 14],
  "7sus4": [0, 5, 7, 10],
};

export function chordPitchClasses(root: number, quality: string): number[] {
  const iv = QUALITY_INTERVALS[quality] ?? QUALITY_INTERVALS.maj;
  return [...new Set(iv.map((i) => pc(root + i)))];
}

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SOLFEGE: [string, number][] = [
  ["sol", 7],
  ["do", 0],
  ["re", 2],
  ["mi", 4],
  ["fa", 5],
  ["la", 9],
  ["si", 11],
];
// Sufijos de texto libre → calidad (el más largo primero).
const SUFFIXES: [string, string][] = QUALITIES.filter((q) => q.suffix)
  .map((q) => [q.suffix.toLowerCase(), q.key] as [string, string])
  .concat([
    ["maj", "maj"],
    ["min7", "m7"],
    ["min", "min"],
    ["-7", "m7"],
    ["-", "min"],
    ["ø", "m7b5"],
    ["°7", "dim7"],
    ["°", "dim"],
    ["+", "aug"],
    ["sus", "sus4"],
    ["mi", "min"],
  ])
  .sort((a, b) => b[0].length - a[0].length);

/**
 * Interpreta un nombre de acorde escrito a mano o venido de Guitar Pro («Am7»,
 * «F#m», «Bb», «Solm», «Do7»). Devuelve null si no se reconoce. La barra de bajo
 * («C/G») se ignora.
 */
export function parseChordName(text: string): { root: number; quality: string } | null {
  let s = text.trim().split("/")[0];
  if (!s) return null;
  let root: number | null = null;
  const lower = s.toLowerCase();
  const sol = SOLFEGE.find(([n]) => lower.startsWith(n));
  if (sol) {
    root = sol[1];
    s = s.slice(sol[0].length);
  } else if (LETTERS[s[0].toUpperCase()] != null) {
    root = LETTERS[s[0].toUpperCase()];
    s = s.slice(1);
  }
  if (root == null) return null;
  if (s[0] === "#" || s[0] === "♯") {
    root += 1;
    s = s.slice(1);
  } else if (s[0] === "b" || s[0] === "♭") {
    root -= 1;
    s = s.slice(1);
  }
  const rest = s.trim().toLowerCase();
  if (!rest) return { root: pc(root), quality: "maj" };
  const hit = SUFFIXES.find(([suf]) => rest === suf) ?? SUFFIXES.find(([suf]) => rest.startsWith(suf));
  return hit ? { root: pc(root), quality: hit[1] } : null;
}

// Escalas de siete notas por modo (semitonos desde la tónica).
const MODE_STEPS: Record<ModeKey, number[]> = {
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
};

export function scalePitchClasses(tonic: number, mode: ModeKey): number[] {
  return MODE_STEPS[mode].map((s) => pc(tonic + s));
}
