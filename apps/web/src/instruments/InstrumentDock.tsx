// Dock de instrumentos: abajo (grandes apilados a todo el ancho, pequeños en fila) o a
// la derecha (columnas verticales). Cada tarjeta lleva una cabecera fina con el
// nombre, la pista, el acorde y accesos rápidos.
import { memo, useEffect, useRef, useState } from "react";

import Icon from "../components/ui/Icon";
import type { ChordNotation } from "../lib/chords";
import { INSTRUMENTS } from "./registry";
import type { DockPlacement, InstrumentFrame, TrackSummary, VisualizerConfig } from "./types";
import { useFrames, type FrameStore } from "./useInstrumentFrames";

const HEADER = 26;
const EMPTY_FRAME: InstrumentFrame = {
  notes: [],
  chord: null,
  scale: null,
  playing: false,
  trackStrings: null,
  sourceRange: null,
  sequence: [],
};

interface Props {
  side: "bottom" | "right";
  configs: VisualizerConfig[];
  frames: FrameStore;
  tracks: TrackSummary[];
  notation: ChordNotation;
  onChange: (c: VisualizerConfig) => void;
  /** Quita el instrumento (se puede volver a añadir desde el panel). */
  onRemove: (id: string) => void;
  /** Abre el panel de instrumentos con esta tarjeta desplegada. */
  onSettings: (id: string) => void;
  /** Ancho disponible pequeño (móvil): todo abajo y pequeño. */
  compact?: boolean;
}

/** Posición efectiva (en móvil todo va abajo y pequeño). */
export function effectivePlacement(c: VisualizerConfig, compact: boolean): DockPlacement {
  return compact ? "bottom-small" : c.placement;
}

