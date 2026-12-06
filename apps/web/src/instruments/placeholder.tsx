// Vista provisional de un instrumento: lista lo que suena. La usan los stubs de cada
// carpeta hasta que el paquete correspondiente entregue su dibujo (y sirve para depurar).
import { noteName } from "./theory";
import type { InstrumentSettingsProps, InstrumentViewProps } from "./types";

export function PlaceholderView<O>({ label }: { label: string }) {
  return function View({ frame, notation, orientation, annotations }: InstrumentViewProps<O>) {
    return (
      <div
        className={`flex h-full w-full gap-2 rounded-md border border-dashed border-ink-500 p-2 text-xs text-slate-400 ${
          orientation === "vertical" ? "flex-col" : "items-center"
        }`}
        data-testid="instrument-placeholder"
      >
        <span className="font-semibold uppercase tracking-wide text-slate-500">{label}</span>
        <span className="flex flex-wrap gap-1">
          {frame.notes.length === 0 && <span className="text-slate-600">—</span>}
          {frame.notes.map((n, i) => (
            <span
              key={`${n.attack}-${i}`}
              className="rounded px-1.5 py-0.5 font-mono text-ink-900"
              style={{ backgroundColor: n.color }}
              data-midi={n.midi}
            >
              {noteName(n.midi, notation)}
              {n.string != null ? ` · ${n.string}ª/${n.fret}` : ""}
              {n.hand ? ` · ${n.hand === "right" ? "MD" : "MI"}` : ""}
            </span>
          ))}
        </span>
        {annotations.includes("chord") && frame.chord && <span className="text-accent">{frame.chord.name}</span>}
        {annotations.includes("scale") && frame.scale && <span>{frame.scale.name}</span>}
      </div>
    );
  };
}

export function NoSettings<O>(_: InstrumentSettingsProps<O>) {
  return <p className="text-xs text-slate-500">Sin ajustes todavía.</p>;
}

export function PlaceholderThumb({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <rect x="6" y="6" width="28" height="28" rx="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
    </svg>
  );
}
