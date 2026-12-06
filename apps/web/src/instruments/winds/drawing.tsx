// Dibujos SVG de la flauta dulce y del tin whistle.
//
// Se dibujan SIEMPRE en vertical, en coordenadas locales: boquilla en y = 0, extremo en
// y ≈ 1000 y el eje del tubo en x = 0. La vista los gira −90° para el dock inferior
// (boquilla a la izquierda). Capa estática (cuerpo, veta, agujeros) memoizada y capa
// dinámica (yemas) ligera y sin filtros.
import { memo } from "react";

import type { RecorderFingeringSystem } from "./options";
import type { Fingering, HoleState, WindKind } from "./fingerings";

// ---------------------------------------------------------------------------
// Geometría

export interface HoleGeom {
  y: number;
  /** Desplazamiento lateral (el 7 de la flauta va un poco a la derecha, para el meñique). */
  x: number;
  r: number;
  /** Agujero doble: orificio grande (a la izquierda) y pequeño (a la derecha). */
  pair?: { big: { dx: number; r: number }; small: { dx: number; r: number } };
}

export interface WindGeom {
  holes: HoleGeom[];
  thumb?: { x: number; y: number; r: number };
  /** Caja que ocupa el dibujo (incluye pulgar, soplo y campana). */
  box: { x0: number; x1: number; y0: number; y1: number };
  /** Centro del extremo final (para la campana tapada). */
  bellY: number;
  bellHalf: number;
}

const pair = (bigR: number, smallR: number, gap: number) => ({
  big: { dx: -(smallR + gap / 2), r: bigR },
  small: { dx: bigR + gap / 2, r: smallR },
});

export function recorderGeom(system: RecorderFingeringSystem): WindGeom {
  // Proporciones de una soprano barroca (≈ 320 mm): 1000 u ≈ 320 mm a lo largo; el
  // grosor va un 15 % exagerado para que las yemas se lean en tamaños pequeños.
  // En la alemana el 4 es más grande y el 5 más pequeño (al revés que en la barroca).
  const h4 = system === "german" ? 10.5 : 8.6;
  const h5 = system === "german" ? 8.6 : 10.5;
  return {
    holes: [
      { y: 412, x: 0, r: 10.2 },
      { y: 478, x: 0, r: 10.2 },
      { y: 544, x: 0, r: 9.4 },
      { y: 624, x: 0, r: h4 },
      { y: 690, x: 0, r: h5 },
      { y: 756, x: 0, r: 7, pair: pair(6.6, 5, 3) },
      { y: 872, x: 7, r: 7, pair: pair(7, 5.4, 3) },
    ],
    thumb: { x: -86, y: 392, r: 11 },
    box: { x0: -104, x1: 54, y0: -52, y1: 1016 },
    bellY: 1000,
    bellHalf: 48,
  };
}

export function whistleGeom(): WindGeom {
  return {
    holes: [
      { y: 430, x: 0, r: 9.6 },
      { y: 500, x: 0, r: 9.6 },
      { y: 570, x: 0, r: 8.6 },
      { y: 670, x: 0, r: 9.6 },
      { y: 740, x: 0, r: 9.6 },
      { y: 810, x: 0, r: 8.4 },
    ],
    box: { x0: -46, x1: 46, y0: -52, y1: 1006 },
    bellY: 1000,
    bellHalf: 30,
  };
}

// ---------------------------------------------------------------------------
// Contorno suave y simétrico a partir de pares (y, medio ancho).

type Pt = [number, number];

function sideCurve(pts: Pt[], mirror: boolean): string {
  // Catmull-Rom → Bézier cúbicas sobre el lado derecho (x = hw) o el izquierdo (x = −hw).
  const p = pts.map(([y, hw]) => [mirror ? -hw : hw, y] as Pt);
  let d = "";
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] ?? p[i];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[i + 2] ?? p2;
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

/** Contorno cerrado: tapa superior curva (capTop), lados suaves, tapa inferior (capBottom). */
export function profilePath(pts: Pt[], capTop = 0, capBottom = 0): string {
  const [y0, w0] = pts[0];
  const [yn, wn] = pts[pts.length - 1];
  const rev = [...pts].reverse();
  return (
    `M${-w0},${y0} Q0,${y0 - capTop} ${w0},${y0}` +
    sideCurve(pts, false) +
    ` Q0,${yn + capBottom} ${-wn},${yn}` +
    sideCurve(rev, true) +
    " Z"
  );
}

