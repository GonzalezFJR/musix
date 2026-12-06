// WP1 · Piano: teclado animado con dos manos (ver docs/PLAN-INSTRUMENTOS.md §4.1).
import { basicMatch } from "../detect";
import type { InstrumentDefinition } from "../types";
import { PIANO_DEFAULTS, type PianoOptions } from "./options";
import PianoSettings from "./PianoSettings";
import PianoView from "./PianoView";

export type { PianoOptions } from "./options";

/** Miniatura line-art (40×40, trazo currentColor) para el panel y las cabeceras. */
export function PianoThumb({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
      <rect x="4.5" y="9" width="31" height="22" rx="3" />
      <path d="M10.7 20.5V31M16.9 20.5V31M23.1 9V31M29.3 20.5V31" />
      <g fill="currentColor" stroke="none">
        <rect x="8.4" y="9" width="4.6" height="11.5" rx="1" />
        <rect x="14.6" y="9" width="4.6" height="11.5" rx="1" />
        <rect x="27" y="9" width="4.6" height="11.5" rx="1" />
      </g>
    </svg>
  );
}

export const pianoDefinition: InstrumentDefinition<PianoOptions> = {
  kind: "piano",
  label: "Piano",
  placements: ["bottom-large", "bottom-small"],
  defaultOptions: { ...PIANO_DEFAULTS },
  annotations: ["names", "fingers", "chord", "scale"],
  maxSources: 2,
  View: PianoView,
  Settings: PianoSettings,
  Thumbnail: PianoThumb,
  matchTrack: (t) => basicMatch("piano", t),
  dockHeight: { large: 170, small: 90 },
};
