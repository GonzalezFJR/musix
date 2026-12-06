import { describe, expect, it } from "vitest";

import { frame, GUITAR_STANDARD, note } from "../samples";
import { chordPitchClasses } from "../theory";
import type { ChordInfo, InstrumentFrame, SequenceStep } from "../types";
import {
  chordShape,
  detectFretted,
  findTuningPreset,
  planSequence,
  positionsFor,
  STRING_START,
  TUNINGS,
  type Position,
} from ".";

const GUITAR = TUNINGS.guitar[0].notes;
const UKE = TUNINGS.ukulele[0].notes;
const BASS = TUNINGS.bass[0].notes;
const BANJO = TUNINGS.banjo[0].notes;

const chord = (name: string, root: number, quality: string): ChordInfo => ({
  name,
  root,
  pitchClasses: chordPitchClasses(root, quality),
});
const shape = (c: ChordInfo, tuning: number[], capo = 0) => chordShape(c, tuning, capo)?.frets;

/** Frames de una pieza (cada elemento: alturas de un beat) que comparten la misma `sequence`. */
function piece(steps: number[][], extra: Partial<InstrumentFrame> = {}): InstrumentFrame[] {
  const beats = steps.map((midis) => midis.map((m) => note(m)));
  const sequence: SequenceStep[] = beats.map((notes, i) => ({
    attack: notes[0].attack,
    bar: Math.floor(i / 4),
    notes: notes.map((n) => ({ midi: n.midi, source: 0 })),
  }));
  return beats.map((notes) => ({ ...frame(notes, extra), sequence }));
}

function play(steps: number[][], tuning: number[], capo = 0, opts = {}): Position[][] {
  return piece(steps).map((f) => positionsFor(f, tuning, capo, opts));
}

/** Comprueba altura, cuerdas distintas y apertura ≤ span − 1 en cada paso. */
function checkPlayable(steps: number[][], out: Position[][], tuning: number[], span = 4) {
  steps.forEach((midis, i) => {
    const ps = out[i];
    expect(ps.length).toBe(midis.length);
    for (const p of ps) expect(tuning[p.string - 1] + p.fret).toBe(p.midi);
    expect(new Set(ps.map((p) => p.string)).size).toBe(ps.length);
    const fretted = ps.filter((p) => p.fret > 0).map((p) => p.fret);
    if (fretted.length) expect(Math.max(...fretted) - Math.min(...fretted)).toBeLessThanOrEqual(span - 1);
  });
}

/** Mayor salto entre trastes pisados de pasos consecutivos (las cuerdas al aire no cuentan). */
function maxJump(out: Position[][]): number {
  let last: number | null = null;
  let max = 0;
  for (const ps of out) {
    const fretted = ps.filter((p) => p.fret > 0).map((p) => p.fret);
    if (!fretted.length) continue;
    const at = Math.min(...fretted);
    if (last != null) max = Math.max(max, Math.abs(at - last));
    last = at;
  }
  return max;
}