/** Línea de torneado (anillo) que sigue la curvatura del cilindro. */
const ringLine = (y: number, hw: number, bow = 4) => `M${-hw},${y} Q0,${y + bow} ${hw},${y}`;

// Perfiles de la flauta dulce barroca en tres piezas.
const REC_HEAD: Pt[] = [
  [0, 33],
  [14, 39],
  [46, 41.5],
  [130, 42],
  [250, 42],
  [276, 44],
  [292, 50],
  [308, 52],
  [326, 51],
  [342, 46],
];
const REC_MIDDLE: Pt[] = [
  [336, 39],
  [480, 38],
  [650, 36.5],
  [812, 35],
];
const REC_FOOT: Pt[] = [
  [806, 43],
  [818, 49],
  [836, 50],
  [852, 45],
  [884, 38],
  [930, 37.5],
  [958, 41],
  [978, 48],
  [992, 50],
  [1000, 48],
];

// Tin whistle: cabeza de plástico (con collar) y tubo de níquel.
const WH_HEAD: Pt[] = [
  [0, 29],
  [10, 34],
  [44, 38],
  [214, 38],
  [226, 40.5],
  [252, 40.5],
  [258, 37],
];
const WH_TUBE_HW = 30;

// ---------------------------------------------------------------------------
// Capa estática

/** Veta de la madera: líneas largas, casi paralelas, con ondulación determinista. */
function grainPaths(): string[] {
  const out: string[] = [];
  let seed = 7;
  const rnd = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  for (let i = 0; i < 11; i++) {
    const x0 = -40 + i * 8 + rnd() * 4;
    let d = `M${x0.toFixed(1)},${(rnd() * 60).toFixed(0)}`;
    let x = x0;
    for (let y = 80; y <= 1000; y += 80) {
      const nx = x + (rnd() - 0.5) * 5;
      d += ` Q${(x + (rnd() - 0.5) * 7).toFixed(1)},${y - 40} ${nx.toFixed(1)},${y}`;
      x = nx;
    }
    out.push(d);
  }
  return out;
}
const GRAIN = grainPaths();

function OpenHole({ cx, cy, r, rim, metal, grad }: { cx: number; cy: number; r: number; rim: string; metal?: boolean; grad: string }) {
  return (
    <g>
      {/* Bisel del borde (luz abajo, sombra arriba) */}
      <circle cx={cx} cy={cy} r={r + 1.8} fill={rim} />
      <circle cx={cx} cy={cy + 0.8} r={r + 0.6} fill={metal ? "#f3f5f7" : "#f6dfb4"} opacity={0.55} />
      <circle cx={cx} cy={cy} r={r} fill={`url(#${grad})`} />
    </g>
  );
}

function HoleSet({ geom, rim, metal, grad }: { geom: WindGeom; rim: string; metal?: boolean; grad: string }) {
  return (
    <g>
      {geom.holes.map((h, i) =>
        h.pair ? (
          <g key={i}>
            <OpenHole cx={h.x + h.pair.big.dx} cy={h.y} r={h.pair.big.r} rim={rim} metal={metal} grad={grad} />
            <OpenHole cx={h.x + h.pair.small.dx} cy={h.y} r={h.pair.small.r} rim={rim} metal={metal} grad={grad} />
          </g>
        ) : (
          <OpenHole key={i} cx={h.x} cy={h.y} r={h.r} rim={rim} metal={metal} grad={grad} />
        ),
      )}
    </g>
  );
}

/** Gradiente del interior de un agujero abierto (madera o metal). */
function HoleGradient({ id, metal }: { id: string; metal?: boolean }) {
  return (
    <radialGradient id={id} cx="0.45" cy="0.4" r="0.65">
      <stop offset="0" stopColor={metal ? "#07080a" : "#0d0704"} />
      <stop offset="0.7" stopColor={metal ? "#15181c" : "#1c110a"} />
      <stop offset="1" stopColor={metal ? "#3a3f46" : "#3f2714"} />
    </radialGradient>
  );
}

/**
 * `flip`: la luz viene de +x en vez de −x. En horizontal (girado −90°) +x queda arriba,
 * así que el brillo cae en la parte de arriba del tubo, como con una lámpara encima.
 */
