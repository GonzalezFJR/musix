// Teclado de piano animado (WP1). SVG con viewBox a los px disponibles:
// - capa estática memoizada (caja, blancas de marfil, negras de ébano, fieltro);
// - capa dinámica ligera, sin filtros: teclas pulsadas con el color de su mano,
//   anotaciones (nombres, digitación, acorde, escala) y avisos de notas fuera de vista.
// Si las teclas no caben, se ve una ventana que sigue a lo que suena.
import { memo, useId, useMemo, useRef } from "react";

import type { ChordNotation } from "../../lib/chords";
import { noteName, pc } from "../theory";
import type { ActiveNote, InstrumentViewProps } from "../types";
import { keyboardGeometry, keyPath, type Geometry, type KeyGeom } from "./geometry";
import { followWindow, pianoRange, planKeyboard, whiteMidi, whitesBelow } from "./range";
import { withDefaults, type PianoOptions } from "./options";

const FONT = "Inter, system-ui, sans-serif";
/** Color de las teclas de la escala (tinte violeta suave: no choca con las manos). */
const SCALE_TINT = "#8b5cf6";

// Animación de pulsación: la tecla baja y se queda abajo; el brillo destella y se
// atenúa. Con «reducir movimiento» solo queda el color.
const CSS = `
.mxp-down,.mxp-held{transform:translateY(2.5px)}
.mxp-down{animation:mxp-press 90ms ease-out}
.mxp-flash{opacity:.35;animation:mxp-flash 420ms ease-out}
.mxp-win{transition:transform 380ms cubic-bezier(.2,.7,.2,1)}
@keyframes mxp-press{from{transform:translateY(0)}to{transform:translateY(2.5px)}}
@keyframes mxp-flash{from{opacity:1}to{opacity:.35}}
@media (prefers-reduced-motion:reduce){
.mxp-down,.mxp-held{transform:none;animation:none}
.mxp-flash{animation:none}
.mxp-win{transition:none}
}`;

interface Pressed {
  note: ActiveNote;
  key: KeyGeom;
  color: string;
}

