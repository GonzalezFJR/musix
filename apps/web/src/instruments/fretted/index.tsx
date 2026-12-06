// WP2 · Mástil (guitarra, bajo, banjo, mandolina, ukelele): un solo dibujo
// (FretboardView) con una «piel» por instrumento (skins.ts). Las posiciones salen de
// ../stringLogic (positionsFor, chordShape, TUNINGS); la afinación y la cejilla se
// resuelven en resolve.ts. Ver docs/PLAN-INSTRUMENTOS.md §4.2.
import { basicMatch } from "../detect";
import type { FrettedKind } from "../stringLogic";
import type { InstrumentDefinition, InstrumentViewProps } from "../types";
import { Fretboard } from "./FretboardView";
import { makeFrettedSettings } from "./FrettedSettings";
import type { FrettedOptions } from "./resolve";
import { THUMBNAILS } from "./thumbnails";

export type { FrettedOptions } from "./resolve";

const DEFAULTS: FrettedOptions = {
  tuning: "track",
  customTuning: [],
  capo: "track",
  view: "tab",
  leftHanded: false,
  frets: "auto",
  fretNumbers: "absolute",
  octave: "auto",
};

function def(kind: FrettedKind, label: string, dockHeight: { large: number; small: number }): InstrumentDefinition<FrettedOptions> {
  function View(props: InstrumentViewProps<FrettedOptions>) {
    return <Fretboard kind={kind} label={label} {...props} />;
  }
  View.displayName = `FrettedView(${kind})`;
  return {
    kind,
    label,
    placements: ["bottom-large", "bottom-small", "right"],
    defaultOptions: { ...DEFAULTS },
    annotations: ["names", "fingers", "chord", "scale"],
    maxSources: 1,
    View,
    Settings: makeFrettedSettings(kind),
    Thumbnail: THUMBNAILS[kind],
    matchTrack: (t) => basicMatch(kind, t),
    dockHeight,
    dockWidth: 200,
  };
}

export const guitarDefinition = def("guitar", "Guitarra", { large: 190, small: 110 });
export const bassDefinition = def("bass", "Bajo", { large: 180, small: 104 });
export const banjoDefinition = def("banjo", "Banjo", { large: 180, small: 104 });
export const mandolinDefinition = def("mandolin", "Mandolina", { large: 170, small: 100 });
export const ukuleleDefinition = def("ukulele", "Ukelele", { large: 160, small: 96 });