describe("afinaciones", () => {
  it("cada preset tiene las alturas esperadas", () => {
    const ids = (k: keyof typeof TUNINGS) => Object.fromEntries(TUNINGS[k].map((t) => [t.id, t.notes]));
    expect(ids("guitar")).toMatchObject({
      standard: [64, 59, 55, 50, 45, 40],
      dropD: [64, 59, 55, 50, 45, 38],
      dropC: [62, 57, 53, 48, 43, 36],
      dadgad: [62, 57, 55, 50, 45, 38],
      openG: [62, 59, 55, 50, 43, 38],
      openD: [62, 57, 54, 50, 45, 38],
      halfDown: [63, 58, 54, 49, 44, 39],
      seven: [64, 59, 55, 50, 45, 40, 35],
    });
    expect(ids("bass")).toMatchObject({
      standard4: [43, 38, 33, 28],
      standard5: [43, 38, 33, 28, 23],
      standard6: [48, 43, 38, 33, 28, 23],
      dropD: [43, 38, 33, 26],
    });
    expect(ids("banjo")).toMatchObject({ openG: [62, 59, 55, 50, 67], doubleC: [62, 60, 55, 48, 67], openD: [62, 57, 54, 50, 69] });
    expect(ids("mandolin")).toMatchObject({ standard: [76, 69, 62, 55] });
    expect(ids("ukulele")).toMatchObject({
      standard: [69, 64, 60, 67],
      lowG: [69, 64, 60, 55],
      baritone: [64, 59, 55, 50],
      d: [71, 66, 62, 69],
    });
    // La primera de cada lista es la estándar e ids únicos por instrumento.
    for (const list of Object.values(TUNINGS)) expect(new Set(list.map((t) => t.id)).size).toBe(list.length);
    expect(TUNINGS.guitar[0].id).toBe("standard");
  });

  it("reconoce presets exactos y transpuestos", () => {
    expect(findTuningPreset([64, 59, 55, 50, 45, 38])).toMatchObject({ kind: "guitar", transpose: 0, preset: { id: "dropD" } });
    // Re estándar (un tono abajo): el preset más cercano es «medio tono abajo», −1.
    expect(findTuningPreset([62, 57, 53, 48, 43, 38])).toMatchObject({ kind: "guitar", transpose: -1, preset: { id: "halfDown" } });
    expect(findTuningPreset([62, 57, 53, 48, 43, 38], "guitar")?.transpose).toBe(-1);
    expect(findTuningPreset([65, 60, 56, 51, 46, 41])).toMatchObject({ transpose: 1, preset: { id: "standard" } });
    expect(findTuningPreset([1, 2, 3])).toBeNull();
  });
});

describe("detección", () => {
  const kind = (tuning: number[]) => detectFretted({ tuning, capo: 0 })?.kind;
  it("cada preset se detecta como su instrumento", () => {
    for (const [k, list] of Object.entries(TUNINGS)) for (const t of list) expect(kind(t.notes)).toBe(k);
  });
  it("puntúa alto lo exacto y algo menos lo transpuesto", () => {
    expect(detectFretted({ tuning: GUITAR, capo: 0 })!.score).toBeGreaterThan(0.95);
    const down = detectFretted({ tuning: GUITAR.map((n) => n - 2), capo: 0 })!;
    expect(down.kind).toBe("guitar");
    expect(down.score).toBeLessThan(0.95);
    expect(down.score).toBeGreaterThan(0.85);
    // Guitarra de 7 cuerdas: la heurística genérica la confundiría con un bajo.
    expect(kind([64, 59, 55, 50, 45, 40, 35])).toBe("guitar");
    expect(detectFretted({ tuning: [], capo: 0 })).toBeNull();
  });
});