const lx = (flip: boolean) => (flip ? { x1: "1", x2: "0" } : { x1: "0", x2: "1" });
/** Rectángulo de brillo en x…x+w, reflejado si la luz viene del otro lado. */
const mx = (flip: boolean, x: number, w: number) => (flip ? -x - w : x);

export const RecorderBody = memo(function RecorderBody({ uid, system, flip }: { uid: string; system: RecorderFingeringSystem; flip: boolean }) {
  const geom = recorderGeom(system);
  const head = profilePath(REC_HEAD, 10, 0);
  const middle = profilePath(REC_MIDDLE, 0, 0);
  const foot = profilePath(REC_FOOT, 0, 3);
  const t = geom.thumb!;
  const id = (s: string) => `${uid}-${s}`;
  return (
    <g>
      <defs>
        <HoleGradient id={id("hole")} />
        {/* Madera clara (arce/peral): sombra en los bordes, brillo hacia la izquierda */}
        <linearGradient id={id("wood")} {...lx(flip)} y1="0" y2="0">
          <stop offset="0" stopColor="#8a5b2f" />
          <stop offset="0.1" stopColor="#b88550" />
          <stop offset="0.3" stopColor="#ecc996" />
          <stop offset="0.4" stopColor="#f7deb2" />
          <stop offset="0.55" stopColor="#e6bf88" />
          <stop offset="0.82" stopColor="#c39058" />
          <stop offset="1" stopColor="#7d5029" />
        </linearGradient>
        <linearGradient id={id("ramp")} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#fbe9c8" />
          <stop offset="1" stopColor="#e2b984" />
        </linearGradient>
        <linearGradient id={id("beak")} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#6b4220" stopOpacity="0.55" />
          <stop offset="1" stopColor="#6b4220" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={id("thumbpad")} cx="0.5" cy="0.45" r="0.6">
          <stop offset="0" stopColor="#f3d9ac" />
          <stop offset="1" stopColor="#c99b63" />
        </radialGradient>
        <clipPath id={id("clip")}>
          <path d={middle} />
          <path d={head} />
          <path d={foot} />
        </clipPath>
        <filter id={id("shadow")} x="-40%" y="-5%" width="180%" height="110%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
      </defs>

      {/* Sombra suave */}
      <g opacity={0.28} filter={`url(#${id("shadow")})`} fill="#000">
        <path d={middle} />
        <path d={head} />
        <path d={foot} />
      </g>

      {/* Piezas: el cuerpo central entra en los encajes de la cabeza y del pie */}
      <path d={middle} fill={`url(#${id("wood")})`} />
      <path d={head} fill={`url(#${id("wood")})`} />
      <path d={foot} fill={`url(#${id("wood")})`} />

      {/* Veta y brillo, recortados al cuerpo */}
      <g clipPath={`url(#${id("clip")})`}>
        <g fill="none" stroke="#9a6a38" strokeWidth={1.1} opacity={0.22}>
          {GRAIN.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
        <rect x={mx(flip, -24, 9)} y={0} width={9} height={1000} fill="#fff" opacity={0.16} />
        <rect x={mx(flip, -21, 3)} y={0} width={3} height={1000} fill="#fff" opacity={0.18} />
        <rect x={-60} y={0} width={120} height={26} fill={`url(#${id("beak")})`} />
      </g>

      {/* Anillos torneados: encaje de la cabeza y del pie, y el remate de la campana */}
      <g fill="none" strokeLinecap="round">
        {[
          [276, 44],
          [291, 50],
          [327, 50.5],
          [341, 45.5],
          [819, 49],
          [851, 45.5],
          [960, 41.5],
          [979, 48],
        ].map(([y, hw], i) => (
          <g key={i}>
            <path d={ringLine(y, hw)} stroke="#5e3b1c" strokeOpacity={0.55} strokeWidth={1.6} />
            <path d={ringLine(y + 2.2, hw)} stroke="#fff3da" strokeOpacity={0.35} strokeWidth={1} />
          </g>
        ))}
        {/* Juntas entre piezas */}
        <path d={ringLine(342, 39.5)} stroke="#3e260f" strokeOpacity={0.7} strokeWidth={1.4} />
        <path d={ringLine(807, 36)} stroke="#3e260f" strokeOpacity={0.7} strokeWidth={1.4} />
      </g>

      {/* Ventana y bisel (labio) */}
      <path d="M-15,124 L15,124 L15.5,154 L-15.5,154 Z" fill="#20130a" />
      <path d="M-15,124 L15,124" stroke="#5c3a1c" strokeWidth={1.2} />
      <path d="M-15.5,154 L15.5,154 L10.5,204 L-10.5,204 Z" fill={`url(#${id("ramp")})`} />
      <path d="M-15.5,154 L15.5,154" stroke="#fffaf0" strokeOpacity={0.85} strokeWidth={1.2} />
      <path d="M-15.5,154 L-10.5,204 M15.5,154 L10.5,204" stroke="#a8763f" strokeOpacity={0.6} strokeWidth={0.9} />

      {/* Agujeros delanteros */}
      <HoleSet geom={geom} rim="#7a4f27" grad={id("hole")} />

      {/* Pulgar trasero, dibujado aparte junto al cuerpo */}
      <path d={`M${t.x + t.r + 5},${t.y} L-37,${t.y}`} stroke="#94a3b8" strokeOpacity={0.55} strokeWidth={1.4} strokeDasharray="3 3" />
      <circle cx={t.x} cy={t.y} r={t.r + 7} fill={`url(#${id("thumbpad")})`} stroke="#7a4f27" strokeOpacity={0.6} strokeWidth={1.2} />
      <OpenHole cx={t.x} cy={t.y} r={t.r} rim="#7a4f27" grad={id("hole")} />
    </g>
  );
});

export const WhistleBody = memo(function WhistleBody({ uid, label, flip }: { uid: string; label: string; flip: boolean }) {
  const geom = whistleGeom();
  const head = profilePath(WH_HEAD, 9, 0);
  const tube = `M${-WH_TUBE_HW},236 L${WH_TUBE_HW},236 L${WH_TUBE_HW},1000 L${-WH_TUBE_HW},1000 Z`;
  const id = (s: string) => `${uid}-${s}`;
  return (
    <g>
      <defs>
        <HoleGradient id={id("hole")} metal />
        {/* Níquel: bandas de reflejo (ventana del estudio) y bordes oscuros */}
        <linearGradient id={id("nickel")} {...lx(flip)} y1="0" y2="0">
          <stop offset="0" stopColor="#4d545c" />
          <stop offset="0.08" stopColor="#8a929b" />
          <stop offset="0.22" stopColor="#dfe4e9" />
          <stop offset="0.3" stopColor="#ffffff" />
          <stop offset="0.38" stopColor="#d2d7dd" />
          <stop offset="0.62" stopColor="#9198a1" />
          <stop offset="0.8" stopColor="#c8cdd3" />
          <stop offset="0.9" stopColor="#a4abb3" />
          <stop offset="1" stopColor="#575e66" />
        </linearGradient>
        {/* Plástico verde oscuro brillante */}
        <linearGradient id={id("plastic")} {...lx(flip)} y1="0" y2="0">
          <stop offset="0" stopColor="#071d15" />
          <stop offset="0.14" stopColor="#14493a" />
          <stop offset="0.3" stopColor="#3b8a6c" />
          <stop offset="0.37" stopColor="#5fae8f" />
          <stop offset="0.46" stopColor="#226550" />
          <stop offset="0.8" stopColor="#123f31" />
          <stop offset="1" stopColor="#06180f" />
        </linearGradient>
        <linearGradient id={id("ramp")} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#4c9a7b" />
          <stop offset="1" stopColor="#1a5442" />
        </linearGradient>
        <filter id={id("shadow")} x="-40%" y="-5%" width="180%" height="110%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
      </defs>

      <g opacity={0.28} filter={`url(#${id("shadow")})`} fill="#000">
        <path d={tube} />
        <path d={head} />
      </g>

      {/* Tubo */}
      <path d={tube} fill={`url(#${id("nickel")})`} />
      {/* Reflejos finos a lo largo */}
      <rect x={mx(flip, -17, 2.2)} y={236} width={2.2} height={764} fill="#fff" opacity={0.7} />
      <rect x={mx(flip, 13, 1.6)} y={236} width={1.6} height={764} fill="#fff" opacity={0.35} />
      {/* Boca del tubo */}
      <path d={`M${-WH_TUBE_HW},998 Q0,1003 ${WH_TUBE_HW},998`} stroke="#2f343a" strokeWidth={2} fill="none" />
      <path d={`M${-WH_TUBE_HW},993 Q0,998 ${WH_TUBE_HW},993`} stroke="#fff" strokeOpacity={0.35} strokeWidth={1} fill="none" />

      {/* Boquilla de plástico */}
      <path d={head} fill={`url(#${id("plastic")})`} />
      <rect x={mx(flip, -24, 5)} y={6} width={5} height={246} rx={2.5} fill="#fff" opacity={0.12} />
      <path d={ringLine(226, 40.5, 3)} stroke="#04110c" strokeOpacity={0.6} strokeWidth={1.4} fill="none" />
      <path d={ringLine(228.5, 40.5, 3)} stroke="#9fe0c4" strokeOpacity={0.25} strokeWidth={1} fill="none" />
      <path d={ringLine(258, 37, 3)} stroke="#04110c" strokeOpacity={0.55} strokeWidth={1.2} fill="none" />
      {/* Ventana y filo */}
      <path d="M-13,148 L13,148 L13.5,176 L-13.5,176 Z" fill="#03100b" />
      <path d="M-13.5,176 L13.5,176 L9.5,214 L-9.5,214 Z" fill={`url(#${id("ramp")})`} />
      <path d="M-13.5,176 L13.5,176" stroke="#c8f3df" strokeOpacity={0.8} strokeWidth={1.1} />
      {/* Tonalidad grabada en la boquilla */}
      {/* Grabada a lo largo de la boquilla (se lee bien en horizontal) */}
      <text x={0} y={0} transform="translate(7 86) rotate(90)" textAnchor="middle" fontSize={22} fontWeight={700} fill="#bfe8d6" opacity={0.35} fontFamily="Inter, system-ui, sans-serif">
        {label}
      </text>

      <HoleSet geom={geom} rim="#4b5259" metal grad={id("hole")} />
    </g>
  );
});

// ---------------------------------------------------------------------------
// Capa dinámica: yemas

interface Tip {
  key: string;
  d: string;
  /** Centro (para la animación de escala). */
  cx: number;
  cy: number;
  r: number;
  half: boolean;
}

const circlePath = (cx: number, cy: number, r: number) => `M${cx - r},${cy} a${r},${r} 0 1 0 ${2 * r},0 a${r},${r} 0 1 0 ${-2 * r},0 Z`;
/** Semicírculo que tapa la mitad de arriba (hacia la boquilla). */
const halfPath = (cx: number, cy: number, r: number) => `M${cx - r},${cy} A${r},${r} 0 0 1 ${cx + r},${cy} Z`;
const capsulePath = (x0: number, x1: number, cy: number, r: number) =>
  `M${x0},${cy - r} L${x1},${cy - r} A${r},${r} 0 0 1 ${x1},${cy + r} L${x0},${cy + r} A${r},${r} 0 0 1 ${x0},${cy - r} Z`;

const PAD = 5.5; // la yema sobresale del agujero

function tipFor(h: HoleGeom, s: HoleState, key: string): Tip | null {
  if (s === 0) return null;
  if (h.pair) {
    const bx = h.x + h.pair.big.dx;
    const sx = h.x + h.pair.small.dx;
    if (s === 0.5) {
      const r = h.pair.big.r + PAD;
      return { key, d: circlePath(bx, h.y, r), cx: bx, cy: h.y, r, half: true };
    }
    const r = h.pair.big.r + PAD;
    return { key, d: capsulePath(bx, sx, h.y, r), cx: (bx + sx) / 2, cy: h.y, r, half: false };
  }
  const r = h.r + PAD;
  return { key, d: s === 0.5 ? halfPath(h.x, h.y, r) : circlePath(h.x, h.y, r), cx: h.x, cy: h.y, r, half: s === 0.5 };
}

export interface TipsProps {
  kind: WindKind;
  geom: WindGeom;
  fingering: Fingering;
  /** Digitación anterior (para animar solo los dedos que cambian). */
  previous: Fingering | null;
  color: string;
  /** Cambia con cada ataque nuevo: reinicia las animaciones. */
  animKey: string;
}

/** Yemas sobre los agujeros tapados (y medio círculo en los medio tapados). */
export function Tips({ geom, fingering, previous, color, animKey }: TipsProps) {
  const items: { tip: Tip; changed: boolean; ghost?: boolean }[] = [];
  const push = (h: HoleGeom, s: HoleState, was: HoleState | undefined, name: string) => {
    const tip = tipFor(h, s, name);
    if (tip) items.push({ tip, changed: was !== s });
    else if (was) {
      // Dedo que se levanta: fantasma que se desvanece.
      const g = tipFor(h, was, name);
      if (g) items.push({ tip: g, changed: true, ghost: true });
    }
  };
  if (geom.thumb && fingering.thumb != null)
    push({ y: geom.thumb.y, x: geom.thumb.x, r: geom.thumb.r }, fingering.thumb, previous?.thumb, "t");
  geom.holes.forEach((h, i) => push(h, fingering.holes[i] ?? 0, previous?.holes[i], `h${i}`));

  return (
    <g>
      {items.map(({ tip, changed, ghost }) => (
        <g
          // Al cambiar el estado (o con cada ataque si cambió) se vuelve a montar y se anima.
          key={changed ? `${tip.key}-${animKey}` : tip.key}
          className={ghost ? "mxw-anim mxw-ghost" : changed ? "mxw-anim mxw-press" : undefined}
        >
          <path d={tip.d} fill={color} stroke="rgba(0,0,0,0.38)" strokeWidth={1.4} />
          {/* Brillo de la yema (sin filtros) */}
          <ellipse cx={tip.cx - tip.r * 0.32} cy={tip.cy - tip.r * (tip.half ? 0.45 : 0.36)} rx={tip.r * 0.36} ry={tip.r * 0.2} fill="#fff" opacity={0.38} />
          {tip.half && <path d={circlePath(tip.cx, tip.cy, tip.r)} fill="none" stroke={color} strokeOpacity={0.75} strokeWidth={1.3} strokeDasharray="2.5 2.5" />}
        </g>
      ))}
      {fingering.bell && (
        <path
          key={`bell-${animKey}`}
          className="mxw-anim mxw-press"
          d={`M${-geom.bellHalf - 4},${geom.bellY - 2} Q0,${geom.bellY + 24} ${geom.bellHalf + 4},${geom.bellY - 2} Z`}
          fill={color}
          stroke="rgba(0,0,0,0.38)"
          strokeWidth={1.4}
        />
      )}
    </g>
  );
}

/** Soplo en la boquilla: aparece con cada ataque; fijo y en ámbar si hay que soplar más fuerte. */
export function Breath({ strength, animKey }: { strength: "normal" | "strong" | "veryStrong"; animKey: string }) {
  const lines = strength === "normal" ? [-11, 11] : strength === "strong" ? [-15, 0, 15] : [-20, -7, 7, 20];
  const strong = strength !== "normal";
  return (
    <g
      key={animKey}
      className={`mxw-anim ${strong ? "mxw-air-strong" : "mxw-air"}`}
      fill="none"
      stroke={strong ? "#f59e0b" : "currentColor"}
      strokeWidth={strong ? 4 : 3}
      strokeLinecap="round"
    >
      {lines.map((x) => (
        <path key={x} d={`M${x},-10 q-5,-8 0,-16 q5,-8 0,-16`} />
      ))}
    </g>
  );
}

/** CSS de las animaciones (respeta «reducir movimiento»). */
export const WIND_CSS = `
@keyframes mxwPress { from { transform: scale(1.32); opacity: .15 } to { transform: scale(1); opacity: 1 } }
@keyframes mxwGhost { from { opacity: .5 } to { opacity: 0 } }
@keyframes mxwAir { 0% { opacity: 0; transform: translateY(8px) } 30% { opacity: .9 } 100% { opacity: 0; transform: translateY(-6px) } }
@keyframes mxwAirStrong { 0% { opacity: .2; transform: translateY(8px) } 100% { opacity: 1; transform: none } }
@keyframes mxwPulse { from { transform: scale(1.14) } to { transform: scale(1) } }
.mxw-anim { transform-box: fill-box; transform-origin: center; }
.mxw-press { animation: mxwPress 170ms cubic-bezier(.2,.7,.3,1) both; }
.mxw-ghost { animation: mxwGhost 220ms ease-out both; pointer-events: none; }
.mxw-air { animation: mxwAir 520ms ease-out both; }
.mxw-air-strong { animation: mxwAirStrong 260ms ease-out both; }
.mxw-pulse { display: inline-block; animation: mxwPulse 200ms ease-out both; transform-origin: left center; }
@media (prefers-reduced-motion: reduce) {
  .mxw-press, .mxw-air-strong, .mxw-pulse { animation: none !important; }
  .mxw-ghost, .mxw-air { display: none; }
}
`;
