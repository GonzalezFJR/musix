// Frames de ejemplo para el banco de pruebas (/dev/instruments) y las pruebas.
import type { ActiveNote, ChordInfo, InstrumentFrame, SequenceStep, TrackStringInfo } from "./types";

export const GUITAR_STANDARD: TrackStringInfo = { tuning: [64, 59, 55, 50, 45, 40], capo: 0 };

let attack = 1;
export function note(midi: number, extra: Partial<ActiveNote> = {}): ActiveNote {
  return { midi, source: 0, color: "#2dd4bf", attack: attack++, tied: false, dead: false, ghost: false, ...extra };
}

export function frame(notes: ActiveNote[], extra: Partial<InstrumentFrame> = {}): InstrumentFrame {
  const sequence: SequenceStep[] = [{ attack: notes[0]?.attack ?? 0, bar: 0, notes: notes.map((n) => ({ midi: n.midi, string: n.string, fret: n.fret, source: n.source })) }];
  const midis = notes.map((n) => n.midi);
  return {
    notes,
    chord: null,
    scale: null,
    playing: false,
    trackStrings: null,
    sourceRange: midis.length ? { min: Math.min(...midis), max: Math.max(...midis) } : null,
    sequence,
    ...extra,
  };
}

const C_CHORD: ChordInfo = { name: "C", root: 0, pitchClasses: [0, 4, 7] };
const C_MAJOR_SCALE = { tonic: 0, pitchClasses: [0, 2, 4, 5, 7, 9, 11], name: "Do mayor" };

export interface Sample {
  id: string;
  label: string;
  /** Un frame o una secuencia (se anima paso a paso). */
  frames: InstrumentFrame[];
}

const melody = (midis: number[], extra: Partial<InstrumentFrame> = {}) => {
  const range = { min: Math.min(...midis), max: Math.max(...midis) };
  const notes = midis.map((m) => note(m));
  const sequence: SequenceStep[] = notes.map((n, i) => ({ attack: n.attack, bar: Math.floor(i / 4), notes: [{ midi: n.midi, source: 0 }] }));
  return notes.map((n) => ({ ...frame([n], extra), sourceRange: range, sequence }));
};

export const SAMPLES: Sample[] = [
  {
    id: "c-chord-tab",
    label: "Acorde de Do (tablatura de guitarra, con acorde y escala)",
    frames: [
      frame(
        [
          note(64, { string: 1, fret: 0 }),
          note(60, { string: 2, fret: 1, finger: 1 }),
          note(55, { string: 3, fret: 0 }),
          note(52, { string: 4, fret: 2, finger: 2 }),
          note(48, { string: 5, fret: 3, finger: 3 }),
        ],
        { trackStrings: GUITAR_STANDARD, chord: C_CHORD, scale: C_MAJOR_SCALE, playing: true },
      ),
    ],
  },
  {
    id: "piano-hands",
    label: "Piano a dos manos",
    frames: [
      frame(
        [
          note(72, { hand: "right", finger: 4 }),
          note(76, { hand: "right" }),
          note(79, { hand: "right" }),
          note(48, { hand: "left", source: 1, color: "#f59e0b" }),
          note(55, { hand: "left", source: 1, color: "#f59e0b" }),
        ],
        { chord: C_CHORD, scale: C_MAJOR_SCALE, playing: true },
      ),
    ],
  },
  {
    id: "d-scale",
    label: "Escala de Re (melodía, para vientos) — se anima",
    frames: melody([74, 76, 78, 79, 81, 83, 85, 86, 88, 90, 91, 93, 95], { scale: { tonic: 2, pitchClasses: [2, 4, 6, 7, 9, 11, 1], name: "Re mayor" } }),
  },
  {
    id: "c-scale",
    label: "Escala de Do (melodía sin tablatura) — se anima",
    frames: melody([60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84], { scale: C_MAJOR_SCALE }),
  },
  {
    id: "bass-line",
    label: "Línea de bajo (graves) — se anima",
    frames: melody([28, 31, 33, 35, 36, 38, 40, 43]),
  },
  {
    id: "chromatic",
    label: "Escala cromática Do5–Re7 (alteraciones en vientos) — se anima",
    frames: melody(Array.from({ length: 27 }, (_, i) => 72 + i)),
  },
  { id: "empty", label: "Silencio (nada suena)", frames: [frame([])] },
];