describe("formas de acorde", () => {
  it("guitarra estándar: formas abiertas conocidas", () => {
    expect(shape(chord("C", 0, "maj"), GUITAR)).toEqual([0, 1, 0, 2, 3, -1]); // x32010
    expect([
      [3, 0, 0, 0, 2, 3], // 320003
      [3, 3, 0, 0, 2, 3], // 320033
    ]).toContainEqual(shape(chord("G", 7, "maj"), GUITAR));
    expect(shape(chord("Am", 9, "min"), GUITAR)).toEqual([0, 1, 2, 2, 0, -1]); // x02210
    expect(shape(chord("E", 4, "maj"), GUITAR)).toEqual([0, 0, 1, 2, 2, 0]); // 022100
    expect(shape(chord("D", 2, "maj"), GUITAR)).toEqual([2, 3, 2, 0, -1, -1]); // xx0232
    expect([
      [1, 1, 2, 3, 3, 1], // 133211
      [1, 1, 2, 3, -1, -1], // xx3211
    ]).toContainEqual(shape(chord("F", 5, "maj"), GUITAR));
    expect(shape(chord("Dm7", 2, "m7"), GUITAR)).toEqual([1, 1, 2, 0, -1, -1]); // xx0211
  });

  it("marca la cejilla cuando un dedo pisa varias cuerdas", () => {
    const f = chordShape(chord("F", 5, "maj"), GUITAR, 0)!;
    expect(f.barre?.fret).toBe(1);
    expect(f.barre!.fromString).toBe(1);
    const bm = chordShape(chord("Bm", 11, "min"), GUITAR, 0)!;
    expect(bm.barre).toBeDefined();
    expect(chordShape(chord("E", 4, "maj"), GUITAR, 0)!.barre).toBeUndefined();
  });

  it("ukelele GCEA (orden de cuerda 1→4: A E C G)", () => {
    expect(shape(chord("C", 0, "maj"), UKE)).toEqual([3, 0, 0, 0]); // 0003
    expect(shape(chord("G", 7, "maj"), UKE)).toEqual([2, 3, 2, 0]); // 0232
    expect(shape(chord("Am", 9, "min"), UKE)).toEqual([0, 0, 0, 2]); // 2000
    expect(shape(chord("F", 5, "maj"), UKE)).toEqual([0, 1, 0, 2]); // 2010
  });

  it("con cejilla en el 2, la forma de Do se desplaza y nada queda por debajo", () => {
    // Suena Re; relativo a la cejilla es la forma de Do (x32010) dos trastes más arriba.
    const s = chordShape(chord("D", 2, "maj"), GUITAR, 2)!;
    expect(s.frets).toEqual([2, 3, 2, 4, 5, -1]);
    for (const f of s.frets) if (f >= 0) expect(f).toBeGreaterThanOrEqual(2);
    expect(s.baseFret).toBe(3);
  });

  it("todas las notas del acorde suenan y la forma es tocable en cualquier afinación", () => {
    const cases: [number[], number, string][] = [];
    for (const list of Object.values(TUNINGS))
      for (const t of list)
        for (const root of [0, 2, 4, 5, 7, 9]) for (const q of ["maj", "min", "7"]) cases.push([t.notes, root, q]);
    let found = 0;
    for (const [tuning, root, q] of cases) {
      const c = chord("x", root, q);
      const s = chordShape(c, tuning, 0);
      if (!s) continue;
      found++;
      const sounding = new Set(s.frets.map((f, i) => (f < 0 ? -1 : (tuning[i] + f) % 12)).filter((x) => x >= 0));
      const missing = c.pitchClasses.filter((p) => !sounding.has(p));
      // Solo se puede omitir la quinta, y solo en acordes de 4+ notas.
      if (missing.length) expect(missing).toEqual([(root + 7) % 12]);
      for (const p of sounding) expect(c.pitchClasses).toContain(p);
      const fretted = s.frets.filter((f) => f > 0);
      if (fretted.length) expect(Math.max(...fretted) - Math.min(...fretted)).toBeLessThanOrEqual(4);
      expect(Math.max(...s.frets)).toBeLessThanOrEqual(12);
    }
    expect(found / cases.length).toBeGreaterThan(0.95);
  });

  it("banjo: el bordón nunca en los trastes 1–5", () => {
    for (const root of [0, 2, 4, 5, 7, 9, 11]) {
      const s = chordShape(chord("x", root, "maj"), BANJO, 0);
      if (s) expect(s.frets[4] <= 0 || s.frets[4] > 5).toBe(true);
    }
  });

  it("usa el diagrama de la partitura si casa con las cuerdas", () => {
    const c: ChordInfo = {
      ...chord("F", 5, "maj"),
      diagram: { strings: [1, 1, 2, 3, 3, 1], firstFret: 1, barreFrets: [1] },
    };
    expect(chordShape(c, GUITAR, 0)).toEqual({ frets: [1, 1, 2, 3, 3, 1], baseFret: 1, barre: { fret: 1, fromString: 1, toString: 6 } });
    expect(chordShape(c, GUITAR, 1)!.frets).toEqual([2, 2, 3, 4, 4, 2]);
    // Diagrama de 6 cuerdas en un ukelele: se genera.
    expect(chordShape(c, UKE, 0)!.frets).toEqual([0, 1, 0, 2]);
  });

  it("devuelve null sin notas", () => {
    expect(chordShape({ name: "Intro", root: null, pitchClasses: [] }, GUITAR, 0)).toBeNull();
  });
});

