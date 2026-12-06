// Digitación de cuerdas (WP3): dónde se toca en el mástil lo que suena.
//
// - Si la pista trae tablatura con la misma afinación y cejilla, se respeta.
// - Si no, se digita TODA la pieza (`frame.sequence`) con programación dinámica y se
//   memoiza el plan (WeakMap por objeto `sequence` + clave de afinación/cejilla/opciones);
//   cada frame solo busca sus notas por `attack`.
//
// Modelo: en cada paso (beat) se elige una asignación nota → cuerda/traste y una
// posición de la mano `p` (traste del índice; la mano cubre p … p + apertura − 1).
// Coste del paso: notas pisadas (las cuerdas al aire salen algo más baratas), apertura
// del acorde, dedos de más, altura de la posición (o distancia a `preferFret`) y notas
// omitidas. Coste de transición: salto de la mano |p − p_anterior| más un pequeño coste
// fijo por desplazarse. Un paso solo con cuerdas al aire deja la mano donde estaba.
import type { ActiveNote, InstrumentFrame, SourceSequence } from "../types";
import { defaultHandSpan } from "./tunings";

/** Una nota colocada en el mástil. string: 1 = la más aguda. fret: traste real (con la cejilla ya sumada). */
export interface Position {
  string: number;
  fret: number;
  midi: number;
  finger?: number;
  color: string;
  attack: number;
  tied: boolean;
  dead: boolean;
  source: number;
}

export interface PositionOptions {
  /** Último traste del instrumento (por defecto 22; ukelele 15…). */
  maxFret?: number;
  /** Traste en torno al que se prefiere tocar (posición de la mano). */
  preferFret?: number;
  /**
   * Traste en el que empieza cada cuerda (índice 0 = cuerda 1). Solo el banjo lo usa:
   * su 5ª cuerda nace en el traste 5 → [0, 0, 0, 0, 5]; esa cuerda se toca al aire (0)
   * o en trastes > 5, numerados como el resto del mástil.
   */
  stringStartFret?: number[];
  /**
   * Trastes que abarca la mano (apertura máxima de un acorde). Por defecto 4, y 5 si la
   * afinación es de bajo.
   */
  handSpan?: number;
}

// ── Pesos del coste ───────────────────────────────────────────────
const W_FRET = 0.5; // cada nota pisada (al aire = 0: preferencia ligera por cuerdas al aire)
const W_SPAN = 0.3; // por traste de apertura dentro de un acorde
const W_HIGH = 0.15; // por traste de altura de la mano (preferencia por posiciones bajas)
const W_PREF = 0.5; // por traste de distancia a `preferFret`
const W_JUMP = 1; // por traste de salto de la mano entre pasos
const W_SHIFT = 0.5; // fijo por cambiar de posición
const W_FINGER = 3; // por cada dedo que falte (más de 4 sin cejilla posible)
const OMIT = 50; // nota que no se coloca

const K_ASSIGN = 6; // asignaciones candidatas que se conservan por paso
const NODE_BUDGET = 4000; // nodos de búsqueda por paso (acotar acordes enormes)

interface Ctx {
  tuning: number[];
  capo: number;
  maxFret: number;
  prefer: number | null;
  start: number[];
  span: number;
}

/** Cuerda (índice 0 = cuerda 1) y traste real. */
interface Cand {
  s: number;
  f: number;
}

interface Assignment {
  /** Alineado con las notas del paso; null = omitida. */
  picks: (Cand | null)[];
  /** Coste sin la altura de la mano. */
  base: number;
  /** Rango de posiciones de la mano válidas; fretted = false → solo cuerdas al aire. */
  lo: number;
  hi: number;
  fretted: boolean;
  /** Para ordenar: base + altura en la mejor posición. */
  rank: number;
}

type StepPlan = { midi: number; string: number; fret: number }[];
type Plan = Map<number, StepPlan>;

function makeCtx(tuning: number[], capo: number, opts: PositionOptions): Ctx {
  return {
    tuning,
    capo: Math.max(0, capo | 0),
    maxFret: opts.maxFret ?? 22,
    prefer: opts.preferFret ?? null,
    start: tuning.map((_, i) => opts.stringStartFret?.[i] ?? 0),
    span: Math.max(1, opts.handSpan ?? defaultHandSpan(tuning)),
  };
}

