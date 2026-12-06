// Dibujo del mástil, común a guitarra, bajo, banjo, mandolina y ukelele (cambia la
// «piel»: skins.ts). Dos SVG superpuestos:
//  - capa estática (madera con veta, trastes, incrustaciones, cejuela, cuerdas, cejilla,
//    números): memorizada, con degradados y filtros; solo se redibuja si cambia el
//    tamaño, la afinación o la ventana de trastes;
//  - capa dinámica (escala, forma del acorde, notas): ligera, sin filtros y en su propia
//    capa de composición para no repintar la madera en cada nota.
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import type { ChordNotation } from "../../lib/chords";
import { chordShape, positionsFor, type ChordShape, type FrettedKind, type Position } from "../stringLogic";
import { noteName, pc } from "../theory";
import type { AnnotationLayer, InstrumentViewProps, ScaleInfo } from "../types";
import {
  autoWindow,
  computeLayout,
  fretCoord,
  preferredSpan,
  pt,
  stringGauge,
  type FretWindow,
  type NeckLayout,
} from "./geometry";
import {
  fixedFrets,
  fretLabel,
  resolveOctave,
  resolveSetup,
  shiftFrame,
  type FrettedOptions,
  type FrettedSetup,
} from "./resolve";
import { skinFor, type Skin, type StringLook } from "./skins";

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// ---------------------------------------------------------------------------------
// Geometría derivada de la ventana

interface Geo {
  L: NeckLayout;
  win: FretWindow;
  /** +1 si el mástil avanza hacia coordenadas mayores, -1 si va al revés. */
  dir: number;
  /** Longitud total del eje del mástil (ancho u alto de la caja). */
  len: number;
  A: (f: number) => number;
  cell: (f: number) => number;
  nutW: number;
  start: (i: number) => number;
  /** Radio de las marcas (máximo). */
  R: number;
  /** Centro (eje del mástil) de la marca de cuerda al aire de la cuerda i. */
  openAlong: (i: number) => number;
  openR: (i: number) => number;
  /** Grosor (px) de cada cuerda. */
  thick: number[];
  /** Desplazamientos transversales de las cuerdas de cada orden (mandolina: dos). */
  course: number[];
}

function makeGeo(L: NeckLayout, win: FretWindow, setup: FrettedSetup, skin: Skin, size: "large" | "small"): Geo {
  const dir = Math.sign(L.a1 - L.a0) || 1;
  const A = (f: number) => fretCoord(L, win, f);
  const cell = (f: number) => Math.abs(A(f) - A(f - 1));
  const nutW = clamp(L.spacing * 0.26, 3.5, 7);
  const start = (i: number) => setup.stringStart?.[i] ?? 0;
  const R = Math.min(L.spacing * (skin.courses ? 0.44 : 0.42), size === "small" ? 9 : 12.5);
  const capo = setup.capo;
  // Cuerda al aire: en la cejuela; con cejilla, sobre ella; el bordón del banjo, en su
  // cejuelita (traste 5) o en el clavo que lo pisa (5 + cejilla).
  const openAlong = (i: number) => {
    const s = start(i);
    if (s > 0) return A(s + capo) - (dir * cell(s + capo)) / 2;
    if (capo > 0) return capoCenter(A, cell, dir, capo);
    return A(0) - (dir * (L.nutMargin + nutW)) / 2;
  };
  const openR = (i: number) => {
    const s = start(i);
    if (s > 0 || capo > 0) return Math.min(R, cell(s + capo) * 0.42);
    return Math.min(R, (L.nutMargin - nutW) / 2 - 1.5);
  };
  const gauges = setup.tuning.map((m) => stringGauge(m, skin.gauge));
  const maxG = Math.max(...gauges);
  const k = Math.min(L.spacing * skin.thickest.perSpacing, skin.thickest.maxPx) / maxG;
  const thick = gauges.map((g) => Math.max(0.7, g * k));
  const course = skin.courses ? [-L.spacing * 0.13, L.spacing * 0.13] : [0];
  return { L, win, dir, len: L.horizontal ? L.width : L.height, A, cell, nutW, start, R, openAlong, openR, thick, course };
}

/** Centro (eje del mástil) de la cejilla, que va justo detrás de su traste. */
function capoCenter(A: (f: number) => number, cell: (f: number) => number, dir: number, capo: number) {
  const fw = clamp(cell(capo) * 0.045, 1.3, 3);
  const w = clamp(cell(capo) * 0.3, 5, 13);
  return A(capo) - dir * (fw / 2 + 0.8 + w / 2);
}