export default function InstrumentDock({
  side,
  configs,
  frames: store,
  tracks,
  notation,
  onChange,
  onRemove,
  onSettings,
  compact = false,
}: Props) {
  const frames = useFrames(store);
  const visible = configs.filter((c) => {
    if (!c.visible) return false;
    const p = effectivePlacement(c, compact);
    return side === "right" ? p === "right" : p !== "right";
  });
  if (!visible.length) return null;

  if (side === "right") {
    return (
      <div className="flex shrink-0 gap-px border-l border-ink-600 bg-ink-600" data-testid="instrument-dock-right">
        {visible.map((c) => (
          <Card
            key={c.id}
            config={c}
            frame={frames[c.id]}
            tracks={tracks}
            notation={notation}
            onChange={onChange}
            onRemove={onRemove}
            onSettings={onSettings}
            orientation="vertical"
            size="large"
            boxW={INSTRUMENTS[c.kind].dockWidth ?? 180}
            compact={compact}
          />
        ))}
      </div>
    );
  }
  const large = visible.filter((c) => effectivePlacement(c, compact) === "bottom-large");
  const small = visible.filter((c) => effectivePlacement(c, compact) === "bottom-small");
  return (
    // Como mucho algo más de la mitad del alto: la partitura siempre se ve; si no cabe, se desplaza.
    <div
      className="flex shrink-0 flex-col gap-px overflow-y-auto border-t border-ink-600 bg-ink-600"
      style={{ maxHeight: "55%" }}
      data-testid="instrument-dock-bottom"
    >
      {large.map((c) => (
        <Card
          key={c.id}
          config={c}
          frame={frames[c.id]}
          tracks={tracks}
          notation={notation}
          onChange={onChange}
          onRemove={onRemove}
          onSettings={onSettings}
          orientation="horizontal"
          size="large"
          boxH={INSTRUMENTS[c.kind].dockHeight.large + HEADER}
          compact={compact}
        />
      ))}
      {small.length > 0 && (
        <div className="flex flex-wrap gap-px">
          {small.map((c) => (
            <Card
              key={c.id}
              config={c}
              frame={frames[c.id]}
              tracks={tracks}
              notation={notation}
              onChange={onChange}
              onRemove={onRemove}
              onSettings={onSettings}
              orientation="horizontal"
              size="small"
              boxH={INSTRUMENTS[c.kind].dockHeight.small + HEADER}
              grow
              compact={compact}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// Memorizada: con el frame sin cambiar (mismo objeto) la tarjeta no se repinta.
const Card = memo(function Card({
  config,
  frame,
  tracks,
  notation,
  onChange,
  onRemove,
  onSettings,
  orientation,
  size,
  boxW,
  boxH,
  grow,
  compact,
}: {
  config: VisualizerConfig;
  frame: InstrumentFrame | undefined;
  tracks: TrackSummary[];
  notation: ChordNotation;
  onChange: (c: VisualizerConfig) => void;
  onRemove: (id: string) => void;
  onSettings: (id: string) => void;
  orientation: "horizontal" | "vertical";
  size: "large" | "small";
  /** Ancho fijo (dock derecho) o alto fijo (dock inferior), en px. */
  boxW?: number;
  boxH?: number;
  /** Pequeñas: se reparten la fila (mínimo 320 px). */
  grow?: boolean;
  compact: boolean;
}) {
  const def = INSTRUMENTS[config.kind];
  const bodyRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const track = config.sources[0] != null ? tracks[config.sources[0].track] : undefined;
  const f = frame ?? EMPTY_FRAME;
  const View = def.View;
  const canRight = def.placements.includes("right");
  const btn = "flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-ink-600 hover:text-slate-100";

  return (
    <section
      className="flex min-w-0 shrink-0 flex-col bg-ink-800"
      style={{ width: boxW, height: boxH, ...(grow ? { flex: "1 1 320px", minWidth: 0 } : {}) }}
      data-testid="instrument-card"
      data-kind={config.kind}
      aria-label={`${def.label}${track ? ` · ${track.name}` : ""}`}
    >
      <header
        className={`flex shrink-0 items-center gap-1.5 px-2 text-[11px] ${orientation === "vertical" ? "flex-wrap py-1" : ""}`}
        style={orientation === "vertical" ? undefined : { height: HEADER }}
      >
        <def.Thumbnail className="h-4 w-4 shrink-0 text-slate-400" />
        <span className="truncate font-semibold text-slate-200">{def.label}</span>
        {track && orientation === "horizontal" && (
          <span className="flex min-w-0 items-center gap-1 text-slate-500">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: track.color }} />
            <span className="truncate">{track.name}</span>
          </span>
        )}
        {/* El acorde lo dibuja cada instrumento; solo el piano pequeño no tiene sitio. */}
        {config.annotations.includes("chord") && f.chord && config.kind === "piano" && size === "small" && (
          <span className="rounded bg-accent/15 px-1.5 font-semibold text-accent" data-testid="instrument-chord">
            {f.chord.name}
          </span>
        )}
        <span className={`flex shrink-0 items-center gap-0.5 ${orientation === "vertical" ? "w-full justify-end" : "ml-auto"}`}>
          {!compact && orientation === "horizontal" && (
            <button
              className={btn}
              title={size === "large" ? "Más pequeño" : "Más grande"}
              aria-label={size === "large" ? "Más pequeño" : "Más grande"}
              onClick={() => onChange({ ...config, placement: size === "large" ? "bottom-small" : "bottom-large" })}
            >
              <Icon name={size === "large" ? "minus" : "plus"} size={12} />
            </button>
          )}
          <button
            className={`${btn} hover:!text-red-400`}
            title="Eliminar"
            aria-label="Eliminar"
            onClick={() => onRemove(config.id)}
          >
            <Icon name="trash" size={12} />
          </button>
          {!compact && canRight && (
            <button
              className={btn}
              title={orientation === "vertical" ? "Llevar abajo" : "Llevar a la derecha"}
              aria-label={orientation === "vertical" ? "Llevar abajo" : "Llevar a la derecha"}
              onClick={() => onChange({ ...config, placement: orientation === "vertical" ? "bottom-large" : "right" })}
            >
              <Icon name={orientation === "vertical" ? "chevronDown" : "chevronRight"} size={12} />
            </button>
          )}
          <button className={btn} title="Ajustes" aria-label="Ajustes" onClick={() => onSettings(config.id)}>
            <Icon name="settings" size={12} />
          </button>
          <button
            className={btn}
            title="Ocultar"
            aria-label="Ocultar"
            onClick={() => onChange({ ...config, visible: false })}
          >
            <Icon name="eyeOff" size={12} />
          </button>
        </span>
      </header>
      <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-hidden">
        {box.w > 0 && box.h > 0 && (
          <View
            frame={f}
            options={config.options}
            orientation={orientation}
            size={size}
            annotations={config.annotations}
            notation={notation}
            width={box.w}
            height={box.h}
          />
        )}
      </div>
    </section>
  );
});