const ctxKey = (c: Ctx) => `${c.tuning.join(",")}|${c.capo}|${c.maxFret}|${c.prefer ?? ""}|${c.start.join(",")}|${c.span}`;

/** Dónde puede sonar una altura, del traste más bajo al más alto. */
function candidatesOf(midi: number, c: Ctx): Cand[] {
  const out: Cand[] = [];
  c.tuning.forEach((open, s) => {
    const f = midi - open;
    if (f < c.capo || f > c.maxFret) return;
    // Cuerda que nace más arriba (bordón del banjo): al aire o por encima de su inicio.
    if (f > c.capo && c.start[s] > 0 && f <= c.start[s]) return;
    out.push({ s, f });
  });
  return out.sort((a, b) => a.f - b.f);
}

const heightCost = (p: number, c: Ctx) => (c.prefer != null ? W_PREF * Math.abs(p - c.prefer) : W_HIGH * (p - c.capo - 1));

/** Posición de la mano más barata (por altura) dentro de [lo, hi]. */
function bestP(lo: number, hi: number, c: Ctx) {
  if (c.prefer == null) return lo;
  return Math.min(hi, Math.max(lo, c.prefer));
}

/**
 * Asignaciones posibles de un paso (las K más baratas), por ramificación y poda.
 * Cada cuerda, una sola nota; las notas pisadas caben en la apertura de la mano.
 */
function stepAssignments(midis: number[], c: Ctx, candFor: (m: number) => Cand[]): Assignment[] {
  const n = midis.length;
  const nStrings = c.tuning.length;
  // Más notas que cuerdas: se quedan la más grave y las más agudas; el resto se omite.
  const forced = new Set<number>();
  if (n > nStrings) {
    const byPitch = midis.map((_, i) => i).sort((a, b) => midis[b] - midis[a]);
    const keep = new Set([byPitch[n - 1], ...byPitch.slice(0, nStrings - 1)]);
    byPitch.forEach((i) => !keep.has(i) && forced.add(i));
  }
  const order = midis
    .map((_, i) => i)
    .filter((i) => !forced.has(i))
    .sort((a, b) => candFor(midis[a]).length - candFor(midis[b]).length);
  const best: Assignment[] = [];
  const picks: (Cand | null)[] = new Array(n).fill(null);
  let used = 0;
  let nodes = 0;
  const worst = () => (best.length < K_ASSIGN ? Infinity : best[best.length - 1].rank);
  // Con posición preferida lejos de la cejuela, las cuerdas al aire dejan de salir gratis.
  const openCost = c.prefer != null ? W_PREF * Math.max(0, c.prefer - c.capo - 2) : 0;

  const finalize = (minF: number, maxF: number, nFret: number, partial: number) => {
    let base = partial;
    let lo = 0;
    let hi = -1;
    if (nFret) {
      // Dedos: los que pisan el traste más bajo pueden ir con cejilla (un dedo).
      let atMin = 0;
      for (const p of picks) if (p && p.f === minF) atMin++;
      const fingers = atMin >= 2 ? nFret - atMin + 1 : nFret;
      if (fingers > 4) base += W_FINGER * (fingers - 4);
      lo = Math.max(c.capo + 1, maxF - c.span + 1);
      hi = minF;
    }
    const rank = base + (nFret ? heightCost(bestP(lo, hi, c), c) : 0);
    if (rank >= worst()) return;
    const a: Assignment = { picks: [...picks], base, lo, hi, fretted: nFret > 0, rank };
    let i = best.length;
    while (i > 0 && best[i - 1].rank > rank) i--;
    best.splice(i, 0, a);
    if (best.length > K_ASSIGN) best.pop();
  };

  const rec = (k: number, minF: number, maxF: number, nFret: number, partial: number) => {
    if (++nodes > NODE_BUDGET && best.length) return;
    if (partial >= worst()) return;
    if (k === order.length) return finalize(minF, maxF, nFret, partial);
    const i = order[k];
    for (const cand of candFor(midis[i])) {
      const bit = 1 << cand.s;
      if (used & bit) continue;
      picks[i] = cand;
      used |= bit;
      if (cand.f > c.capo) {
        const mn = Math.min(minF, cand.f);
        const mx = Math.max(maxF, cand.f);
        if (mx - mn <= c.span - 1) {
          const grow = mx - mn - (nFret ? maxF - minF : 0);
          rec(k + 1, mn, mx, nFret + 1, partial + W_FRET + W_SPAN * grow);
        }
      } else {
        rec(k + 1, minF, maxF, nFret, partial + openCost);
      }
      used &= ~bit;
      picks[i] = null;
    }
    // Omitir solo si no hay nada comparable sin omitir (las imposibles siempre pueden).
    if (best.length && partial + OMIT > best[0].rank + OMIT / 2) return;
    rec(k + 1, minF, maxF, nFret, partial + OMIT);
  };
  rec(0, Infinity, -Infinity, 0, OMIT * forced.size);
  return best;
}

