// Ajustes del piano: color de cada mano y rango del teclado.
import { noteName } from "../theory";
import type { InstrumentSettingsProps } from "../types";
import { withDefaults, type PianoOptions } from "./options";
import { PIANO_HIGH, PIANO_LOW, pianoRange } from "./range";

const SWATCHES = ["#2dd4bf", "#38bdf8", "#818cf8", "#c084fc", "#f472b6", "#f87171", "#f59e0b", "#a3e635"];

const RANGES: { id: PianoOptions["range"]; label: string }[] = [
  { id: "auto", label: "Automático" },
  { id: "full", label: "88 teclas" },
  { id: "manual", label: "Manual" },
];

const chip = (on: boolean) =>
  `rounded-md px-2 py-1 text-[11px] ${on ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-300 hover:bg-ink-600"}`;
const select = "rounded-md border border-ink-500 bg-ink-800 px-2 py-1 text-xs";

const KEYS = Array.from({ length: PIANO_HIGH - PIANO_LOW + 1 }, (_, i) => PIANO_LOW + i);

export default function PianoSettings({ options, onChange, track, notation }: InstrumentSettingsProps<PianoOptions>) {
  const o = withDefaults(options);
  const set = (patch: Partial<PianoOptions>) => onChange({ ...o, ...patch });

  const setRange = (range: PianoOptions["range"]) => {
    if (range === "manual" && o.range !== "manual") {
      // Al pasar a manual se parte de lo que se veía en automático.
      const r = pianoRange({ ...o, range: "auto" }, track?.range ?? null);
      set({ range, low: r.low, high: r.high });
    } else set({ range });
  };

  return (
    <div className="space-y-3 text-xs text-slate-300" data-testid="piano-settings">
      <HandColor label="Mano derecha" value={o.rightColor} onChange={(c) => set({ rightColor: c })} />
      <HandColor label="Mano izquierda" value={o.leftColor} onChange={(c) => set({ leftColor: c })} />
      <div>
        <div className="mb-1 text-slate-400">Rango del teclado</div>
        <div className="flex flex-wrap gap-1">
          {RANGES.map((r) => (
            <button key={r.id} type="button" className={chip(o.range === r.id)} onClick={() => setRange(r.id)} aria-pressed={o.range === r.id}>
              {r.label}
            </button>
          ))}
        </div>
        {o.range === "manual" && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1">
              <span className="text-slate-400">Desde</span>
              <select
                className={select}
                value={Math.min(o.low, o.high)}
                onChange={(e) => {
                  const low = Number(e.target.value);
                  set({ low, high: Math.max(o.high, Math.min(PIANO_HIGH, low + 12)) });
                }}
                aria-label="Nota más grave"
              >
                {KEYS.filter((m) => m <= PIANO_HIGH - 12).map((m) => (
                  <option key={m} value={m}>
                    {noteName(m, notation)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              <span className="text-slate-400">Hasta</span>
              <select
                className={select}
                value={Math.max(o.low, o.high)}
                onChange={(e) => {
                  const high = Number(e.target.value);
                  set({ high, low: Math.min(o.low, Math.max(PIANO_LOW, high - 12)) });
                }}
                aria-label="Nota más aguda"
              >
                {KEYS.filter((m) => m >= PIANO_LOW + 12).map((m) => (
                  <option key={m} value={m}>
                    {noteName(m, notation)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <p className="mt-1 text-[11px] text-slate-500">
          {o.range === "auto"
            ? "Abarca las notas de la pieza; en pantallas estrechas el teclado se desplaza hacia lo que suena."
            : o.range === "full"
              ? "Las 88 teclas (La0–Do8); en pantallas estrechas se ve una ventana que sigue a la música."
              : "Siempre se ve este rango; las notas que se salen se marcan con una flecha en el borde."}
        </p>
      </div>
    </div>
  );
}

function HandColor({ label, value, onChange }: { label: string; value: string; onChange: (c: string) => void }) {
  const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : "#2dd4bf";
  return (
    <div>
      <div className="mb-1 text-slate-400">{label}</div>
      <div className="flex flex-wrap items-center gap-1">
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            className={`h-5 w-5 rounded-full ring-offset-2 ring-offset-ink-800 ${value.toLowerCase() === c ? "ring-2 ring-slate-200" : "hover:ring-1 hover:ring-slate-400"}`}
            style={{ backgroundColor: c }}
            onClick={() => onChange(c)}
            title={c}
            aria-label={`${label}: ${c}`}
            aria-pressed={value.toLowerCase() === c}
          />
        ))}
        <input
          type="color"
          value={hex}
          onChange={(e) => onChange(e.target.value)}
          className="ml-1 h-5 w-7 cursor-pointer rounded border border-ink-500 bg-ink-800 p-0"
          title="Otro color"
          aria-label={`${label}: otro color`}
        />
      </div>
    </div>
  );
}
