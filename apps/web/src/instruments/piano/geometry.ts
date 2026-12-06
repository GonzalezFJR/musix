// Geometría del teclado: dónde va cada tecla (en px, dentro del grupo que se desplaza).
import { isBlackKey, pc } from "../theory";
import { whitesBelow, type KeyRange } from "./range";

/** Desplazamiento de cada negra respecto a la frontera entre sus blancas (en anchos de blanca). */
const BLACK_OFFSET: Record<number, number> = { 1: -0.11, 3: 0.11, 6: -0.13, 8: 0, 10: 0.13 };

export interface KeyGeom {
  midi: number;
  black: boolean;
  x: number;
  w: number;
  /** Borde inferior de la tecla (px). */
  bottom: number;
}

export interface Geometry {
  keys: KeyGeom[];
  byMidi: Map<number, KeyGeom>;
  whiteWidth: number;
  /** Arriba de las teclas (bajo el fieltro). */
  top: number;
  /** Final de las blancas. */
  whiteBottom: number;
  /** Final de las negras. */
  blackBottom: number;
  /** Alto de la cara frontal de las blancas. */
  front: number;
  /** Alto del bisel frontal de las negras. */
  bevel: number;
  /** Ancho total del teclado. */
  width: number;
}

export function keyboardGeometry(extent: KeyRange, whiteWidth: number, top: number, bottom: number): Geometry {
  const first = whitesBelow(extent.low);
  const keyH = bottom - top;
  const blackBottom = top + keyH * 0.63;
  const bw = whiteWidth * 0.58;
  const keys: KeyGeom[] = [];
  for (let m = extent.low; m <= extent.high; m++) {
    const w = whitesBelow(m) - first;
    if (isBlackKey(m)) {
      const cx = (w + BLACK_OFFSET[pc(m)]) * whiteWidth;
      keys.push({ midi: m, black: true, x: cx - bw / 2, w: bw, bottom: blackBottom });
    } else {
      keys.push({ midi: m, black: false, x: w * whiteWidth, w: whiteWidth, bottom });
    }
  }
  return {
    keys,
    byMidi: new Map(keys.map((k) => [k.midi, k])),
    whiteWidth,
    top,
    whiteBottom: bottom,
    blackBottom,
    front: Math.max(2, Math.min(6, keyH * 0.04)),
    bevel: Math.max(2.5, Math.min(9, keyH * 0.075)),
    width: (whitesBelow(extent.high) - first + 1) * whiteWidth,
  };
}

/** Rectángulo con solo las esquinas de abajo redondeadas (como una tecla). */
export function keyPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  return (
    `M${x} ${y}H${x + w}V${y + h - rr}Q${x + w} ${y + h} ${x + w - rr} ${y + h}` +
    `H${x + rr}Q${x} ${y + h} ${x} ${y + h - rr}Z`
  );
}