export default function PianoView({ frame, options, size, annotations, notation, width, height }: InstrumentViewProps<PianoOptions>) {
  const o = withDefaults(options);
  const rawId = useId();
  const id = "mxp" + rawId.replace(/[^a-zA-Z0-9]/g, "");
  const large = size === "large";

  // Marco vertical: tapa (con el acorde en grande), fieltro y teclas.
  const lipH = large ? Math.max(8, Math.min(13, height * 0.075)) : 4;
  const feltH = large ? Math.max(3.5, Math.min(6, height * 0.035)) : 0;
  const top = lipH + feltH;
  const bottom = height - (large ? 3 : 2);

  const range = pianoRange(o, frame.sourceRange);
  const plan = planKeyboard(range, o.range, width, bottom - top);
  const geo = useMemo(
    () => keyboardGeometry(plan.extent, plan.whiteWidth, top, bottom),
    [plan.extent.low, plan.extent.high, plan.whiteWidth, top, bottom],
  );

  // Notas por tecla (una por altura; manda la que no es ligadura).
  const byMidi = new Map<number, ActiveNote>();
  for (const n of frame.notes) {
    const prev = byMidi.get(n.midi);
    if (!prev || (prev.tied && !n.tied)) byMidi.set(n.midi, n);
  }
  const colorOf = (n: ActiveNote) => (n.hand === "left" ? o.leftColor : o.rightColor);

  // Ventana: primera blanca visible (se recuerda entre frames para no dar saltos).
  const prevStart = useRef<number | null>(null);
  const firstWhite = whitesBelow(plan.extent.low);
  let start = firstWhite;
  let shown = { low: plan.extent.low, high: plan.extent.high };
  if (plan.windowWhites != null) {
    const center = frame.sourceRange ? Math.round((frame.sourceRange.min + frame.sourceRange.max) / 2) : 60;
    start = followWindow(plan.extent, plan.windowWhites, [...byMidi.keys()], prevStart.current, center);
    prevStart.current = start;
    shown = { low: whiteMidi(start), high: whiteMidi(start + plan.windowWhites - 1) };
  } else {
    prevStart.current = null;
  }
  const shiftX = plan.windowWhites != null ? -(start - firstWhite) * plan.whiteWidth : plan.offsetX;

  const pressed: Pressed[] = [];
  const below: ActiveNote[] = [];
  const above: ActiveNote[] = [];
  for (const n of byMidi.values()) {
    const k = geo.byMidi.get(n.midi);
    if (n.midi < shown.low) below.push(n);
    else if (n.midi > shown.high) above.push(n);
    else if (k) pressed.push({ note: n, key: k, color: colorOf(n) });
  }
  pressed.sort((a, b) => a.note.midi - b.note.midi);

  const show = (l: string) => annotations.includes(l as never);
  const scalePcs = show("scale") && frame.scale ? frame.scale.pitchClasses : null;
  const chordPcs = show("chord") && frame.chord?.pitchClasses.length ? frame.chord.pitchClasses : null;
  const pressedSet = new Set(pressed.map((p) => p.note.midi));

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className="block select-none"
      role="img"
      aria-label={ariaLabel(frame.notes, notation)}
      data-testid="piano"
      style={{ fontFamily: FONT }}
    >
      <style>{CSS}</style>
      <Defs id={id} />
      <rect width={width} height={height} fill={`url(#${id}-case)`} />
      <g className={plan.windowWhites != null ? "mxp-win" : undefined} style={{ transform: `translateX(${shiftX}px)` }}>
        <WhiteKeys geo={geo} id={id} large={large} notation={notation} />
        {scalePcs && <ScaleTint geo={geo} pcs={scalePcs} tonic={frame.scale!.tonic} black={false} />}
        {pressed.filter((p) => !p.key.black).map((p) => <PressedKey key={pressKey(p.note)} p={p} geo={geo} id={id} />)}
        <BlackKeys geo={geo} id={id} />
        {scalePcs && <ScaleTint geo={geo} pcs={scalePcs} tonic={frame.scale!.tonic} black />}
        {pressed.filter((p) => p.key.black).map((p) => <PressedKey key={pressKey(p.note)} p={p} geo={geo} id={id} />)}
        {chordPcs && <ChordDots geo={geo} pcs={chordPcs} root={frame.chord!.root} skip={pressedSet} />}
        {show("fingers") && pressed.map((p) => p.note.finger != null && p.note.finger >= 0 && <Finger key={`f${p.note.midi}`} p={p} geo={geo} large={large} />)}
        {show("names") && pressed.map((p) => <NamePill key={`n${p.note.midi}`} p={p} geo={geo} large={large} notation={notation} view={[-shiftX, width - shiftX]} />)}
      </g>
      {/* Sombra de la tapa sobre las teclas, fieltro y tapa. */}
      <rect y={top} width={width} height={large ? 11 : 6} fill={`url(#${id}-shade)`} />
      {feltH > 0 && <rect y={lipH} width={width} height={feltH} fill={`url(#${id}-felt)`} />}
      <rect width={width} height={lipH} fill={`url(#${id}-lid)`} />
      <rect y={lipH - 0.75} width={width} height={0.75} fill="#ffffff" opacity={0.09} />
      {large && (show("chord") || show("scale")) && (
        <LidLabels width={width} lipH={lipH} chord={chordPcs ? frame.chord!.name : null} scale={scalePcs ? frame.scale!.name : null} />
      )}
      {plan.windowWhites != null && (
        <>
          {start > firstWhite && <rect x={0} y={top} width={16} height={bottom - top} fill={`url(#${id}-fadeL)`} />}
          {start + plan.windowWhites - 1 < whitesBelow(plan.extent.high) && (
            <rect x={width - 16} y={top} width={16} height={bottom - top} fill={`url(#${id}-fadeR)`} />
          )}
        </>
      )}
      <OffscreenArrows side="left" notes={below} colorOf={colorOf} width={width} top={top} bottom={bottom} />
      <OffscreenArrows side="right" notes={above} colorOf={colorOf} width={width} top={top} bottom={bottom} />
    </svg>
  );
}

