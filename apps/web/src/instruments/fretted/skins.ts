// «Pieles» del mástil: maderas, metales, incrustaciones y cuerdas de cada instrumento.
// El dibujo (FretboardView) es común; aquí solo hay datos.
import type { FrettedKind } from "../stringLogic";

export interface StringLook {
  /** Color medio, brillo y sombra del cilindro. */
  base: string;
  light: string;
  dark: string;
}

export interface Skin {
  /** Diapasón: borde, centro y veta (colores del degradado y de la textura). */
  board: { edge: string; mid: string; grain: string; grainOpacity: number };
  /** Filete del borde del diapasón (o null). */
  binding: string | null;
  /** Pala (lo que asoma antes de la cejuela). */
  headstock: { light: string; dark: string };
  /** Cejuela (hueso). */
  nut: { light: string; dark: string };
  /** Trastes (níquel). */
  fret: { light: string; dark: string };
  /** Incrustaciones. */
  inlays: number[];
  doubleInlays: number[];
  inlayShape: "dot" | "diamond";
  pearl: { light: string; dark: string };
  /** Calibre (pulgadas) por altura: ver stringGauge. */
  gauge: { refMidi: number; refGauge: number; perOctave: number };
  /** Calibre a partir del cual la cuerda es entorchada (Infinity = ninguna, 0 = todas). */
  woundFrom: number;
  plain: StringLook;
  wound: StringLook;
  /** Nailon: cuerdas algo translúcidas, sin brillo metálico. */
  nylon: boolean;
  /** Grosor de la cuerda más gruesa, en separaciones entre cuerdas, y tope en px. */
  thickest: { perSpacing: number; maxPx: number };
  /** Órdenes dobles (mandolina). */
  courses: boolean;
  maxSpacing: number;
  edge: number;
}

const NICKEL_FRET = { light: "#f4f6f8", dark: "#7c858f" };
const BONE = { light: "#fbf6e8", dark: "#cfc3a3" };
const PEARL = { light: "#fffdf7", dark: "#c9c3b4" };
const STEEL: StringLook = { base: "#c9ccd0", light: "#ffffff", dark: "#6e737a" };
const BRONZE: StringLook = { base: "#c39a5e", light: "#f3dcae", dark: "#6e4f25" };
const NICKEL_WOUND: StringLook = { base: "#b9bcc0", light: "#f2f3f5", dark: "#5d6167" };

const GUITAR: Skin = {
  // Palosanto: marrón chocolate con veta oscura.
  board: { edge: "#25140c", mid: "#4a2a19", grain: "#140904", grainOpacity: 0.55 },
  binding: "#e9dcc0",
  headstock: { light: "#4a2c1a", dark: "#22130a" },
  nut: BONE,
  fret: NICKEL_FRET,
  inlays: [3, 5, 7, 9, 12, 15, 17, 19, 21],
  doubleInlays: [12],
  inlayShape: "dot",
  pearl: PEARL,
  gauge: { refMidi: 64, refGauge: 0.01, perOctave: 2.14 },
  woundFrom: 0.02,
  plain: STEEL,
  wound: BRONZE,
  nylon: false,
  thickest: { perSpacing: 0.15, maxPx: 4.2 },
  courses: false,
  maxSpacing: 34,
  edge: 0.55,
};

const SKINS: Record<FrettedKind, Skin> = {
  guitar: GUITAR,
  bass: {
    ...GUITAR,
    // Pau ferro: algo más cálido que el palosanto.
    board: { edge: "#2b170d", mid: "#5a3520", grain: "#1a0c05", grainOpacity: 0.5 },
    binding: null,
    headstock: { light: "#1f2226", dark: "#0b0c0e" },
    gauge: { refMidi: 43, refGauge: 0.045, perOctave: 1.97 },
    woundFrom: 0,
    wound: NICKEL_WOUND,
    thickest: { perSpacing: 0.2, maxPx: 6.5 },
    maxSpacing: 44,
    edge: 0.6,
  },
  banjo: {
    ...GUITAR,
    // Ébano: casi negro, veta apenas visible.
    board: { edge: "#0b0908", mid: "#221c19", grain: "#000000", grainOpacity: 0.45 },
    binding: "#f1ead8",
    headstock: { light: "#3b2216", dark: "#1b0f09" },
    inlays: [3, 5, 7, 10, 12, 15, 17, 19, 22],
    doubleInlays: [12],
    inlayShape: "diamond",
    gauge: { refMidi: 62, refGauge: 0.011, perOctave: 2.1 },
    woundFrom: 0.02,
    wound: NICKEL_WOUND,
    thickest: { perSpacing: 0.11, maxPx: 3 },
  },
  mandolin: {
    ...GUITAR,
    board: { edge: "#1a0f0a", mid: "#3a2319", grain: "#0c0503", grainOpacity: 0.5 },
    binding: "#efe3c6",
    inlays: [5, 7, 10, 12, 15, 17],
    doubleInlays: [12],
    gauge: { refMidi: 76, refGauge: 0.011, perOctave: 2.07 },
    woundFrom: 0.02,
    thickest: { perSpacing: 0.09, maxPx: 2.6 },
    courses: true,
    maxSpacing: 36,
    edge: 0.6,
  },
  ukulele: {
    ...GUITAR,
    // Nogal: más claro y cálido.
    board: { edge: "#3b2416", mid: "#6b4529", grain: "#24130a", grainOpacity: 0.45 },
    binding: null,
    headstock: { light: "#5a3b22", dark: "#2c1a0d" },
    inlays: [5, 7, 10, 12, 15],
    doubleInlays: [12],
    gauge: { refMidi: 69, refGauge: 0.024, perOctave: 1.72 },
    woundFrom: Infinity,
    plain: { base: "#f1e6cc", light: "#ffffff", dark: "#a89a7c" },
    nylon: true,
    thickest: { perSpacing: 0.12, maxPx: 3.2 },
    maxSpacing: 36,
    edge: 0.6,
  },
};

export const skinFor = (kind: FrettedKind): Skin => SKINS[kind];
