// Banco de pruebas de los instrumentos (/dev/instruments, solo en desarrollo): pinta
// cada instrumento con frames de ejemplo en sus tamaños y orientaciones, con sus
// ajustes en vivo. Sirve para trabajar el dibujo sin tener que reproducir.
import { useEffect, useState } from "react";

import type { ChordNotation } from "../lib/chords";
import { INSTRUMENTS } from "./registry";
import { SAMPLES } from "./samples";
import { INSTRUMENT_KINDS, type AnnotationLayer, type InstrumentKind } from "./types";

const LAYERS: AnnotationLayer[] = ["names", "fingers", "chord", "scale"];

export default function DevInstrumentsPage() {
  const params = new URLSearchParams(location.search);
  const [kind, setKind] = useState<InstrumentKind>((params.get("kind") as InstrumentKind) || "piano");
  const [sampleId, setSampleId] = useState(params.get("sample") || SAMPLES[0].id);
  const [layers, setLayers] = useState<AnnotationLayer[]>(
    params.get("layers") ? (params.get("layers")!.split(",") as AnnotationLayer[]) : [],
  );
  const [notation, setNotation] = useState<ChordNotation>("spanish");
  const [step, setStep] = useState(0);
  const [animate, setAnimate] = useState(params.get("animate") === "1");
  const def = INSTRUMENTS[kind];
  const [options, setOptions] = useState<Record<string, unknown>>(() => structuredClone(def.defaultOptions));
  useEffect(() => setOptions(structuredClone(INSTRUMENTS[kind].defaultOptions)), [kind]);

  const sample = SAMPLES.find((s) => s.id === sampleId) ?? SAMPLES[0];
  useEffect(() => {
    setStep(0);
    if (!animate || sample.frames.length < 2) return;
    const t = window.setInterval(() => setStep((s) => (s + 1) % sample.frames.length), 600);
    return () => clearInterval(t);
  }, [animate, sample]);
  const frame = sample.frames[step % sample.frames.length];
  const View = def.View;
  const Settings = def.Settings;

  const boxes: { label: string; w: number; h: number; orientation: "horizontal" | "vertical"; size: "large" | "small" }[] = [
    { label: "Abajo grande", w: 1000, h: def.dockHeight.large, orientation: "horizontal", size: "large" },
    { label: "Abajo pequeño", w: 520, h: def.dockHeight.small, orientation: "horizontal", size: "small" },
    { label: "Móvil (abajo pequeño)", w: 360, h: def.dockHeight.small, orientation: "horizontal", size: "small" },
  ];
  if (def.placements.includes("right"))
    boxes.push({ label: "Derecha (vertical)", w: def.dockWidth ?? 180, h: 640, orientation: "vertical", size: "large" });

  const chip = (on: boolean) =>
    `rounded-md px-2 py-1 text-xs ${on ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-300 hover:bg-ink-600"}`;

  return (
    <div className="min-h-full space-y-4 p-6 text-slate-200">
      <h1 className="text-lg font-semibold">Instrumentos · banco de pruebas</h1>
      <div className="flex flex-wrap gap-1">
        {INSTRUMENT_KINDS.map((k) => (
          <button key={k} className={chip(k === kind)} onClick={() => setKind(k)} data-kind={k}>
            {INSTRUMENTS[k].label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select value={sampleId} onChange={(e) => setSampleId(e.target.value)} className="rounded bg-ink-800 px-2 py-1">
          {SAMPLES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <button className={chip(animate)} onClick={() => setAnimate((a) => !a)}>
          Animar
        </button>
        {LAYERS.map((l) => (
          <button
            key={l}
            className={chip(layers.includes(l))}
            onClick={() => setLayers((ls) => (ls.includes(l) ? ls.filter((x) => x !== l) : [...ls, l]))}
          >
            {l}
          </button>
        ))}
        <button className={chip(notation === "american")} onClick={() => setNotation((n) => (n === "american" ? "spanish" : "american"))}>
          {notation === "american" ? "C D E" : "Do Re Mi"}
        </button>
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex flex-col gap-4">
          {boxes.map((b) => (
            <figure key={b.label}>
              <figcaption className="mb-1 text-xs text-slate-500">
                {b.label} · {b.w}×{b.h}
              </figcaption>
              <div
                className="overflow-hidden rounded-md bg-ink-800 ring-1 ring-ink-600"
                style={{ width: b.w, height: b.h }}
                data-testid={`box-${b.orientation}-${b.size}-${b.w}`}
              >
                <View
                  frame={frame}
                  options={options}
                  orientation={b.orientation}
                  size={b.size}
                  annotations={layers.filter((l) => def.annotations.includes(l))}
                  notation={notation}
                  width={b.w}
                  height={b.h}
                />
              </div>
            </figure>
          ))}
        </div>
        <aside className="card w-80 bg-ink-800 p-4">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Ajustes</div>
          <Settings options={options} onChange={setOptions} track={null} notation={notation} />
          <pre className="mt-3 overflow-auto text-[10px] text-slate-500">{JSON.stringify(options, null, 1)}</pre>
        </aside>
      </div>
    </div>
  );
}
