// Ajustes de la flauta dulce y del tin whistle.
import { noteName } from "../theory";
import type { InstrumentSettingsProps } from "../types";
import { recorderRange, whistleRange } from "./fingerings";
import type { RecorderOptions, RecorderSize, WhistleKey, WhistleOptions } from "./options";
import { RECORDER_SIZE_LABEL } from "./WindView";

const chip = (on: boolean) =>
  `rounded-md px-2 py-1 text-[11px] ${on ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-300 hover:bg-ink-600"}`;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

const OCTAVES: ("auto" | number)[] = ["auto", -2, -1, 0, 1, 2];
const octaveLabel = (o: "auto" | number) => (o === "auto" ? "Auto" : o > 0 ? `+${o}` : o === 0 ? "0" : `−${-o}`);

function OctaveRow({ value, onChange }: { value: "auto" | number; onChange: (v: "auto" | number) => void }) {
  return (
    <Row label="Octava">
      {OCTAVES.map((o) => (
        <button
          key={String(o)}
          className={chip(value === o)}
          onClick={() => onChange(o)}
          title={o === "auto" ? "La octava que deja más notas dentro del rango" : `Desplazar ${octaveLabel(o)} octava(s)`}
          aria-pressed={value === o}
        >
          {octaveLabel(o)}
        </button>
      ))}
    </Row>
  );
}

const SIZES: RecorderSize[] = ["sopranino", "soprano", "alto", "tenor", "bass"];

export function RecorderSettings({ options, onChange, notation }: InstrumentSettingsProps<RecorderOptions>) {
  const r = recorderRange(options);
  return (
    <div className="space-y-2.5" data-testid="recorder-settings">
      <Row label="Tamaño">
        {SIZES.map((s) => (
          <button key={s} className={chip(options.size === s)} onClick={() => onChange({ ...options, size: s })} aria-pressed={options.size === s}>
            {RECORDER_SIZE_LABEL[s]}
          </button>
        ))}
      </Row>
      <Row label="Digitación">
        {(
          [
            ["baroque", "Barroca"],
            ["german", "Alemana"],
          ] as const
        ).map(([v, l]) => (
          <button key={v} className={chip(options.fingering === v)} onClick={() => onChange({ ...options, fingering: v })} aria-pressed={options.fingering === v}>
            {l}
          </button>
        ))}
      </Row>
      <OctaveRow value={options.octaveShift} onChange={(v) => onChange({ ...options, octaveShift: v })} />
      <p className="text-[11px] text-slate-500">
        Rango que suena: {noteName(r.low, notation)}–{noteName(r.high, notation)}
      </p>
    </div>
  );
}

export const WHISTLE_KEYS: { key: WhistleKey; label: string }[] = [
  { key: "D", label: "Re soprano" },
  { key: "C", label: "Do" },
  { key: "Bb", label: "Si♭" },
  { key: "Eb", label: "Mi♭" },
  { key: "F", label: "Fa" },
  { key: "G", label: "Sol" },
  { key: "lowD", label: "Re grave" },
];

export function WhistleSettings({ options, onChange, notation }: InstrumentSettingsProps<WhistleOptions>) {
  const r = whistleRange(options);
  return (
    <div className="space-y-2.5" data-testid="whistle-settings">
      <Row label="Afinación">
        {WHISTLE_KEYS.map(({ key, label }) => (
          <button key={key} className={chip(options.key === key)} onClick={() => onChange({ ...options, key })} aria-pressed={options.key === key}>
            {label}
          </button>
        ))}
      </Row>
      <OctaveRow value={options.octaveShift} onChange={(v) => onChange({ ...options, octaveShift: v })} />
      <p className="text-[11px] text-slate-500">
        Rango que suena: {noteName(r.low, notation)}–{noteName(r.high, notation)}
      </p>
    </div>
  );
}