interface State {
  a: number;
  /** Posición de la mano; −1 = aún sin posición (solo cuerdas al aire desde el principio). */
  p: number;
  cost: number;
  back: number;
}

const jump = (from: number, to: number) => (from < 0 || to < 0 || from === to ? 0 : W_SHIFT + W_JUMP * Math.abs(to - from));

/** Digitación de toda la secuencia por programación dinámica. */
function buildPlan(sequence: SourceSequence, c: Ctx): Plan {
  const plan: Plan = new Map();
  if (!sequence.length || !c.tuning.length) return plan;
  const candCache = new Map<number, Cand[]>();
  const candFor = (m: number) => {
    let r = candCache.get(m);
    if (!r) candCache.set(m, (r = candidatesOf(m, c)));
    return r;
  };

  const steps: { assigns: Assignment[]; states: State[] }[] = [];
  let prev: State[] = [];
  for (const step of sequence) {
    const midis = step.notes.map((n) => n.midi);
    const assigns = midis.length ? stepAssignments(midis, c, candFor) : [];
    const states: State[] = [];
    const prevPs = prev.length ? [...new Set(prev.map((s) => s.p))] : [-1];
    const add = (a: number, p: number, local: number) => {
      let bestCost = prev.length ? Infinity : 0;
      let back = -1;
      for (let j = 0; j < prev.length; j++) {
        const v = prev[j].cost + jump(prev[j].p, p);
        if (v < bestCost) {
          bestCost = v;
          back = j;
        }
      }
      states.push({ a, p, cost: bestCost + local, back });
    };
    assigns.forEach((as, ai) => {
      if (as.fretted) for (let p = as.lo; p <= as.hi; p++) add(ai, p, as.base + heightCost(p, c));
      // Solo cuerdas al aire: la mano se queda donde estaba.
      else for (const p of prevPs) add(ai, p, as.base);
    });
    if (!states.length) {
      // Paso vacío: se arrastran los estados (la mano no se mueve).
      prev.forEach((s, j) => states.push({ a: -1, p: s.p, cost: s.cost, back: j }));
      if (!prev.length) states.push({ a: -1, p: -1, cost: 0, back: -1 });
    }
    steps.push({ assigns, states });
    prev = states;
  }

  // Vuelta atrás desde el estado final más barato.
  let idx = 0;
  prev.forEach((s, j) => s.cost < prev[idx].cost && (idx = j));
  for (let t = steps.length - 1; t >= 0; t--) {
    const st = steps[t].states[idx];
    const as = st.a >= 0 ? steps[t].assigns[st.a] : null;
    const step = sequence[t];
    if (as && !plan.has(step.attack)) {
      const out: StepPlan = [];
      as.picks.forEach((pk, i) => pk && out.push({ midi: step.notes[i].midi, string: pk.s + 1, fret: pk.f }));
      plan.set(step.attack, out);
    }
    idx = st.back;
    if (idx < 0) break;
  }
  return plan;
}

const plans = new WeakMap<SourceSequence, Map<string, Plan>>();

function planFor(sequence: SourceSequence, c: Ctx): Plan {
  let byKey = plans.get(sequence);
  if (!byKey) plans.set(sequence, (byKey = new Map()));
  const key = ctxKey(c);
  let plan = byKey.get(key);
  if (!plan) byKey.set(key, (plan = buildPlan(sequence, c)));
  return plan;
}

