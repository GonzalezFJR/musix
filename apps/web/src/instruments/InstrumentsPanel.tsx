// Botón «Instrumentos» de la barra (abre/cierra el dock) + panel desplegable para
// añadir instrumentos, asignarles pista, colocarlos y ajustarlos.
import { useEffect, useState } from "react";

import Icon from "../components/ui/Icon";
import Tooltip from "../components/ui/Tooltip";
import type { ChordNotation } from "../lib/chords";
import { INSTRUMENTS } from "./registry";
import { newVisualizer } from "./store";
import { noteName } from "./theory";
import {
  INSTRUMENT_KINDS,
  type AnnotationLayer,
  type DockPlacement,
  type NoteSource,
  type TrackSummary,
  type VisualizerConfig,
} from "./types";

const PLACEMENT_LABEL: Record<DockPlacement, string> = {
  "bottom-large": "Abajo grande",
  "bottom-small": "Abajo pequeño",
  right: "Derecha",
};
const ANNOTATION_LABEL: Record<AnnotationLayer, string> = {
  names: "Nombres de nota",
  fingers: "Digitación",
  chord: "Acordes",
  scale: "Escala",
};

interface Props {
  open: boolean;
  onToggle: () => void;
  configs: VisualizerConfig[];
  onChange: (list: VisualizerConfig[]) => void;
  tracks: TrackSummary[];
  notation: ChordNotation;
  /** Capas con datos en la partitura para una configuración. */
  availableAnnotations: (c: VisualizerConfig) => AnnotationLayer[];
  /** Pide abrir el panel con una tarjeta desplegada (desde el dock). */
  focusId: string | null;
  onFocusHandled: () => void;
  disabled?: boolean;
}

