// WP4 · Vientos: flauta dulce y tin whistle (ver docs/PLAN-INSTRUMENTOS.md §4.4).
// Tablas de digitación en fingerings.ts, ajuste de octava en range.ts y dibujo en
// drawing.tsx / WindView.tsx.
import { basicMatch } from "../detect";
import type { InstrumentDefinition, InstrumentViewProps } from "../types";
import { DEFAULT_RECORDER_OPTIONS, DEFAULT_WHISTLE_OPTIONS, type RecorderOptions, type WhistleOptions } from "./options";
import { RecorderSettings, WhistleSettings } from "./Settings";
import { RecorderThumb, WhistleThumb } from "./Thumbnails";
import { WindView } from "./WindView";

export type { RecorderOptions, WhistleOptions } from "./options";
export { fingeringFor, instrumentRange } from "./fingerings";

/** Rellena opciones guardadas incompletas o de una versión anterior. */
const withDefaults = <O extends object>(defaults: O, o: Partial<O> | undefined): O => ({ ...defaults, ...(o ?? {}) });

function RecorderView(p: InstrumentViewProps<RecorderOptions>) {
  return <WindView kind="recorder" label="Flauta dulce" props={{ ...p, options: withDefaults(DEFAULT_RECORDER_OPTIONS, p.options) }} />;
}

function WhistleView(p: InstrumentViewProps<WhistleOptions>) {
  return <WindView kind="whistle" label="Tin whistle" props={{ ...p, options: withDefaults(DEFAULT_WHISTLE_OPTIONS, p.options) }} />;
}

export const recorderDefinition: InstrumentDefinition<RecorderOptions> = {
  kind: "recorder",
  label: "Flauta dulce",
  placements: ["right", "bottom-large", "bottom-small"],
  defaultOptions: DEFAULT_RECORDER_OPTIONS,
  annotations: ["names", "chord", "scale"],
  maxSources: 1,
  View: RecorderView,
  Settings: (p) => <RecorderSettings {...p} options={withDefaults(DEFAULT_RECORDER_OPTIONS, p.options)} />,
  Thumbnail: RecorderThumb,
  matchTrack: (t) => basicMatch("recorder", t),
  dockHeight: { large: 150, small: 96 },
  dockWidth: 120,
};

export const whistleDefinition: InstrumentDefinition<WhistleOptions> = {
  kind: "whistle",
  label: "Tin whistle",
  placements: ["right", "bottom-large", "bottom-small"],
  defaultOptions: DEFAULT_WHISTLE_OPTIONS,
  annotations: ["names", "chord", "scale"],
  maxSources: 1,
  View: WhistleView,
  Settings: (p) => <WhistleSettings {...p} options={withDefaults(DEFAULT_WHISTLE_OPTIONS, p.options)} />,
  Thumbnail: WhistleThumb,
  matchTrack: (t) => basicMatch("whistle", t),
  dockHeight: { large: 150, small: 96 },
  dockWidth: 120,
};
