// Formas de acorde (WP3). Si la partitura trae diagrama de Guitar Pro se usa; si no, un
// generador genérico que sirve para cualquier afinación: prueba todas las formas en
// ventanas de 4 trastes (5 en el bajo) hasta el traste 12 y se queda con la de menor
// coste (cuerdas apagadas, fundamental fuera del bajo, notas pisadas, apertura, altura,
// dedos, cejilla). Con cejilla se calcula la forma relativa a ella y se le suma.
import { pc } from "../theory";
import type { ChordInfo } from "../types";
import { defaultHandSpan, isBanjoTuning, isBassTuning, stringStartFor } from "./tunings";

export interface ChordShape {
  /** Traste por cuerda (índice 0 = cuerda 1); -1 = no se toca; 0 = al aire (o cejilla). */
  frets: number[];
  /** Primer traste del diagrama (real, con la cejilla sumada). */
  baseFret: number;
  barre?: { fret: number; fromString: number; toString: number };
}

export interface ChordShapeOptions {
  /** Inicio de cada cuerda (bordón del banjo: [0,0,0,0,5]). Por defecto se deduce de la afinación. */
  stringStartFret?: number[];
}

const MAX_REL_FRET = 12; // la forma no pasa del traste 12 (contado desde la cejilla)
const MAX_COST = 16; // por encima, «no hay forma razonable»

interface Weights {
  muteLow: number;
  muteHigh: number;
  muteInner: number;
  rootLow: number;
}

/** Cejilla (barre) de una forma: varias cuerdas en el traste más bajo con un solo dedo. */
function barreOf(frets: number[], needed: boolean): { fret: number; from: number; to: number } | null {
  const fretted = frets.filter((f) => f > 0);
  if (fretted.length < 2) return null;
  const minF = Math.min(...fretted);
  const at = frets.map((f, i) => (f === minF ? i : -1)).filter((i) => i >= 0);
  if (at.length < 2) return null;
  const from = at[0];
  const to = at[at.length - 1];
  for (let i = from; i <= to; i++) {
    if (frets[i] < minF) return null; // al aire o apagada bajo el dedo: imposible
    // Sin necesidad de cejilla, solo se marca si las cuerdas del tramo van todas en ese traste.
    if (!needed && frets[i] !== minF) return null;
  }
  return { fret: minF, from, to };
}

function score(
  frets: number[],
  tuning: number[],
  pcs: number[],
  root: number | null,
  fifth: number | null,
  w: Weights,
): number | null {
  const n = frets.length;
  const covered = new Set<number>();
  let lowest = Infinity;
  let played = 0;
  for (let i = 0; i < n; i++) {
    if (frets[i] < 0) continue;
    played++;
    const m = tuning[i] + frets[i];
    covered.add(pc(m));
    if (m < lowest) lowest = m;
  }
  if (played < Math.min(3, n)) return null;
  let cost = 0;
  for (const p of pcs) {
    if (covered.has(p)) continue;
    if (p === fifth) cost += 2;
    else return null;
  }
  // Apagadas: por el lado grave (índices altos), por el agudo o entre cuerdas que suenan.
  const playedIdx = frets.map((f, i) => (f >= 0 ? i : -1)).filter((i) => i >= 0);
  const hiIdx = playedIdx[0];
  const loIdx = playedIdx[playedIdx.length - 1];
  for (let i = 0; i < n; i++) {
    if (frets[i] >= 0) continue;
    cost += i > loIdx ? w.muteLow : i < hiIdx ? w.muteHigh : w.muteInner;
  }
  if (root != null && pc(lowest) !== root) cost += w.rootLow;
  const fretted = frets.filter((f) => f > 0);
  if (fretted.length) {
    const minF = Math.min(...fretted);
    const maxF = Math.max(...fretted);
    // Notas que pisa un dedo propio (las de la cejilla las pisa el índice de una vez).
    let own = fretted.length;
    let fingers = fretted.length;
    let barreFret = -1;
    if (fingers > 4) {
      const b = barreOf(frets, true);
      if (!b) return null;
      own = fretted.filter((f) => f > b.fret).length;
      fingers = 1 + own;
      if (fingers > 4) return null;
      cost += 0.5;
      barreFret = b.fret;
    } else if (barreOf(frets, false)) {
      own = fretted.filter((f) => f > minF).length;
      fingers = 1 + own;
      barreFret = minF;
    }
    // Mismo traste en dos cuerdas con una al aire en medio (x10331): dos dedos sueltos
    // en el mismo traste saltando una cuerda; incómodo en mástiles anchos (no en el ukelele).
    for (const f of n >= 6 ? new Set(fretted) : []) {
      if (f === barreFret) continue;
      const at = frets.map((x, i) => (x === f ? i : -1)).filter((i) => i >= 0);
      if (at.length < 2) continue;
      for (let i = at[0] + 1; i < at[at.length - 1]; i++)
        if (frets[i] === 0) {
          cost += 0.8;
          break;
        }
    }
    const span = maxF - minF;
    cost += 0.25 * own + 0.15 * (fretted.length - own) + 0.4 * span + (span >= 3 ? 1 : 0);
    cost += 0.35 * (minF - 1) + 0.3 * fingers;
    if (minF >= 2) {
      // Fuera de la 1ª posición las cuerdas al aire son raras; intercaladas entre
      // pisadas (x20402), incómodas.
      let changes = 0;
      let opens = 0;
      let inner = 0;
      let last: boolean | null = null;
      let seenFretted = false;
      let pendingOpens = 0;
      for (let i = 0; i < n; i++) {
        if (frets[i] < 0) continue;
        const isFretted = frets[i] > 0;
        if (!isFretted) {
          opens++;
          if (seenFretted) pendingOpens++;
        } else {
          inner += pendingOpens; // al aire con pisadas a los dos lados
          pendingOpens = 0;
          seenFretted = true;
        }
        if (last != null && isFretted !== last) changes++;
        last = isFretted;
      }
      if (changes > 3) cost += changes - 3;
      if (minF >= 3) cost += inner;
      if (minF >= 4) cost += 0.6 * opens;
    }
  }
  return cost;
}

