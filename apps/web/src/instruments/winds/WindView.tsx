// Vista común de los vientos: elige la nota (la más aguda), aplica el ajuste de octava,
// busca la digitación y coloca el dibujo y las etiquetas en la caja disponible.
import { useEffect, useId, useMemo, useRef } from "react";

import type { ChordNotation } from "../../lib/chords";
import { noteName } from "../theory";
import type { ActiveNote, InstrumentViewProps } from "../types";
import { Breath, RecorderBody, Tips, WhistleBody, WIND_CSS, recorderGeom, whistleGeom, type WindGeom } from "./drawing";
import { fingeringCode, fingeringFor, instrumentRange, type Fingering, type WindKind } from "./fingerings";
import type { RecorderOptions, RecorderSize, WhistleKey, WhistleOptions } from "./options";
import { octaveBadge, resolveOctaveShift } from "./range";

export const RECORDER_SIZE_LABEL: Record<RecorderSize, string> = {
  sopranino: "Sopranino",
  soprano: "Soprano en Do",
  alto: "Alto en Fa",
  tenor: "Tenor",
  bass: "Bajo",
};

/** Tonalidad de cada whistle (para la boquilla y los ajustes). */
export function whistleKeyLabel(key: WhistleKey, notation: ChordNotation): string {
  const am: Record<WhistleKey, string> = { D: "D", C: "C", Bb: "B♭", Eb: "E♭", F: "F", G: "G", lowD: "D" };
  const es: Record<WhistleKey, string> = { D: "Re", C: "Do", Bb: "Si♭", Eb: "Mi♭", F: "Fa", G: "Sol", lowD: "Re" };
  return (notation === "american" ? am : es)[key];
}

/** Nota que toca un instrumento monofónico: la más aguda que no esté apagada. */
export function topNote(notes: ActiveNote[]): ActiveNote | null {
  let best: ActiveNote | null = null;
  for (const n of notes) if (!n.dead && (!best || n.midi > best.midi)) best = n;
  return best;
}

