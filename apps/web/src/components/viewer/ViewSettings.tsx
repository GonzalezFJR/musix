import { useState } from "react";

import Icon from "../ui/Icon";
import Toggle from "../ui/Toggle";
import Popover, { OptionGroup } from "./Popover";
import {
  BLOCK_LABELS,
  BAR_WIDTH,
  BLOCK_ORDER,
  FRAME_WIDTH,
  REGION_OPTIONS,
  type Alignment,
  type FrameKind,
  type LayoutConfig,
  type LyricsBreakMode,
  type Orientation,
  type Region,
  type ViewConfig,
  type ViewMode,
} from "./viewConfig";

interface Props {
  view: ViewConfig;
  onChange: (v: ViewConfig) => void;
  layout: LayoutConfig;
  onLayoutChange: (l: LayoutConfig) => void;
  disabled?: boolean;
}

export default function ViewSettings({ view, onChange, layout, onLayoutChange, disabled }: Props) {
  const set = (patch: Partial<ViewConfig>) => onChange({ ...view, ...patch });
  const setLyrics = (patch: Partial<ViewConfig["lyrics"]>) =>
    onChange({ ...view, lyrics: { ...view.lyrics, ...patch } });
  const place = (block: keyof LayoutConfig["placement"], region: Region) =>
    onLayoutChange({ ...layout, placement: { ...layout.placement, [block]: region } });
  const isLyrics = view.mode === "lyrics";

  return (
    <Popover
      label={
        <span className="flex items-center gap-1.5">
          <Icon name="view" size={15} /> Vista
        </span>
      }
      title="Opciones de visualización"
      disabled={disabled}
    >
      <OptionGroup<ViewMode>
        label="Vista"
        value={view.mode}
        onChange={(mode) => set({ mode })}
        options={[
          { value: "score", label: "Partitura" },
          { value: "lyrics", label: "Letra" },
        ]}
      />

      {isLyrics && (
        <>
          <OptionGroup<LyricsBreakMode>
            label="Saltos de línea"
            value={view.lyrics.breakMode}
            onChange={(breakMode) =>
              // Al pasar a "custom", siembra los saltos desde la cadencia "cada N".
              breakMode === "custom" && view.lyrics.breakMode !== "custom"
                ? setLyrics({ breakMode, customBreaks: seedBreaks(view.lyrics.barsPerLine) })
                : setLyrics({ breakMode })
            }
            options={[
              { value: "every", label: "Cada N compases" },
              { value: "custom", label: "Personalizado" },
            ]}
          />
          {view.lyrics.breakMode === "every" ? (
            <label className="flex items-center justify-between gap-2 text-xs text-slate-400">
              Compases por línea
              <input
                type="number"
                min={1}
                max={16}
                value={view.lyrics.barsPerLine}
                onChange={(e) =>
                  setLyrics({ barsPerLine: Math.max(1, Math.min(16, Number(e.target.value))) })
                }
                className="w-16 rounded-md border border-ink-500 bg-ink-800 px-2 py-1 text-right"
              />
            </label>
          ) : (
            <p className="text-[11px] leading-snug text-slate-500">
              Activa o quita saltos con el botón <b>↵</b> al inicio de cada compás en la propia vista.
            </p>
          )}
          <div className="my-3 border-t border-ink-700" />
        </>
      )}

      {!isLyrics && (
        <OptionGroup<FrameKind>
          label="Marco"
          value={view.frame}
          onChange={(frame) => set({ frame })}
          options={[
            { value: "extended", label: "Extendido" },
            { value: "custom", label: "Ajustable" },
            { value: "central", label: "Central" },
            { value: "folio", label: "Folio" },
          ]}
        />
      )}

      {!isLyrics && view.frame === "folio" && (
        <OptionGroup<Orientation>
          label="Orientación del folio"
          value={view.orientation}
          onChange={(orientation) => set({ orientation })}
          options={[
            { value: "portrait", label: "Vertical" },
            { value: "landscape", label: "Apaisado" },
          ]}
        />
      )}

      {!isLyrics && view.frame === "custom" && (
        <RangeRow
          label="Ancho del marco"
          value={view.frameWidth}
          min={FRAME_WIDTH.min}
          max={FRAME_WIDTH.max}
          step={20}
          onChange={(frameWidth) => set({ frameWidth })}
          hint="También puedes arrastrar los bordes del marco."
        />
      )}

      {!isLyrics && (
        <OptionGroup<Alignment>
          label="Compases por línea"
          value={view.alignment}
          onChange={(alignment) => set({ alignment })}
          options={[
            { value: "normal", label: "Automático" },
            { value: "ordered", label: "Número fijo" },
            { value: "width", label: "Por ancho" },
          ]}
        />
      )}

      {!isLyrics && view.alignment === "ordered" && (
        <label className="mb-3 flex items-center justify-between gap-2 text-xs text-slate-400">
          Compases por línea
          <input
            type="number"
            min={1}
            max={16}
            value={view.barsPerRow}
            onChange={(e) => set({ barsPerRow: Math.max(1, Math.min(16, Number(e.target.value) || 1)) })}
            className="w-16 rounded-md border border-ink-500 bg-ink-800 px-2 py-1 text-right"
          />
        </label>
      )}

      {!isLyrics && view.alignment === "width" && (
        <RangeRow
          label="Ancho de compás"
          value={view.barWidth}
          min={BAR_WIDTH.min}
          max={BAR_WIDTH.max}
          step={10}
          onChange={(barWidth) => set({ barWidth })}
          hint="Caben tantos compases como permita el ancho; se reparten la línea entera."
        />
      )}

      {!isLyrics && (
        <div className="mb-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-400">Alinear barras de compás</span>
            <Toggle checked={view.alignBars} onChange={(alignBars) => set({ alignBars })} />
          </div>
          {view.alignBars && (
            <p className="mt-1 text-[11px] leading-snug text-slate-500">
              Todos los compases miden lo mismo y las barras quedan en columna.
              {view.alignment === "normal" && " Con «Automático» caben los que permita el ancho de compás."}
            </p>
          )}
        </div>
      )}

      {!isLyrics && view.alignBars && view.alignment === "normal" && (
        <RangeRow
          label="Ancho de compás"
          value={view.barWidth}
          min={BAR_WIDTH.min}
          max={BAR_WIDTH.max}
          step={10}
          onChange={(barWidth) => set({ barWidth })}
        />
      )}

      <div className="my-3 border-t border-ink-700" />
      <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Disposición de paneles
      </div>
      <p className="mb-2 text-[11px] leading-snug text-slate-500">
        Coloca cada bloque a la izquierda, derecha, abajo u oculto. Cada barra aparece al asignarle
        un bloque.
      </p>
      {BLOCK_ORDER.map((block) => (
        <OptionGroup<Region>
          key={block}
          label={BLOCK_LABELS[block]}
          value={layout.placement[block]}
          onChange={(region) => place(block, region)}
          options={REGION_OPTIONS}
        />
      ))}
    </Popover>
  );
}

// Deslizador con su valor en px. Se aplica al soltar (cada cambio re-renderiza la
// partitura, que en partituras largas tarda).
function RangeRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  hint?: string;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  const commit = () => {
    if (draft != null && draft !== value) onChange(draft);
    setDraft(null);
  };
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center justify-between text-xs text-slate-400">
        <span>{label}</span>
        <span className="font-mono text-slate-300">{shown} px</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="w-full accent-accent"
        aria-label={label}
      />
      {hint && <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{hint}</p>}
    </div>
  );
}

// Saltos iniciales para el modo "custom": cada N compases (índices 0, N, 2N…).
// Aproximación sin conocer el nº total de compases; los compases sin salto se ajustan
// luego en la propia vista. 256 cubre canciones largas de sobra.
function seedBreaks(barsPerLine: number): number[] {
  const step = Math.max(1, barsPerLine);
  const out: number[] = [];
  for (let i = step; i < 256; i += step) out.push(i);
  return out;
}