/** Rectángulo de pantalla a partir de dos coordenadas a lo largo y dos a lo ancho. */
function rect(L: NeckLayout, a1: number, a2: number, c1: number, c2: number) {
  const [x1, y1] = pt(L, Math.min(a1, a2), Math.min(c1, c2));
  const [x2, y2] = pt(L, Math.max(a1, a2), Math.max(c1, c2));
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

function line(L: NeckLayout, a1: number, c1: number, a2: number, c2: number) {
  const [x1, y1] = pt(L, a1, c1);
  const [x2, y2] = pt(L, a2, c2);
  return { x1, y1, x2, y2 };
}

/** Degradado que varía a lo ancho del mástil (o a lo largo, con along=true). */
function axisGrad(L: NeckLayout, along: boolean) {
  const x = L.horizontal === along;
  return x ? { x1: 0, y1: 0, x2: 1, y2: 0 } : { x1: 0, y1: 0, x2: 0, y2: 1 };
}

// ---------------------------------------------------------------------------------
// Capa estática

/** Madera del diapasón: degradado + veta (feTurbulence). No depende de la ventana. */
const WoodLayer = memo(function WoodLayer({ uid, skin, L }: { uid: string; skin: Skin; L: NeckLayout }) {
  const len = L.horizontal ? L.width : L.height;
  const r = rect(L, L.headPad, len, L.b0, L.b1);
  const freq = L.horizontal ? "0.006 0.24" : "0.24 0.006";
  const g = hexRgb(skin.board.grain) ?? [0, 0, 0];
  const shadow = rect(L, L.headPad, len, L.b0 + 1.5, L.b1 + 2.5);
  return (
    <g>
      <defs>
        <linearGradient id={`${uid}-board`} {...axisGrad(L, false)}>
          <stop offset="0" stopColor={skin.board.edge} />
          <stop offset="0.5" stopColor={skin.board.mid} />
          <stop offset="1" stopColor={skin.board.edge} />
        </linearGradient>
        <linearGradient id={`${uid}-sheen`} {...axisGrad(L, false)}>
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.3" stopColor="#fff" stopOpacity="0.07" />
          <stop offset="0.55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <filter id={`${uid}-grain`} x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox">
          <feTurbulence type="fractalNoise" baseFrequency={freq} numOctaves={3} seed={7} result="n" />
          <feColorMatrix
            in="n"
            type="matrix"
            values={`0 0 0 0 ${g[0] / 255}  0 0 0 0 ${g[1] / 255}  0 0 0 0 ${g[2] / 255}  2.6 0 0 0 -1.05`}
          />
        </filter>
      </defs>
      <rect {...shadow} fill="#000" opacity="0.35" />
      <rect {...r} fill={`url(#${uid}-board)`} />
      <rect {...r} fill="#000" filter={`url(#${uid}-grain)`} opacity={skin.board.grainOpacity * 1.6} />
      <rect {...r} fill={`url(#${uid}-sheen)`} />
      {skin.binding && (
        <>
          <rect {...rect(L, L.headPad, len, L.b0, L.b0 + 1.6)} fill={skin.binding} />
          <rect {...rect(L, L.headPad, len, L.b1 - 1.6, L.b1)} fill={skin.binding} />
        </>
      )}
    </g>
  );
});

interface NeckProps {
  uid: string;
  skin: Skin;
  geo: Geo;
  setup: FrettedSetup;
  fretNumbers: FrettedOptions["fretNumbers"];
  /** Px del final de la franja de números reservados para el nombre del acorde. */
  reserveEnd: number;
}

/** Trastes, incrustaciones, cejuela, cuerdas, cejilla y números (dependen de la ventana). */
const NeckLayer = memo(function NeckLayer({ uid, skin, geo, setup, fretNumbers, reserveEnd }: NeckProps) {
  const { L, A, dir, len, cell, nutW, start } = geo;
  const n = setup.tuning.length;
  const visible = (a: number, pad = 4) => a >= -pad && a <= len + pad;
  const out: ReactNode[] = [];
  const nutA = A(0);
  const headEdge = dir > 0 ? L.headPad : len - L.headPad;
  const farEdge = dir > 0 ? len : 0;

  // Pala: lo que asoma antes de la cejuela.
  if (visible(nutA, 20)) {
    out.push(<rect key="head" {...rect(L, headEdge, nutA - dir * nutW, L.b0 - 1, L.b1 + 1)} fill={`url(#${uid}-head)`} />);
  }

  // Trastes (con su sombra hacia el cuerpo).
  for (let f = 1; f <= setup.maxFret; f++) {
    const a = A(f);
    if (!visible(a)) continue;
    const fw = clamp(cell(f) * 0.045, 1.3, 3);
    out.push(
      <rect key={`fs${f}`} {...rect(L, a, a + dir * fw * 1.6, L.b0, L.b1)} fill="#000" opacity="0.32" />,
      <rect key={`f${f}`} {...rect(L, a - fw / 2, a + fw / 2, L.b0 + 0.5, L.b1 - 0.5)} fill={`url(#${uid}-fret)`} />,
    );
  }

  // Incrustaciones.
  // Siempre entre dos cuerdas: la sencilla en el hueco central; la doble, en los huecos
  // a ambos lados (guitarra: entre 2ª-3ª y 4ª-5ª; bajo de 4: entre 1ª-2ª y 3ª-4ª).
  const between = (x: number) => {
    const i = Math.max(0, Math.min(n - 2, Math.floor(x)));
    return L.strings[i] + (L.strings[i + 1] - L.strings[i]) * (x - i);
  };
  const m = (n - 1) / 2;
  const single = n % 2 ? m - 0.5 : m;
  const d = n % 2 ? 1.5 : n >= 8 ? 2 : 1;
  for (const f of skin.inlays) {
    if (f > setup.maxFret || n < 2) continue;
    const a = (A(f - 1) + A(f)) / 2;
    if (!visible(a, 20)) continue;
    const r = Math.min(cell(f) * 0.16, L.spacing * 0.3, 7);
    const across = skin.doubleInlays.includes(f) ? [between(m - d), between(m + d)] : [between(single)];
    across.forEach((c, k) => {
      const [x, y] = pt(L, a, c);
      if (skin.inlayShape === "diamond") {
        const h = r * 1.35;
        const pts = [pt(L, a - h, c), pt(L, a, c - h * 0.85), pt(L, a + h, c), pt(L, a, c + h * 0.85)];
        out.push(
          <polygon key={`i${f}-${k}`} points={pts.map((p) => p.join(",")).join(" ")} fill={`url(#${uid}-pearl)`} stroke="#000" strokeOpacity="0.35" strokeWidth="0.6" />,
        );
      } else {
        out.push(<circle key={`i${f}-${k}`} cx={x} cy={y} r={r} fill={`url(#${uid}-pearl)`} stroke="#000" strokeOpacity="0.35" strokeWidth="0.6" />);
      }
    });
  }

  // Cejuela de hueso.
  if (visible(nutA, 10)) {
    out.push(
      <rect key="nuts" {...rect(L, nutA, nutA + dir * 2.5, L.b0, L.b1)} fill="#000" opacity="0.35" />,
      <rect key="nut" {...rect(L, nutA - dir * nutW, nutA, L.b0 - 1, L.b1 + 1)} fill={`url(#${uid}-nut)`} rx="1" />,
    );
  }

  // Banjo: antes del traste 5 no hay diapasón bajo la 5ª cuerda; asoma el mástil y su clavija.
  const pegs: ReactNode[] = [];
  for (let i = 0; i < n; i++) {
    const s = start(i);
    if (s <= 0) continue;
    const c = L.strings[i];
    const side = Math.sign(c - (L.strings[i - 1] ?? L.strings[i + 1] ?? c - 1)) || 1;
    const inner = (c + (L.strings[i - 1] ?? c - side * L.spacing)) / 2;
    const edge = side > 0 ? L.b1 + 1 : L.b0 - 1;
    const aS = A(s);
    out.push(
      <rect key={`notch${i}`} {...rect(L, headEdge, aS, inner, edge)} fill={`url(#${uid}-head)`} />,
      <rect key={`notchb${i}`} {...rect(L, headEdge, aS, inner - side * 0.8, inner + side * 0.8)} fill={skin.binding ?? "#000"} opacity="0.8" />,
    );
    // Clavija lateral (botón de nácar con su eje) y la pequeña cejuela de la 5ª.
    const pa = aS - (dir * cell(s)) / 2;
    const pr = clamp(L.spacing * 0.34, 3, 8);
    const pc2 = c + side * L.spacing * 0.15;
    const [px, py] = pt(L, pa, pc2);
    pegs.push(
      <g key={`peg${i}`}>
        <line {...line(L, pa, c, aS, c)} stroke="#000" strokeOpacity="0.4" strokeWidth={geo.thick[i] + 1} />
        <circle cx={px + 0.8} cy={py + 1.2} r={pr} fill="#000" opacity="0.4" />
        <circle cx={px} cy={py} r={pr} fill={`url(#${uid}-pearl)`} stroke="#6b5d45" strokeWidth="0.8" />
        <circle cx={px} cy={py} r={pr * 0.35} fill="#8d8270" />
        <rect {...rect(L, aS - dir * 1.5, aS + dir * 1.5, c - L.spacing * 0.3, c + L.spacing * 0.3)} fill={`url(#${uid}-nut)`} rx="0.8" />
      </g>,
    );
    // Con cejilla, el bordón se pisa con un clavo («railroad spike») en 5 + cejilla.
    if (setup.capo > 0 && visible(A(s + setup.capo))) {
      const aK = A(s + setup.capo) - dir * 2.5;
      const [kx, ky] = pt(L, aK, c);
      pegs.push(
        <g key={`spike${i}`}>
          <circle cx={kx + 0.6} cy={ky + 1} r={clamp(L.spacing * 0.16, 1.8, 3.5)} fill="#000" opacity="0.45" />
          <circle cx={kx} cy={ky} r={clamp(L.spacing * 0.16, 1.8, 3.5)} fill={`url(#${uid}-capo)`} stroke="#2b2e33" strokeWidth="0.6" />
        </g>,
      );
    }
  }

  // Cuerdas: sombra, cilindro, entorchado y brillo.
  for (let i = 0; i < n; i++) {
    const s = start(i);
    const from = s > 0 ? A(s) : headEdge;
    const t = geo.thick[i];
    const g = stringGauge(setup.tuning[i], skin.gauge);
    const wound = g >= skin.woundFrom;
    const look: StringLook = wound ? skin.wound : skin.plain;
    for (const off of geo.course) {
      const c = L.strings[i] + off;
      const sh = L.horizontal ? t * 0.7 + 0.9 : t * 0.7 + 0.9;
      out.push(
        <g key={`s${i}${off}`} opacity={skin.nylon ? 0.78 : 1}>
          <line {...line(L, from, c + sh, farEdge, c + sh)} stroke="#000" strokeOpacity={skin.nylon ? 0.3 : 0.45} strokeWidth={t * 1.05} />
          <line {...line(L, from, c, farEdge, c)} stroke={look.base} strokeWidth={t} />
          {wound && (
            <line
              {...line(L, from, c, farEdge, c)}
              stroke={look.dark}
              strokeOpacity="0.55"
              strokeWidth={t}
              strokeDasharray={`${Math.max(0.6, t * 0.32)} ${Math.max(0.6, t * 0.32)}`}
            />
          )}
          <line
            {...line(L, from, c - t * 0.2, farEdge, c - t * 0.2)}
            stroke={look.light}
            strokeOpacity={skin.nylon ? 0.55 : wound ? 0.55 : 0.9}
            strokeWidth={Math.max(0.4, t * 0.32)}
          />
        </g>,
      );
    }
  }
  out.push(...pegs);

  // Cejilla: goma oscura con la pieza metálica encima, justo detrás de su traste.
  if (setup.capo > 0) {
    const covered = L.strings.filter((_, i) => start(i) === 0);
    const aC = A(setup.capo);
    if (covered.length && visible(aC, 10)) {
      const fw = clamp(cell(setup.capo) * 0.045, 1.3, 3);
      const w = clamp(cell(setup.capo) * 0.3, 5, 13);
      const a1 = aC - dir * (fw / 2 + 0.8);
      const a2 = a1 - dir * w;
      const c1 = Math.min(...covered) - L.spacing * 0.5;
      const c2 = Math.max(...covered) + L.spacing * 0.5;
      out.push(
        <g key="capo">
          <rect {...rect(L, a1 + dir * 1.5, a2 + dir * 1.5, c1 + 1.5, c2 + 2.5)} fill="#000" opacity="0.4" rx={w / 3} />
          <rect {...rect(L, a1, a2, c1, c2)} fill="#24262b" rx={w / 3} />
          <rect {...rect(L, a1 - dir * w * 0.2, a2 + dir * w * 0.2, c1 - 1, c2 + 1)} fill={`url(#${uid}-capo)`} rx={w / 4} />
        </g>,
      );
    }
  }

  // Números de traste.
  const lo = Math.min(L.a0, L.a1);
  const hi = Math.max(L.a0, L.a1);
  const reserve = reserveEnd > 0 ? (dir > 0 ? [L.a1 - reserveEnd, L.a1] : [L.a1, L.a1 + reserveEnd]) : null;
  const marks = new Set(skin.inlays);
  const firstVisible = Math.floor(geo.win.lo + 0.5) + 1;
  let last = -Infinity;
  const nums: ReactNode[] = [];
  for (let f = 1; f <= setup.maxFret; f++) {
    const label = fretLabel(f, setup.capo, fretNumbers);
    if (label <= 0) continue;
    if (!marks.has(label) && !(geo.win.lo > 0.5 && f === firstVisible)) continue;
    const a = (A(f - 1) + A(f)) / 2;
    if (a < lo - 2 || a > hi + 2) continue;
    if (reserve && a > reserve[0] - L.font && a < reserve[1] + L.font) continue;
    if (Math.abs(a - last) < L.font * 1.6) continue;
    last = a;
    const [x, y] = pt(L, a, L.numbers);
    nums.push(
      <text
        key={`n${f}`}
        x={x}
        y={y}
        fontSize={L.font}
        textAnchor="middle"
        dominantBaseline="central"
        className={label % 12 === 0 ? "fill-current text-slate-300" : "fill-current text-slate-500"}
        fontWeight={label % 12 === 0 ? 700 : 500}
      >
        {label}
      </text>,
    );
  }

  return (
    <g>
      {out}
      <g>{nums}</g>
    </g>
  );
});

/** Degradados de los materiales (compartidos por las dos capas de la madera). */
const MaterialDefs = memo(function MaterialDefs({ uid, skin, L }: { uid: string; skin: Skin; L: NeckLayout }) {
  return (
    <defs>
      <linearGradient id={`${uid}-fret`} {...axisGrad(L, true)}>
        <stop offset="0" stopColor={skin.fret.dark} />
        <stop offset="0.45" stopColor={skin.fret.light} />
        <stop offset="1" stopColor={skin.fret.dark} />
      </linearGradient>
      <linearGradient id={`${uid}-nut`} {...axisGrad(L, true)}>
        <stop offset="0" stopColor={skin.nut.dark} />
        <stop offset="0.4" stopColor={skin.nut.light} />
        <stop offset="1" stopColor={skin.nut.dark} />
      </linearGradient>
      <linearGradient id={`${uid}-head`} {...axisGrad(L, false)}>
        <stop offset="0" stopColor={skin.headstock.dark} />
        <stop offset="0.5" stopColor={skin.headstock.light} />
        <stop offset="1" stopColor={skin.headstock.dark} />
      </linearGradient>
      <linearGradient id={`${uid}-capo`} {...axisGrad(L, true)}>
        <stop offset="0" stopColor="#5b6068" />
        <stop offset="0.5" stopColor="#d9dde2" />
        <stop offset="1" stopColor="#4a4e55" />
      </linearGradient>
      <radialGradient id={`${uid}-pearl`} cx="0.4" cy="0.35" r="0.7">
        <stop offset="0" stopColor={skin.pearl.light} />
        <stop offset="0.55" stopColor="#ecf0f6" />
        <stop offset="0.8" stopColor="#efe4d6" />
        <stop offset="1" stopColor={skin.pearl.dark} />
      </radialGradient>
    </defs>
  );
});

// ---------------------------------------------------------------------------------
// Capa dinámica

const CSS = `
.fr-pop{animation:fr-pop .26s cubic-bezier(.2,.9,.3,1.25)}
@keyframes fr-pop{0%{transform:scale(1.45)}100%{transform:scale(1)}}
.fr-ring{animation:fr-ring .6s ease-out forwards}
@keyframes fr-ring{0%{transform:scale(1);opacity:.85}100%{transform:scale(2.1);opacity:0}}
.fr-sound{opacity:.3}
.fr-vib-h{animation:fr-vib-h .7s linear,fr-glow 1.4s ease-out}
.fr-vib-v{animation:fr-vib-v .7s linear,fr-glow 1.4s ease-out}
@keyframes fr-glow{0%{opacity:.95}100%{opacity:.3}}
@keyframes fr-vib-h{0%{transform:translateY(0)}8%{transform:translateY(-1.3px)}16%{transform:translateY(1.2px)}24%{transform:translateY(-1px)}32%{transform:translateY(.85px)}42%{transform:translateY(-.6px)}54%{transform:translateY(.4px)}68%{transform:translateY(-.25px)}82%{transform:translateY(.12px)}100%{transform:translateY(0)}}
@keyframes fr-vib-v{0%{transform:translateX(0)}8%{transform:translateX(-1.3px)}16%{transform:translateX(1.2px)}24%{transform:translateX(-1px)}32%{transform:translateX(.85px)}42%{transform:translateX(-.6px)}54%{transform:translateX(.4px)}68%{transform:translateX(-.25px)}82%{transform:translateX(.12px)}100%{transform:translateX(0)}}
@media (prefers-reduced-motion:reduce){.fr-pop,.fr-ring,.fr-vib-h,.fr-vib-v{animation:none}.fr-ring{opacity:0}}
`;

function hexRgb(color: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (m) {
    const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const r = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color.trim());
  return r ? [Number(r[1]), Number(r[2]), Number(r[3])] : null;
}

/** Texto oscuro sobre colores claros y blanco sobre oscuros. */
function inkOn(color: string): string {
  const rgb = hexRgb(color);
  if (!rgb) return "#fff";
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? "#0b1220" : "#ffffff";
}

const fingerText = (f: number | undefined) => (f == null || f < 0 ? null : f === 0 ? "P" : String(Math.min(f, 4)));

/** Tamaño de letra para que un texto quepa en un círculo de radio r. */
const fitFont = (text: string, r: number) => Math.min(r * 1.15, (r * 1.75) / Math.max(1, text.length * 0.62));

/** ¿Es una cuerda al aire? (traste 0, o el de la cejilla, que se aplica a todas las cuerdas). */
const isOpen = (fret: number, capo: number) => fret === capo;

/** Centro (eje del mástil) de una nota pisada en el traste f. */
const fretCenter = (geo: Geo, f: number) => geo.A(f - 1) + (geo.A(f) - geo.A(f - 1)) * 0.56;


function inWindow(geo: Geo, a: number) {
  return a >= Math.min(geo.L.a0, geo.L.a1) - 1 && a <= Math.max(geo.L.a0, geo.L.a1) + 1;
}

/** Puntos sutiles en todas las posiciones de la escala (tónica más marcada). */
const ScaleLayer = memo(function ScaleLayer({ geo, setup, scale }: { geo: Geo; setup: FrettedSetup; scale: ScaleInfo }) {
  const { L } = geo;
  const set = new Set(scale.pitchClasses);
  const out: ReactNode[] = [];
  setup.tuning.forEach((open, i) => {
    const s = geo.start(i);
    const c = L.strings[i];
    // Al aire (con la cejilla sumada) y luego los trastes por encima de la cejilla / del clavo.
    const first = s > 0 ? s + setup.capo : setup.capo;
    for (let f = setup.capo; f <= setup.maxFret; f++) {
      const isOpenPos = f === setup.capo;
      if (!isOpenPos && f <= first) continue;
      const p = pc(open + f);
      if (!set.has(p)) continue;
      const a = isOpenPos ? geo.openAlong(i) : (geo.A(f - 1) + geo.A(f)) / 2;
      if (isOpenPos && s === 0 && setup.capo === 0 ? !inWindow(geo, geo.A(0)) : !inWindow(geo, a)) continue;
      const tonic = p === scale.tonic;
      const r = Math.min(geo.R * (tonic ? 0.4 : 0.3), (isOpenPos ? geo.openR(i) : geo.cell(f) * 0.2) + 1);
      const [x, y] = pt(L, a, c);
      out.push(
        tonic ? (
          <circle key={`${i}-${f}`} cx={x} cy={y} r={r} fill="#fff" fillOpacity="0.38" stroke="#fff" strokeOpacity="0.7" strokeWidth="1" />
        ) : (
          <circle key={`${i}-${f}`} cx={x} cy={y} r={r} fill="#fff" fillOpacity="0.2" />
        ),
      );
    }
  });
  return <g data-layer="scale">{out}</g>;
});

/** Forma del acorde en fantasma (puntos translúcidos, cejilla del acorde, O y X). */
function ChordGhost({ geo, shape, capo }: { geo: Geo; shape: ChordShape; capo: number }) {
  const { L } = geo;
  const out: ReactNode[] = [];
  const fill = "#fff8e8";
  if (shape.barre) {
    const strs = L.strings.slice(shape.barre.fromString - 1, shape.barre.toString);
    if (strs.length) {
      const a = fretCenter(geo, shape.barre.fret);
      const r = Math.min(geo.R, Math.max(geo.cell(shape.barre.fret) * 0.42, geo.R * 0.6));
      out.push(
        <rect
          key="barre"
          {...rect(L, a - r * 0.8, a + r * 0.8, Math.min(...strs) - r * 0.8, Math.max(...strs) + r * 0.8)}
          rx={r * 0.8}
          fill={fill}
          fillOpacity="0.16"
          stroke={fill}
          strokeOpacity="0.45"
          strokeDasharray="3 2"
        />,
      );
    }
  }
  shape.frets.forEach((f, i) => {
    const c = L.strings[i];
    if (c == null) return;
    if (f < 0) {
      const a = geo.openAlong(i);
      const r = geo.openR(i) * 0.55;
      const [x, y] = pt(L, a, c);
      out.push(
        <path key={`x${i}`} d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}`} stroke={fill} strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" />,
      );
      return;
    }
    const open = isOpen(f, capo);
    const a = open ? geo.openAlong(i) : fretCenter(geo, f);
    if (shape.barre && !open && f === shape.barre.fret && i + 1 >= shape.barre.fromString && i + 1 <= shape.barre.toString) return;
    const r = open ? geo.openR(i) * 0.7 : Math.min(geo.R, Math.max(geo.cell(f) * 0.42, geo.R * 0.6));
    const [x, y] = pt(L, a, c);
    out.push(
      open ? (
        <circle key={`o${i}`} cx={x} cy={y} r={r} fill="none" stroke={fill} strokeOpacity="0.55" strokeWidth="1.5" />
      ) : (
        <circle key={`g${i}`} cx={x} cy={y} r={r} fill={fill} fillOpacity="0.2" stroke={fill} strokeOpacity="0.5" strokeDasharray="3 2" />
      ),
    );
  });
  return <g data-layer="chord">{out}</g>;
}

interface MarksProps {
  geo: Geo;
  setup: FrettedSetup;
  positions: Position[];
  annotations: AnnotationLayer[];
  notation: ChordNotation;
  fretNumbers: FrettedOptions["fretNumbers"];
  ghosts: Set<number>;
}

/** Notas que suenan: cuerda que vibra, punto con dedo o nombre, O / X. */
function Marks({ geo, setup, positions, annotations, notation, fretNumbers, ghosts }: MarksProps) {
  const { L, dir } = geo;
  const strings: ReactNode[] = [];
  const marks: ReactNode[] = [];
  const far = dir > 0 ? geo.len : 0;
  const fingers = annotations.includes("fingers");
  const names = annotations.includes("names");
  const vib = L.horizontal ? "fr-vib-h" : "fr-vib-v";
  for (const p of positions) {
    const i = p.string - 1;
    const c = L.strings[i];
    if (c == null) continue;
    const open = isOpen(p.fret, setup.capo);
    let a = open ? geo.openAlong(i) : fretCenter(geo, p.fret);
    const key = `${p.string}-${p.attack}`;
    const opacity = ghosts.has(p.attack) ? 0.55 : 1;
    const anim = !p.tied;
    // Fuera de la ventana: flecha en el borde con el número de traste.
    const lo = Math.min(L.a0, L.a1);
    const hi = Math.max(L.a0, L.a1);
    const outside = !open && (a > hi + 1 || a < lo - 1);
    if (outside) {
      const after = (a - L.a0) * dir > 0;
      a = after ? L.a1 - dir * (geo.R + 2) : L.a0 + dir * (geo.R + 2);
      const [x, y] = pt(L, a, c);
      const label = String(fretLabel(p.fret, setup.capo, fretNumbers));
      const r = geo.R * 0.85;
      const tip = after ? dir : -dir;
      const [tx, ty] = pt(L, a + tip * (r + 4), c);
      marks.push(
        <g key={key} opacity={0.85 * opacity} data-out="1">
          <circle cx={x} cy={y} r={r} fill="#1e293b" stroke={p.color} strokeWidth="1.5" strokeDasharray="2.5 1.5" />
          <circle cx={tx} cy={ty} r={2} fill={p.color} />
          <text x={x} y={y} fontSize={fitFont(label, r)} textAnchor="middle" dominantBaseline="central" fill="#e2e8f0" fontWeight={700}>
            {label}
          </text>
        </g>,
      );
      continue;
    }
    // La parte de la cuerda que vibra (de la nota hacia el cuerpo).
    if (!p.dead) {
      const s = geo.start(i);
      const from = !open ? a : s > 0 ? geo.A(s + setup.capo) : setup.capo > 0 ? geo.openAlong(i) : geo.A(0);
      for (const off of geo.course) {
        strings.push(
          <line
            key={`${key}${off}`}
            {...line(L, from, c + off, far, c + off)}
            stroke={p.color}
            strokeOpacity={opacity}
            strokeWidth={geo.thick[i] + 1.2}
            strokeLinecap="round"
            className={anim ? `fr-sound ${vib}` : "fr-sound"}
          />,
        );
      }
    }
    const [x, y] = pt(L, a, c);
    const origin = { transformOrigin: `${x}px ${y}px` };
    if (p.dead) {
      const r = (open ? geo.openR(i) : geo.R) * 0.62;
      marks.push(
        <g key={key} className={anim ? "fr-pop" : undefined} style={origin} opacity={opacity} data-string={p.string} data-fret={p.fret} data-dead="1">
          <path d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}`} stroke="#000" strokeOpacity="0.5" strokeWidth="4.2" strokeLinecap="round" />
          <path d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}`} stroke={p.color} strokeWidth="2.4" strokeLinecap="round" />
        </g>,
      );
      continue;
    }
    const fingerLabel = fingers ? fingerText(p.finger) : null;
    const nameLabel = names ? noteName(p.midi, notation, false) : null;
    const inside = fingerLabel && !nameLabel ? fingerLabel : nameLabel ?? fingerLabel;
    const badge = fingerLabel && nameLabel ? fingerLabel : null;
    if (open) {
      const r = geo.openR(i);
      marks.push(
        <g key={key} opacity={opacity} data-string={p.string} data-fret={p.fret} data-open="1">
          {anim && <circle className="fr-ring" style={origin} cx={x} cy={y} r={r} fill="none" stroke={p.color} strokeWidth="2" />}
          <g className={anim ? "fr-pop" : undefined} style={origin}>
            <circle cx={x} cy={y} r={r} fill="#0b1220" fillOpacity="0.88" stroke={p.color} strokeWidth={Math.max(1.8, r * 0.26)} />
            {nameLabel && (
              <text x={x} y={y} fontSize={fitFont(nameLabel, r * 0.8)} textAnchor="middle" dominantBaseline="central" fill="#fff" fontWeight={700}>
                {nameLabel}
              </text>
            )}
          </g>
        </g>,
      );
      continue;
    }
    const r = Math.min(geo.R, Math.max(geo.cell(p.fret) * 0.44, geo.R * 0.62));
    const ink = inkOn(p.color);
    marks.push(
      <g key={key} opacity={opacity} data-string={p.string} data-fret={p.fret}>
        {anim && <circle className="fr-ring" style={origin} cx={x} cy={y} r={r} fill="none" stroke={p.color} strokeWidth="2" />}
        <g className={anim ? "fr-pop" : undefined} style={origin}>
          <circle cx={x + 0.8} cy={y + 1.4} r={r} fill="#000" opacity="0.45" />
          <circle cx={x} cy={y} r={r} fill={p.color} stroke="#fff" strokeOpacity="0.55" strokeWidth="1" />
          <circle cx={x - r * 0.3} cy={y - r * 0.35} r={r * 0.42} fill="#fff" opacity="0.22" />
          {inside && (
            <text x={x} y={y + 0.5} fontSize={fitFont(inside, r)} textAnchor="middle" dominantBaseline="central" fill={ink} fontWeight={700}>
              {inside}
            </text>
          )}
          {badge && (
            <g>
              <circle cx={x + r * 0.8} cy={y - r * 0.8} r={Math.max(4.5, r * 0.48)} fill="#0b1220" stroke={p.color} strokeWidth="1" />
              <text x={x + r * 0.8} y={y - r * 0.8 + 0.3} fontSize={Math.max(6.5, r * 0.62)} textAnchor="middle" dominantBaseline="central" fill="#fff" fontWeight={700}>
                {badge}
              </text>
            </g>
          )}
        </g>
      </g>,
    );
  }
  return (
    <>
      <g data-layer="sounding">{strings}</g>
      <g data-layer="notes">{marks}</g>
    </>
  );
}

// ---------------------------------------------------------------------------------
// Ventana con transición suave

function prefersReducedMotion() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function useAnimatedWindow(target: FretWindow): FretWindow {
  const [win, setWin] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    const from = cur.current;
    if (from.lo === target.lo && from.hi === target.hi) return;
    if (prefersReducedMotion()) {
      cur.current = target;
      setWin(target);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 280);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const w = k >= 1 ? target : { lo: from.lo + (target.lo - from.lo) * e, hi: from.hi + (target.hi - from.hi) * e };
      cur.current = w;
      setWin(w);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return win;
}

// ---------------------------------------------------------------------------------
// Vista

const ordinal = (n: number, mandolin: boolean) => (mandolin ? `${n}º orden` : `${n}ª cuerda`);

function describe(
  label: string,
  positions: Position[],
  missing: number,
  setup: FrettedSetup,
  notation: ChordNotation,
  fretNumbers: FrettedOptions["fretNumbers"],
  mandolin: boolean,
): string {
  if (!positions.length && !missing) return `${label}: en silencio`;
  const parts = [...positions]
    .sort((a, b) => a.string - b.string)
    .map((p) => {
      const where = ordinal(p.string, mandolin);
      if (p.dead) return `apagada en ${where}`;
      const name = noteName(p.midi, notation, false);
      if (isOpen(p.fret, setup.capo)) return `${name} en ${where}, al aire`;
      return `${name} en ${where}, traste ${fretLabel(p.fret, setup.capo, fretNumbers)}`;
    });
  if (missing) parts.push(`${missing} ${missing === 1 ? "nota" : "notas"} fuera del mástil`);
  return `${label}: ${parts.join("; ")}`;
}

export interface FretboardProps extends InstrumentViewProps<FrettedOptions> {
  kind: FrettedKind;
  label: string;
}

export function Fretboard({ kind, label, frame, options, orientation, size, annotations, notation, width, height }: FretboardProps) {
  const skin = skinFor(kind);
  const uid = "fb" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const ts = frame.trackStrings;
  const tsKey = ts ? `${ts.tuning.join(",")}|${ts.capo}` : "";
  const customKey = Array.isArray(options.customTuning) ? options.customTuning.join(",") : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const setup = useMemo(() => resolveSetup(kind, options, ts), [kind, options.tuning, customKey, options.capo, tsKey]);
  // Octava: si la fuente no cabe en el mástil, se desplaza (auto o la que fije el usuario).
  const srMin = frame.sourceRange?.min;
  const srMax = frame.sourceRange?.max;
  const octave = useMemo(
    () => resolveOctave(options.octave, srMin != null && srMax != null ? { min: srMin, max: srMax } : null, setup),
    [options.octave, srMin, srMax, setup],
  );
  const positions = useMemo(
    () =>
      positionsFor(shiftFrame(frame, octave), setup.tuning, setup.capo, {
        maxFret: setup.maxFret,
        stringStartFret: setup.stringStart,
      }),
    [frame, setup, octave],
  );
  const showChord = annotations.includes("chord");
  const shape = useMemo(
    () => (showChord && frame.chord ? chordShape(frame.chord, setup.tuning, setup.capo, { stringStartFret: setup.stringStart }) : null),
    [showChord, frame.chord, setup],
  );
  const view = options.view === "player" ? "player" : "tab";
  const leftHanded = !!options.leftHanded;
  const layout = useMemo(
    () =>
      computeLayout({
        orientation,
        width,
        height,
        strings: setup.tuning.length,
        view,
        leftHanded,
        size,
        maxSpacing: skin.maxSpacing,
        edge: skin.edge,
        title: orientation === "vertical" && showChord,
      }),
    [orientation, width, height, setup.tuning.length, view, leftHanded, size, skin, showChord],
  );

  // Casillas que tienen que verse (notas y forma del acorde).
  const start = (i: number) => setup.stringStart?.[i] ?? 0;
  const required: number[] = [];
  // Al aire: la cejuela (0), la cejilla o el inicio del bordón (+ cejilla).
  const need = (f: number, i: number) => (f === setup.capo ? start(i) + setup.capo : f);
  for (const p of positions) required.push(need(p.fret, p.string - 1));
  shape?.frets.forEach((f, i) => f >= 0 && required.push(need(f, i)));
  const reqKey = required.join(",");
  const fixed = fixedFrets(kind, options.frets);
  const span = fixed ?? preferredSpan(layout, setup.maxFret);
  const prev = useRef<FretWindow | null>(null);
  const target = useMemo(
    () => (fixed != null ? { lo: 0, hi: fixed } : autoWindow(required, prev.current, span, setup.maxFret)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reqKey, span, fixed, setup.maxFret],
  );
  prev.current = target;
  const win = useAnimatedWindow(target);
  const geo = useMemo(() => makeGeo(layout, win, setup, skin, size), [layout, win, setup, skin, size]);

  const fretNumbers = options.fretNumbers === "relative" ? "relative" : "absolute";
  const reserveEnd = showChord && orientation === "horizontal" ? 64 : 0;
  const scaleKey = frame.scale ? `${frame.scale.tonic}|${frame.scale.pitchClasses.join(",")}` : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scale = useMemo(() => frame.scale, [scaleKey]);
  const ghosts = useMemo(() => new Set(frame.notes.filter((n) => n.ghost).map((n) => n.attack)), [frame.notes]);
  const missing = Math.max(0, frame.notes.length - positions.length);
  const aria = describe(label, positions, missing, setup, notation, fretNumbers, skin.courses);

  // Etiqueta del acorde: al final de la franja de números (horizontal) o arriba (vertical).
  let chordLabel: ReactNode = null;
  if (showChord && frame.chord) {
    const text = frame.chord.name;
    const fs = layout.font + 1;
    const w = text.length * fs * 0.62 + 12;
    const h = fs + 5;
    const [cx, cy] = layout.horizontal
      ? [geo.dir > 0 ? layout.a1 - w / 2 : layout.a1 + w / 2, layout.numbers]
      : [layout.width / 2, layout.title ?? 10];
    chordLabel = (
      <g data-testid="fretted-chord">
        <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={h / 2} className="fill-accent" />
        <text x={cx} y={cy + 0.5} fontSize={fs} textAnchor="middle" dominantBaseline="central" className="fill-ink-900" fontWeight={700}>
          {text}
        </text>
      </g>
    );
  }
  let missingBadge: ReactNode = null;
  if (missing) {
    // Horizontal: al principio de la franja de números; vertical: en la columna de
    // números, a la altura de la cejuela.
    const [x, y] = layout.horizontal
      ? [geo.dir > 0 ? 4 : layout.width - 4, layout.numbers]
      : [layout.numbers, layout.a0 - layout.nutMargin / 2];
    const anchor = !layout.horizontal ? "middle" : geo.dir < 0 ? "end" : "start";
    missingBadge = (
      <text x={x} y={y} fontSize={layout.font} textAnchor={anchor} dominantBaseline="central" className="fill-current text-slate-500" data-testid="fretted-missing">
        <title>Notas que no caben en este mástil</title>+{missing}
        {layout.horizontal ? " fuera" : ""}
      </text>
    );
  }

  const box = { width, height, viewBox: `0 0 ${width} ${height}` };
  return (
    <div
      className="relative h-full w-full select-none overflow-hidden"
      role="img"
      aria-label={aria}
      data-testid="fretboard"
      data-kind={kind}
      data-window={`${target.lo}-${target.hi}`}
    >
      <svg {...box} className="absolute inset-0" aria-hidden>
        <MaterialDefs uid={uid} skin={skin} L={layout} />
        <WoodLayer uid={uid} skin={skin} L={layout} />
        <NeckLayer uid={uid} skin={skin} geo={geo} setup={setup} fretNumbers={fretNumbers} reserveEnd={reserveEnd} />
      </svg>
      <svg {...box} className="absolute inset-0" style={{ willChange: "transform" }} aria-hidden>
        <style>{CSS}</style>
        {annotations.includes("scale") && scale && <ScaleLayer geo={geo} setup={setup} scale={scale} />}
        {shape && <ChordGhost geo={geo} shape={shape} capo={setup.capo} />}
        <Marks geo={geo} setup={setup} positions={positions} annotations={annotations} notation={notation} fretNumbers={fretNumbers} ghosts={ghosts} />
        {chordLabel}
        {missingBadge}
      </svg>
    </div>
  );
}