const ranges = (list: number[]) => {
  // [1,2,3,5] → «1–3 y 5»; [1,2,4,5] → «1, 2, 4 y 5»
  const parts: string[] = [];
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    if (j - i >= 2) parts.push(`${list[i]}–${list[j]}`);
    else for (let k = i; k <= j; k++) parts.push(String(list[k]));
    i = j + 1;
  }
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}` : parts[0];
};

/** Descripción para lectores de pantalla («pulgar tapado, agujeros 1–6 tapados»). */
export function describeFingering(f: Fingering): string {
  const bits: string[] = [];
  if (f.thumb != null) bits.push(f.thumb === 1 ? "pulgar tapado" : f.thumb === 0.5 ? "pulgar pinzado" : "pulgar abierto");
  const closed = f.holes.flatMap((s, i) => (s === 1 ? [i + 1] : []));
  const half = f.holes.flatMap((s, i) => (s === 0.5 ? [i + 1] : []));
  if (closed.length === f.holes.length) bits.push("todos los agujeros tapados");
  else if (!closed.length && !half.length) bits.push("todos los agujeros abiertos");
  else {
    if (closed.length) bits.push(`${closed.length === 1 ? "agujero" : "agujeros"} ${ranges(closed)} ${closed.length === 1 ? "tapado" : "tapados"}`);
    if (half.length) bits.push(`medio ${ranges(half)}`);
  }
  if (f.bell) bits.push("campana tapada");
  if (f.breath === "strong") bits.push("soplar más fuerte");
  if (f.breath === "veryStrong") bits.push("soplar mucho más fuerte");
  return bits.join(", ");
}

interface Layout {
  /** Transformación del grupo del instrumento (coordenadas locales → px). */
  transform: string;
  scale: number;
  /** Centro del dibujo en px (para la flecha de fuera de rango). */
  center: { x: number; y: number };
  panel: { left: number; top: number; width: number; height: number; mode: "side" | "row" | "bottom" };
}

function computeLayout(geom: WindGeom, orientation: "horizontal" | "vertical", size: "large" | "small", w: number, h: number): Layout {
  const { x0, x1, y0, y1 } = geom.box;
  const across = x1 - x0;
  const along = y1 - y0;
  const pad = 6;
  if (orientation === "vertical") {
    const ph = Math.round(Math.min(118, Math.max(70, h * 0.2)));
    const aw = w - 2 * pad;
    const ah = h - ph - 2 * pad;
    const s = Math.max(0.05, Math.min(aw / across, ah / along));
    const ox = (w - across * s) / 2 - x0 * s;
    const oy = pad + (ah - along * s) / 2 - y0 * s;
    return {
      transform: `translate(${ox.toFixed(1)} ${oy.toFixed(1)}) scale(${s.toFixed(4)})`,
      scale: s,
      center: { x: ox, y: oy + ((y0 + y1) / 2) * s },
      panel: { left: 4, top: h - ph, width: w - 8, height: ph, mode: "bottom" },
    };
  }
  // Horizontal: etiquetas a la derecha o en una fila encima; gana la que deja el dibujo más grande.
  const pw = size === "large" ? Math.min(210, Math.max(132, w * 0.2)) : Math.min(150, Math.max(104, w * 0.24));
  const rowH = size === "large" ? 30 : 22;
  const sSide = Math.min((w - pw - 2 * pad) / along, (h - 2 * pad) / across);
  const sRow = Math.min((w - 2 * pad) / along, (h - rowH - pad) / across);
  // En grande siempre a la derecha (el dibujo a todo el ancho resulta enorme).
  const side = size === "large" || sSide >= sRow * 0.92;
  const s = Math.max(0.05, side ? sSide : sRow);
  const areaX = pad;
  const areaW = side ? w - pw - 2 * pad : w - 2 * pad;
  const areaY = side ? pad : rowH;
  const areaH = side ? h - 2 * pad : h - rowH - pad;
  // Local (x, y) → pantalla (y, −x): boquilla a la izquierda y pulgar debajo.
  const ox = areaX + (areaW - along * s) / 2 - y0 * s;
  const oy = areaY + (areaH - across * s) / 2 + x1 * s;
  return {
    transform: `translate(${ox.toFixed(1)} ${oy.toFixed(1)}) rotate(-90) scale(${s.toFixed(4)})`,
    scale: s,
    center: { x: ox + ((y0 + y1) / 2) * s, y: oy },
    panel: side
      ? { left: areaX + (areaW + along * s) / 2 + 10, top: 0, width: w - (areaX + (areaW + along * s) / 2 + 10) - 4, height: h, mode: "side" }
      : { left: 8, top: 0, width: w - 16, height: rowH, mode: "row" },
  };
}

export interface WindViewProps {
  kind: WindKind;
  label: string;
  props: InstrumentViewProps<RecorderOptions> | InstrumentViewProps<WhistleOptions>;
}

export function WindView({ kind, label, props }: WindViewProps) {
  const { frame, options, orientation, size, annotations, notation, width, height } = props;
  const uid = "mxw" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const range = instrumentRange(kind, options);
  const shift = resolveOctaveShift(options.octaveShift, frame.sequence, range);
  const note = topNote(frame.notes);
  const target = note ? note.midi + 12 * shift : null;
  const fing = target != null ? fingeringFor(target, kind, options) : null;
  const out: "up" | "down" | null = note && !fing ? (target! > range.high ? "up" : "down") : null;

  const recorderSystem = kind === "recorder" ? (options as RecorderOptions).fingering : "baroque";
  const geom = useMemo(() => (kind === "recorder" ? recorderGeom(recorderSystem) : whistleGeom()), [kind, recorderSystem]);
  const layout = computeLayout(geom, orientation, size, width, height);

  // Clave de animación: cambia con cada ataque nuevo (las notas ligadas no reaniman).
  const lastKey = useRef("silence");
  const animKey = !note ? "silence" : note.tied ? lastKey.current : String(note.attack);
  const lastFing = useRef<Fingering | null>(null);
  // Digitación que había antes de este ataque (para animar solo los dedos que cambian).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const previous = useMemo(() => lastFing.current, [animKey]);
  useEffect(() => {
    lastKey.current = animKey;
    lastFing.current = fing;
  });

  const name = target != null ? noteName(target, notation) : null;
  const showNames = annotations.includes("names");
  const badge = octaveBadge(shift);
  const color = note?.color ?? "#2dd4bf";

  const aria = (() => {
    const who = kind === "recorder" ? "Flauta dulce" : "Tin whistle";
    if (!note || target == null) return `${who}: en silencio`;
    if (!fing) return `${who}: ${name} fuera de rango (${out === "up" ? "demasiado aguda" : "demasiado grave"})`;
    return `${who}: ${name}, ${describeFingering(fing)}${badge ? ` (${badge})` : ""}`;
  })();

  const subtitle =
    kind === "recorder"
      ? `${RECORDER_SIZE_LABEL[(options as RecorderOptions).size] ?? ""} · ${recorderSystem === "german" ? "alemana" : "barroca"}`
      : `Whistle en ${whistleKeyLabel((options as WhistleOptions).key, notation)}${(options as WhistleOptions).key === "lowD" ? " grave" : ""}`;

  const breath = fing?.breath ?? "normal";
  const register =
    fing && fing.octave > 1
      ? kind === "whistle"
        ? fing.breath === "veryStrong"
          ? "++ Soplar mucho más fuerte"
          : "+ Soplar más fuerte"
        : `${fing.octave}ª octava`
      : null;

  const P = layout.panel;
  const big = size === "large" && P.mode !== "row";
  const chip = "rounded px-1.5 py-px text-[10px] font-semibold leading-4";

  const badges = (
    <>
      {register && (
        <span className={`${chip} ${kind === "whistle" ? "bg-amber-500/15 text-amber-500" : "bg-ink-600 text-slate-300"}`} data-testid="wind-register">
          {register}
        </span>
      )}
      {badge && (
        <span className={`${chip} bg-ink-600 text-slate-400`} title="Desplazamiento de octava para que la melodía quepa" data-testid="wind-shift">
          {badge}
        </span>
      )}
      {out && (
        <span className={`${chip} bg-amber-500/15 text-amber-500`} data-testid="wind-out">
          {out === "up" ? "↑" : "↓"} Fuera de rango{P.mode === "side" ? (out === "up" ? " (aguda)" : " (grave)") : ""}
        </span>
      )}
    </>
  );
  const extras = (
    <>
      {annotations.includes("chord") && frame.chord && (
        <span className="truncate text-[11px] text-slate-400">
          Acorde <span className="font-semibold text-accent">{frame.chord.name}</span>
        </span>
      )}
      {annotations.includes("scale") && frame.scale && <span className="truncate text-[11px] text-slate-500">{frame.scale.name}</span>}
    </>
  );
  const nameEl = showNames && (
    <span
      key={animKey}
      className={`mxw-pulse font-semibold tabular-nums leading-none ${big ? "text-2xl" : P.mode === "row" ? "text-sm" : "text-lg"} ${
        out ? "text-slate-500" : "text-slate-100"
      }`}
      data-testid="wind-name"
    >
      {name ?? <span className="text-slate-600">—</span>}
    </span>
  );

  return (
    <div
      className="relative h-full w-full select-none overflow-hidden text-slate-400"
      role="img"
      aria-label={aria}
      data-testid="wind-view"
      data-kind={kind}
      data-midi={target ?? ""}
      data-fingering={fing ? fingeringCode(fing) : out ? `out-${out}` : ""}
      data-shift={shift}
    >
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="absolute inset-0" aria-hidden>
        <style>{WIND_CSS}</style>
        <g transform={layout.transform}>
          <g opacity={out ? 0.38 : 1} style={{ transition: "opacity 160ms" }}>
            {kind === "recorder" ? (
              <RecorderBody uid={uid} system={recorderSystem} flip={orientation === "horizontal"} />
            ) : (
              <WhistleBody uid={uid} label={whistleKeyLabel((options as WhistleOptions).key, "american")} flip={orientation === "horizontal"} />
            )}
          </g>
          {fing && note && <Tips kind={kind} geom={geom} fingering={fing} previous={previous} color={color} animKey={animKey} />}
          {fing && note && <Breath strength={breath} animKey={animKey} />}
        </g>
        {out && (
          // Flecha sobre el dibujo atenuado: ↑ si la nota queda por encima del rango, ↓ si por debajo.
          <g
            transform={`translate(${layout.center.x.toFixed(1)} ${layout.center.y.toFixed(1)}) scale(${Math.min(1, Math.max(0.45, Math.min(width, height) / 150)).toFixed(3)}) ${out === "down" ? "rotate(180)" : ""}`}
            data-testid="wind-out-arrow"
          >
            <path d="M0,-34 L-24,-6 L-9,-6 L-9,30 L9,30 L9,-6 L24,-6 Z" fill="#f59e0b" stroke="rgba(0,0,0,0.35)" strokeWidth={1.5} strokeLinejoin="round" />
          </g>
        )}
      </svg>
      <div
        className={`absolute flex min-w-0 ${
          P.mode === "row" ? "items-center gap-1.5 overflow-hidden whitespace-nowrap" : P.mode === "side" ? "flex-col justify-center gap-1" : "flex-col items-center justify-center gap-1 text-center"
        }`}
        style={{ left: P.left, top: P.top, width: Math.max(0, P.width), height: P.height }}
      >
        {P.mode !== "row" && size === "large" && (
          <span className={`text-[10px] uppercase tracking-wide text-slate-500 ${P.mode === "bottom" ? "leading-tight" : "truncate"}`}>{subtitle}</span>
        )}
        {nameEl}
        <span className={`flex gap-1 ${P.mode === "bottom" ? "flex-wrap justify-center" : P.mode === "side" ? "flex-wrap" : ""}`}>{badges}</span>
        {P.mode === "row" ? extras : <span className={`flex min-w-0 max-w-full flex-col ${P.mode === "bottom" ? "items-center" : ""}`}>{extras}</span>}
        <span className="sr-only">{label}</span>
      </div>
    </div>
  );
}
