// WP1 · Piano. Provisional: sustituir por el teclado real (ver docs/PLAN-INSTRUMENTOS.md §4.1).
import { basicMatch } from "../detect";
import { NoSettings, PlaceholderThumb, PlaceholderView } from "../placeholder";
import type { InstrumentDefinition } from "../types";

export interface PianoOptions {
  /** Colores de cada mano (CSS). */
  rightColor: string;
  leftColor: string;
  /** "auto": abarca lo que suena en la pieza; "full": 88 teclas; "manual": low..high. */
  range: "auto" | "full" | "manual";
  low: number;
  high: number;
}

export const pianoDefinition: InstrumentDefinition<PianoOptions> = {
  kind: "piano",
  label: "Piano",
  placements: ["bottom-large", "bottom-small"],
  defaultOptions: { rightColor: "#2dd4bf", leftColor: "#f59e0b", range: "auto", low: 48, high: 84 },
  annotations: ["names", "fingers", "chord", "scale"],
  maxSources: 2,
  View: PlaceholderView({ label: "Piano" }),
  Settings: NoSettings,
  Thumbnail: PlaceholderThumb,
  matchTrack: (t) => basicMatch("piano", t),
  dockHeight: { large: 170, small: 90 },
};