export default function InstrumentsPanel(p: Props) {
  const [panel, setPanel] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (!p.focusId) return;
    setPanel(true);
    setExpanded(p.focusId);
    p.onFocusHandled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.focusId]);

  const update = (c: VisualizerConfig) => p.onChange(p.configs.map((x) => (x.id === c.id ? c : x)));
  const remove = (id: string) => p.onChange(p.configs.filter((x) => x.id !== id));
  const add = (kind: (typeof INSTRUMENT_KINDS)[number]) => {
    const c = newVisualizer(kind, p.tracks);
    p.onChange([...p.configs, c]);
    setExpanded(c.id);
    if (!p.open) p.onToggle();
  };

  return (
    <div className="relative flex items-center">
      <Tooltip label="Instrumentos (I)" desc="Muestra el piano, la guitarra, la flauta… tocando la partitura.">
        <button
          aria-label="Instrumentos"
          className={`flex h-8 w-8 items-center justify-center rounded-l-md text-xs font-medium transition-colors disabled:opacity-40 ${
            p.open ? "bg-accent text-ink-900" : "text-slate-300 hover:bg-ink-600"
          }`}
          onClick={p.onToggle}
          disabled={p.disabled}
          aria-pressed={p.open}
        >
          <Icon name="instruments" size={16} />
        </button>
      </Tooltip>
      <button
        className="-ml-px flex h-8 w-6 items-center justify-center rounded-r-md text-slate-300 hover:bg-ink-600 disabled:opacity-40"
        onClick={() => setPanel((v) => !v)}
        disabled={p.disabled}
        title="Elegir instrumentos"
        aria-label="Elegir instrumentos"
      >
        <Icon name="chevronDown" size={12} />
      </button>
      {panel && (
        <>
          <div className="fixed inset-0 z-[1100]" onClick={() => setPanel(false)} />
          <div
            className="card absolute right-0 top-full z-[1101] mt-2 max-h-[80vh] w-[26rem] max-w-[calc(100vw-1rem)] overflow-y-auto bg-ink-800 p-4 text-sm shadow-xl"
            data-testid="instruments-panel"
          >
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Añadir</div>
            <div className="mb-4 grid grid-cols-4 gap-1.5">
              {INSTRUMENT_KINDS.map((k) => {
                const def = INSTRUMENTS[k];
                return (
                  <button
                    key={k}
                    onClick={() => add(k)}
                    className="flex flex-col items-center gap-1 rounded-md bg-ink-700 px-1 py-2 text-[11px] text-slate-300 transition-colors hover:bg-ink-600 hover:text-white"
                  >
                    <def.Thumbnail className="h-8 w-8" />
                    {def.label}
                  </button>
                );
              })}
            </div>

            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">En este proyecto</div>
            {p.configs.length === 0 && <p className="text-xs text-slate-500">Todavía no hay instrumentos. Añade uno arriba.</p>}
            <div className="space-y-1.5">
              {p.configs.map((c) => (
                <Row
                  key={c.id}
                  config={c}
                  expanded={expanded === c.id}
                  onExpand={() => setExpanded(expanded === c.id ? null : c.id)}
                  onChange={update}
                  onRemove={() => remove(c.id)}
                  tracks={p.tracks}
                  notation={p.notation}
                  available={p.availableAnnotations(c)}
                />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Row({
  config,
  expanded,
  onExpand,
  onChange,
  onRemove,
  tracks,
  notation,
  available,
}: {
  config: VisualizerConfig;
  expanded: boolean;
  onExpand: () => void;
  onChange: (c: VisualizerConfig) => void;
  onRemove: () => void;
  tracks: TrackSummary[];
  notation: ChordNotation;
  available: AnnotationLayer[];
}) {
  const def = INSTRUMENTS[config.kind];
  const track = config.sources[0] ? tracks[config.sources[0].track] : null;
  const Settings = def.Settings;
  const toggleAnnotation = (a: AnnotationLayer) =>
    onChange({
      ...config,
      annotations: config.annotations.includes(a) ? config.annotations.filter((x) => x !== a) : [...config.annotations, a],
    });

  return (
    <div className="rounded-md bg-ink-700/50" data-testid="instrument-row" data-kind={config.kind}>
      <div className="flex items-center gap-2 px-2 py-1.5">
        <button
          className={`flex h-6 w-6 items-center justify-center rounded ${config.visible ? "text-accent" : "text-slate-500"} hover:bg-ink-600`}
          onClick={() => onChange({ ...config, visible: !config.visible })}
          title={config.visible ? "Ocultar" : "Mostrar"}
          aria-label={config.visible ? `Ocultar ${def.label}` : `Mostrar ${def.label}`}
        >
          <Icon name={config.visible ? "eye" : "eyeOff"} size={14} />
        </button>
        <def.Thumbnail className="h-5 w-5 shrink-0 text-slate-400" />
        <button className="min-w-0 flex-1 text-left" onClick={onExpand}>
          <span className="block truncate text-xs font-medium text-slate-200">{def.label}</span>
          <span className="flex items-center gap-1 truncate text-[11px] text-slate-500">
            {track && <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: track.color }} />}
            {track ? track.name : "Sin pista"}
          </span>
        </button>
        <button
          className="flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-ink-600"
          onClick={onExpand}
          aria-label={expanded ? "Plegar" : "Ajustes"}
        >
          <Icon name={expanded ? "chevronDown" : "settings"} size={13} />
        </button>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-ink-600 px-3 py-3">
          <Sources config={config} onChange={onChange} tracks={tracks} notation={notation} />

          <Field label="Posición">
            <Segmented
              value={config.placement}
              options={def.placements.map((v) => ({ value: v, label: PLACEMENT_LABEL[v] }))}
              onChange={(placement) => onChange({ ...config, placement })}
            />
          </Field>

          <Field label="Anotaciones">
            <div className="flex flex-wrap gap-1">
              <span className="rounded-md bg-accent/15 px-2 py-1 text-[11px] text-accent">Posiciones</span>
              {def.annotations.map((a) => {
                const ok = available.includes(a);
                const on = config.annotations.includes(a);
                return (
                  <button
                    key={a}
                    disabled={!ok}
                    title={ok ? undefined : "La partitura no trae este dato"}
                    onClick={() => toggleAnnotation(a)}
                    className={`rounded-md px-2 py-1 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                      on && ok ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-300 hover:bg-ink-600"
                    }`}
                  >
                    {ANNOTATION_LABEL[a]}
                  </button>
                );
              })}
            </div>
          </Field>

          <Settings
            options={config.options}
            onChange={(options) => onChange({ ...config, options })}
            track={track}
            notation={notation}
          />

          <button className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-red-400" onClick={onRemove}>
            <Icon name="trash" size={12} /> Quitar {def.label.toLowerCase()}
          </button>
        </div>
      )}
    </div>
  );
}

// Origen de las notas. Piano: mano derecha / izquierda (pista o pentagrama, o una sola
// fuente separada por registro). Resto: una pista.
function Sources({
  config,
  onChange,
  tracks,
  notation,
}: {
  config: VisualizerConfig;
  onChange: (c: VisualizerConfig) => void;
  tracks: TrackSummary[];
  notation: ChordNotation;
}) {
  const options = tracks
    .filter((t) => !t.isPercussion)
    .flatMap((t) =>
      t.staffCount > 1
        ? [
            { value: `${t.index}`, label: `${t.name} (todo)` },
            ...Array.from({ length: t.staffCount }, (_, s) => ({ value: `${t.index}:${s}`, label: `${t.name} · pentagrama ${s + 1}` })),
          ]
        : [{ value: `${t.index}`, label: t.name }],
    );
  const enc = (s: NoteSource | undefined) => (s ? (s.staff != null ? `${s.track}:${s.staff}` : `${s.track}`) : "");
  const dec = (v: string): Pick<NoteSource, "track" | "staff"> => {
    const [t, s] = v.split(":");
    return s != null ? { track: Number(t), staff: Number(s) } : { track: Number(t) };
  };
  const select = (value: string, onPick: (v: string) => void, withNone = false) => (
    <select
      value={value}
      onChange={(e) => onPick(e.target.value)}
      className="w-full rounded-md border border-ink-500 bg-ink-800 px-2 py-1 text-xs"
    >
      {withNone && <option value="">— Ninguna —</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );

  if (config.kind !== "piano") {
    return (
      <Field label="Pista">
        {select(enc(config.sources[0]), (v) => {
          onChange({ ...config, sources: v ? [dec(v)] : [] });
        })}
      </Field>
    );
  }

  const right = config.sources.find((s) => s.hand !== "left") ?? config.sources[0];
  const left = config.sources.find((s) => s.hand === "left");
  const set = (r: NoteSource | undefined, l: NoteSource | undefined) =>
    onChange({ ...config, sources: [r, l].filter(Boolean) as NoteSource[] });
  return (
    <>
      <Field label="Mano derecha">
        {select(enc(right), (v) => set({ ...dec(v), hand: "right", splitBelow: left ? undefined : right?.splitBelow }, left))}
      </Field>
      <Field label="Mano izquierda">
        {select(enc(left), (v) => set(right && { ...right, splitBelow: v ? undefined : 60 }, v ? { ...dec(v), hand: "left" } : undefined), true)}
      </Field>
      {!left && right && (
        <Field label="Separar las manos por registro">
          <select
            value={right.splitBelow ?? ""}
            onChange={(e) => set({ ...right, splitBelow: e.target.value === "" ? undefined : Number(e.target.value) }, undefined)}
            className="w-full rounded-md border border-ink-500 bg-ink-800 px-2 py-1 text-xs"
          >
            <option value="">No separar (todo mano derecha)</option>
            {[48, 53, 55, 57, 60, 62, 64, 67].map((m) => (
              <option key={m} value={m}>
                Por debajo de {noteName(m, notation)}: mano izquierda
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
      {children}
    </div>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
            value === o.value ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-300 hover:bg-ink-600"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
