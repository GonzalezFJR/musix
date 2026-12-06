// WP2 · Mástil (guitarra, bajo, banjo, mandolina, ukelele). Provisional: sustituir por
// el dibujo real (ver docs/PLAN-INSTRUMENTOS.md §4.2). Las posiciones salen de
// ../stringLogic (positionsFor, chordShape, TUNINGS).
import { basicMatch } from "../detect";
import { NoSettings, PlaceholderThumb, PlaceholderView } from "../placeholder";
import type { FrettedKind } from "../stringLogic";
import type { InstrumentDefinition } from "../types";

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
}

const DEFAULTS: FrettedOptions = {
  tuning: "track",
  customTuning: [],
  capo: "track",
  view: "tab",
  leftHanded: false,
  frets: 15,
  fretNumbers: "absolute",
};

function def(kind: FrettedKind, label: string, frets: FrettedOptions["frets"]): InstrumentDefinition<FrettedOptions> {
  return {
    kind,
    label,
    placements: ["bottom-large", "bottom-small", "right"],
    defaultOptions: { ...DEFAULTS, frets },
    annotations: ["names", "fingers", "chord", "scale"],
    maxSources: 1,
    View: PlaceholderView({ label }),
    Settings: NoSettings,
    Thumbnail: PlaceholderThumb,
    matchTrack: (t) => basicMatch(kind, t),
    dockHeight: { large: 190, small: 110 },
    dockWidth: 200,
  };
}

export const guitarDefinition = def("guitar", "Guitarra", 15);
export const bassDefinition = def("bass", "Bajo", 15);
export const banjoDefinition = def("banjo", "Banjo", 15);
export const mandolinDefinition = def("mandolin", "Mandolina", 15);
export const ukuleleDefinition = def("ukulele", "Ukelele", 12);