/** Mejor forma (trastes relativos a la cejilla) o null. */
function generate(
  pcs: number[],
  root: number | null,
  tuning: number[],
  start: number[],
): { frets: number[]; cost: number } | null {
  const n = tuning.length;
  const set = new Set(pcs);
  const span = defaultHandSpan(tuning);
  const big = n >= 6 || isBassTuning(tuning);
  const w: Weights = big
    ? { muteLow: 1, muteHigh: 2.5, muteInner: 5, rootLow: 3 }
    : { muteLow: 3, muteHigh: 3, muteInner: 5, rootLow: 0.8 };
  // La quinta se puede omitir en acordes de 4+ notas (con penalización).
  const fifth = root != null && pcs.length >= 4 && set.has(pc(root + 7)) ? pc(root + 7) : null;
  const banjo = isBanjoTuning(tuning);

  let best: { frets: number[]; cost: number } | null = null;
  const seen = new Set<string>();
  const cur: number[] = new Array(n).fill(-1);
  for (let w0 = 1; w0 + span - 1 <= MAX_REL_FRET; w0++) {
    const options = tuning.map((open, i) => {
      const opts = [-1];
      if (set.has(pc(open))) opts.push(0);
      for (let f = w0; f < w0 + span; f++) {
        if (start[i] > 0 && f <= start[i]) continue;
        if (set.has(pc(open + f))) opts.push(f);
      }
      return opts;
    });
    const rec = (i: number) => {
      if (i === n) {
        const key = cur.join(",");
        if (seen.has(key)) return;
        seen.add(key);
        let c = score(cur, tuning, pcs, root, fifth, w);
        if (c == null) return;
        // Banjo: apagar el bordón apenas cuesta (se suele dejar al aire o no tocar).
        if (banjo && cur[4] < 0) c -= w.muteLow - 1;
        if (!best || c < best.cost) best = { frets: [...cur], cost: c };
        return;
      }
      for (const f of options[i]) {
        cur[i] = f;
        rec(i + 1);
      }
      cur[i] = -1;
    };
    rec(0);
  }
  return best;
}

const memo = new Map<string, ChordShape | null>();

/**
 * Forma del acorde para esta afinación y cejilla. Con diagrama de Guitar Pro del mismo
 * número de cuerdas, se usa tal cual (sumando la cejilla). Si no, se genera a partir de
 * `pitchClasses` y `root` (alturas que SUENAN). null si no hay forma razonable.
 */
export function chordShape(
  chord: ChordInfo,
  tuning: number[],
  capo: number,
  opts: ChordShapeOptions = {},
): ChordShape | null {
  capo = Math.max(0, capo | 0);
  const d = chord.diagram;
  if (d && d.strings.length === tuning.length) {
    const frets = d.strings.map((f) => (f < 0 ? -1 : f + capo));
    let barre: ChordShape["barre"];
    if (d.barreFrets.length) {
      const bf = d.barreFrets[0] + capo;
      const at = frets.map((f, i) => (f === bf ? i : -1)).filter((i) => i >= 0);
      barre = at.length
        ? { fret: bf, fromString: at[0] + 1, toString: at[at.length - 1] + 1 }
        : { fret: bf, fromString: 1, toString: tuning.length };
    }
    return { frets, baseFret: Math.max(1, d.firstFret) + capo, barre };
  }
  if (!chord.pitchClasses.length || !tuning.length) return null;

  const start = opts.stringStartFret ?? stringStartFor(tuning);
  const key = `${[...chord.pitchClasses].sort((a, b) => a - b).join(",")}|${chord.root ?? ""}|${tuning.join(",")}|${capo}|${start.join(",")}`;
  if (memo.has(key)) return memo.get(key)!;

  // Con cejilla: forma relativa para las alturas bajadas `capo` semitonos.
  const pcs = [...new Set(chord.pitchClasses.map((p) => pc(p - capo)))];
  const root = chord.root != null ? pc(chord.root - capo) : null;
  const g = generate(pcs, root, tuning, start);
  let shape: ChordShape | null = null;
  if (g && g.cost <= MAX_COST) {
    const rel = g.frets;
    const fretted = rel.filter((f) => f > 0);
    const minF = fretted.length ? Math.min(...fretted) : 1;
    const maxF = fretted.length ? Math.max(...fretted) : 1;
    const b = barreOf(rel, fretted.length > 4);
    shape = {
      frets: rel.map((f) => (f < 0 ? -1 : f + capo)),
      baseFret: (maxF <= 4 ? 1 : minF) + capo,
      barre: b ? { fret: b.fret + capo, fromString: b.from + 1, toString: b.to + 1 } : undefined,
    };
  }
  if (memo.size > 2000) memo.clear();
  memo.set(key, shape);
  return shape;
}
