// WP4 · Vientos (flauta dulce y tin whistle). Provisional: sustituir por el dibujo y
// las tablas de digitación (ver docs/PLAN-INSTRUMENTOS.md §4.4).
import { basicMatch } from "../detect";
import { NoSettings, PlaceholderThumb, PlaceholderView } from "../placeholder";
import type { InstrumentDefinition } from "../types";

export interface RecorderOptions {
  /** Soprano en Do por defecto. */
  size: "sopranino" | "soprano" | "alto" | "tenor" | "bass";
  fingering: "baroque" | "german";
  /** "auto": la octava que deja más notas dentro del rango; si no, desplazamiento en octavas. */
  octaveShift: "auto" | number;
}

export interface WhistleOptions {
  /** Re soprano por defecto. */
  key: "D" | "C" | "Bb" | "Eb" | "F" | "G" | "lowD";
  octaveShift: "auto" | number;
}

export const recorderDefinition: InstrumentDefinition<RecorderOptions> = {
  kind: "recorder",
  label: "Flauta dulce",
  placements: ["right", "bottom-large", "bottom-small"],
  defaultOptions: { size: "soprano", fingering: "baroque", octaveShift: "auto" },
  annotations: ["names", "chord", "scale"],
  maxSources: 1,
  View: PlaceholderView({ label: "Flauta dulce" }),
  Settings: NoSettings,
  Thumbnail: PlaceholderThumb,
  matchTrack: (t) => basicMatch("recorder", t),
  dockHeight: { large: 150, small: 96 },
  dockWidth: 120,
};

export const whistleDefinition: InstrumentDefinition<WhistleOptions> = {
  kind: "whistle",
  label: "Tin whistle",
  placements: ["right", "bottom-large", "bottom-small"],
  defaultOptions: { key: "D", octaveShift: "auto" },
  annotations: ["names", "chord", "scale"],
  maxSources: 1,
  View: PlaceholderView({ label: "Tin whistle" }),
  Settings: NoSettings,
  Thumbnail: PlaceholderThumb,
  matchTrack: (t) => basicMatch("whistle", t),
  dockHeight: { large: 150, small: 96 },
  dockWidth: 120,
};