/**
 * Digitación de toda una secuencia (attack → posiciones), memoizada. Exportada para
 * pruebas y para quien quiera pintar la pieza entera; los trastes son reales (con cejilla).
 */
export function planSequence(
  sequence: SourceSequence,
  tuning: number[],
  capo: number,
  opts: PositionOptions = {},
): ReadonlyMap<number, readonly { midi: number; string: number; fret: number }[]> {
  return planFor(sequence, makeCtx(tuning, capo, opts));
}

/** Colocación voraz de una nota suelta (attack fuera del plan, conflictos de cuerda). */
function greedy(midi: number, used: Set<number>, placed: number[], c: Ctx): Cand | null {
  const ref = c.prefer ?? (placed.length ? placed.reduce((x, y) => x + y, 0) / placed.length : null);
  const lo = placed.length ? Math.min(...placed) : null;
  const hi = placed.length ? Math.max(...placed) : null;
  let best: Cand | null = null;
  let bestCost = Infinity;
  for (const cand of candidatesOf(midi, c)) {
    if (used.has(cand.s + 1)) continue;
    let cost = 0;
    if (cand.f > c.capo) {
      cost += W_FRET + (ref != null ? W_JUMP * Math.abs(cand.f - ref) : W_HIGH * (cand.f - c.capo));
      if (lo != null && hi != null && Math.max(hi, cand.f) - Math.min(lo, cand.f) > c.span - 1) cost += 10;
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = cand;
    }
  }
  return best;
}

const sameTuning = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Dónde se toca lo que suena. Si la pista trae tablatura con la MISMA afinación y
 * cejilla, se respeta. Si no, se usa la digitación por programación dinámica de toda
 * la pieza (`frame.sequence`), y lo que no esté en ella se coloca de forma voraz.
 * El traste devuelto es el real en el mástil (con la cejilla sumada). Las notas que no
 * caben en el instrumento se omiten. Orden: de la más aguda a la más grave.
 */
export function positionsFor(
  frame: InstrumentFrame,
  tuning: number[],
  capo: number,
  opts: PositionOptions = {},
): Position[] {
  if (!tuning.length || !frame.notes.length) return [];
  const c = makeCtx(tuning, capo, opts);
  const fromTab =
    frame.trackStrings && sameTuning(frame.trackStrings.tuning, tuning) && frame.trackStrings.capo === capo;
  const used = new Set<number>();
  const placedFrets: number[] = [];
  const out: Position[] = [];
  // La digitación de la partitura solo vale si se toca tal cual la tablatura; al
  // recolocar la nota (otra afinación, otro instrumento) ese dedo ya no corresponde.
  const push = (n: ActiveNote, string: number, fret: number, keepFinger = false) => {
    used.add(string);
    if (fret > c.capo) placedFrets.push(fret);
    out.push({
      string,
      fret,
      midi: n.midi,
      finger: keepFinger ? n.finger : undefined,
      color: n.color,
      attack: n.attack,
      tied: n.tied,
      dead: n.dead,
      source: n.source,
    });
  };

  const pending: ActiveNote[] = [];
  for (const n of [...frame.notes].sort((a, b) => b.midi - a.midi)) {
    if (fromTab && n.string != null && n.fret != null) push(n, n.string, n.fret + c.capo, true);
    else pending.push(n);
  }

  if (pending.length) {
    const plan = planFor(frame.sequence, c);
    const taken = new Set<object>();
    const leftovers: ActiveNote[] = [];
    for (const n of pending) {
      const hit = plan.get(n.attack)?.find((q) => q.midi === n.midi && !taken.has(q) && !used.has(q.string));
      if (hit) {
        taken.add(hit);
        push(n, hit.string, hit.fret);
      } else leftovers.push(n);
    }
    for (const n of leftovers) {
      const g = greedy(n.midi, used, placedFrets, c);
      if (g) push(n, g.s + 1, g.f);
    }
  }
  return out.sort((a, b) => b.midi - a.midi || a.string - b.string);
}