/** Clave de React de una tecla pulsada: cambia en cada ataque (reanima) y no en las ligaduras. */
const pressKey = (n: ActiveNote) => (n.tied ? `h${n.midi}` : `a${n.midi}-${n.attack}`);

function Defs({ id }: { id: string }) {
  return (
    <defs>
      <linearGradient id={`${id}-case`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#1b1a1d" />
        <stop offset="1" stopColor="#0b0b0d" />
      </linearGradient>
      <linearGradient id={`${id}-lid`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#2c2b30" />
        <stop offset="0.45" stopColor="#151418" />
        <stop offset="1" stopColor="#060607" />
      </linearGradient>
      <linearGradient id={`${id}-felt`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#6a1119" />
        <stop offset="0.45" stopColor="#9a2630" />
        <stop offset="1" stopColor="#5a0c14" />
      </linearGradient>
      <linearGradient id={`${id}-shade`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#000" stopOpacity="0.5" />
        <stop offset="1" stopColor="#000" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${id}-ivory`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ede6d6" />
        <stop offset="0.14" stopColor="#fbf8f0" />
        <stop offset="0.7" stopColor="#fffdf8" />
        <stop offset="1" stopColor="#f1eadb" />
      </linearGradient>
      <linearGradient id={`${id}-ivoryFront`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ddd3bf" />
        <stop offset="1" stopColor="#c7bba3" />
      </linearGradient>
      <linearGradient id={`${id}-ebony`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#141416" />
        <stop offset="0.75" stopColor="#27272b" />
        <stop offset="1" stopColor="#1a1a1d" />
      </linearGradient>
      <linearGradient id={`${id}-ebonySheen`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#fff" stopOpacity="0.13" />
        <stop offset="0.35" stopColor="#fff" stopOpacity="0.02" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${id}-bevel`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#4a4a50" />
        <stop offset="1" stopColor="#151517" />
      </linearGradient>
      {/* Sombreado de una tecla pulsada (encima del color de la mano). */}
      <linearGradient id={`${id}-pressW`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#000" stopOpacity="0.38" />
        <stop offset="0.16" stopColor="#000" stopOpacity="0.06" />
        <stop offset="0.7" stopColor="#fff" stopOpacity="0.16" />
        <stop offset="1" stopColor="#fff" stopOpacity="0.05" />
      </linearGradient>
      <linearGradient id={`${id}-pressB`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#000" stopOpacity="0.55" />
        <stop offset="1" stopColor="#000" stopOpacity="0.22" />
      </linearGradient>
      <radialGradient id={`${id}-glow`} cx="0.5" cy="0.75" r="0.6">
        <stop offset="0" stopColor="#fff" stopOpacity="0.55" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={`${id}-fadeL`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#000" stopOpacity="0.5" />
        <stop offset="1" stopColor="#000" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${id}-fadeR`} x1="1" y1="0" x2="0" y2="0">
        <stop offset="0" stopColor="#000" stopOpacity="0.5" />
        <stop offset="1" stopColor="#000" stopOpacity="0" />
      </linearGradient>
    </defs>
  );
}

/** Teclas blancas en reposo (+ marcas de los Do en grande). Memoizada. */
const WhiteKeys = memo(function WhiteKeys({ geo, id, large, notation }: { geo: Geometry; id: string; large: boolean; notation: ChordNotation }) {
  const ww = geo.whiteWidth;
  const gap = ww >= 14 ? 1 : 0.75;
  const markFs = Math.max(7, Math.min(9.5, ww * 0.4));
  return (
    <g>
      {geo.keys.map((k) => {
        if (k.black) return null;
        const x = k.x + gap / 2;
        const w = k.w - gap;
        const y = geo.top - 4;
        const h = geo.whiteBottom - y;
        const label = noteName(k.midi, notation);
        const showMark = large && pc(k.midi) === 0 && label.length * markFs * 0.62 <= w - 2;
        return (
          <g key={k.midi}>
            <path d={keyPath(x, y, w, h, Math.min(2.5, w * 0.12))} fill={`url(#${id}-ivory)`} />
            <rect x={x} y={geo.whiteBottom - geo.front} width={w} height={geo.front - Math.min(1.5, w * 0.08)} fill={`url(#${id}-ivoryFront)`} opacity={0.55} />
            <rect x={x} y={y} width={Math.min(1, w * 0.06)} height={h - geo.front} fill="#fff" opacity={0.7} />
            {showMark && (
              <text
                x={x + w / 2}
                y={geo.whiteBottom - geo.front - 4}
                textAnchor="middle"
                fontSize={markFs}
                fontWeight={k.midi === 60 ? 700 : 500}
                fill={k.midi === 60 ? "#7c705c" : "#a89d88"}
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
});

/** Teclas negras en reposo con su sombra, bisel y brillo. Memoizada. */
const BlackKeys = memo(function BlackKeys({ geo, id }: { geo: Geometry; id: string }) {
  const y = geo.top - 4;
  return (
    <g>
      {geo.keys.map((k) => {
        if (!k.black) return null;
        const h = k.bottom - y;
        const inset = Math.max(0.8, k.w * 0.11);
        const topEnd = k.bottom - geo.bevel;
        return (
          <g key={k.midi}>
            {/* Sombra sobre las blancas (sin filtros: un rectángulo translúcido). */}
            <path d={keyPath(k.x - 0.5, y, k.w + 2.5, h + 2.5, 3)} fill="#000" opacity={0.16} />
            <path d={keyPath(k.x, y, k.w, h, Math.min(2, k.w * 0.15))} fill="#08080a" />
            <path
              d={`M${k.x + inset} ${topEnd}H${k.x + k.w - inset}L${k.x + k.w - 0.4} ${k.bottom - 0.8}H${k.x + 0.4}Z`}
              fill={`url(#${id}-bevel)`}
            />
            <rect x={k.x + inset} y={y} width={k.w - inset * 2} height={topEnd - y} rx={0.8} fill={`url(#${id}-ebony)`} />
            <rect x={k.x + inset} y={y} width={k.w - inset * 2} height={topEnd - y} fill={`url(#${id}-ebonySheen)`} />
          </g>
        );
      })}
    </g>
  );
});

function PressedKey({ p, geo, id }: { p: Pressed; geo: Geometry; id: string }) {
  const { key: k, note: n, color } = p;
  const cls = n.tied ? "mxp-held" : "mxp-down";
  const y = geo.top - 4;
  const h = k.bottom - y;
  const opacity = n.ghost ? 0.6 : 1;
  if (!k.black) {
    const gap = geo.whiteWidth >= 14 ? 1 : 0.75;
    const x = k.x + gap / 2;
    const w = k.w - gap;
    const d = keyPath(x, y, w, h, Math.min(2.5, w * 0.12));
    return (
      <g className={cls} opacity={opacity} data-midi={n.midi} data-hand={n.hand ?? "right"}>
        <path d={d} fill={color} />
        <path d={d} fill={`url(#${id}-pressW)`} />
        <rect x={x} y={geo.whiteBottom - geo.front} width={w} height={geo.front} fill="#000" opacity={0.18} />
        <rect className={n.tied ? undefined : "mxp-flash"} x={x} y={y + h * 0.35} width={w} height={h * 0.65} fill={`url(#${id}-glow)`} />
      </g>
    );
  }
  const inset = Math.max(0.8, k.w * 0.11);
  const topEnd = k.bottom - geo.bevel;
  return (
    <g className={cls} opacity={opacity} data-midi={n.midi} data-hand={n.hand ?? "right"}>
      <path d={keyPath(k.x, y, k.w, h, Math.min(2, k.w * 0.15))} fill={color} />
      <path d={keyPath(k.x, y, k.w, h, Math.min(2, k.w * 0.15))} fill={`url(#${id}-pressB)`} />
      <path d={`M${k.x + inset} ${topEnd}H${k.x + k.w - inset}L${k.x + k.w - 0.4} ${k.bottom - 0.8}H${k.x + 0.4}Z`} fill={color} opacity={0.85} />
      <rect x={k.x + inset} y={y} width={k.w - inset * 2} height={topEnd - y} fill={`url(#${id}-ebonySheen)`} />
      <rect className={n.tied ? undefined : "mxp-flash"} x={k.x} y={y + h * 0.3} width={k.w} height={h * 0.7} fill={`url(#${id}-glow)`} />
    </g>
  );
}

function ScaleTint({ geo, pcs, tonic, black }: { geo: Geometry; pcs: number[]; tonic: number; black: boolean }) {
  const set = new Set(pcs);
  const y = geo.top;
  return (
    <g pointerEvents="none">
      {geo.keys.map((k) => {
        if (k.black !== black || !set.has(pc(k.midi))) return null;
        const t = pc(k.midi) === pc(tonic);
        if (!black) {
          return (
            <rect key={k.midi} x={k.x + 0.5} y={y} width={k.w - 1} height={k.bottom - geo.front - y} fill={SCALE_TINT} opacity={t ? 0.26 : 0.1} />
          );
        }
        const inset = Math.max(0.8, k.w * 0.11);
        return (
          <rect key={k.midi} x={k.x + inset} y={y} width={k.w - inset * 2} height={k.bottom - geo.bevel - y} fill="#c4b5fd" opacity={t ? 0.55 : 0.3} />
        );
      })}
    </g>
  );
}

function ChordDots({ geo, pcs, root, skip }: { geo: Geometry; pcs: number[]; root: number | null; skip: Set<number> | null }) {
  const set = new Set(pcs);
  const r = Math.max(2, Math.min(3.6, geo.whiteWidth * 0.15));
  return (
    <g pointerEvents="none" data-testid="piano-chord-dots">
      {geo.keys.map((k) => {
        if (!set.has(pc(k.midi)) || skip?.has(k.midi)) return null;
        const isRoot = root != null && pc(k.midi) === pc(root);
        const cx = k.x + k.w / 2;
        const cy = k.black ? geo.top + (k.bottom - geo.top) * 0.42 : k.bottom - (k.bottom - geo.blackBottom) * 0.46;
        return (
          <circle
            key={k.midi}
            cx={cx}
            cy={cy}
            r={isRoot ? r * 1.2 : r}
            fill={k.black ? "#fff" : "#1e293b"}
            opacity={k.black ? (isRoot ? 0.6 : 0.42) : isRoot ? 0.42 : 0.26}
          />
        );
      })}
    </g>
  );
}

function Finger({ p, geo, large }: { p: Pressed; geo: Geometry; large: boolean }) {
  const k = p.key;
  const r = Math.max(4.5, Math.min(large ? 8.5 : 6, geo.whiteWidth * 0.38));
  const cx = k.x + k.w / 2;
  const cy = k.black ? k.bottom - geo.bevel - r - 2 : large
      ? geo.blackBottom + (geo.whiteBottom - geo.blackBottom) * 0.24 + 2
      : geo.blackBottom + r + 1.5;
  const num = Math.max(1, Math.min(5, (p.note.finger ?? 0) + 1));
  return (
    <g className={p.note.tied ? "mxp-held" : "mxp-down"} pointerEvents="none" data-testid="piano-finger">
      <circle cx={cx} cy={cy} r={r} fill="#fff" stroke="#0f172a" strokeOpacity={0.35} strokeWidth={0.75} />
      <text x={cx} y={cy} dy="0.36em" textAnchor="middle" fontSize={r * 1.3} fontWeight={700} fill="#0f172a">
        {num}
      </text>
    </g>
  );
}

function NamePill({
  p,
  geo,
  large,
  notation,
  view,
}: {
  p: Pressed;
  geo: Geometry;
  large: boolean;
  notation: ChordNotation;
  /** Zona visible en coordenadas del teclado: la etiqueta no se corta en los bordes. */
  view: [number, number];
}) {
  const k = p.key;
  const label = noteName(k.midi, notation);
  const fs = large ? Math.max(8, Math.min(11, geo.whiteWidth * 0.5)) : Math.max(7, Math.min(8.5, geo.whiteWidth * 0.48));
  const w = label.length * fs * 0.6 + 6;
  const h = fs + 5;
  const cx = Math.max(view[0] + w / 2 + 1, Math.min(view[1] - w / 2 - 1, k.x + k.w / 2));
  const cy = k.black ? k.bottom + h / 2 + (large ? 3 : 2) : geo.whiteBottom - geo.front - h / 2 - (large ? 3 : 1.5);
  return (
    <g className={!k.black ? (p.note.tied ? "mxp-held" : "mxp-down") : undefined} pointerEvents="none" data-testid="piano-name">
      <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={h / 2} fill="#0f172a" fillOpacity={0.88} stroke={p.color} strokeWidth={1} />
      <text x={cx} y={cy} dy="0.35em" textAnchor="middle" fontSize={fs} fontWeight={600} fill="#fff">
        {label}
      </text>
    </g>
  );
}

function LidLabels({ width, lipH, chord, scale }: { width: number; lipH: number; chord: string | null; scale: string | null }) {
  const fs = Math.max(7, lipH - 3.5);
  const y = lipH / 2;
  return (
    <g pointerEvents="none" fontSize={fs} fontWeight={600} letterSpacing="0.06em">
      {chord && (
        <text x={10} y={y} dy="0.35em" fill="#d6b46a" data-testid="piano-chord-label">
          {chord}
        </text>
      )}
      {scale && (
        <text x={width - 10} y={y} dy="0.35em" textAnchor="end" fill="#b9a2f5" fillOpacity={0.85}>
          {scale}
        </text>
      )}
    </g>
  );
}

/** Notas que suenan fuera de lo visible: flecha en el borde, nunca se callan. */
function OffscreenArrows({
  side,
  notes,
  colorOf,
  width,
  top,
  bottom,
}: {
  side: "left" | "right";
  notes: ActiveNote[];
  colorOf: (n: ActiveNote) => string;
  width: number;
  top: number;
  bottom: number;
}) {
  if (!notes.length) return null;
  const colors = [...new Set(notes.map(colorOf))];
  const s = Math.max(5, Math.min(8, (bottom - top) * 0.07));
  const cy = top + (bottom - top) * 0.72;
  return (
    <g data-testid={`piano-offscreen-${side}`} pointerEvents="none">
      {colors.map((c, i) => {
        const y = cy + (i - (colors.length - 1) / 2) * (s * 2.4);
        const x = side === "left" ? 3 : width - 3;
        const dir = side === "left" ? 1 : -1;
        return (
          <path
            key={c}
            d={`M${x} ${y}L${x + dir * s * 1.5} ${y - s}V${y + s}Z`}
            fill={c}
            stroke="#0f172a"
            strokeOpacity={0.6}
            strokeWidth={1}
            strokeLinejoin="round"
          />
        );
      })}
    </g>
  );
}

/** «Piano: Do4 y Mi4 (mano derecha), Do3 (mano izquierda)». */
export function ariaLabel(notes: ActiveNote[], notation: ChordNotation): string {
  if (!notes.length) return "Piano: en silencio";
  const list = (ns: ActiveNote[]) => {
    const names = [...new Set([...ns].sort((a, b) => a.midi - b.midi).map((n) => noteName(n.midi, notation)))];
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}` : names[0];
  };
  const right = notes.filter((n) => n.hand === "right");
  const left = notes.filter((n) => n.hand === "left");
  const none = notes.filter((n) => !n.hand);
  const parts: string[] = [];
  if (none.length) parts.push(list(none));
  if (right.length) parts.push(`${list(right)} (mano derecha)`);
  if (left.length) parts.push(`${list(left)} (mano izquierda)`);
  return `Piano: ${parts.join(", ")}`;
}