describe("digitación automática", () => {
  it("respeta la tablatura si afinación y cejilla coinciden (sumando la cejilla)", () => {
    const tab = frame([note(62, { string: 2, fret: 1 }), note(57, { string: 3, fret: 0 })], {
      trackStrings: { tuning: GUITAR, capo: 2 },
    });
    expect(positionsFor(tab, GUITAR, 2).map((p) => [p.string, p.fret])).toEqual([
      [2, 3],
      [3, 2],
    ]);
    // La tablatura manda aunque la digitación automática eligiera otra cosa (E4 al aire)…
    const f = frame([note(64, { string: 2, fret: 5 })], { trackStrings: GUITAR_STANDARD });
    expect(positionsFor(f, GUITAR, 0).map((p) => [p.string, p.fret])).toEqual([[2, 5]]);
    // …pero con otra afinación u otra cejilla ya no vale: se digita.
    expect(positionsFor(f, TUNINGS.guitar[1].notes, 0).map((p) => [p.string, p.fret])).toEqual([[1, 0]]);
    expect(positionsFor(f, GUITAR, 1).map((p) => [p.string, p.fret])).toEqual([[2, 5]]);
    expect(positionsFor(f, GUITAR, 1)[0].fret).toBeGreaterThanOrEqual(1);
  });

  it("escala de Do (C4–C5) en guitarra: tocable y sin saltos absurdos", () => {
    const steps = [60, 62, 64, 65, 67, 69, 71, 72].map((m) => [m]);
    const out = play(steps, GUITAR);
    checkPlayable(steps, out, GUITAR);
    expect(maxJump(out)).toBeLessThanOrEqual(5);
  });

  it("inicio de «Para Elisa» en guitarra: en posiciones bajas y sin saltos", () => {
    const steps = [64, 63, 64, 63, 64, 59, 62, 60, 57, 48, 52, 57, 59, 52, 56, 59, 60, 52, 64, 63, 64, 63, 64, 59, 62, 60, 57].map((m) => [m]);
    const out = play(steps, GUITAR);
    checkPlayable(steps, out, GUITAR);
    expect(maxJump(out)).toBeLessThanOrEqual(4);
    for (const ps of out) for (const p of ps) expect(p.fret).toBeLessThanOrEqual(5);
  });

  it("acordes con varias notas: cuerdas distintas y apertura ≤ 4", () => {
    const steps = [
      [48, 52, 55, 60, 64], // C
      [43, 47, 50, 55, 59, 67], // G
      [45, 52, 57, 60, 64], // Am
      [41, 48, 53, 57, 60, 65], // F
    ];
    const out = play(steps, GUITAR);
    checkPlayable(steps, out, GUITAR);
  });

  it("bajo: línea coherente en posiciones bajas", () => {
    const steps = [28, 31, 33, 35, 36, 38, 40, 43, 40, 38, 36, 35, 33, 31, 28].map((m) => [m]);
    const out = play(steps, BASS);
    checkPlayable(steps, out, BASS, 5);
    for (const ps of out) for (const p of ps) expect(p.fret).toBeLessThanOrEqual(5);
    expect(maxJump(out)).toBeLessThanOrEqual(4);
  });

  it("banjo: la 5ª cuerda nunca en los trastes 1–5", () => {
    const steps = [55, 59, 62, 67, 69, 71, 72, 74, 76, 79, 67, 68, 70, 72, 62, 64, 67].map((m) => [m]);
    const opts = { stringStartFret: STRING_START.banjo };
    const out = play(steps, BANJO, 0, opts);
    checkPlayable(steps, out, BANJO);
    for (const ps of out) for (const p of ps) if (p.string === 5) expect(p.fret === 0 || p.fret > 5).toBe(true);
  });

  it("cejilla: nada por debajo de ella y al aire = la cejilla", () => {
    const steps = [64, 66, 67, 69, 71, 73].map((m) => [m]);
    const out = play(steps, GUITAR, 2);
    for (const ps of out) for (const p of ps) expect(p.fret).toBeGreaterThanOrEqual(2);
    // Una nota por debajo de lo que permite la cejilla se omite (no lanza).
    expect(play([[40]], GUITAR, 2)[0]).toEqual([]);
  });

  it("preferFret lleva la mano a esa posición", () => {
    const steps = [60, 62, 64, 65, 67].map((m) => [m]);
    const out = play(steps, GUITAR, 0, { preferFret: 7 });
    for (const ps of out) for (const p of ps) expect(Math.abs(p.fret - 7)).toBeLessThanOrEqual(3);
  });

  it("memoiza el plan por secuencia y cae a la voraz si el attack no está", () => {
    const frames = piece([[60], [62]]);
    const a = planSequence(frames[0].sequence, GUITAR, 0);
    expect(planSequence(frames[1].sequence, GUITAR, 0)).toBe(a);
    expect(planSequence(frames[0].sequence, GUITAR, 1)).not.toBe(a);
    const orphan = { ...frames[0], notes: [note(67), note(64)] };
    const ps = positionsFor(orphan, GUITAR, 0);
    expect(ps.map((p) => p.midi)).toEqual([67, 64]);
    expect(new Set(ps.map((p) => p.string)).size).toBe(2);
  });

  it("rendimiento: 2000 pasos en < 100 ms", () => {
    const steps: number[][] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const chords = [
      [48, 52, 55, 60, 64],
      [43, 47, 50, 55, 59, 67],
      [45, 52, 57, 60, 64],
      [41, 48, 53, 57, 60, 65],
    ];
    for (let i = 0; i < 2000; i++) {
      if (i % 8 === 0) steps.push(chords[(i / 8) % 4]);
      else if (i % 5 === 0) steps.push([50 + Math.floor(rnd() * 20), 64 + Math.floor(rnd() * 12)]);
      else steps.push([52 + Math.floor(rnd() * 30)]);
    }
    const frames = piece(steps);
    // Calentamiento con otra secuencia (JIT), luego la medida con la secuencia nueva.
    planSequence(piece(steps.slice(0, 200))[0].sequence, GUITAR, 0);
    const t0 = performance.now();
    const plan = planSequence(frames[0].sequence, GUITAR, 0);
    const ms = performance.now() - t0;
    console.info(`digitación de ${steps.length} pasos: ${ms.toFixed(1)} ms`);
    expect(plan.size).toBe(2000);
    expect(ms).toBeLessThan(100);
    // Y cada frame después es una búsqueda.
    const t1 = performance.now();
    for (const f of frames) positionsFor(f, GUITAR, 0);
    expect(performance.now() - t1).toBeLessThan(100);
  });
});

describe("digitación de la partitura", () => {
  it("solo se conserva si se usa la tablatura", async () => {
    const { positionsFor } = await import("./index");
    const { frame, note, GUITAR_STANDARD } = await import("../samples");
    const f = frame([note(60, { string: 2, fret: 1, finger: 1 })], { trackStrings: GUITAR_STANDARD });
    expect(positionsFor(f, GUITAR_STANDARD.tuning, 0)[0].finger).toBe(1);
    // Ukelele: la misma nota recolocada → sin dedo.
    expect(positionsFor(f, [69, 64, 60, 67], 0)[0].finger).toBeUndefined();
  });
});
